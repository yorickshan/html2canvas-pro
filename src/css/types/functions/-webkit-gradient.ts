import {
    CSSValue,
    isIdentWithValue,
    isNumberToken,
    nonFunctionArgSeparator,
    parseFunctionArgs
} from '../../syntax/parser';
import {
    CSSImageType,
    CSSLinearGradientImage,
    CSSRadialExtent,
    CSSRadialGradientImage,
    CSSRadialShape
} from '../image-types';
import { NumberValueToken, TokenType } from '../../syntax/tokenizer';
import { Color, color as colorType } from '../color';
import { HUNDRED_PERCENT, parsePosition, ZERO_LENGTH } from '../length-percentage';
import { Context } from '../../../core/context';

export const webkitGradient = (
    context: Context,
    tokens: CSSValue[]
): CSSLinearGradientImage | CSSRadialGradientImage => {
    const args = parseFunctionArgs(tokens);
    const stops: { stop: NumberValueToken; color: Color }[] = [];
    for (const [fn] of args) {
        if (fn?.type !== TokenType.FUNCTION) continue;
        const values = fn.values.filter(nonFunctionArgSeparator);
        const [first, second] = values;
        if (!first) continue;
        if (fn.name === 'from' || fn.name === 'to') {
            stops.push({
                stop: fn.name === 'from' ? ZERO_LENGTH : HUNDRED_PERCENT,
                color: colorType.parse(context, first)
            });
        } else if (
            fn.name === 'color-stop' &&
            values.length === 2 &&
            second &&
            (first.type === TokenType.NUMBER_TOKEN || first.type === TokenType.PERCENTAGE_TOKEN)
        ) {
            stops.push({
                stop:
                    first.type === TokenType.NUMBER_TOKEN
                        ? { type: TokenType.PERCENTAGE_TOKEN, number: first.number * 100, flags: first.flags }
                        : first,
                color: colorType.parse(context, second)
            });
        }
    }

    // Unlike standard gradients, legacy author order need not be monotonic.
    // Stable sorting preserves both sides of a hard stop at equal offsets.
    stops.sort((a, b) => a.stop.number - b.stop.number);
    const [kind, start, second, end, fourth] = args;
    if (kind?.[0] && isIdentWithValue(kind[0], 'radial')) {
        const image: CSSRadialGradientImage = {
            type: CSSImageType.RADIAL_GRADIENT,
            shape: CSSRadialShape.CIRCLE,
            size: CSSRadialExtent.FARTHEST_CORNER,
            position: [],
            stops
        };
        const r0 = second?.[0];
        const r1 = fourth?.[0];
        if (start && end && r0 && r1 && isNumberToken(r0) && isNumberToken(r1) && r0.number >= 0 && r1.number >= 0) {
            image.startCircle = { position: parsePosition(start), radius: r0.number };
            image.position = parsePosition(end);
            image.size = [r1];
        }
        return image;
    }

    const image: CSSLinearGradientImage = {
        type: CSSImageType.LINEAR_GRADIENT,
        angle: 0,
        stops
    };
    if (start?.length === 2 && second?.length === 2) image.line = [parsePosition(start), parsePosition(second)];
    return image;
};
