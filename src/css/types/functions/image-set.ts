import { CSSValue, isDimensionToken, isNumberToken, parseFunctionArgs } from '../../syntax/parser';
import { TokenType } from '../../syntax/tokenizer';
import { CSSImageType, CSSURLImage, ICSSImage, image, isSupportedImage } from '../image';
import { Context } from '../../../core/context';

interface ImageSetCandidate {
    imageToken: CSSValue;
    resolution: number;
}

const parseResolution = (token: CSSValue | undefined): number => {
    if (!token) return 1;
    if (isDimensionToken(token)) {
        // Chrome serialises computed values with the dppx unit; `x` is the
        // authoring alias for the same dimension.
        if (token.unit === 'dppx' || token.unit === 'x') return token.number;
        if (token.unit === 'dpi') return token.number / 96;
        if (token.unit === 'dpcm') return (token.number * 2.54) / 96;
    }
    if (isNumberToken(token)) {
        return token.number; // unitless numbers mean `x` multiples
    }
    return 1;
};

/**
 * image-set(url(a.png) 1x, url(b.png) 2x)
 *
 * Browsers keep image-set in the computed value, so the candidate matching
 * the current devicePixelRatio is selected here: the smallest resolution >=
 * DPR, falling back to the largest candidate below it.
 */
export const imageSet = (context: Context, tokens: CSSValue[]): ICSSImage => {
    const args = parseFunctionArgs(tokens);
    const dpr = context.config.window.devicePixelRatio || 1;

    let chosen: ImageSetCandidate | undefined;
    for (const arg of args) {
        const first = arg[0];
        if (!first) continue;
        const imageToken: CSSValue =
            first.type === TokenType.STRING_TOKEN ? { type: TokenType.URL_TOKEN, value: first.value } : first;
        if (!isSupportedImage(imageToken)) continue;
        const resolution = parseResolution(arg.find((t) => isDimensionToken(t) || isNumberToken(t)));
        if (!Number.isFinite(resolution) || resolution <= 0) continue;
        if (
            !chosen ||
            (chosen.resolution < dpr
                ? resolution > chosen.resolution
                : resolution >= dpr && resolution < chosen.resolution)
        ) {
            chosen = { imageToken, resolution };
        }
    }
    if (!chosen) return { type: CSSImageType.NONE };
    const parsed = image.parse(context, chosen.imageToken);
    // Keep the candidate density on the CSS layer. The same cached bitmap
    // can also be used as an ordinary URL elsewhere on the page.
    if (parsed.type === CSSImageType.URL && chosen.resolution !== 1) {
        (parsed as CSSURLImage).resolution = chosen.resolution;
    }
    return parsed;
};
