import { CSSValue, isDimensionToken, isNumberToken, isStringToken, parseFunctionArgs } from '../../syntax/parser';
import { TokenType } from '../../syntax/tokenizer';
import { CSSImageType, CSSURLImage, ICSSImage, image, isSupportedImage } from '../image';
import { Context } from '../../../core/context';
import { isGecko } from '../../../core/paint-model';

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

interface TypedSets {
    types: Set<string>;
    layers: { layer: ICSSImage; tokens: CSSValue[] }[];
}

const pending = new WeakMap<Context, TypedSets>();

// CSS checks the entire descriptor. HTML source types also accept parameters
// and surrounding whitespace. The common baseline codecs need no probe.
const optionalType = (token: CSSValue): string | undefined => {
    if (token.type !== TokenType.FUNCTION || token.name !== 'type') return;
    const type = token.values.find(isStringToken)?.value.toLowerCase() ?? '';
    if (type === 'image/png' || type === 'image/jpeg' || type === 'image/gif') return;
    return /^image\/[a-z0-9.+-]+$/.test(type) ? type : '';
};

// The selected <source> supplies the <img>'s width hint even in a hidden
// tree. A malformed host cannot resolve to a request, even under a <base>.
// Keep probes in the clone, isolated from page CSS and resource callbacks.
const supportedTypes = (doc: Document, types: Set<string>): Set<string> => {
    const supported = new Set<string>();
    const view = doc.defaultView;
    const parent = doc.head ?? doc.documentElement;
    const host = doc.createElement('div');
    if (!view || !parent || !host.attachShadow) return supported;
    host.hidden = true;
    const root = host.attachShadow({ mode: 'closed' });
    const probes = new Map<string, HTMLImageElement>();
    for (const type of types) {
        if (!type) continue;
        // Unlike <picture>, Blink and WebKit check raster codecs here.
        if (type === 'image/svg+xml') {
            if (isGecko()) supported.add(type);
            continue;
        }
        const picture = root.appendChild(doc.createElement('picture'));
        const source = picture.appendChild(doc.createElement('source'));
        source.type = type;
        source.width = 1;
        source.srcset = 'https://[';
        probes.set(type, picture.appendChild(doc.createElement('img')));
    }
    if (probes.size) {
        parent.appendChild(host);
        try {
            for (const [type, img] of probes) {
                if (view.getComputedStyle(img).width === '1px') supported.add(type);
            }
        } finally {
            host.remove();
        }
    }
    return supported;
};

/** Resolve the capture's optional formats in one batch before cache preload. */
export const resolveImageSets = (context: Context, doc: Document): void => {
    const batch = pending.get(context);
    if (!batch) return;
    pending.delete(context);
    const supported = supportedTypes(doc, batch.types);
    for (const { layer, tokens } of batch.layers) Object.assign(layer, select(context, tokens, supported));
};

// The image registry references this function at module initialization.
// Keep it hoisted, as selection in turn uses the registry for the winner.
export function imageSet(context: Context, tokens: CSSValue[]): ICSSImage {
    let batch: TypedSets | undefined;
    for (const token of tokens) {
        const type = optionalType(token);
        if (type === undefined) continue;
        batch ??= pending.get(context);
        if (!batch) {
            batch = { types: new Set(), layers: [] };
            pending.set(context, batch);
        }
        batch.types.add(type);
    }
    if (!batch) return select(context, tokens);
    const layer = { type: CSSImageType.NONE };
    batch.layers.push({ layer, tokens });
    return layer;
}

// Remove unsupported candidates first. Then keep the first candidate at
// the smallest resolution >= DPR, or the largest candidate below it.
const select = (context: Context, tokens: CSSValue[], supported?: Set<string>): ICSSImage => {
    const args = parseFunctionArgs(tokens);
    const dpr = context.config.window.devicePixelRatio || 1;

    let chosen: ImageSetCandidate | undefined;
    for (const arg of args) {
        const first = arg[0];
        if (!first) continue;
        if (
            supported &&
            arg.some((token) => {
                const type = optionalType(token);
                return type !== undefined && !supported.has(type);
            })
        )
            continue;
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
