import { CSSValue } from '../../syntax/parser';
import { CSSRadialGradientImage } from '../image-types';
import { radialGradient } from './radial-gradient';
import { Context } from '../../../core/context';

export const prefixRadialGradient = (context: Context, tokens: CSSValue[]): CSSRadialGradientImage =>
    radialGradient(context, tokens, true);
