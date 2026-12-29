import { CSSValue, parseFunctionArgs } from '../../syntax/parser';
import { CSSImageType, CSSLinearGradientImage, GradientCorner, UnprocessedGradientColorStop } from '../image-types';
import { TokenType } from '../../syntax/tokenizer';
import { isAngle, angle as angleType, parseNamedSide, deg } from '../angle';
import { appendColorStop } from './gradient';
import { HUNDRED_PERCENT, parsePosition, ZERO_LENGTH } from '../length-percentage';
import { Context } from '../../../core/context';

export const prefixLinearGradient = (context: Context, tokens: CSSValue[]): CSSLinearGradientImage => {
    let angle: number | GradientCorner = deg(180);
    let line: CSSLinearGradientImage['line'];
    const stops: UnprocessedGradientColorStop[] = [];

    parseFunctionArgs(tokens).forEach((arg, i) => {
        if (i === 0) {
            const firstToken = arg[0];
            if (
                firstToken &&
                firstToken.type === TokenType.IDENT_TOKEN &&
                ['top', 'left', 'right', 'bottom'].indexOf(firstToken.value) !== -1
            ) {
                if (arg.length === 2) {
                    // A legacy corner joins two actual corners. Standard
                    // "to <corner>" uses perpendicular projections instead.
                    const start = parsePosition(arg);
                    line = [
                        start,
                        [
                            start[0] === ZERO_LENGTH ? HUNDRED_PERCENT : ZERO_LENGTH,
                            start[1] === ZERO_LENGTH ? HUNDRED_PERCENT : ZERO_LENGTH
                        ]
                    ];
                } else angle = parseNamedSide(arg);
                return;
            } else if (firstToken && isAngle(firstToken)) {
                angle = deg(90) - angleType.parse(context, firstToken);
                return;
            }
        }
        appendColorStop(context, stops, arg);
    });

    return {
        angle,
        ...(line && { line }),
        stops,
        type: CSSImageType.LINEAR_GRADIENT
    };
};
