import { Bounds } from '../css/layout/bounds';
import { at } from '../core/util';
import { BACKGROUND_ORIGIN } from '../css/property-descriptors/background-origin';
import { ElementContainer } from '../dom/element-container';
import { BACKGROUND_SIZE, BackgroundSizeInfo } from '../css/property-descriptors/background-size';
import { Vector } from './vector';
import {
    BACKGROUND_REPEAT,
    combineRepeat,
    REPEAT_STYLE,
    splitRepeat
} from '../css/property-descriptors/background-repeat';
import {
    getAbsoluteValue,
    getAbsoluteValueForTuple,
    isLengthPercentage,
    LengthPercentageTuple
} from '../css/types/length-percentage';
import { CSSValue, isIdentToken } from '../css/syntax/parser';
import { contentBox, paddingBox } from './box-sizing';
import { Path } from './path';
import { BACKGROUND_CLIP } from '../css/property-descriptors/background-clip';

export const calculateBackgroundPositioningArea = (
    backgroundOrigin: BACKGROUND_ORIGIN,
    element: ElementContainer
): Bounds => {
    if (backgroundOrigin === BACKGROUND_ORIGIN.BORDER_BOX) {
        return element.bounds;
    }

    if (backgroundOrigin === BACKGROUND_ORIGIN.CONTENT_BOX) {
        return contentBox(element);
    }

    return paddingBox(element);
};

export const calculateBackgroundPaintingArea = (backgroundClip: BACKGROUND_CLIP, element: ElementContainer): Bounds => {
    if (backgroundClip === BACKGROUND_CLIP.BORDER_BOX) {
        return element.bounds;
    }

    if (backgroundClip === BACKGROUND_CLIP.CONTENT_BOX) {
        return contentBox(element);
    }

    return paddingBox(element);
};

export const calculateBackgroundRendering = (
    container: ElementContainer,
    index: number,
    intrinsicSize: [number | null, number | null, number | null]
): [Path[], number, number, number, number, BackgroundTiling] => {
    const backgroundPositioningArea = calculateBackgroundPositioningArea(
        getBackgroundValueForIndex(container.styles.backgroundOrigin, index),
        container
    );

    const backgroundPaintingArea = calculateBackgroundPaintingArea(
        getBackgroundValueForIndex(container.styles.backgroundClip, index),
        container
    );

    const backgroundSize = getBackgroundValueForIndex(container.styles.backgroundSize, index);
    const tiling = calculateBackgroundTiling(
        getBackgroundValueForIndex(container.styles.backgroundRepeat, index),
        calculateBackgroundSize(backgroundSize, intrinsicSize, backgroundPositioningArea),
        backgroundSize,
        intrinsicSize[2],
        getBackgroundValueForIndex(container.styles.backgroundPosition, index),
        backgroundPositioningArea
    );

    const {
        size: [sizeWidth, sizeHeight],
        position
    } = tiling;

    const path = calculateBackgroundRepeatPath(
        tiling.repeat,
        position,
        tiling.size,
        backgroundPositioningArea,
        backgroundPaintingArea
    );

    const offsetX = Math.round(backgroundPositioningArea.left + position[0]);
    const offsetY = Math.round(backgroundPositioningArea.top + position[1]);

    return [path, offsetX, offsetY, sizeWidth, sizeHeight, tiling];
};

/** The second value can be left out, as in `50px` or `cover` */
const isAutoAxis = (size: BackgroundSizeInfo[], axis: 0 | 1): boolean => {
    const value = size[axis];
    if (value) return isAuto(value);
    const first = size[0];
    return (
        !first ||
        !isIdentToken(first) ||
        (first.value !== BACKGROUND_SIZE.COVER && first.value !== BACKGROUND_SIZE.CONTAIN)
    );
};

export interface BackgroundTiling {
    /** Without `space` and `round`, which are in the size and the gap */
    repeat: BACKGROUND_REPEAT;
    size: [number, number];
    /** Where the first tile starts in the positioning area */
    position: [number, number];
    /** Transparent space between two tiles */
    gap: [number, number];
}

/** https://www.w3.org/TR/css-backgrounds-3/#the-background-repeat */
export const calculateBackgroundTiling = (
    repeat: BACKGROUND_REPEAT,
    size: [number, number],
    backgroundSize: BackgroundSizeInfo[],
    intrinsicProportion: number | null,
    backgroundPosition: LengthPercentageTuple,
    { width, height }: Pick<Bounds, 'width' | 'height'>
): BackgroundTiling => {
    const area = [width, height] as const;
    const original = splitRepeat(repeat);
    const styles = splitRepeat(repeat);
    const tile: [number, number] = [...size];
    const gap: [number, number] = [0, 0];
    if (!(size[0] > 0 && size[1] > 0)) return { repeat, size: tile, position: [0, 0], gap };

    for (const axis of [0, 1] as const) {
        if (styles[axis] !== REPEAT_STYLE.ROUND) continue;
        // Resize the image, so that a whole number of tiles fits
        tile[axis] = area[axis] / Math.max(1, Math.round(area[axis] / size[axis]));
        styles[axis] = REPEAT_STYLE.REPEAT;
        const other = axis === 0 ? 1 : 0;
        // Keep the proportions if the other dimension is `auto`
        if (intrinsicProportion && original[other] !== REPEAT_STYLE.ROUND && isAutoAxis(backgroundSize, other)) {
            tile[other] = axis === 0 ? tile[0] / intrinsicProportion : tile[1] * intrinsicProportion;
        }
    }

    const position = getAbsoluteValueForTuple(backgroundPosition, width - tile[0], height - tile[1]);

    for (const axis of [0, 1] as const) {
        if (styles[axis] !== REPEAT_STYLE.SPACE) continue;
        // Allow for rounding errors in sizes such as calc(100% / 3)
        const count = Math.floor(area[axis] / tile[axis] + 1e-4);
        if (count > 1) {
            gap[axis] = Math.max(0, (area[axis] - count * tile[axis]) / (count - 1));
            position[axis] = 0;
            styles[axis] = REPEAT_STYLE.REPEAT;
        } else {
            styles[axis] = REPEAT_STYLE.NO_REPEAT;
        }
    }

    return { repeat: combineRepeat(...styles), size: tile, position, gap };
};

export const isAuto = (token: CSSValue): boolean => isIdentToken(token) && token.value === BACKGROUND_SIZE.AUTO;

const hasIntrinsicValue = (value: number | null): value is number => typeof value === 'number';

export const calculateBackgroundSize = (
    size: BackgroundSizeInfo[],
    [intrinsicWidth, intrinsicHeight, intrinsicProportion]: [number | null, number | null, number | null],
    bounds: Pick<Bounds, 'width' | 'height'>
): [number, number] => {
    const [first, second] = size;

    if (!first) {
        return [0, 0];
    }

    if (isLengthPercentage(first) && second && isLengthPercentage(second)) {
        return [getAbsoluteValue(first, bounds.width), getAbsoluteValue(second, bounds.height)];
    }

    const hasIntrinsicProportion = hasIntrinsicValue(intrinsicProportion);

    if (isIdentToken(first) && (first.value === BACKGROUND_SIZE.CONTAIN || first.value === BACKGROUND_SIZE.COVER)) {
        if (hasIntrinsicValue(intrinsicProportion)) {
            const targetRatio = bounds.width / bounds.height;

            return targetRatio < intrinsicProportion !== (first.value === BACKGROUND_SIZE.COVER)
                ? [bounds.width, bounds.width / intrinsicProportion]
                : [bounds.height * intrinsicProportion, bounds.height];
        }

        return [bounds.width, bounds.height];
    }

    const hasIntrinsicWidth = hasIntrinsicValue(intrinsicWidth);
    const hasIntrinsicHeight = hasIntrinsicValue(intrinsicHeight);
    const hasIntrinsicDimensions = hasIntrinsicWidth || hasIntrinsicHeight;

    // If the background-size is auto or auto auto:
    if (isAuto(first) && (!second || isAuto(second))) {
        // If the image has both horizontal and vertical intrinsic dimensions, it's rendered at that size.
        if (hasIntrinsicWidth && hasIntrinsicHeight) {
            return [intrinsicWidth as number, intrinsicHeight as number];
        }

        // If the image has no intrinsic dimensions and has no intrinsic proportions,
        // it's rendered at the size of the background positioning area.

        if (!hasIntrinsicProportion && !hasIntrinsicDimensions) {
            return [bounds.width, bounds.height];
        }

        // NOTE (known gap): Per the CSS spec, images with intrinsic proportions
        // but no intrinsic dimensions should be rendered as if 'contain' had been
        // specified. This branch is not yet implemented — the image will render
        // at the size of the background positioning area instead.

        // If the image has only one intrinsic dimension and has intrinsic proportions, it's rendered at the size corresponding to that one dimension.
        // The other dimension is computed using the specified dimension and the intrinsic proportions.
        if (hasIntrinsicDimensions && hasIntrinsicProportion) {
            const width = hasIntrinsicWidth
                ? (intrinsicWidth as number)
                : (intrinsicHeight as number) * (intrinsicProportion as number);
            const height = hasIntrinsicHeight
                ? (intrinsicHeight as number)
                : (intrinsicWidth as number) / (intrinsicProportion as number);
            return [width, height];
        }

        // If the image has only one intrinsic dimension but has no intrinsic proportions,
        // it's rendered using the specified dimension and the other dimension of the background positioning area.
        const width = hasIntrinsicWidth ? (intrinsicWidth as number) : bounds.width;
        const height = hasIntrinsicHeight ? (intrinsicHeight as number) : bounds.height;
        return [width, height];
    }

    // If the image has intrinsic proportions, it's stretched to the specified dimension.
    // The unspecified dimension is computed using the specified dimension and the intrinsic proportions.
    if (hasIntrinsicProportion) {
        let width = 0;
        let height = 0;
        if (isLengthPercentage(first)) {
            width = getAbsoluteValue(first, bounds.width);
        } else if (second && isLengthPercentage(second)) {
            height = getAbsoluteValue(second, bounds.height);
        }

        if (isAuto(first)) {
            width = height * (intrinsicProportion as number);
        } else if (!second || isAuto(second)) {
            height = width / (intrinsicProportion as number);
        }

        return [width, height];
    }

    // If the image has no intrinsic proportions, it's stretched to the specified dimension.
    // The unspecified dimension is computed using the image's corresponding intrinsic dimension,
    // if there is one. If there is no such intrinsic dimension,
    // it becomes the corresponding dimension of the background positioning area.

    let width = null;
    let height = null;

    if (isLengthPercentage(first)) {
        width = getAbsoluteValue(first, bounds.width);
    } else if (second && isLengthPercentage(second)) {
        height = getAbsoluteValue(second, bounds.height);
    }

    if (width !== null && (!second || isAuto(second))) {
        height =
            hasIntrinsicWidth && hasIntrinsicHeight
                ? (width / (intrinsicWidth as number)) * (intrinsicHeight as number)
                : bounds.height;
    }

    if (height !== null && isAuto(first)) {
        width =
            hasIntrinsicWidth && hasIntrinsicHeight
                ? (height / (intrinsicHeight as number)) * (intrinsicWidth as number)
                : bounds.width;
    }

    if (width !== null && height !== null) {
        return [width, height];
    }

    throw new Error(`Unable to calculate background-size for element`);
};

export const getBackgroundValueForIndex = <T>(values: T[], index: number): T => {
    return at(values, index % values.length);
};

export const calculateBackgroundRepeatPath = (
    repeat: BACKGROUND_REPEAT,
    [x, y]: [number, number],
    [width, height]: [number, number],
    backgroundPositioningArea: Bounds,
    backgroundPaintingArea: Bounds
): [Vector, Vector, Vector, Vector] => {
    // Only the non-repeating axes are bounded by the positioned tile.
    // Repeated pixels can extend from the origin into the entire clip box.
    const repeatX = repeat === BACKGROUND_REPEAT.REPEAT || repeat === BACKGROUND_REPEAT.REPEAT_X;
    const repeatY = repeat === BACKGROUND_REPEAT.REPEAT || repeat === BACKGROUND_REPEAT.REPEAT_Y;
    const left = repeatX ? backgroundPaintingArea.left : backgroundPositioningArea.left + x;
    const top = repeatY ? backgroundPaintingArea.top : backgroundPositioningArea.top + y;
    const right = left + (repeatX ? backgroundPaintingArea.width : width);
    const bottom = top + (repeatY ? backgroundPaintingArea.height : height);
    return [
        new Vector(Math.round(left), Math.round(top)),
        new Vector(Math.round(right), Math.round(top)),
        new Vector(Math.round(right), Math.round(bottom)),
        new Vector(Math.round(left), Math.round(bottom))
    ];
};
