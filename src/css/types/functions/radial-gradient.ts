import { CSSValue, isIdentToken } from '../../syntax/parser';
import {
    CSSImageType,
    CSSRadialExtent,
    CSSRadialGradientImage,
    CSSRadialShape,
    CSSRadialSize,
    UnprocessedGradientColorStop
} from '../image-types';
import { appendColorStop, parseGradientArgs, parseGradientPosition } from './gradient';
import { LengthPercentage, parseOptionalCalcOrLength } from '../length-percentage';
import { Context } from '../../../core/context';
export const CLOSEST_SIDE = 'closest-side';
export const FARTHEST_SIDE = 'farthest-side';
export const CLOSEST_CORNER = 'closest-corner';
export const FARTHEST_CORNER = 'farthest-corner';
export const CIRCLE = 'circle';
export const ELLIPSE = 'ellipse';
export const COVER = 'cover';
export const CONTAIN = 'contain';

export const radialGradient = (context: Context, tokens: CSSValue[], prefixed = false): CSSRadialGradientImage => {
    let shape: CSSRadialShape = CSSRadialShape.ELLIPSE;
    let size: CSSRadialSize = CSSRadialExtent.FARTHEST_CORNER;
    const stops: UnprocessedGradientColorStop[] = [];
    let position: LengthPercentage[] = [];
    const { args, interpolation } = parseGradientArgs(tokens);
    if (prefixed) {
        // The old syntax has two optional, comma-separated clauses.
        // Inspect the leading token only. A length after a colour is a stop.
        const first = args[0]?.[0];
        if (
            first &&
            (parseOptionalCalcOrLength(first) ||
                (isIdentToken(first) && ['top', 'right', 'bottom', 'left', 'center'].includes(first.value)))
        ) {
            position = parseGradientPosition(args.shift()!);
        }
    }
    args.forEach((arg, i) => {
        if (i === 0) {
            // Only a size, shape or "at" clause can start the prelude.
            // A length following a color belongs to the first stop.
            for (let j = 0; j < arg.length; j++) {
                const token = arg[j]!;
                if (isIdentToken(token)) {
                    switch (token.value) {
                        case CIRCLE:
                            shape = CSSRadialShape.CIRCLE;
                            continue;
                        case ELLIPSE:
                            shape = CSSRadialShape.ELLIPSE;
                            continue;
                        case 'at':
                            position = parseGradientPosition(arg.slice(j + 1));
                            return;
                        case CLOSEST_SIDE:
                            size = CSSRadialExtent.CLOSEST_SIDE;
                            continue;
                        case COVER:
                            size = prefixed ? CSSRadialExtent.FARTHEST_CORNER : CSSRadialExtent.FARTHEST_SIDE;
                            continue;
                        case FARTHEST_SIDE:
                            size = CSSRadialExtent.FARTHEST_SIDE;
                            continue;
                        case CONTAIN:
                            size = prefixed ? CSSRadialExtent.CLOSEST_SIDE : CSSRadialExtent.CLOSEST_CORNER;
                            continue;
                        case CLOSEST_CORNER:
                            size = CSSRadialExtent.CLOSEST_CORNER;
                            continue;
                        case FARTHEST_CORNER:
                            size = CSSRadialExtent.FARTHEST_CORNER;
                            continue;
                    }
                }
                const length = parseOptionalCalcOrLength(token);
                if (!length) {
                    if (j === 0) appendColorStop(context, stops, arg);
                    return;
                }
                if (!Array.isArray(size)) size = [];
                size.push(length);
            }
            return;
        }
        appendColorStop(context, stops, arg);
    });

    return {
        ...(interpolation && { interpolation }),
        size,
        shape,
        stops,
        position,
        type: CSSImageType.RADIAL_GRADIENT
    };
};
