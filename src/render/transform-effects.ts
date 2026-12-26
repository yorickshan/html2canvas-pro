import { ElementContainer } from '../dom/element-container';
import { getAbsoluteValue } from '../css/types/length-percentage';
import { Matrix } from '../css/property-descriptors/transform';
import { TransformEffect } from './effects';
import { IDENTITY_MATRIX, multiplyMatrix } from './matrix';

/**
 * The effects of an element's own `translate`, `rotate`, `scale` and `transform`.
 *
 * CSS Transforms Level 2 combines the individual transform properties with
 * `transform` as translate → rotate → scale → transform, all around the shared
 * transform-origin. Effects are applied in this order and post-multiply, which
 * yields the spec matrix product T·R·S·X.
 */
export const transformEffects = ({ bounds, styles }: ElementContainer): TransformEffect[] => {
    const { translate, rotate, scale, transform } = styles;
    const matrices: Matrix[] = [];
    if (translate !== null) {
        const [x, y] = translate;
        matrices.push([1, 0, 0, 1, getAbsoluteValue(x, bounds.width), getAbsoluteValue(y, bounds.height)]);
    }
    if (rotate !== null) {
        const rad = (rotate * Math.PI) / 180;
        matrices.push([Math.cos(rad), Math.sin(rad), -Math.sin(rad), Math.cos(rad), 0, 0]);
    }
    if (scale !== null) {
        matrices.push([scale[0], 0, 0, scale[1], 0, 0]);
    }
    if (transform !== null) {
        matrices.push(transform);
    }
    if (matrices.length === 0) return [];
    const offsetX = bounds.left + getAbsoluteValue(styles.transformOrigin[0], bounds.width);
    const offsetY = bounds.top + getAbsoluteValue(styles.transformOrigin[1], bounds.height);
    return matrices.map((matrix) => new TransformEffect(offsetX, offsetY, matrix));
};

/**
 * CSS `zoom` lays the element out in unzoomed coordinates and scales the whole
 * render by the zoom factor from the element's visual top-left corner.
 * parseChildNode has already converted this subtree's bounds/textBounds back to
 * unzoomed layout coordinates relative to that corner, so zooming the entire
 * paint with the corner as the fixed point restores both the visual size and
 * the left alignment.
 */
export const zoomEffect = ({ bounds, styles: { zoom } }: ElementContainer): TransformEffect | null =>
    zoom === 1 ? null : new TransformEffect(bounds.left, bounds.top, [zoom, 0, 0, zoom, 0, 0]);

/**
 * The matrix of effects that are applied one after another. Each one composes as
 * translate(origin) · matrix · translate(-origin), the same sequence
 * EffectsRenderer.applyEffects performs on the canvas context.
 */
export const effectsMatrix = (effects: readonly TransformEffect[]): Matrix =>
    effects.reduce<Matrix>(
        (matrix, { offsetX, offsetY, matrix: own }) =>
            multiplyMatrix(multiplyMatrix(multiplyMatrix(matrix, [1, 0, 0, 1, offsetX, offsetY]), own), [
                1,
                0,
                0,
                1,
                -offsetX,
                -offsetY
            ]),
        IDENTITY_MATRIX
    );
