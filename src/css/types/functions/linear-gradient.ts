import { CSSValue } from '../../syntax/parser';
import { TokenType } from '../../syntax/tokenizer';
import { isAngle, angle as angleType, parseNamedSide, deg } from '../angle';
import { CSSImageType, CSSLinearGradientImage, GradientCorner, UnprocessedGradientColorStop } from '../image-types';
import { appendColorStop, parseGradientArgs } from './gradient';
import { Context } from '../../../core/context';

export const linearGradient = (context: Context, tokens: CSSValue[]): CSSLinearGradientImage => {
    let angle: number | GradientCorner = deg(180);
    const stops: UnprocessedGradientColorStop[] = [];

    const { args, interpolation } = parseGradientArgs(tokens);
    args.forEach((arg, i) => {
        if (i === 0) {
            const firstToken = arg[0];
            if (firstToken && firstToken.type === TokenType.IDENT_TOKEN && firstToken.value === 'to') {
                angle = parseNamedSide(arg);
                return;
            } else if (firstToken && isAngle(firstToken)) {
                angle = angleType.parse(context, firstToken);
                return;
            }
        }
        appendColorStop(context, stops, arg);
    });

    return { ...(interpolation && { interpolation }), angle, stops, type: CSSImageType.LINEAR_GRADIENT };
};
