import { ElementContainer } from '../dom/element-container';
import { FEATURES } from '../core/features';
import { at } from '../core/util';
import { contains } from '../core/bitwise';
import { BoundCurves, calculateBorderBoxPath, calculatePaddingBoxPath } from './bound-curves';
import {
    BlendEffect,
    ClipEffect,
    ClipPathEffect,
    EffectTarget,
    FilterEffect,
    IElementEffect,
    isBlendEffect,
    isClipEffect,
    isFilterEffect,
    isOpacityEffect,
    OpacityEffect,
    TransformEffect
} from './effects';
import { Matrix } from '../css/property-descriptors/transform';
import { OVERFLOW } from '../css/property-descriptors/overflow';
import { equalPath } from './path';
import { contentBox, paddingBox } from './box-sizing';
import { DISPLAY } from '../css/property-descriptors/display';
import { OLElementContainer } from '../dom/elements/ol-element-container';
import { LIElementContainer } from '../dom/elements/li-element-container';
import { createCounterText } from '../css/types/functions/counter';
import { POSITION } from '../css/property-descriptors/position';
import { getAbsoluteValue } from '../css/types/length-percentage';
import { Bounds } from '../css/layout/bounds';
import { CLIP_PATH_TYPE, ClipPathValue, ShapeRadius } from '../css/property-descriptors/clip-path';
import { MIX_BLEND_MODE } from '../css/property-descriptors/mix-blend-mode';

export class StackingContext {
    element: ElementPaint;
    negativeZIndex: StackingContext[];
    zeroOrAutoZIndexOrTransformedOrOpacity: StackingContext[];
    positiveZIndex: StackingContext[];
    nonPositionedFloats: StackingContext[];
    nonPositionedInlineLevel: StackingContext[];
    inlineLevel: ElementPaint[];
    nonInlineLevel: ElementPaint[];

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

export class ElementPaint {
    readonly effects: IElementEffect[] = [];
    readonly curves: BoundCurves;
    listValue?: string;
    /** Memoised getEffects results for the plain (surfaceRoot-less) render path. */
    private plainEffectsCache: Map<EffectTarget, IElementEffect[]> | null = null;

    constructor(
        readonly container: ElementContainer,
        readonly parent: ElementPaint | null
    ) {
        this.curves = new BoundCurves(this.container);
        if (this.container.styles.opacity < 1) {
            this.effects.push(new OpacityEffect(this.container.styles.opacity));
        }

        // CSS Transforms Level 2 combines the individual transform properties
        // with `transform` as translate → rotate → scale → transform, all
        // around the shared transform-origin. Effects are applied in push
        // order and post-multiply, so pushing in this order yields the spec
        // matrix product T·R·S·X.
        if (this.container.styles.translate !== null) {
            const origin = this.container.styles.transformOrigin;
            const offsetX = this.container.bounds.left + getAbsoluteValue(origin[0], this.container.bounds.width);
            const offsetY = this.container.bounds.top + getAbsoluteValue(origin[1], this.container.bounds.height);
            const [tx, ty] = this.container.styles.translate;
            const dx = getAbsoluteValue(tx, this.container.bounds.width);
            const dy = getAbsoluteValue(ty, this.container.bounds.height);
            this.effects.push(new TransformEffect(offsetX, offsetY, [1, 0, 0, 1, dx, dy]));
        }

        if (this.container.styles.rotate !== null) {
            const origin = this.container.styles.transformOrigin;
            const offsetX = this.container.bounds.left + getAbsoluteValue(origin[0], this.container.bounds.width);
            const offsetY = this.container.bounds.top + getAbsoluteValue(origin[1], this.container.bounds.height);
            // Apply rotate property if present
            const angle = this.container.styles.rotate;
            const rad = (angle * Math.PI) / 180;
            const cos = Math.cos(rad);
            const sin = Math.sin(rad);
            const rotateMatrix: Matrix = [cos, sin, -sin, cos, 0, 0];
            this.effects.push(new TransformEffect(offsetX, offsetY, rotateMatrix));
        }

        if (this.container.styles.scale !== null) {
            const origin = this.container.styles.transformOrigin;
            const offsetX = this.container.bounds.left + getAbsoluteValue(origin[0], this.container.bounds.width);
            const offsetY = this.container.bounds.top + getAbsoluteValue(origin[1], this.container.bounds.height);
            const [sx, sy] = this.container.styles.scale;
            this.effects.push(new TransformEffect(offsetX, offsetY, [sx, 0, 0, sy, 0, 0]));
        }

        if (this.container.styles.transform !== null) {
            const origin = this.container.styles.transformOrigin;
            const offsetX = this.container.bounds.left + getAbsoluteValue(origin[0], this.container.bounds.width);
            const offsetY = this.container.bounds.top + getAbsoluteValue(origin[1], this.container.bounds.height);
            const matrix = this.container.styles.transform;
            this.effects.push(new TransformEffect(offsetX, offsetY, matrix));
        }

        if (hasOverflowClip(this.container.styles)) {
            const borderBox = calculateBorderBoxPath(this.curves);
            const paddingBox = calculatePaddingBoxPath(this.curves);

            if (equalPath(borderBox, paddingBox)) {
                this.effects.push(new ClipEffect(borderBox, EffectTarget.BACKGROUND_BORDERS | EffectTarget.CONTENT));
            } else {
                this.effects.push(new ClipEffect(borderBox, EffectTarget.BACKGROUND_BORDERS));
                this.effects.push(new ClipEffect(paddingBox, EffectTarget.CONTENT));
            }
        }

        if (this.container.styles.clipPath.type !== CLIP_PATH_TYPE.NONE) {
            const clip = this.container.styles.clipPath;
            const bounds =
                clip.box === 'content-box'
                    ? contentBox(container)
                    : clip.box === 'padding-box'
                      ? paddingBox(container)
                      : container.bounds;
            const clipPathEffect = buildClipPathEffect(clip, bounds);
            if (clipPathEffect) {
                this.effects.push(clipPathEffect);
            }
        }

        if (this.container.styles.mixBlendMode !== MIX_BLEND_MODE.NORMAL) {
            this.effects.push(new BlendEffect(this.container.styles.mixBlendMode));
        }

        if (this.container.styles.filter !== null) {
            this.effects.push(new FilterEffect(this.container.styles.filter));
        }

        if (this.container.styles.zoom !== 1) {
            // CSS `zoom` lays the element out in unzoomed coordinates and
            // scales the whole render by the zoom factor from the element's
            // visual top-left corner. parseChildNode has already converted
            // this subtree's bounds/textBounds back to unzoomed layout
            // coordinates relative to that corner, so zooming the entire
            // paint with the corner as the fixed point restores both the
            // visual size and the left alignment.
            const offsetX = this.container.bounds.left;
            const offsetY = this.container.bounds.top;
            const z = this.container.styles.zoom;
            const zoomMatrix: Matrix = [z, 0, 0, z, 0, 0];
            this.effects.push(new TransformEffect(offsetX, offsetY, zoomMatrix));
        }
    }

    getEffects(target: EffectTarget, surfaceRoot?: ElementPaint): IElementEffect[] {
        // The ElementPaint tree is fully built before rendering begins, so the
        // ancestor walk below is deterministic per node. Memoise it for the
        // plain render path (surfaceRoot undefined), which resolves the same
        // two target masks for every element of every render. The composited
        // filter-surface path passes a surfaceRoot whose filtering depends on
        // the caller, so it always recomputes.
        if (!surfaceRoot) {
            let cache = this.plainEffectsCache;
            if (!cache) {
                cache = new Map();
                this.plainEffectsCache = cache;
            }
            let cached = cache.get(target);
            if (!cached) {
                cached = this.computeEffects(target);
                cache.set(target, cached);
            }
            return cached;
        }
        return this.computeEffects(target, surfaceRoot);
    }

    private computeEffects(target: EffectTarget, surfaceRoot?: ElementPaint): IElementEffect[] {
        // The box that looks for its containing block. The ancestors it passes on
        // the way don't clip it.
        let position = this.container.styles.position;
        let parent = this === surfaceRoot ? null : this.parent;
        // The surface root owns its filter/opacity/blend (applied when the
        // surface is composited onto the backdrop). Its overflow clip,
        // however, must stay in the surface: it clips the root's own direct
        // content while the surface is painted, and cannot be reconstructed
        // afterwards without losing the border-radius part of the path.
        const sourceEffects = (paint: ElementPaint) =>
            paint.effects.filter(
                (effect) =>
                    paint !== surfaceRoot ||
                    (!isFilterEffect(effect) && !isOpacityEffect(effect) && !isBlendEffect(effect))
            );
        const effects = sourceEffects(this);
        while (parent) {
            const croplessEffects = sourceEffects(parent).filter((effect) => !isClipEffect(effect));
            if (isContainingBlock(parent.container.styles, position) || !parent.parent) {
                position = parent.container.styles.position;
                if (hasOverflowClip(parent.container.styles)) {
                    const borderBox = calculateBorderBoxPath(parent.curves);
                    const paddingBox = calculatePaddingBoxPath(parent.curves);
                    if (!equalPath(borderBox, paddingBox)) {
                        effects.unshift(
                            new ClipEffect(paddingBox, EffectTarget.BACKGROUND_BORDERS | EffectTarget.CONTENT)
                        );
                    }
                }
                effects.unshift(...croplessEffects);
            } else {
                effects.unshift(...croplessEffects);
            }

            parent = parent === surfaceRoot ? null : parent.parent;
        }

        return effects.filter((effect) => contains(effect.target, target));
    }
}

/** Whether an element holds a descendant with the given position, if nothing in between does. */
const isContainingBlock = (styles: ElementContainer['styles'], position: POSITION): boolean => {
    switch (position) {
        case POSITION.ABSOLUTE:
            return styles.isPositioned() || styles.isFixedContainingBlock();
        case POSITION.FIXED:
            return styles.isFixedContainingBlock();
        default:
            return true;
    }
};

/** @internal – exported for testing only. */
export const hasOverflowClip = (styles: ElementContainer['styles']): boolean =>
    styles.overflowX !== OVERFLOW.VISIBLE || styles.overflowY !== OVERFLOW.VISIBLE;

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
    r: ShapeRadius,
    center: number,
    start: number,
    end: number,
    dimRef: number
): number => {
    if (r === 'closest-side') return Math.min(center - start, end - center);
    if (r === 'farthest-side') return Math.max(center - start, end - center);
    return getAbsoluteValue(r, dimRef);
};

/**
 * Convert a parsed ClipPathValue + element bounds into a ClipPathEffect whose
 * `applyClip` callback draws the clip shape directly onto the canvas context.
 *
 * All coordinates are computed in page-absolute space at construction time so
 * the callback itself is allocation-free and executes synchronously.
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
            return new ClipPathEffect((ctx) => {
                ctx.beginPath();
                ctx.rect(x, y, w, h);
                ctx.clip();
            });
        }

        case CLIP_PATH_TYPE.CIRCLE: {
            const cx = bLeft + getAbsoluteValue(clipPath.cx, bWidth);
            const cy = bTop + getAbsoluteValue(clipPath.cy, bHeight);
            let r: number;
            if (clipPath.radius === 'closest-side') {
                r = Math.min(cx - bLeft, cy - bTop, bLeft + bWidth - cx, bTop + bHeight - cy);
            } else if (clipPath.radius === 'farthest-side') {
                r = Math.max(cx - bLeft, cy - bTop, bLeft + bWidth - cx, bTop + bHeight - cy);
            } else {
                // Per CSS spec, percentage is relative to sqrt(w² + h²) / sqrt(2).
                r = getAbsoluteValue(clipPath.radius, Math.sqrt(bWidth * bWidth + bHeight * bHeight) / Math.SQRT2);
            }
            return new ClipPathEffect((ctx) => {
                ctx.beginPath();
                ctx.arc(cx, cy, Math.max(0, r), 0, Math.PI * 2);
                ctx.clip();
            });
        }

        case CLIP_PATH_TYPE.ELLIPSE: {
            const cx = bLeft + getAbsoluteValue(clipPath.cx, bWidth);
            const cy = bTop + getAbsoluteValue(clipPath.cy, bHeight);
            const rx = resolveAxisRadius(clipPath.rx, cx, bLeft, bLeft + bWidth, bWidth);
            const ry = resolveAxisRadius(clipPath.ry, cy, bTop, bTop + bHeight, bHeight);
            return new ClipPathEffect((ctx) => {
                ctx.beginPath();
                ctx.ellipse(cx, cy, Math.max(0, rx), Math.max(0, ry), 0, 0, Math.PI * 2);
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
                try {
                    if (!cachedPath) {
                        cachedPath = new Path2D(d);
                    }
                    const savedTransform = ctx.getTransform();
                    ctx.translate(bLeft, bTop);
                    ctx.clip(cachedPath, fillRule);
                    ctx.setTransform(savedTransform);
                } catch (_e) {
                    // Path2D or getTransform/setTransform not supported in this environment.
                }
            });
        }

        case CLIP_PATH_TYPE.XYWH: {
            const x = bLeft + getAbsoluteValue(clipPath.x, bWidth);
            const y = bTop + getAbsoluteValue(clipPath.y, bHeight);
            const w = Math.max(0, getAbsoluteValue(clipPath.width, bWidth));
            const h = Math.max(0, getAbsoluteValue(clipPath.height, bHeight));
            return new ClipPathEffect((ctx) => {
                ctx.beginPath();
                ctx.rect(x, y, w, h);
                ctx.clip();
            });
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

const parseStackTree = (
    parent: ElementPaint,
    stackingContext: StackingContext,
    realStackingContext: StackingContext,
    listItems: ElementPaint[]
) => {
    const children = parent.container.elements;
    // Flex and grid items paint in order-modified document order. Leave the
    // parsed tree intact for restoration and preserve DOM order for ties.
    const ordered =
        children.length > 1 && parent.container.styles.isFlexOrGrid() && children.some((child) => child.styles.order)
            ? children.slice().sort((a, b) => paintOrder(a) - paintOrder(b))
            : children;
    ordered.forEach((child) => {
        const treatAsRealStackingContext = child.createsRealStackingContext;
        const createsStackingContext = child.createsStackingContext;
        const paintContainer = new ElementPaint(child, parent);
        if (contains(child.styles.display, DISPLAY.LIST_ITEM)) {
            listItems.push(paintContainer);
        }

        const listOwnerItems = child.isListOwner ? [] : listItems;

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
                const order = child.styles.zIndex.order;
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
                listOwnerItems
            );
        } else {
            if (child.styles.isInlineLevel()) {
                stackingContext.inlineLevel.push(paintContainer);
            } else {
                stackingContext.nonInlineLevel.push(paintContainer);
            }

            parseStackTree(paintContainer, stackingContext, realStackingContext, listOwnerItems);
        }

        if (child.isListOwner) {
            processListItems(child, listOwnerItems);
        }
    });
    // Only sort once all descendants contributing to this context are known.
    if (stackingContext.element === parent) {
        if (stackingContext.negativeZIndex.length > 1) stackingContext.negativeZIndex.sort(byZIndex);
        if (stackingContext.positiveZIndex.length > 1) stackingContext.positiveZIndex.sort(byZIndex);
    }
};

const processListItems = (owner: ElementContainer, elements: ElementPaint[]) => {
    let numbering = 1;
    let reversed = false;
    if (owner instanceof OLElementContainer) {
        reversed = owner.reversed;
        numbering = reversed && !owner.hasStart ? elements.length : owner.start;
    }
    for (let i = 0; i < elements.length; i++) {
        const item = at(elements, i);
        if (
            item.container instanceof LIElementContainer &&
            typeof item.container.value === 'number' &&
            item.container.value !== 0
        ) {
            numbering = item.container.value;
        }

        item.listValue = createCounterText(numbering, item.container.styles.listStyleType, true);

        numbering += reversed ? -1 : 1;
    }
};

export const parseStackingContexts = (container: ElementContainer): StackingContext => {
    const paintContainer = new ElementPaint(container, null);
    const root = new StackingContext(paintContainer);
    const listItems: ElementPaint[] = [];
    parseStackTree(paintContainer, root, root, listItems);
    processListItems(paintContainer.container, listItems);
    return root;
};
