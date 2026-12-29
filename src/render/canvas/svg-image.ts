import { LRUMap } from '../../core/lru-map';
import { throwIfAborted, waitWithAbort } from '../../core/abort-helper';
import { DEFAULT_IMAGE_TIMEOUT_MS, MAX_SURFACE_PIXELS, MAX_SURFACE_SIDE } from '../../core/constants';
import type { Context } from '../../core/context';
import { ImageLoader } from '../../core/image-loader';
import { FEATURES } from '../../core/features';
import { isBlink, isGecko, isWebKit } from '../../core/paint-model';
import type { BackgroundSizeInfo } from '../../css/property-descriptors/background-size';
import { TokenType } from '../../css/syntax/token-types';
import type { IntrinsicSize } from '../background';

// A decoded <img> can report a 300x150 viewport, or a variation fitted
// to the viewBox, even when the SVG has no natural size in CSS.
const MAX_URL_LENGTH = 65536;
const DATA = /^data:image\/svg\+xml(?:;charset=utf-8)?(;base64)?,/i;
const ATTRIBUTE = /\s+([:\w.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
const DYNAMIC = /<\?|<!DOCTYPE|<(?:[\w.-]+:)?(?:style|script|image|foreignObject|animate\w*|set)\b/i;

// Eight sources with two small variants each retain at most 1,048,576
// viewport pixels. Larger vectors still render at their requested size.
const SVG_CACHE_SIZE = 8;
export type SvgImageCache = { sources?: LRUMap<HTMLImageElement, SvgImage> };
const MAX_VIEWPORT_PIXELS = 256 * 256;
type Viewport = { width: number; height: number; image: HTMLImageElement; fitted: boolean };

export interface SvgImage {
    image: HTMLImageElement;
    url: string;
    density: number;
    size: IntrinsicSize;
    // An override also uses the full tile for user coordinates.
    // Undefined is untested, null means the default viewport applies.
    tileSize?: IntrinsicSize | null;
    head: string;
    body: string;
    base64: boolean;
    viewBox: boolean;
    mixed: boolean;
    fixedDimensions: 'width' | 'height' | 'both' | undefined;
    declaredLength?: number;
    relativeWidth: number;
    relativeHeight: number;
    last?: Viewport;
    previous?: Viewport;
}

function originalSvgData(image: HTMLImageElement, url: string): RegExpExecArray | undefined {
    if (url.length > MAX_URL_LENGTH) return;
    const match = DATA.exec(url);
    if (!match || url.includes('#') || image.getAttribute?.('src') !== url || image.getAttribute('srcset')) return;
    if (image.currentSrc && image.currentSrc !== image.src) return;
    return match;
}

// WebKit uses an integral CSS viewport for SVG backgrounds and masks.
// A device scale above one does not restore a zero viewport. Only apply
// this to the actual data URL, never to a substitute from a custom cache.
export const emptySvgViewport = (
    image: HTMLImageElement | HTMLCanvasElement,
    url: string,
    density: number,
    emptyViewport = false
): boolean =>
    (emptyViewport || density > 1) &&
    'naturalWidth' in image &&
    (emptyViewport || Math.round(Math.min(image.naturalWidth, image.naturalHeight) / density) === 0) &&
    isWebKit() &&
    !!originalSvgData(image, url);

// Parse only the opening tag of a small, already loaded static data URL.
// No document insertion, external reads, custom cache substitutions or
// reserialization of the SVG tree. Unknown dimensions use the old path.
export function readSvgImage(
    image: HTMLImageElement,
    url: string,
    density: number,
    cache?: SvgImageCache
): SvgImage | undefined {
    const match = originalSvgData(image, url);
    if (!match) return;
    // Gecko can decode a vector and still report zero for every
    // unspecified axis. Keep zero *declared* dimensions empty below.
    const incompleteSize = !image.width || !image.height;
    if (incompleteSize && (!image.complete || !isGecko())) return;
    const prior = cache?.sources?.get(image);
    if (prior?.url === url && prior.density === density) return prior;
    const base64 = !!match[1];
    let text: string;
    try {
        const data = decodeURIComponent(url.slice(match[0].length));
        text = base64 ? atob(data) : data;
    } catch {
        return;
    }

    const root = /^\s*<svg(?=\s)/.exec(text);
    if (!root || DYNAMIC.test(text)) return;
    let at = root[0].length;
    let head = root[0];
    let declared: string | undefined;
    let width: number | null = null;
    let height: number | null = null;
    let relativeWidth: number | undefined;
    let relativeHeight: number | undefined;
    let ratio: number | null = null;
    let none = false;
    for (;;) {
        ATTRIBUTE.lastIndex = at;
        const attribute = ATTRIBUTE.exec(text);
        if (!attribute) break;
        at = ATTRIBUTE.lastIndex;
        const name = attribute[1];
        const value = (attribute[2] ?? attribute[3] ?? '').trim();
        if (name === 'style') return;
        if (name === 'width' || name === 'height') {
            if (value === 'auto') continue;
            if (/^(?:\d+|\d*\.\d+)%$/.test(value)) {
                const factor = parseFloat(value) / 100;
                if (!factor || !Number.isFinite(factor)) return;
                if (name === 'width') relativeWidth = factor;
                else relativeHeight = factor;
                continue;
            }
            if (!/^\d+(?:px)?$/.test(value)) return;
            if (incompleteSize && (!image[name] || !parseFloat(value))) return;
            declared = value;
            if (name === 'width') width = image.width / density;
            else height = image.height / density;
            continue;
        }
        if (name === 'viewBox') {
            const values = value.split(/[\s,]+/).map(Number);
            const [, , w, h] = values;
            if (values.length !== 4 || !values.every(Number.isFinite) || !w || !h || w < 0 || h < 0) return;
            ratio = w / h;
            if (!Number.isFinite(ratio) || !ratio) return;
        }
        if (name === 'preserveAspectRatio') none = value === 'none';
        head += attribute[0];
    }
    const body = text.slice(at);
    if (!/^\s*\/?>/.test(body)) return;
    const fixedDimensions =
        width !== null ? (height !== null ? 'both' : 'width') : height !== null ? 'height' : undefined;
    const mixed = !!fixedDimensions && (relativeWidth !== undefined || relativeHeight !== undefined);
    // Without a viewBox, absolute coordinates keep the specified axes.
    // Never replace both dimensions on a fixed-size, unscaled drawing.
    if ((!ratio || none) && fixedDimensions === 'both') return;
    if (incompleteSize && ratio && fixedDimensions) {
        const other = width !== null ? width / ratio : (height ?? 0) * ratio;
        if (!Number.isFinite(other) || other <= 0) return;
        if (!mixed) {
            width ??= other;
            height ??= other;
        }
    }
    const size: IntrinsicSize =
        fixedDimensions && ratio && !mixed && !incompleteSize
            ? [image.width / density, image.height / density, image.width / image.height]
            : [width, height, none && isBlink() ? null : ratio];
    if (isWebKit() && density !== 1) size[3] = density;
    const svg: SvgImage = {
        image,
        url,
        density,
        size,
        head,
        body,
        base64,
        viewBox: !!ratio,
        mixed,
        fixedDimensions,
        relativeWidth: relativeWidth ?? 1,
        relativeHeight: relativeHeight ?? 1
    };
    // A detached WebKit decoder may replace a lone declared length
    // with a default viewport. Only trust the bounded, absolute value
    // validated above. A viewBox with two proportional axes is complete.
    if (declared && fixedDimensions !== 'both' && (!ratio || (mixed && !none)) && isWebKit()) {
        const length = parseFloat(declared);
        if (length >= density && length <= MAX_SURFACE_SIDE) svg.declaredLength = length / density;
    }
    if (cache) (cache.sources ??= new LRUMap(SVG_CACHE_SIZE)).set(image, svg);
    return svg;
}

// Unconstrained SVGs can take their user coordinates from the whole
// CSS tile. Keep that decision per source and separate from <img> sizing.
export const needsSvgTile = (svg: SvgImage, size?: BackgroundSizeInfo[], scale = 1): boolean => {
    if (svg.tileSize !== undefined || !isWebKit()) return false;
    if (svg.declaredLength !== undefined) return true;
    if (!svg.viewBox) return !svg.fixedDimensions;
    return !!size?.some(
        (value) =>
            value.type === TokenType.DIMENSION_TOKEN &&
            value.unit === 'px' &&
            value.number > 0 &&
            value.number * scale < 1
    );
};

export async function prepareSvgTile(svg: SvgImage, signal?: AbortSignal): Promise<void> {
    const sizing = await waitWithAbort(FEATURES.WEBKIT_IMAGE_SIZING, signal);
    if (!sizing || (svg.viewBox ? !sizing.fractional : sizing.percentageViewport !== false)) {
        svg.tileSize = null;
        return;
    }
    // WebKit first used the positioning area to derive the missing
    // dimension. Some builds retained that behaviour only for image-set().
    const fromArea =
        !svg.viewBox && (sizing.objectFit === 'layout' || (sizing.objectFit === 'density' && svg.density !== 1));
    let [width, height] = svg.size;
    const ratio = svg.size[2];
    if (sizing.objectFit === 'layout' && svg.declaredLength !== undefined) {
        if (svg.fixedDimensions === 'width') width = svg.declaredLength;
        else height = svg.declaredLength;
    }
    svg.tileSize = [width, height, ratio, svg.density, { fromArea, fractional: sizing.fractional }];
}

export function svgViewport(
    svg: SvgImage,
    width: number,
    height: number,
    scale: number,
    context: Context,
    signal?: AbortSignal,
    timeout = DEFAULT_IMAGE_TIMEOUT_MS,
    fit?: 'object' | 'mask' | 'tile'
): HTMLImageElement | Promise<HTMLImageElement> {
    const { image, size, viewBox, mixed, last } = svg;
    const fixed = size[0] !== null || size[1] !== null;
    let fitted = false;
    if (viewBox) {
        // The decoded viewport is also the fit source on Blink before
        // M134, even with a mixture of absolute and percentage axes.
        if (mixed && fit === 'object' && isBlink() && FEATURES.SVG_OBJECT_SIZE === 'decoded') return image;
        // WebKit aligns both edges of a tile to device pixels. Avoid
        // fitting the vector a second time for that rounding alone.
        const delta = Math.abs(image.width * height - image.height * width);
        const webkit = isWebKit();
        const snapped = webkit && (fixed || (width <= image.width && height <= image.height));
        const aligned = delta < (snapped ? (image.width + image.height) / scale : 1e-6);
        // Fitting already chose the SVG ratio. Reinterpreting the snapped
        // destination as a new viewport would add a second letterbox.
        // A partial decoder viewport can resample a lone fixed axis
        // before fitting the viewBox, leaving a one-pixel fringe.
        if (
            !mixed &&
            (fixed || !isGecko()) &&
            (aligned || (fit === 'object' && !webkit && image.width && image.height))
        )
            return image;
        // The mask has already fitted the viewBox. A second fit inside
        // the decoded integer dimensions can introduce a transparent seam.
        // Preserve explicit alignment and percentage root dimensions.
        fitted =
            fit === 'mask' &&
            !fixed &&
            size[2] !== null &&
            svg.relativeWidth === 1 &&
            svg.relativeHeight === 1 &&
            Math.abs(width - height * size[2]) < 1e-6 &&
            !svg.head.includes('preserveAspectRatio');
        // Resolve the smallest nonempty viewBox to one CSS pixel. Keep
        // the original destination rectangle for the final draw.
        if (webkit && width >= 0.5 && height >= 0.5) {
            width = Math.max(1, width);
            height = Math.max(1, height);
        }
    } else if (fit !== 'tile' || !svg.tileSize) {
        // With no viewBox the root viewport defines user units. A 50%
        // width gives content a coordinate space half as wide as the tile.
        width = size[0] !== null ? image.width : width * svg.relativeWidth;
        height = size[1] !== null ? image.height : height * svg.relativeHeight;
    } else if (svg.fixedDimensions) {
        // A fractional root can leave a transparent strip on the last
        // source pixel. Keep both destination edges on their original grid.
        width = Math.max(1, Math.round(width));
        height = Math.max(1, Math.round(height));
    }
    if (last && last.width === width && last.height === height && last.fitted === fitted) return last.image;
    const previous = svg.previous;
    if (previous && previous.width === width && previous.height === height && previous.fitted === fitted)
        return previous.image;
    if (
        Math.min(width, height) < 1 ||
        Math.max(width, height) > MAX_SURFACE_SIDE ||
        width * height > MAX_SURFACE_PIXELS
    ) {
        return image;
    }
    return decodeViewport(svg, width, height, fitted, context, timeout, signal);
}

async function decodeViewport(
    svg: SvgImage,
    width: number,
    height: number,
    fitted: boolean,
    context: Context,
    imageTimeout: number,
    signal?: AbortSignal
): Promise<HTMLImageElement> {
    // Preserve base64 bytes, including non-ASCII text. Keep derived
    // images private to this painter, outside the user's URL cache.
    const head = fitted ? svg.head + ' preserveAspectRatio="none"' : svg.head;
    const text = head + ' width="' + width + '" height="' + height + '"' + svg.body;
    const image = await decodeInlineSvg(context, text, { imageTimeout, signal }, svg.base64);
    if (!image) return svg.image;
    if (Math.ceil(width) * Math.ceil(height) <= MAX_VIEWPORT_PIXELS) {
        svg.previous = svg.last;
        svg.last = { width, height, image, fitted };
    }
    return image;
}

export async function decodeInlineSvg(
    context: Context,
    text: string,
    { imageTimeout = DEFAULT_IMAGE_TIMEOUT_MS, signal }: { imageTimeout?: number; signal?: AbortSignal },
    base64 = false
): Promise<HTMLImageElement | undefined> {
    throwIfAborted(signal);
    const controller = signal ? new AbortController() : undefined;
    const cancel = () => controller?.abort();
    try {
        signal?.addEventListener('abort', cancel, { once: true });
        throwIfAborted(signal);
        const data = base64 ? ';base64,' + btoa(text) : ',' + encodeURIComponent(text);
        const loader = new ImageLoader(context, { allowTaint: false, useCORS: false, imageTimeout });
        const image = await loader.load('data:image/svg+xml' + data, controller);
        throwIfAborted(signal);
        if (image?.naturalWidth && image.naturalHeight) return image;
    } catch {
        // A blocked image can still use the original painter.
        throwIfAborted(signal);
    } finally {
        signal?.removeEventListener('abort', cancel);
    }
}
