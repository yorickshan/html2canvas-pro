import { CSSValue, isIdentWithValue, parseFunctionArgs } from '../../syntax/parser';
import { FLAG_INTEGER, TokenType } from '../../syntax/tokenizer';
import { at } from '../../../core/util';
import {
    CSSRadialExtent,
    CSSRadialGradientImage,
    CSSRadialShape,
    GradientColorStop,
    GradientCorner,
    UnprocessedGradientColorStop
} from '../image';
import { color as colorType } from '../color';
import { extractLabComponents, extractOkLchComponents, lch2lab } from '../color-utilities';
import { ColorInterpolation, createColorInterpolator, parseColorInterpolation } from './color-mix';
import { angle, isAngle } from '../angle';
import {
    getAbsoluteValue,
    parseOptionalCalcOrLength,
    parsePosition,
    LengthPercentage,
    FIFTY_PERCENT
} from '../length-percentage';
import { Context } from '../../../core/context';

export const parseGradientPosition = (tokens: CSSValue[]): LengthPercentage[] => {
    const [x, y] = parsePosition(tokens);
    // Keep an implicit vertical center omitted in single-value positions.
    return tokens.length === 1 && y === FIFTY_PERCENT ? [x] : [x, y];
};

const OKLAB: ColorInterpolation = { space: 'oklab', hueMethod: 'shorter' };
const modernColor = ([first]: CSSValue[]): boolean =>
    first?.type === TokenType.FUNCTION &&
    (first.name === 'color' ||
        first.name === 'oklab' ||
        first.name === 'oklch' ||
        first.name === 'lab' ||
        first.name === 'lch');

// Extract the interpolation clause from the fresh argument list so the
// direction, size and position parsers can handle either clause order.
export const parseGradientArgs = (tokens: CSSValue[]) => {
    const args = parseFunctionArgs(tokens);
    const first = args[0];
    const index = first?.findIndex((token) => isIdentWithValue(token, 'in')) ?? -1;
    // Legacy colors default to sRGB. A non-legacy color in the stop list
    // changes the default interpolation space for the entire gradient.
    if (!first || index < 0) return { args, interpolation: args.some(modernColor) ? OKLAB : undefined };
    const hue = first[index + 3];
    const length = hue && isIdentWithValue(hue, 'hue') ? 4 : 2;
    const interpolation = parseColorInterpolation(first.splice(index, length));
    if (!first.length) args.shift();
    return { args, interpolation };
};

const stopPosition = (context: Context, token: CSSValue, conic: boolean): LengthPercentage | null => {
    if (conic && isAngle(token)) {
        const turns = angle.parse(context, token) / (Math.PI * 2);
        return { type: TokenType.PERCENTAGE_TOKEN, number: turns * 100, flags: FLAG_INTEGER };
    }
    return parseOptionalCalcOrLength(token);
};

export const parseColorStop = (context: Context, args: CSSValue[], conic = false): UnprocessedGradientColorStop => {
    const first = at(args, 0);
    if (args.length === 1) {
        const hint = stopPosition(context, first, conic);
        if (hint) return { color: 0, stop: hint, hint: true };
    }
    const entry: UnprocessedGradientColorStop = {
        color: colorType.parse(context, first),
        stop: args[1] ? stopPosition(context, args[1], conic) : null
    };
    // Conversion to the output color gamut must happen after mixing.
    if (first.type === TokenType.FUNCTION && first.name === 'oklab') entry.oklab = extractLabComponents(first.values);
    if (first.type === TokenType.FUNCTION && first.name === 'oklch') {
        const [l, c, h, alpha] = extractOkLchComponents(first.values);
        entry.oklab = [...lch2lab([l, c, h]), alpha];
    }
    return entry;
};

export const appendColorStop = (
    context: Context,
    stops: UnprocessedGradientColorStop[],
    args: CSSValue[],
    conic = false
): void => {
    const entry = parseColorStop(context, args, conic);
    stops.push(entry);
    // Some engines preserve the two-position form instead of serializing
    // it as two separate stops of the same color.
    if (args[2]) {
        const end = stopPosition(context, args[2], conic);
        if (end) stops.push({ ...entry, stop: end });
    }
};

const SRGB: ColorInterpolation = { space: 'srgb', hueMethod: 'shorter' };

// Canvas has no transition hints or interpolation space parameter. Sample
// non-linear segments only, with a fixed total budget for long gradients.
const interpolateStops = (
    stops: UnprocessedGradientColorStop[],
    positions: GradientColorStop[],
    method: ColorInterpolation
): GradientColorStop[] => {
    const result: GradientColorStop[] = [];
    const steps = 2 * Math.min(24, Math.floor(2048 / Math.max(1, stops.length - 1)));
    let previousIndex = -1;
    let hint: number | undefined;
    for (let i = 0; i < positions.length; i++) {
        const current = at(positions, i);
        if (at(stops, i).hint) {
            hint = current.stop;
            continue;
        }
        const previous = positions[previousIndex];
        if (previous && current.stop > previous.stop && (hint !== undefined || method.space !== 'srgb')) {
            const span = current.stop - previous.stop;
            const midpoint = hint === undefined ? 0.5 : (hint - previous.stop) / span;
            if (midpoint <= 0) {
                result.push({ stop: previous.stop, color: current.color });
            } else if (midpoint >= 1) {
                result.push({ stop: current.stop, color: previous.color });
            } else if (steps > 1 && (midpoint !== 0.5 || method.space !== 'srgb')) {
                const sample = createColorInterpolator(at(stops, previousIndex), at(stops, i), method);
                // CSS Images 3 §3.4.2. Invert the curve to sample evenly
                // in color weight, including the exact halfway color.
                const exponent = Math.log(midpoint) / Math.log(0.5);
                for (let j = 1; j < steps; j++) {
                    const weight = j / steps;
                    const stop = previous.stop + span * (exponent === 1 ? weight : Math.pow(weight, exponent));
                    result.push({ stop, color: sample(weight) });
                }
            }
        }
        result.push(current);
        previousIndex = i;
        hint = undefined;
    }
    return result;
};

export const processColorStops = (
    stops: UnprocessedGradientColorStop[],
    lineLength: number,
    method: ColorInterpolation = SRGB
): GradientColorStop[] => {
    // Resolve each run of implicit positions as soon as the next explicit
    // stop is known. Only allocate the result, leaving cached inputs intact.
    const result: GradientColorStop[] = [];
    let previous = 0;
    let interpolate = method.space !== 'srgb';
    for (let i = 0; i < stops.length; i++) {
        const { color, stop, hint } = at(stops, i);
        if (hint) interpolate = true;
        if (!stop && i !== 0 && i !== stops.length - 1) continue;
        const position = stop ? getAbsoluteValue(stop, lineLength) : i === 0 ? 0 : lineLength;
        // A first stop before 0% is valid. Keep offsets outside the visible
        // range until the renderer can sample the colour at the boundary.
        const current = i === 0 ? position : Math.max(previous, position);
        const gap = i - result.length;
        if (gap) {
            const increment = (current - previous) / (gap + 1);
            for (let offset = 1; offset <= gap; offset++) {
                result.push({
                    color: at(stops, result.length).color,
                    stop: (previous + increment * offset) / lineLength
                });
            }
        }
        result.push({ color, stop: current / lineLength });
        previous = current;
    }
    return interpolate ? interpolateStops(stops, result, method) : result;
};

const getAngleFromCorner = (corner: GradientCorner, width: number, height: number): number => {
    const centerX = width / 2;
    const centerY = height / 2;
    const x = getAbsoluteValue(corner[0], width) - centerX;
    const y = centerY - getAbsoluteValue(corner[1], height);

    return (Math.atan2(y, x) + Math.PI * 2) % (Math.PI * 2);
};

export const calculateGradientDirection = (
    angle: number | GradientCorner,
    width: number,
    height: number
): [number, number, number, number, number] => {
    const radian = typeof angle === 'number' ? angle : getAngleFromCorner(angle, width, height);

    const lineLength = Math.abs(width * Math.sin(radian)) + Math.abs(height * Math.cos(radian));

    const halfWidth = width / 2;
    const halfHeight = height / 2;
    const halfLineLength = lineLength / 2;

    const yDiff = Math.sin(radian - Math.PI / 2) * halfLineLength;
    const xDiff = Math.cos(radian - Math.PI / 2) * halfLineLength;

    return [lineLength, halfWidth - xDiff, halfWidth + xDiff, halfHeight - yDiff, halfHeight + yDiff];
};

const distance = (a: number, b: number): number => Math.sqrt(a * a + b * b);

const findCorner = (width: number, height: number, x: number, y: number, closest: boolean): [number, number] => {
    const corners: [number, number][] = [
        [0, 0],
        [0, height],
        [width, 0],
        [width, height]
    ];

    return corners.reduce<{ optimumCorner: [number, number] | null; optimumDistance: number }>(
        (stat, corner) => {
            const [cx, cy] = corner;
            const d = distance(x - cx, y - cy);
            if (closest ? d < stat.optimumDistance : d > stat.optimumDistance) {
                return {
                    optimumCorner: corner,
                    optimumDistance: d
                };
            }

            return stat;
        },
        {
            optimumDistance: closest ? Infinity : -Infinity,
            optimumCorner: null
        }
    ).optimumCorner as [number, number];
};

export const calculateRadius = (
    gradient: CSSRadialGradientImage,
    x: number,
    y: number,
    width: number,
    height: number
): [number, number] => {
    let rx = 0;
    let ry = 0;

    switch (gradient.size) {
        case CSSRadialExtent.CLOSEST_SIDE:
            // The ending shape is sized so that that it exactly meets the side of the gradient box closest to the gradient’s center.
            // If the shape is an ellipse, it exactly meets the closest side in each dimension.
            if (gradient.shape === CSSRadialShape.CIRCLE) {
                rx = ry = Math.min(Math.abs(x), Math.abs(x - width), Math.abs(y), Math.abs(y - height));
            } else if (gradient.shape === CSSRadialShape.ELLIPSE) {
                rx = Math.min(Math.abs(x), Math.abs(x - width));
                ry = Math.min(Math.abs(y), Math.abs(y - height));
            }
            break;

        case CSSRadialExtent.CLOSEST_CORNER:
            // The ending shape is sized so that that it passes through the corner of the gradient box closest to the gradient’s center.
            // If the shape is an ellipse, the ending shape is given the same aspect-ratio it would have if closest-side were specified.
            if (gradient.shape === CSSRadialShape.CIRCLE) {
                rx = ry = Math.min(
                    distance(x, y),
                    distance(x, y - height),
                    distance(x - width, y),
                    distance(x - width, y - height)
                );
            } else if (gradient.shape === CSSRadialShape.ELLIPSE) {
                // Compute the ratio ry/rx (which is to be the same as for "closest-side")
                const c = Math.min(Math.abs(y), Math.abs(y - height)) / Math.min(Math.abs(x), Math.abs(x - width));
                const [cx, cy] = findCorner(width, height, x, y, true);
                rx = distance(cx - x, (cy - y) / c);
                ry = c * rx;
            }
            break;

        case CSSRadialExtent.FARTHEST_SIDE:
            // Same as closest-side, except the ending shape is sized based on the farthest side(s)
            if (gradient.shape === CSSRadialShape.CIRCLE) {
                rx = ry = Math.max(Math.abs(x), Math.abs(x - width), Math.abs(y), Math.abs(y - height));
            } else if (gradient.shape === CSSRadialShape.ELLIPSE) {
                rx = Math.max(Math.abs(x), Math.abs(x - width));
                ry = Math.max(Math.abs(y), Math.abs(y - height));
            }
            break;

        case CSSRadialExtent.FARTHEST_CORNER:
            // Same as closest-corner, except the ending shape is sized based on the farthest corner.
            // If the shape is an ellipse, the ending shape is given the same aspect ratio it would have if farthest-side were specified.
            if (gradient.shape === CSSRadialShape.CIRCLE) {
                rx = ry = Math.max(
                    distance(x, y),
                    distance(x, y - height),
                    distance(x - width, y),
                    distance(x - width, y - height)
                );
            } else if (gradient.shape === CSSRadialShape.ELLIPSE) {
                // Compute the ratio ry/rx (which is to be the same as for "farthest-side")
                const c = Math.max(Math.abs(y), Math.abs(y - height)) / Math.max(Math.abs(x), Math.abs(x - width));
                const [cx, cy] = findCorner(width, height, x, y, false);
                rx = distance(cx - x, (cy - y) / c);
                ry = c * rx;
            }
            break;
    }

    if (Array.isArray(gradient.size)) {
        const size = gradient.size;
        rx = getAbsoluteValue(at(size, 0), width);
        ry = size.length === 2 ? getAbsoluteValue(at(size, 1), height) : rx;
    }

    return [rx, ry];
};
