import { CSSValue, isIdentToken } from '../../syntax/parser';
import { CSSConicGradientImage, CSSImageType, UnprocessedGradientColorStop } from '../image-types';
import { appendColorStop, parseGradientArgs, parseGradientPosition } from './gradient';
import { angle, isAngle } from '../angle';
import { LengthPercentage } from '../length-percentage';
import { Context } from '../../../core/context';

/**
 * conic-gradient( [ from <angle> ]? [ at <position> ]?, <color-stop-list> )
 *
 * The gradient sweeps clockwise from `from <angle>` (0deg = 12 o'clock)
 * around `at <position>` (default: center). The first comma-separated group
 * may carry the from/at clauses; every following group is a color stop.
 */
export const conicGradient = (context: Context, tokens: CSSValue[]): CSSConicGradientImage => {
    let fromAngle = 0;
    let position: LengthPercentage[] = [];
    const stops: UnprocessedGradientColorStop[] = [];
    const { args, interpolation } = parseGradientArgs(tokens);
    args.forEach((arg, i) => {
        const first = arg[0];
        if (!first) return;
        if (i === 0 && isIdentToken(first) && (first.value === 'at' || first.value === 'from')) {
            for (let j = 0; j < arg.length; j++) {
                const token = arg[j]!;
                if (!isIdentToken(token)) continue;
                const next = arg[j + 1];
                if (token.value === 'from' && next && isAngle(next)) fromAngle = angle.parse(context, next);
                if (token.value === 'at') position = parseGradientPosition(arg.slice(j + 1));
            }
            return;
        }
        appendColorStop(context, stops, arg, true);
    });

    return {
        ...(interpolation && { interpolation }),
        type: CSSImageType.CONIC_GRADIENT,
        angle: fromAngle,
        position,
        stops
    };
};

/**
 * repeating-conic-gradient shares the conic-gradient grammar exactly; only
 * the image type differs, which switches the renderer to periodic stops
 * stacked across the full sweep.
 */
export const repeatingConicGradient = (context: Context, tokens: CSSValue[]): CSSConicGradientImage => {
    const gradient = conicGradient(context, tokens);
    return {
        ...gradient,
        type: CSSImageType.REPEATING_CONIC_GRADIENT
    };
};
