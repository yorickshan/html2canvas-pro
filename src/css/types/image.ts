import { CSSValue } from '../syntax/parser';
import { TokenType } from '../syntax/tokenizer';
import { linearGradient } from './functions/linear-gradient';
import { prefixLinearGradient } from './functions/-prefix-linear-gradient';
import { ITypeDescriptor } from '../type-descriptor';
import { webkitGradient } from './functions/-webkit-gradient';
import { radialGradient } from './functions/radial-gradient';
import { prefixRadialGradient } from './functions/-prefix-radial-gradient';
import { repeatingLinearGradient } from './functions/repeating-linear-gradient';
import { repeatingRadialGradient } from './functions/repeating-radial-gradient';
import { conicGradient, repeatingConicGradient } from './functions/conic-gradient';
import { imageSet } from './functions/image-set';
import { Context } from '../../core/context';
import { CSSImageType, CSSURLImage, ICSSImage } from './image-types';

export * from './image-types';

// CSSOM may return a fresh string for every occurrence of a large inline
// image. Reuse just the last matching string within this capture to avoid
// hashing the same payload for every cache lookup. Selection and resource
// registration still run for each property.
const lastURL = new WeakMap<Context, string>();

export const image: ITypeDescriptor<ICSSImage> = {
    name: 'image',
    parse: (context: Context, value: CSSValue): ICSSImage => {
        if (value.type === TokenType.URL_TOKEN) {
            let url = value.value;
            if (url.length > 256) {
                const previous = lastURL.get(context);
                if (previous === url) url = previous;
                else lastURL.set(context, url);
            }
            const image: CSSURLImage = { url, type: CSSImageType.URL };
            context.cache.addImage(url);
            return image;
        }

        if (value.type === TokenType.FUNCTION) {
            if (!isSupportedImage(value)) {
                throw new Error(`Attempting to parse an unsupported image function "${value.name}"`);
            }
            return SUPPORTED_IMAGE_FUNCTIONS[value.name]!(context, value.values);
        }

        throw new Error(`Unsupported image type ${value.type}`);
    }
};

export function isSupportedImage(value: CSSValue): boolean {
    return (
        value.type === TokenType.URL_TOKEN ||
        (value.type === TokenType.FUNCTION &&
            Object.prototype.hasOwnProperty.call(SUPPORTED_IMAGE_FUNCTIONS, value.name))
    );
}

const SUPPORTED_IMAGE_FUNCTIONS: Record<string, (context: Context, args: CSSValue[]) => ICSSImage> = {
    'linear-gradient': linearGradient,
    '-moz-linear-gradient': prefixLinearGradient,
    '-ms-linear-gradient': prefixLinearGradient,
    '-o-linear-gradient': prefixLinearGradient,
    '-webkit-linear-gradient': prefixLinearGradient,
    'radial-gradient': radialGradient,
    '-moz-radial-gradient': prefixRadialGradient,
    '-ms-radial-gradient': prefixRadialGradient,
    '-o-radial-gradient': prefixRadialGradient,
    '-webkit-radial-gradient': prefixRadialGradient,
    '-webkit-gradient': webkitGradient,
    'repeating-linear-gradient': repeatingLinearGradient,
    '-webkit-repeating-linear-gradient': repeatingLinearGradient,
    '-moz-repeating-linear-gradient': repeatingLinearGradient,
    '-ms-repeating-linear-gradient': repeatingLinearGradient,
    '-o-repeating-linear-gradient': repeatingLinearGradient,
    'repeating-radial-gradient': repeatingRadialGradient,
    '-webkit-repeating-radial-gradient': repeatingRadialGradient,
    '-moz-repeating-radial-gradient': repeatingRadialGradient,
    'conic-gradient': conicGradient,
    '-webkit-conic-gradient': conicGradient,
    '-moz-conic-gradient': conicGradient,
    'repeating-conic-gradient': repeatingConicGradient,
    '-webkit-repeating-conic-gradient': repeatingConicGradient,
    '-moz-repeating-conic-gradient': repeatingConicGradient,
    'image-set': imageSet,
    '-webkit-image-set': imageSet
};
