import { ElementContainer, hasListMarker } from '../dom/element-container';
import { InputElementContainer } from '../dom/replaced-elements/input-element-container';
import { FEATURES } from '../core/features';
import { isBlink, isWebKit, isGecko } from '../core/paint-model';
import { at } from '../core/util';
import { contains } from '../core/bitwise';
import { BoundCurves, calculateBorderBoxPath, calculatePaddingBoxPath, fitRadii } from './bound-curves';
import { createCanvasPath, insetRadii } from './canvas/canvas-path';
import {
    BlendEffect,
    ClipEffect,
    ClipPathEffect,
    EffectPath,
    EffectTarget,
    FilterEffect,
    IElementEffect,
    isClipEffect,
    isClipPathEffect,
    isTransformEffect,
    OpacityEffect
} from './effects';
import { isIdentityMatrix } from './matrix';
import { isVector } from './vector';
import { hasTextBackgroundClip } from '../css/property-descriptors/background-clip';
import { appendTransforms, hasTextScale, resolvePaintOffset, transformMatrix } from './element-transform';
import { OVERFLOW } from '../css/property-descriptors/overflow';
import { DIRECTION } from '../css/property-descriptors/direction';
import { hasOutline } from '../css/property-descriptors/outline';
import { contentBox, hasBorder, paddingBox, snapBox } from './box-sizing';
import { DISPLAY } from '../css/property-descriptors/display';
import { createCounterText } from '../css/types/functions/counter';
import { POSITION } from '../css/property-descriptors/position';
import { getAbsoluteValue } from '../css/types/length-percentage';
import { resolveRadius } from '../css/property-descriptors/border-radius';
import { Bounds } from '../css/layout/bounds';
import { CLIP_PATH_TYPE, ClipPathValue, ShapeRadius, type ClipRadii } from '../css/property-descriptors/clip-path';
import { MIX_BLEND_MODE } from '../css/property-descriptors/mix-blend-mode';
import { CONTAIN } from '../css/property-descriptors/contain';
import { WILL_CHANGE } from '../css/property-descriptors/will-change';

export class StackingContext {
    /** A descendant needs this group's own pixels for blending or backdrop filtering. */
    hasBackdropReader = false;
    element: ElementPaint;
    negativeZIndex: StackingContext[];
    zeroOrAutoZIndexOrTransformedOrOpacity: StackingContext[];
    positiveZIndex: StackingContext[];
    nonPositionedFloats: StackingContext[];
    nonPositionedInlineLevel: StackingContext[];
    inlineLevel: ElementPaint[];
    nonInlineLevel: ElementPaint[];
    declare outlines?: ElementPaint[];

    constructor(container: ElementPaint) {
        this.element = container;
        this.inlineLevel = [];
        this.nonInlineLevel = [];
        this.negativeZIndex = [];
        this.zeroOrAutoZIndexOrTransformedOrOpacity = [];
        this.positiveZIndex = [];
        this.nonPositionedFloats = [];
        this.nonPositionedInlineLevel = [];
    }
}

interface ResolvedEffects {
    surfaceRoot?: ElementPaint;
    background?: EffectPath;
    content?: EffectPath;
    descendants?: EffectPath;
}

// WebKit snaps the origin and dimensions of a basic shape separately.
// Backgrounds share edges instead. Reusing their snapped width moves
// the far side of a percentage clip by up to a device pixel.
const shapeBox = (bounds: Bounds, { layoutZoom }: ElementContainer, grid: number): Bounds => {
    const { left, top } = snapBox(bounds, grid, layoutZoom);
    const scale = grid * (layoutZoom?.scale ?? 1);
    return new Bounds(left, top, Math.round(bounds.width * scale) / scale, Math.round(bounds.height * scale) / scale);
};

// Blink clips the native widget to the input's viewport in raster
// pixels. Its CSS bounds can fall between two pixels of the export.
const toggleClip = ({ left, top, width, height }: Bounds): ClipPathEffect =>
    new ClipPathEffect((ctx) => {
        const { a, b, c, d, e, f } = ctx.getTransform();
        if (b || c || a <= 0 || d <= 0) return;
        const x = Math.round(a * left + e);
        const y = Math.round(d * top + f);
        const w = Math.round(a * (left + width) + e) - x;
        const h = Math.round(d * (top + height) + f) - y;
        if (w <= 0 || h <= 0) return;
        ctx.beginPath();
        ctx.rect((x - e) / a, (y - f) / d, w / a, h / d);
        ctx.clip();
    });

const NO_EFFECTS: readonly IElementEffect[] = [];
const BOTH_TARGETS = EffectTarget.BACKGROUND_BORDERS | EffectTarget.CONTENT;

export class ElementPaint {
    readonly effects: IElementEffect[] = [];
    declare readonly scaledLayer?: true;
    declare readonly snapTextBaseline?: boolean;
    declare readonly filterOffset?: ElementContainer['paintOffset'];
    private paths?: BoundCurves;
    get layerGrid(): number {
        return this.grid && isWebKit() ? this.grid : 0;
    }

    get curves(): BoundCurves {
        return (this.paths ??= new BoundCurves(this.container, this.grid));
    }
    listValue?: string;
    // The same stack can be repainted on a different surface after fallback.
    // Keep only its latest boundary, never a path per ancestor.
    private resolved?: ResolvedEffects;

    constructor(
        readonly container: ElementContainer,
        readonly parent: ElementPaint | null,
        private readonly grid: number = parent?.grid ?? 0,
        zoomedFrame = false
    ) {
        if (container.listOrdinal !== undefined) {
            const { listStyleType, direction } = container.styles;
            this.listValue = createCounterText(container.listOrdinal, listStyleType, true, direction === DIRECTION.RTL);
        }
        if (this.container.styles.opacity < 1) {
            this.effects.push(new OpacityEffect(this.container.styles.opacity));
        }

        // A standalone text mask reuses the layer offset from the full tree.
        const transformed = container.styles.isTransformed();
        if (parent?.scaledLayer || (transformed && isBlink() && hasTextScale(container.styles)))
            this.scaledLayer = true;
        // WebKit paints a transformed layer's text in the local device
        // grid. A second transform, layout zoom or a fractional extent
        // can change that grid. Keep false distinct from no layer yet.
        // At fractional or higher densities, hinting can change the
        // ascent independently of the layout metrics (even at 3x/4x).
        if (transformed && (this.grid === 1 || this.grid === 2) && isWebKit()) {
            const { width, height } = container.bounds;
            this.snapTextBaseline =
                parent?.snapTextBaseline === undefined &&
                !container.layoutZoom &&
                Number.isInteger(width * this.grid) &&
                Number.isInteger(height * this.grid);
        } else if (parent?.snapTextBaseline !== undefined) this.snapTextBaseline = parent.snapTextBaseline;
        if ((parent || this.grid) && !container.layoutZoom) {
            if (transformed) resolvePaintOffset(container, parent?.container, this.grid);
            else if (parent?.container.paintOffset) container.paintOffset = parent.container.paintOffset;
        }
        // Gecko places a filter layer on the CSS grid, then snaps its contents
        // relative to that layer. A transform or SVG reference has its own
        // coordinate system. Keep zoom in layout space and combine it only
        // for paint. No extra state is needed for an already aligned origin.
        const inherited = parent?.filterOffset;
        const filter = container.styles.filter;
        if (this.grid && !transformed && (inherited || filter) && isGecko()) {
            const { layoutZoom, bounds } = container;
            let offset = inherited;
            if (!layoutZoom && filter && !filter.includes('url(')) {
                const x = -Math.round(bounds.left);
                const y = -Math.round(bounds.top);
                if (inherited || !Number.isInteger(x * this.grid) || !Number.isInteger(y * this.grid)) {
                    offset = { scale: 1, x, y, dx: 0, dy: 0 };
                }
            }
            if (offset) {
                this.filterOffset = offset;
                if (!layoutZoom) container.paintOffset = offset;
                else if (layoutZoom === parent?.container.layoutZoom)
                    container.paintOffset = parent.container.paintOffset;
                else
                    container.paintOffset = {
                        scale: layoutZoom.scale,
                        x: layoutZoom.x + offset.x,
                        y: layoutZoom.y + offset.y,
                        dx: 0,
                        dy: 0
                    };
            }
        }

        appendTransforms(this.container, this.effects, this.layerGrid);

        // Only a full paint tree has the ancestor transforms. A standalone
        // text mask must leave the previously resolved widget geometry alone.
        if (container.controlBounds && (parent || this.grid) && container instanceof InputElementContainer) {
            if (isGecko()) {
                const transformedControl = !this.grid || container.layoutZoom || transformed;
                container.snapToggle(transformedControl ? transformMatrix(this.getCompositeEffects()) : undefined);
            } else if (isBlink() && !container.styles.boxShadow.length && !hasOutline(container.styles)) {
                const { left, top, width, height } = container.bounds;
                if (left % 1 || top % 1 || width % 1 || height % 1) this.effects.push(toggleClip(container.bounds));
            }
        }

        // Gecko keeps fractional geometry throughout transformed subtrees.
        // Blink and WebKit align layout edges before transforming them.
        if (this.grid && transformed && isGecko()) this.grid = 0;

        // WebKit exposes widths in the unzoomed child viewport. A flat
        // border uses the frame's device grid, shared with overflow clips.
        // Keep independent layer, shadow, texture and outline geometry.
        if (
            zoomedFrame &&
            !transformed &&
            !container.layoutZoom &&
            hasBorder(container.styles) &&
            !hasOutline(container.styles) &&
            !container.styles.boxShadow.length &&
            !container.styles.backgroundImage.length
        ) {
            this.paths = new BoundCurves(container, this.grid, true);
        }

        if (needsOverflowClip(container)) {
            const borderBox = calculateBorderBoxPath(this.curves);
            const { borderTopWidth, borderRightWidth, borderBottomWidth, borderLeftWidth } = container.styles;
            const paddingBox =
                borderTopWidth || borderRightWidth || borderBottomWidth || borderLeftWidth
                    ? calculatePaddingBoxPath(this.curves)
                    : borderBox;
            // A borderless rounded background paints its own coverage.
            // An additional overflow clip would attenuate its edge twice.
            if (!this.curves.rounded) this.effects.push(new ClipEffect(borderBox, EffectTarget.BACKGROUND_BORDERS));
            this.effects.push(new ClipEffect(paddingBox, EffectTarget.CONTENT, overflowStrip(container, this.curves)));
        }

        // clip and clip-path intersect. Only clip-path establishes a
        // stacking context and can choose a different reference box.
        if (container.styles.clip) {
            const effect = buildClipPathEffect(container.styles.clip, container.bounds);
            if (effect) this.effects.push(effect);
        }
        const clip = container.styles.clipPath;
        if (clip.type !== CLIP_PATH_TYPE.NONE) {
            const box = container.clipBoxStyle
                ? {
                      styles: container.clipBoxStyle,
                      bounds: container.bounds,
                      layoutZoom: container.layoutZoom,
                      paintOffset: container.paintOffset
                  }
                : container;
            if (clip.type === CLIP_PATH_TYPE.INSET && clip.boxOnly && !isGecko()) {
                // A standalone geometry box follows its curved edge. Gecko
                // paints a rectangle. An explicit inset(0) always stays square.
                const curves = box === container ? this.curves : new BoundCurves(box, this.grid);
                const path =
                    clip.box === 'content-box'
                        ? curves.contentBox
                        : clip.box === 'padding-box'
                          ? curves.paddingBox
                          : curves.borderBox;
                this.effects.push(
                    new ClipPathEffect((ctx) => {
                        createCanvasPath(ctx, path);
                        ctx.clip();
                    })
                );
            } else {
                const bounds =
                    clip.box === 'content-box'
                        ? contentBox(box)
                        : clip.box === 'padding-box'
                          ? paddingBox(box)
                          : box.bounds;
                const effect = buildClipPathEffect(
                    clip,
                    this.layerGrid ? shapeBox(bounds, container, this.layerGrid) : bounds
                );
                if (effect) this.effects.push(effect);
            }
        }

        if (this.container.styles.mixBlendMode !== MIX_BLEND_MODE.NORMAL) {
            this.effects.push(new BlendEffect(this.container.styles.mixBlendMode));
        }

        if (this.container.styles.filter !== null) {
            this.effects.push(new FilterEffect(this.container.styles.filter));
        }
    }

    getEffects(target: EffectTarget, surfaceRoot?: ElementPaint): readonly IElementEffect[] {
        return this.getEffectPath(target, surfaceRoot)?.toArray() ?? NO_EFFECTS;
    }

    getEffectPath(target: EffectTarget, surfaceRoot?: ElementPaint): EffectPath | undefined {
        const resolved = this.resolveEffects(surfaceRoot);
        return target === EffectTarget.BACKGROUND_BORDERS ? resolved.background : resolved.content;
    }

    // Filter and mask the untransformed group first. Clip-path applies to
    // the finished bitmap, whereas overflow clips its contents before filtering.
    getCompositeEffects(surfaceRoot?: ElementPaint): readonly IElementEffect[] {
        const effects = this.getAncestorEffects(surfaceRoot)?.toArray() ?? [];
        for (const effect of this.effects) {
            if (isTransformEffect(effect) || isClipPathEffect(effect)) effects.push(effect);
        }
        return effects;
    }

    private localEffects(surfaceRoot?: ElementPaint): IElementEffect[] {
        return this === surfaceRoot ? this.effects.filter(isClipEffect) : this.effects;
    }

    private legendEffects(parent: ElementPaint, surfaceRoot?: ElementPaint): EffectPath | undefined {
        // The last descendant effect is the padding clip. The legend sits
        // outside the scrolling content, but still inherits transforms,
        // masks and clips from ancestors.
        const inherited = parent.resolveEffects(surfaceRoot).descendants?.parent;
        const container = parent.container;
        const fieldset = container.fieldset!;
        const { styles, layoutZoom, paintOffset } = container;
        let bounds = fieldset.bounds;
        if (isWebKit() && this.container.styles.isPositioned()) {
            // A positioned WebKit legend clips below the legend row.
            const height = container.legendBounds!.height;
            bounds = bounds.add(0, height, 0, -height);
        } else if (
            !fieldset.paint &&
            !(isGecko() && (styles.overflowX === OVERFLOW.CLIP || styles.overflowY === OVERFLOW.CLIP))
        ) {
            return inherited;
        }
        const curves = new BoundCurves({ styles, bounds, layoutZoom, paintOffset }, parent.grid);
        const path = isWebKit() ? calculateBorderBoxPath(curves) : calculatePaddingBoxPath(curves);
        return new EffectPath(inherited, new ClipEffect(path, BOTH_TARGETS));
    }

    private getAncestorEffects(surfaceRoot?: ElementPaint): EffectPath | undefined {
        if (this === surfaceRoot || !this.parent) return;
        if (this.container.isLegend && this.parent.container.fieldset && needsOverflowClip(this.parent.container))
            return this.legendEffects(this.parent, surfaceRoot);
        const position = this.container.styles.position;
        let parent: ElementPaint | null = this.parent;
        let skipped: IElementEffect[] | undefined;
        // Only out-of-flow elements can bypass a parent's overflow. Preserve
        // the order of all other effects up to their containing block.
        while (parent && !clipsDescendant(parent, position)) {
            const local = parent.localEffects(surfaceRoot);
            for (let i = local.length - 1; i >= 0; i--) {
                const effect = at(local, i);
                if (!isClipEffect(effect)) (skipped ??= []).push(effect);
            }
            parent = parent === surfaceRoot ? null : parent.parent;
        }
        let path = parent?.resolveEffects(surfaceRoot).descendants;
        if (skipped) {
            for (let i = skipped.length - 1; i >= 0; i--) path = new EffectPath(path, at(skipped, i));
        }
        return path;
    }

    private resolveEffects(surfaceRoot?: ElementPaint): ResolvedEffects {
        if (this.resolved && this.resolved.surfaceRoot === surfaceRoot) return this.resolved;
        const inherited = this.getAncestorEffects(surfaceRoot);
        const own = this.localEffects(surfaceRoot);
        if (!own.length || !needsOverflowClip(this.container)) {
            let all = inherited;
            for (const effect of own) all = new EffectPath(all, effect);
            return (this.resolved = { surfaceRoot, background: all, content: all, descendants: all });
        }

        // With no border, a trailing pair of identical clips can share a
        // single path for the background, content and its descendants.
        const last = own[own.length - 1];
        const previous = own[own.length - 2];
        if (
            last &&
            previous &&
            isClipEffect(last) &&
            isClipEffect(previous) &&
            !last.strip &&
            last.path === previous.path
        ) {
            let all = inherited;
            for (let i = 0; i < own.length - 2; i++) all = new EffectPath(all, at(own, i));
            all = new EffectPath(all, new ClipEffect(last.path, BOTH_TARGETS));
            return (this.resolved = { surfaceRoot, background: all, content: all, descendants: all });
        }

        // Reuse the paths built by the constructor. An ancestor clips both
        // targets to its padding box *after* its other effects.
        let background = inherited;
        let content = inherited;
        let descendants = inherited;
        let clip: ClipEffect | undefined;
        for (const effect of own) {
            if (contains(effect.target, EffectTarget.BACKGROUND_BORDERS))
                background = new EffectPath(background, effect);
            if (contains(effect.target, EffectTarget.CONTENT)) content = new EffectPath(content, effect);
            if (!isClipEffect(effect)) descendants = new EffectPath(descendants, effect);
            else if (contains(effect.target, EffectTarget.CONTENT)) clip = effect;
        }
        if (clip) descendants = new EffectPath(descendants, new ClipEffect(clip.path, BOTH_TARGETS, clip.strip));
        return (this.resolved = { surfaceRoot, background, content, descendants });
    }
}

// Out-of-flow boxes escape overflow between themselves and their containing
// block. Transforms and filters establish one even on a static ancestor.
const clipsDescendant = (parent: ElementPaint, position: POSITION): boolean => {
    if (!parent.parent || (position !== POSITION.ABSOLUTE && position !== POSITION.FIXED)) return true;
    const styles = parent.container.styles;
    return (
        (position === POSITION.ABSOLUTE && styles.isPositioned()) ||
        styles.isTransformed() ||
        styles.transformContext ||
        (!!styles.filter && (!isWebKit() || FEATURES.CONTAINING_BLOCKS.filter)) ||
        !!styles.backdropFilter ||
        styles.contain === CONTAIN.PAINT_ISOLATION ||
        styles.willChange === WILL_CHANGE.CONTAINING_BLOCK
    );
};

/** @internal – exported for testing only. */
export const hasOverflowClip = ({ display, overflowX, overflowY }: ElementContainer['styles']): boolean => {
    if (overflowX === OVERFLOW.VISIBLE && overflowY === OVERFLOW.VISIBLE) return false;
    // A plain inline, including a fallback for an object, does not clip
    // its children to its line box. Gecko still honours explicit clip.
    return display !== DISPLAY.INLINE || ((overflowX === OVERFLOW.CLIP || overflowY === OVERFLOW.CLIP) && isGecko());
};

// Images, SVGs and canvases have no separately painted descendants. Their
// content is already clipped at the (snapped) content edge. An extra UA
// overflow clip at the fractional padding edge fades the outermost pixels.
const needsOverflowClip = (container: ElementContainer): boolean =>
    !('intrinsicWidth' in container) && hasOverflowClip(container.styles) && !container.viewportOverflow;

// Only clip/visible can leave one computed axis open. Scroll containers
// use two finite axes. WebKit retains its rounded overflow clip.
const overflowStrip = (container: ElementContainer, curves: BoundCurves): ClipEffect['strip'] => {
    const { overflowX, overflowY, paintOverflow, opacity, filter } = container.styles;
    const x = overflowX === OVERFLOW.CLIP && overflowY === OVERFLOW.VISIBLE;
    if (!x && !(overflowY === OVERFLOW.CLIP && overflowX === OVERFLOW.VISIBLE)) return;
    if (!curves.rectangle && isWebKit()) return;
    const outer = curves.rectangle ?? container.bounds;
    if (paintOverflow && (!outer.width || !outer.height)) return;
    // Reuse the snapped padding edges, including zoomed border widths.
    // Single-axis clips are square even on a rounded Blink or Gecko box.
    const [a, , b] = curves.paddingBox;
    let start: number;
    let size: number;
    if (isVector(a) && isVector(b)) {
        start = x ? a.x : a.y;
        size = (x ? b.x : b.y) - start;
    } else {
        const inner = paddingBox(container);
        start = x ? inner.left : inner.top;
        size = x ? inner.width : inner.height;
    }
    // A WebKit paint container with a separate group intersects the
    // otherwise open axis with its border box.
    const limit = paintOverflow && (opacity < 1 || filter) ? outer : undefined;
    return { axis: x ? 'x' : 'y', start, size: Math.max(0, size), limit };
};

/**
 * Resolve a `closest-side` or `farthest-side` shape-radius keyword to pixels
 * for a single axis. Used by both `circle()` (per-axis) and `ellipse()`.
 *
 * @param r       - The ShapeRadius (keyword or length-percentage).
 * @param center  - Absolute center coordinate on this axis (cx or cy).
 * @param start   - Absolute start of the reference box on this axis.
 * @param end     - Absolute end of the reference box on this axis.
 * @param dimRef  - Reference dimension for resolving a length-percentage value.
 * @internal – exported for testing only.
 */
export const resolveAxisRadius = (
    r: Exclude<ShapeRadius, 'closest-corner' | 'farthest-corner'>,
    center: number,
    start: number,
    end: number,
    dimRef: number
): number => {
    if (typeof r !== 'string') return getAbsoluteValue(r, dimRef);
    // A centre can lie outside the box and still clip overflowing content.
    const choose = r === 'closest-side' ? Math.min : Math.max;
    return choose(Math.abs(center - start), Math.abs(end - center));
};

const shapeRadius = (r: ShapeRadius, cx: number, cy: number, box: Bounds, axis?: 'x' | 'y'): number => {
    const { left, top, width, height } = box;
    const corner = r === 'closest-corner' || r === 'farthest-corner';
    if (!corner) {
        if (axis === 'x') return resolveAxisRadius(r, cx, left, left + width, width);
        if (axis === 'y') return resolveAxisRadius(r, cy, top, top + height, height);
        // A circle's percentage is relative to the normalized diagonal.
        if (typeof r !== 'string') return getAbsoluteValue(r, Math.hypot(width, height) / Math.SQRT2);
    }
    const side = r === 'closest-side' || r === 'closest-corner' ? 'closest-side' : 'farthest-side';
    const x = resolveAxisRadius(side, cx, left, left + width, width);
    const y = resolveAxisRadius(side, cy, top, top + height, height);
    return corner ? Math.hypot(x, y) : side === 'closest-side' ? Math.min(x, y) : Math.max(x, y);
};

const rectangularClip = (
    x: number,
    y: number,
    w: number,
    h: number,
    bounds: Bounds,
    corners?: ClipRadii
): ClipPathEffect => {
    if (!corners || !w || !h) {
        return new ClipPathEffect((ctx) => {
            ctx.beginPath();
            ctx.rect(x, y, w, h);
            ctx.clip();
        });
    }

    const resolve = (pair: ClipRadii[number]) => resolveRadius(pair, bounds.width, bounds.height);
    const radii = [resolve(corners[0]), resolve(corners[1]), resolve(corners[2]), resolve(corners[3])] as const;
    fitRadii(w, h, radii);
    const round = insetRadii(radii, 0);
    return new ClipPathEffect((ctx) => {
        ctx.beginPath();
        ctx.roundRect(x, y, w, h, round);
        ctx.clip();
    });
};

/**
 * Convert a parsed ClipPathValue + element bounds into a ClipPathEffect whose
 * `applyClip` callback draws the clip shape directly onto the canvas context.
 *
 * Resolve page coordinates once. Cache any platform-specific path on first use.
 * @internal – exported for testing only.
 */
export const buildClipPathEffect = (clipPath: ClipPathValue, bounds: Bounds): ClipPathEffect | null => {
    const { left: bLeft, top: bTop, width: bWidth, height: bHeight } = bounds;

    switch (clipPath.type) {
        case CLIP_PATH_TYPE.INSET: {
            const iLeft = getAbsoluteValue(clipPath.left, bWidth);
            const iTop = getAbsoluteValue(clipPath.top, bHeight);
            const x = bLeft + iLeft;
            const y = bTop + iTop;
            // Clamp to zero: per CSS spec, overlapping insets produce an empty shape.
            const right = getAbsoluteValue(clipPath.right, bWidth);
            const bottom = getAbsoluteValue(clipPath.bottom, bHeight);
            const w = Math.max(0, (clipPath.fromOrigin ? right : bWidth - right) - iLeft);
            const h = Math.max(0, (clipPath.fromOrigin ? bottom : bHeight - bottom) - iTop);
            return rectangularClip(x, y, w, h, bounds, clipPath.radii);
        }

        case CLIP_PATH_TYPE.CIRCLE:
        case CLIP_PATH_TYPE.ELLIPSE: {
            const cx = bLeft + getAbsoluteValue(clipPath.cx, bWidth);
            const cy = bTop + getAbsoluteValue(clipPath.cy, bHeight);
            const circle = clipPath.type === CLIP_PATH_TYPE.CIRCLE;
            const rx = Math.max(
                0,
                circle ? shapeRadius(clipPath.radius, cx, cy, bounds) : shapeRadius(clipPath.rx, cx, cy, bounds, 'x')
            );
            const ry = circle ? rx : Math.max(0, shapeRadius(clipPath.ry, cx, cy, bounds, 'y'));
            return new ClipPathEffect((ctx) => {
                ctx.beginPath();
                if (circle) ctx.arc(cx, cy, rx, 0, Math.PI * 2);
                else ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
                ctx.clip();
            });
        }

        case CLIP_PATH_TYPE.POLYGON: {
            // Pre-compute all vertices in page-absolute coordinates.
            const absPoints = clipPath.points.map(
                ([px, py]) =>
                    [bLeft + getAbsoluteValue(px, bWidth), bTop + getAbsoluteValue(py, bHeight)] as [number, number]
            );
            return new ClipPathEffect((ctx) => {
                ctx.beginPath();
                if (absPoints.length > 0) {
                    ctx.moveTo(at(at(absPoints, 0), 0), at(at(absPoints, 0), 1));
                    for (let i = 1; i < absPoints.length; i++) {
                        ctx.lineTo(at(at(absPoints, i), 0), at(at(absPoints, i), 1));
                    }
                    ctx.closePath();
                }
                // Calling clip() with an empty path (zero points) is intentional:
                // it clips the entire region to nothing, which is the correct
                // behaviour for a degenerate polygon() per the CSS spec.
                ctx.clip(clipPath.fillRule);
            });
        }

        case CLIP_PATH_TYPE.PATH: {
            // path() coordinates are in the element's local space (0,0 = element top-left).
            // We temporarily translate the canvas origin to the element's position, clip
            // with the Path2D, then restore only the transform matrix (not the clipping
            // region) via setTransform so the clip persists for the enclosing
            // ctx.save() / ctx.restore() pair managed by EffectsRenderer.
            //
            // When the element also has a CSS transform, that transform was already applied
            // by a preceding TransformEffect, so the path coordinates end up correctly in
            // the element's transformed local space — matching browser behaviour.
            const { d, fillRule } = clipPath;
            let cachedPath: Path2D | null = null;
            return new ClipPathEffect((ctx) => {
                let savedTransform: DOMMatrix | undefined;
                try {
                    cachedPath ??= new Path2D(d);
                    savedTransform = ctx.getTransform();
                    ctx.translate(bLeft, bTop);
                    ctx.clip(cachedPath, fillRule);
                } catch (_e) {
                    // Some contexts cannot clip with a Path2D.
                } finally {
                    if (savedTransform) ctx.setTransform(savedTransform);
                }
            });
        }

        case CLIP_PATH_TYPE.XYWH: {
            const x = bLeft + getAbsoluteValue(clipPath.x, bWidth);
            const y = bTop + getAbsoluteValue(clipPath.y, bHeight);
            const w = Math.max(0, getAbsoluteValue(clipPath.width, bWidth));
            const h = Math.max(0, getAbsoluteValue(clipPath.height, bHeight));
            return rectangularClip(x, y, w, h, bounds, clipPath.radii);
        }

        case CLIP_PATH_TYPE.NONE:
            return null;

        default: {
            // Exhaustiveness guard: if a new CLIP_PATH_TYPE is added in the future
            // without a corresponding case above, TypeScript will raise a compile-time
            // error here rather than silently falling through.
            const _exhaustive: never = clipPath;
            void _exhaustive;
            return null;
        }
    }
};

const paintOrder = (child: ElementContainer): number => {
    if (!child.styles.order) return 0;
    if ((child.createsRealStackingContext || child.styles.isPositioned()) && !FEATURES.SUPPORT_LAYER_ORDER) return 0;
    return child.styles.order;
};

const byZIndex = (a: StackingContext, b: StackingContext): number =>
    a.element.container.styles.zIndex.order - b.element.container.styles.zIndex.order;

// Collect paint requirements while building the stack, without a second
// traversal or synchronous reads of scrollWidth and clientWidth.
export interface PaintResources {
    markers: ElementPaint[];
    grid?: number;
    zoomedFrame?: boolean;
    hasText?: boolean;
    hasScroller?: boolean;
    rasterLayer?: boolean;
}

const scrollable = (overflow: OVERFLOW) => overflow === OVERFLOW.AUTO || overflow === OVERFLOW.SCROLL;

const parseStackTree = (
    parent: ElementPaint,
    stackingContext: StackingContext,
    realStackingContext: StackingContext,
    resources?: PaintResources,
    backdropRoot?: StackingContext,
    sharedLayer = true
) => {
    const children = parent.container.elements;
    if (hasOutline(parent.container.styles) && parent.container.styles.isVisible()) {
        (stackingContext.outlines ??= []).push(parent);
    }
    // A transform or z-index can start a stacking context without cutting
    // off the backdrop. Track a pending boundary through such descendants.
    // Filters, masks, opacity and blends already reserve their own groups.
    if (children.length && parent === stackingContext.element) {
        const { styles } = parent.container;
        if (
            styles.backdropFilter ||
            styles.willChangeBackdrop ||
            (styles.clipPath.type !== CLIP_PATH_TYPE.NONE && isBlink() && FEATURES.BACKDROP_ROOTS.clipPath)
        ) {
            backdropRoot = stackingContext;
        } else if (
            backdropRoot &&
            (styles.opacity < 1 ||
                styles.filter ||
                styles.maskImage.length ||
                styles.mixBlendMode !== MIX_BLEND_MODE.NORMAL)
        ) {
            backdropRoot = undefined;
        }
    }
    if (resources && !resources.hasScroller) {
        const { textNodes, styles, bounds } = parent.container;
        // Blink can disable LCD text for scales when a mask or filter
        // shares their paint batch. Ignore separate layers and empty clips.
        if (sharedLayer && resources.rasterLayer === false) {
            if (
                styles.willChange ||
                styles.position === POSITION.FIXED ||
                (styles.transform && isIdentityMatrix(styles.transform)) ||
                (bounds.width <= 0 && styles.overflowX !== OVERFLOW.VISIBLE) ||
                (bounds.height <= 0 && styles.overflowY !== OVERFLOW.VISIBLE)
            )
                sharedLayer = false;
            else if (
                (styles.filter ||
                    styles.maskImage.length ||
                    (hasTextBackgroundClip(styles.backgroundClip, styles.backgroundImage.length) &&
                        (styles.backgroundImage.length || !styles.isTransparent()))) &&
                styles.opacity === 1 &&
                styles.isVisible() &&
                bounds.width > 0 &&
                bounds.height > 0
            )
                resources.rasterLayer = true;
        }
        if ((children.length || textNodes.length) && (scrollable(styles.overflowX) || scrollable(styles.overflowY))) {
            resources.hasScroller = true;
        } else if (!resources.hasText && parent.container.hasText) {
            resources.hasText = true;
        }
    }
    // Flex and grid items paint in order-modified document order. Leave the
    // parsed tree intact for restoration and preserve DOM order for ties.
    const ordered =
        children.length > 1 && parent.container.styles.isFlexOrGrid() && children.some((child) => child.styles.order)
            ? children.slice().sort((a, b) => paintOrder(a) - paintOrder(b))
            : children;
    ordered.forEach((child) => {
        const treatAsRealStackingContext = child.createsRealStackingContext;
        const createsStackingContext = child.createsStackingContext;
        const paintContainer = new ElementPaint(child, parent, undefined, resources?.zoomedFrame);
        if (child.styles.mixBlendMode !== MIX_BLEND_MODE.NORMAL) realStackingContext.hasBackdropReader = true;
        if (backdropRoot && child.styles.backdropFilter && isBlink()) backdropRoot.hasBackdropReader = true;
        if (resources && hasListMarker(child)) resources.markers.push(paintContainer);

        if (treatAsRealStackingContext || createsStackingContext) {
            const parentStack =
                treatAsRealStackingContext || child.styles.isPositioned() ? realStackingContext : stackingContext;

            const stack = new StackingContext(paintContainer);

            // Stacking contexts formed by non-positioned elements (filter, isolation,
            // mask, ...) paint in the same layer as a positioned z-index: 0 element.
            if (
                treatAsRealStackingContext ||
                child.styles.isPositioned() ||
                child.styles.opacity < 1 ||
                child.styles.isTransformed()
            ) {
                // A static box can establish a stacking context without
                // accepting z-index. Flex and grid items are the exception.
                const order =
                    child.styles.isPositioned() || parent.container.styles.isFlexOrGrid()
                        ? child.styles.zIndex.order
                        : 0;
                if (order < 0) {
                    parentStack.negativeZIndex.push(stack);
                } else if (order > 0) {
                    parentStack.positiveZIndex.push(stack);
                } else {
                    parentStack.zeroOrAutoZIndexOrTransformedOrOpacity.push(stack);
                }
            } else {
                if (child.styles.isFloating()) {
                    parentStack.nonPositionedFloats.push(stack);
                } else {
                    parentStack.nonPositionedInlineLevel.push(stack);
                }
            }

            parseStackTree(
                paintContainer,
                stack,
                treatAsRealStackingContext ? stack : realStackingContext,
                resources,
                backdropRoot,
                sharedLayer
            );
        } else {
            if (child.styles.isInlineLevel()) {
                stackingContext.inlineLevel.push(paintContainer);
            } else {
                stackingContext.nonInlineLevel.push(paintContainer);
            }

            parseStackTree(paintContainer, stackingContext, realStackingContext, resources, backdropRoot, sharedLayer);
        }
    });
    // Only sort once all descendants contributing to this context are known.
    if (stackingContext.element === parent) {
        if (stackingContext.negativeZIndex.length > 1) stackingContext.negativeZIndex.sort(byZIndex);
        if (stackingContext.positiveZIndex.length > 1) stackingContext.positiveZIndex.sort(byZIndex);
    }
};

export const parseStackingContexts = (container: ElementContainer, resources?: PaintResources): StackingContext => {
    const paintContainer = new ElementPaint(container, null, resources?.grid, resources?.zoomedFrame);
    const root = new StackingContext(paintContainer);
    if (resources && hasListMarker(container)) resources.markers.push(paintContainer);
    parseStackTree(paintContainer, root, root, resources);
    return root;
};
