import { isBlink } from '../../core/paint-model';
import { Bounds } from '../../css/layout/bounds';
import { reserveSurface, type SurfaceBudget } from './surface-budget';
import { ElementContainer, hasListMarker } from '../../dom/element-container';
import { layoutBounds } from '../../dom/layout-zoom';
import { SVGElementContainer } from '../../dom/replaced-elements/svg-element-container';
import { getAbsoluteValue } from '../../css/types/length-percentage';
import { filterOutset, parseFilterChain } from './filter-surface';
import { hasBorder, snapBox, type Box } from '../box-sizing';
import { appendTransforms, transformMatrix } from '../element-transform';
import { IDENTITY_MATRIX, invertMatrix, isIdentityMatrix, maximumScale, transformBoundsToAabb } from '../matrix';
import type { Matrix } from '../../css/property-descriptors/transform';
import type { IElementEffect } from '../effects';
import { MIX_BLEND_MODE } from '../../css/property-descriptors/mix-blend-mode';
import { ISOLATION } from '../../css/property-descriptors/isolation';
import { hasOutline } from '../../css/property-descriptors/outline';
import { decorationOutset } from './text/text-decoration-renderer';
import { shadowTurn, uprightGlyph } from './text/vertical';
import { hasTextDecoration } from '../../css/layout/text';

export {
    MAX_SURFACE_PIXELS,
    MAX_SURFACE_SIDE,
    releaseImageSample,
    reserveSurface,
    type SurfaceBudget
} from './surface-budget';

const expand = (b: Bounds, margin: number): Bounds => b.add(-margin, -margin, margin * 2, margin * 2);
export const union = (a: Bounds, b: Box): Bounds => {
    if (
        b.left >= a.left &&
        b.top >= a.top &&
        b.left + b.width <= a.left + a.width &&
        b.top + b.height <= a.top + a.height
    ) {
        return a;
    }
    return new Bounds(
        Math.min(a.left, b.left),
        Math.min(a.top, b.top),
        Math.max(a.left + a.width, b.left + b.width) - Math.min(a.left, b.left),
        Math.max(a.top + a.height, b.top + b.height) - Math.min(a.top, b.top)
    );
};

export type SurfaceBoundsCache = WeakMap<ElementContainer, Bounds | null>;

type MarkerBounds = WeakMap<ElementContainer, { ink: Bounds }>;

// Unmeasured markers and unparsed filters need the direct renderer.
// An unsupported sibling must not disqualify a child.
export const canComposite = (container: ElementContainer, markers?: MarkerBounds): boolean =>
    (!hasListMarker(container) || markers?.has(container) === true) &&
    parseFilterChain(container.styles.filter) !== null;

// Cache ink in the element's own coordinate system. Its filter outsets
// transform with the group when the parent incorporates this subtree.
export function surfaceBounds(
    container: ElementContainer,
    cache?: SurfaceBoundsCache,
    markers?: MarkerBounds,
    layerGrid = 0
): Bounds | null {
    const cached = cache?.get(container);
    if (cached !== undefined) return cached;
    const bounds = canComposite(container, markers) ? subtreeBounds(container, cache, markers, layerGrid) : null;
    cache?.set(container, bounds);
    return bounds;
}

function subtreeBounds(
    container: ElementContainer,
    cache: SurfaceBoundsCache | undefined,
    markers: MarkerBounds | undefined,
    layerGrid: number
): Bounds | null {
    let bounds = ownBounds(container, markers, layerGrid);
    // parseTree already pruned display:none and opacity:0. A hidden child
    // can still have descendants that override visibility.
    for (const child of container.elements) {
        const ink = surfaceBounds(child, cache, markers, layerGrid);
        if (!ink) return null;
        const box = transformedBounds(child, ink, layerGrid);
        bounds = bounds ? union(bounds, box) : box;
    }
    if (!bounds) return container.bounds;
    const filter = parseFilterChain(container.styles.filter);
    const margin = filter && filterOutset(filter, container.filterReferences);
    return margin ? expand(bounds, margin) : bounds;
}

function ownBounds(
    container: ElementContainer,
    markers: MarkerBounds | undefined,
    layerGrid: number
): Bounds | undefined {
    const styles = container.styles;
    // A layout-only opacity or isolation group draws just its children.
    // Reserving the full border box here can starve their masks or filters.
    if (
        (styles.opacity < 1 || styles.isolation === ISOLATION.ISOLATE) &&
        container.constructor === ElementContainer &&
        container.elements.length &&
        !container.textNodes.length &&
        !container.controlBounds &&
        !container.controlFrame &&
        styles.isTransparent() &&
        !styles.backgroundImage.length &&
        !hasBorder(styles) &&
        !styles.borderImageSource &&
        !hasOutline(styles) &&
        !styles.boxShadow.length &&
        !styles.filter &&
        !styles.backdropFilter &&
        !styles.webkitBoxReflect &&
        !styles.maskImage.length &&
        !hasListMarker(container) &&
        // Directly rasterised children can depend on the surface edge for
        // interpolation. Restrict the crop to independently composited ink.
        container.elements.every(
            ({ styles: child }) => child.mixBlendMode !== MIX_BLEND_MODE.NORMAL || child.maskImage.length > 0
        )
    )
        return undefined;

    let bounds = container.bounds;
    // A later scale or rotation can magnify even a half-pixel overhang.
    // Include the aligned background before transforming the subtree.
    if (layerGrid) bounds = union(bounds, snapBox(bounds, layerGrid, container.layoutZoom));
    else if (container.paintOffset && isBlink()) bounds = union(bounds, snapBox(bounds, 1, container.paintOffset));
    if (container instanceof SVGElementContainer) {
        const overflow = container.overflowBounds;
        if (overflow) bounds = union(bounds, overflow);
    }
    if (container.controlBounds) {
        // A native control can overhang its CSS box. Include the desktop
        // toggle's two-pixel penumbra before applying group effects.
        const control = container.controlBounds;
        bounds = union(bounds, container.controlFrame?.toggle?.shadow !== undefined ? expand(control, 2) : control);
    }
    if (hasOutline(styles)) {
        // Keep the extra sampling area even for negative offsets. Trimming
        // it changes edge interpolation under filters and rotation.
        bounds = expand(bounds, styles.outlineWidth + Math.max(0, styles.outlineOffset));
    }
    const marker = markers?.get(container);
    if (marker) bounds = union(bounds, marker.ink);
    for (const shadow of styles.boxShadow) {
        if (!shadow.inset) {
            const spread = Math.max(0, shadow.spread.number) + 3 * shadow.blur.number;
            bounds = union(
                bounds,
                expand(container.bounds.add(shadow.offsetX.number, shadow.offsetY.number, 0, 0), spread)
            );
        }
    }
    if (container.textNodes.length) {
        // All runs of an element use the same local ink allowances.
        const margin = 2 * getAbsoluteValue(styles.fontSize, container.bounds.height) + styles.webkitTextStrokeWidth;
        const above = Math.max(margin, decorationOutset(styles, true));
        const below = Math.max(margin, decorationOutset(styles, false));
        const turn = styles.textShadow.length && shadowTurn(styles.writingMode);
        const decorated = turn && hasTextDecoration(styles);
        for (const text of container.textNodes) {
            for (const part of text.textBounds) {
                const box = container.layoutZoom ? layoutBounds(part.bounds, container.layoutZoom) : part.bounds;
                const ink = styles.writingMode
                    ? box.add(-above, -margin, above + below, margin * 2)
                    : box.add(-margin, -above, margin * 2, above + below);
                bounds = union(bounds, ink);
                const upright = turn && uprightGlyph(styles.writingMode, part.text);
                for (const shadow of styles.textShadow) {
                    const dx = shadow.offsetX.number,
                        dy = shadow.offsetY.number,
                        blur = 3 * shadow.blur.number;
                    if (turn && (!upright || decorated))
                        bounds = union(bounds, expand(ink.add(-turn * dy, turn * dx, 0, 0), blur));
                    if (!turn || upright) bounds = union(bounds, expand(ink.add(dx, dy, 0, 0), blur));
                }
            }
        }
    }
    return bounds;
}

function transformedBounds(container: ElementContainer, bounds: Bounds, layerGrid: number): Bounds {
    const styles = container.styles;
    if (
        styles.transform ||
        styles.translate ||
        styles.rotate != null ||
        styles.scale ||
        (styles.zoom && styles.zoom !== 1)
    ) {
        const effects: IElementEffect[] = [];
        appendTransforms(container, effects, layerGrid);
        const matrix = transformMatrix(effects);
        if (!isIdentityMatrix(matrix)) bounds = transformBoundsToAabb(matrix, bounds);
    }
    return bounds;
}

export function cropSurface(bounds: Bounds, viewport: Bounds, margin: number, scale: number): Bounds {
    // Pixels just outside the destination still contribute through blur/shadow.
    const area = expand(viewport, margin);
    const left = Math.floor(Math.max(bounds.left, area.left) * scale) / scale;
    const top = Math.floor(Math.max(bounds.top, area.top) * scale) / scale;
    const right = Math.ceil(Math.min(bounds.left + bounds.width, area.left + area.width) * scale) / scale;
    const bottom = Math.ceil(Math.min(bounds.top + bounds.height, area.top + area.height) * scale) / scale;
    return new Bounds(left, top, Math.max(0, right - left), Math.max(0, bottom - top));
}

interface SurfaceGrid {
    x: number;
    y: number;
    box?: Bounds;
}

// A filter clips its local ink using the original box, then places that
// raster at the rounded CSS origin. Nested groups use the same device
// grid without applying the filter box's displacement a second time.
function cropGroup(ink: Bounds, viewport: Bounds, margin: number, scale: number, grid?: SurfaceGrid): Bounds {
    if (!grid) return cropSurface(ink, viewport, margin, scale);
    const { x, y, box } = grid;
    const local = ink.add(box ? -box.left : x, box ? -box.top : y, 0, 0);
    return cropSurface(local, viewport.add(x, y, 0, 0), margin, scale).add(-x, -y, 0, 0);
}

interface GroupSurface {
    bounds: Bounds;
    scale: number;
    reserved: number;
    raster: Matrix;
    undo?: Matrix;
}

const reserveWindow = (budget: SurfaceBudget, bounds: Bounds, scale: number): number =>
    reserveSurface(budget, Math.round(bounds.width * scale), Math.round(bounds.height * scale));

// A null result has no visible pixels. A zero reservation asks the caller
// to use direct painting. No failed attempt consumes any of the budget.
export function reserveGroupSurface(
    budget: SurfaceBudget,
    ink: Bounds,
    viewport: Bounds,
    matrix: Matrix,
    captureScale: number,
    margin: number,
    localFilter: boolean,
    grid?: SurfaceGrid
): GroupSurface | null {
    const transformed = !isIdentityMatrix(matrix);
    const inverse = transformed ? invertMatrix(matrix) : IDENTITY_MATRIX;
    if (!inverse) return null;

    // Rasterise masks and opacity directly on the output grid to avoid
    // interpolating an already antialiased edge a second time.
    if (transformed && !localFilter) {
        const bounds = cropGroup(transformBoundsToAabb(matrix, ink), viewport, 0, captureScale, grid);
        if (!bounds.width || !bounds.height) return null;
        const reserved = reserveWindow(budget, bounds, captureScale);
        if (reserved) return { bounds, reserved, scale: captureScale, raster: matrix, undo: inverse };
    }

    // Blurs, offsets and SVG regions must be evaluated in element space.
    // Prefer the original capture density to dropping an effect if the
    // magnified bitmap exceeds the shared budget.
    const local = transformed ? transformBoundsToAabb(inverse, viewport) : viewport;
    if (transformed && localFilter) {
        const magnification = maximumScale(matrix[0], matrix[1], matrix[2], matrix[3]);
        if (magnification > 1 && Number.isFinite(magnification)) {
            const scale = captureScale * magnification;
            const bounds = cropSurface(ink, local, margin, scale);
            if (!bounds.width || !bounds.height) return null;
            const reserved = reserveWindow(budget, bounds, scale);
            if (reserved) return { bounds, reserved, scale, raster: IDENTITY_MATRIX };
        }
    }
    const bounds = cropGroup(ink, local, margin, captureScale, transformed ? undefined : grid);
    if (!bounds.width || !bounds.height) return null;
    const reserved = reserveWindow(budget, bounds, captureScale);
    return { bounds, reserved, scale: captureScale, raster: IDENTITY_MATRIX };
}
