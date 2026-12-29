import { OBJECT_FIT, ObjectFit } from '../css/property-descriptors/object-fit';
import { LengthPercentage, getAbsoluteValue } from '../css/types/length-percentage';
import { TokenType } from '../css/syntax/token-types';

export interface ObjectFitBox {
    left: number;
    top: number;
    width: number;
    height: number;
}

export interface AnchoredImage extends ObjectFitBox {
    sampleLeft: number;
    sampleTop: number;
}

interface FittedObject extends ObjectFitBox {
    fit: ObjectFit;
}

// Gecko rounds positions in layout units before snapping the sampling
// anchor to a source pixel and a device pixel (nsLayoutUtils). In particular
// a centred odd-sized bitmap can move inside an unchanged destination.
const APP_UNITS = 60;
const units = (css: number) => Math.round(css * APP_UNITS);
const centered = (v: LengthPercentage) => v.type === TokenType.PERCENTAGE_TOKEN && v.number === 50;
// A round trip through CSS pixels would turn -241.5 into -241.50000000000003.
const positionUnits = (pos: LengthPercentage, size: number) =>
    pos.type === TokenType.PERCENTAGE_TOKEN
        ? Math.round((size * pos.number) / 100)
        : units(getAbsoluteValue(pos, size / APP_UNITS));

// Allow for a float landing just below a half-pixel tie.
const stableRound = (value: number) => Math.round(value + 0.0001);
const sampleFraction = (anchor: number, pixels: number, size: number) => stableRound((anchor * pixels) / size) / pixels;

// A clipped background can have separate lengths for decoding and
// painting. The sample anchor lands on a whole source pixel, then a
// whole device pixel. Resolve it only when the decoded size is known.
export const geckoBackgroundAxis = (
    origin: number,
    available: number,
    length: number,
    position: LengthPercentage,
    percentageSize: boolean,
    scale: number,
    translation: number,
    repeat = false
) => {
    const box = units(available);
    const size = percentageSize ? Math.trunc(Math.fround(length * APP_UNITS)) : units(length);
    if (size <= 0) return;
    const shift = positionUnits(position, box - size);
    const anchor = positionUnits(position, box) - shift;
    const start = (units(origin) + shift) / APP_UNITS;
    const width = size / APP_UNITS;
    const edge = (x: number) => Math.round(Math.fround(x * scale + translation));
    const low = edge(start);
    const pixels = edge(start + width) - low;
    if (!(pixels > 0)) return;
    // A clipped axis keeps its extent. A leading-edge offset needs
    // no sampling shift, so use the original length in that case.
    const inside = shift >= 0 && shift + size <= box;
    // An adjacent tile shares the edge samples. Its period stays
    // fractional unless the entire axis corresponds to one copy.
    const span = repeat && size !== box ? width : inside ? pixels / scale : anchor ? width : length;
    return {
        inside,
        start,
        edge: (low - translation) / scale,
        length: pixels / scale,
        span,
        sample: (source: number) => {
            if (!anchor) return (low - translation) / scale;
            const portion = sampleFraction(anchor, source, size);
            const point = stableRound((start + width * portion) * scale + translation);
            return (point - translation) / scale - portion * span;
        }
    };
};

// Gecko fits both object-fit and background-size with a float aspect
// ratio. In contain mode it absorbs a gap below one CSS pixel, tested
// in layout units so a gap of exactly one pixel remains visible.
const fittedLength = (box: number, cross: number, ratio: number, contain: boolean) => {
    const length = Math.round(Math.fround(cross * ratio));
    return contain && box - length < APP_UNITS ? box : length;
};

export const geckoContainFills = (area: Pick<ObjectFitBox, 'width' | 'height'>, proportion: number): boolean => {
    const w = units(area.width);
    const h = units(area.height);
    const ratio = Math.fround(proportion);
    if (!(w > 0 && h > 0 && ratio > 0)) return false;
    return Math.fround(w) < Math.fround(h * ratio)
        ? fittedLength(h, w, Math.fround(1 / ratio), true) === h
        : fittedLength(w, h, ratio, true) === w;
};

export const geckoImageBox = (
    content: ObjectFitBox,
    object: FittedObject,
    position: [LengthPercentage, LengthPercentage],
    sw: number,
    sh: number,
    // Retain layout precision until the final projection if no grid was supplied.
    scale = APP_UNITS,
    translation?: DOMMatrixReadOnly
): AnchoredImage | undefined => {
    const { fit } = object;
    if (!sw || !sh || !position || (fit === OBJECT_FIT.FILL && centered(position[0]) && centered(position[1]))) return;
    const bw = units(content.width);
    const bh = units(content.height);
    let w = units(object.width);
    let h = units(object.height);
    const contain = fit === OBJECT_FIT.CONTAIN;
    if (contain || fit === OBJECT_FIT.COVER) {
        const ratio = Math.fround(sw / sh);
        if (w !== bw) w = fittedLength(bw, bh, ratio, contain);
        if (h !== bh) h = fittedLength(bh, bw, Math.fround(1 / ratio), contain);
    }
    if (w <= 0 || h <= 0) return;

    // A translated layer can put the edge and its sample on different
    // device pixels. Round both after translation, then undo it for Canvas.
    const round = translation ? stableRound : Math.round;
    const axis = (origin: number, box: number, size: number, pixels: number, pos: LengthPercentage, delta = 0) => {
        const offset = positionUnits(pos, box - size);
        const anchor = positionUnits(pos, box) - offset;
        const start = units(origin) + offset;
        const low = round((start * scale) / APP_UNITS + delta);
        const high = round(((start + size) * scale) / APP_UNITS + delta);
        const length = (high - low) / scale;
        const fraction = sampleFraction(anchor, pixels, size);
        const device = stableRound(((start + size * fraction) * scale) / APP_UNITS + delta);
        return { edge: (low - delta) / scale, length, sample: (device - delta) / scale - fraction * length };
    };
    const x = axis(content.left, bw, w, sw, position[0], translation?.e);
    const y = axis(content.top, bh, h, sh, position[1], translation?.f);
    if (!x.length || !y.length) return;
    return { left: x.edge, top: y.edge, width: x.length, height: y.length, sampleLeft: x.sample, sampleTop: y.sample };
};

export interface ObjectFitRendering {
    sx: number;
    sy: number;
    sw: number;
    sh: number;
    dx: number;
    dy: number;
    dw: number;
    dh: number;
}

/** The full object relative to the content box, before clipping. */
export const objectFitBounds = (
    intrinsicWidth: number,
    intrinsicHeight: number,
    box: ObjectFitBox,
    objectFit: ObjectFit,
    objectPosition?: [LengthPercentage, LengthPercentage]
): FittedObject => {
    if (!(intrinsicWidth > 0 && intrinsicHeight > 0 && box.width > 0 && box.height > 0)) {
        return { left: 0, top: 0, width: 0, height: 0, fit: OBJECT_FIT.NONE };
    }

    // Select the fit once using the density-corrected intrinsic CSS size.
    // The cached bitmap may be a higher-resolution srcset candidate.
    let fit = objectFit;
    if (fit === OBJECT_FIT.SCALE_DOWN) {
        fit = intrinsicWidth > box.width || intrinsicHeight > box.height ? OBJECT_FIT.CONTAIN : OBJECT_FIT.NONE;
    }
    let width = box.width;
    let height = box.height;
    if (fit === OBJECT_FIT.NONE) {
        width = intrinsicWidth;
        height = intrinsicHeight;
    } else if (fit === OBJECT_FIT.CONTAIN || fit === OBJECT_FIT.COVER) {
        const x = box.width / intrinsicWidth;
        const y = box.height / intrinsicHeight;
        const scale = fit === OBJECT_FIT.COVER ? Math.max(x, y) : Math.min(x, y);
        width = intrinsicWidth * scale;
        height = intrinsicHeight * scale;
    }

    // Percentages resolve against the remaining space, which may be
    // negative. Pixel lengths are offsets in CSS coordinates in all modes.
    const freeX = box.width - width;
    const freeY = box.height - height;
    const x = objectPosition ? getAbsoluteValue(objectPosition[0], freeX) : freeX / 2;
    const y = objectPosition ? getAbsoluteValue(objectPosition[1], freeY) : freeY / 2;
    return { left: x, top: y, width, height, fit };
};

/** Source and destination rectangles for callers that need a cropped bitmap. */
export const calculateObjectFitRendering = (
    intrinsicWidth: number,
    intrinsicHeight: number,
    box: ObjectFitBox,
    objectFit: ObjectFit,
    objectPosition?: [LengthPercentage, LengthPercentage]
): ObjectFitRendering => {
    const {
        left: x,
        top: y,
        width,
        height
    } = objectFitBounds(intrinsicWidth, intrinsicHeight, box, objectFit, objectPosition);
    if (!width || !height) return { sx: 0, sy: 0, sw: 0, sh: 0, dx: box.left, dy: box.top, dw: 0, dh: 0 };
    const left = Math.max(0, x);
    const top = Math.max(0, y);
    const dw = Math.max(0, Math.min(box.width, x + width) - left);
    const dh = Math.max(0, Math.min(box.height, y + height) - top);
    const scaleX = intrinsicWidth / width;
    const scaleY = intrinsicHeight / height;
    return {
        sx: (left - x) * scaleX,
        sy: (top - y) * scaleY,
        sw: dw * scaleX,
        sh: dh * scaleY,
        dx: box.left + left,
        dy: box.top + top,
        dw,
        dh
    };
};
