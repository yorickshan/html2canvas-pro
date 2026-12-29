import type { ElementContainer } from '../dom/element-container';
import { paintModel } from '../core/paint-model';
import type { Matrix } from '../css/property-descriptors/transform';
import { getAbsoluteValue } from '../css/types/length-percentage';
import { type IElementEffect, isTransformEffect, TransformEffect } from './effects';
import { snapBox } from './box-sizing';
import { IDENTITY_MATRIX, multiplyMatrix } from './matrix';

// Whole half-turns preserve the axes. Both layer placement and text
// rasterization need the same sign. Avoid floating-point remainder on
// the hot path for ordinary rotations, including fractional degrees.
const axisSign = (degrees: number | null): -1 | 0 | 1 => {
    if (!degrees) return 1;
    if (!Number.isInteger(degrees)) return 0;
    // Beyond the safe integer range division can lose the low bits.
    if (!Number.isSafeInteger(degrees)) degrees %= 360;
    const turns = degrees / 180;
    if (!Number.isInteger(turns)) return 0;
    return turns & 1 ? -1 : 1;
};

// Keep layout coordinates intact. Snapping a layer's placement does not
// change its local transform origin, text runs or percentage reference box.
export const resolvePaintOffset = (
    container: ElementContainer,
    parent: ElementContainer | undefined,
    grid: number
): void => {
    const { bounds, styles } = container;
    const inherited = parent?.paintOffset;
    const model = paintModel();
    if (model === 'webkit') return;
    const x = inherited?.x ?? 0;
    const y = inherited?.y ?? 0;
    const left = bounds.left + x;
    const top = bounds.top + y;
    const density = model === 'blink' && grid ? grid : 1;
    let dx = Math.round(left * density) / density - left;
    let dy = Math.round(top * density) / density - top;
    if (!inherited && !dx && !dy) return;

    // Blink propagates the fractional position along unchanged axes of
    // a translation or scale. A turn or skew couples both coordinates.
    const { rotate, scale, transform } = styles;
    const sign = model === 'blink' && axisSign(rotate);
    if (sign && !transform?.[1] && !transform?.[2]) {
        if (sign * (scale?.[0] ?? 1) * (transform?.[0] ?? 1) === 1) dx = 0;
        if (sign * (scale?.[1] ?? 1) * (transform?.[3] ?? 1) === 1) dy = 0;
        if (!inherited && !dx && !dy) return;
    }
    container.paintOffset = { scale: 1, x: x + dx, y: y + dy, dx, dy };
};

// Blink can rasterize a scale-only transform as a separate text layer.
// Translation components of transform() disqualify that matrix.
export const hasTextScale = ({
    scale,
    transform: m,
    rotate,
    translate,
    willChange,
    backdropFilter
}: ElementContainer['styles']): boolean => {
    if (willChange || backdropFilter || (translate && (translate[0].number || translate[1].number))) return false;
    const sign = axisSign(rotate);
    if (!sign) return false;
    if (m && (m[1] || m[2] || m[4] || m[5])) return false;
    return !!((scale && (scale[0] !== 1 || scale[1] !== 1)) || (m && (m[0] !== 1 || m[3] !== 1)) || sign === -1);
};

// CSS individual transforms post-multiply in translate → rotate → scale →
// transform order. Keep the same origin and ordering for bounds and pixels.
export const appendTransforms = (
    { styles, bounds, layoutZoom, paintOffset }: ElementContainer,
    effects: IElementEffect[],
    layerGrid = 0
): void => {
    const { translate, rotate, scale, transform, zoom } = styles;
    // Translation lengths and transform-origin are in local CSS units.
    // Restore the layout zoom around the border corner outside that matrix.
    if (zoom && zoom !== 1) effects.push(new TransformEffect(bounds.left, bounds.top, [zoom, 0, 0, zoom, 0, 0]));
    if (translate || rotate != null || scale || transform) {
        // WebKit aligns the layer translation, then applies the original
        // transform-origin within it. Rounding the pivot itself would also
        // move integer-aligned layers with a fractional origin.
        const layer = layerGrid ? snapBox(bounds, layerGrid, layoutZoom) : bounds;
        const x = layer.left + getAbsoluteValue(styles.transformOrigin[0], bounds.width);
        const y = layer.top + getAbsoluteValue(styles.transformOrigin[1], bounds.height);
        if (translate || paintOffset?.dx || paintOffset?.dy) {
            const dx = (translate ? getAbsoluteValue(translate[0], bounds.width) : 0) + (paintOffset?.dx ?? 0);
            const dy = (translate ? getAbsoluteValue(translate[1], bounds.height) : 0) + (paintOffset?.dy ?? 0);
            effects.push(new TransformEffect(x, y, [1, 0, 0, 1, dx, dy]));
        }
        if (rotate != null) {
            const angle = (rotate * Math.PI) / 180;
            const cos = Math.cos(angle);
            const sin = Math.sin(angle);
            effects.push(new TransformEffect(x, y, [cos, sin, -sin, cos, 0, 0]));
        }
        if (scale) effects.push(new TransformEffect(x, y, [scale[0], 0, 0, scale[1], 0, 0]));
        if (transform) effects.push(new TransformEffect(x, y, transform));
    }
};

export const transformMatrix = (effects: readonly IElementEffect[], initial: Matrix = IDENTITY_MATRIX): Matrix => {
    let result = initial;
    for (const effect of effects) {
        if (!isTransformEffect(effect)) continue;
        const {
            offsetX: x,
            offsetY: y,
            matrix: [a, b, c, d, e, f]
        } = effect;
        // translate(origin) · matrix · translate(-origin)
        result = multiplyMatrix(result, [a, b, c, d, e + x - a * x - c * y, f + y - b * x - d * y]);
    }
    return result;
};

export const applyTransform = (ctx: CanvasRenderingContext2D, effect: TransformEffect): void => {
    ctx.translate(effect.offsetX, effect.offsetY);
    ctx.transform(...effect.matrix);
    ctx.translate(-effect.offsetX, -effect.offsetY);
};
