import { DEFAULT_IMAGE_TIMEOUT_MS } from '../core/constants';
import type { Context } from '../core/context';
import { isSVG } from '../core/image-loader';
import { isBlink, isWebKit } from '../core/paint-model';
import { effectiveZoom } from './layout-zoom';
import { inCapture } from './node-type-guards';
import { waitForLoads } from './resource-wait';

// The same retained clone may be visible to another capture. The lookup
// belongs to this render and must not retain images through a shared cache.
type ImageSelection = { source: HTMLImageElement; url: string; auto?: boolean; resized?: HTMLImageElement };
type ResponsiveImages = {
    selected: WeakMap<HTMLImageElement, ImageSelection>;
    pending?: HTMLImageElement[];
    verifiedSource: string;
    verifiedClone: string;
};
const responsiveImages = new WeakMap<Context, ResponsiveImages>();
const MAX_REMEMBERED_URL_LENGTH = 2048;

const startsWithAuto = (value: string): boolean => /^auto[ \t\n\f\r]*(?:,|$)/i.test(value);

const usesAutomaticSizes = (image: HTMLImageElement): boolean => {
    if (image.loading !== 'lazy') return false;
    if (startsWithAuto(image.sizes)) return true;
    if (image.parentElement?.tagName === 'PICTURE') {
        for (let node = image.previousElementSibling; node; node = node.previousElementSibling) {
            if (node.tagName === 'SOURCE' && startsWithAuto(node.getAttribute('sizes') ?? '')) return true;
        }
    }
    return false;
};

export const trackResponsiveImage = (context: Context, source: HTMLImageElement, clone: HTMLImageElement): void => {
    if ((!source.srcset && source.parentElement?.tagName !== 'PICTURE') || !source.complete || !source.naturalWidth)
        return;
    const auto = usesAutomaticSizes(source);
    const url = source.currentSrc;
    if ((!auto && !isBlink()) || !/^https?:/i.test(url)) return;
    let images = responsiveImages.get(context);
    if (!images) {
        images = { selected: new WeakMap(), verifiedSource: '', verifiedClone: '' };
        responsiveImages.set(context, images);
    }
    images.selected.set(clone, { source, url });
    if (auto) (images.pending ??= []).push(clone);
};

const localRaster = (context: Context, url: string): boolean =>
    /^https?:/i.test(url) && !isSVG(url) && context.originChecker.isSameOrigin(url);

// Only ask the browser to choose between unambiguous local width
// candidates. Leave art direction, density sets and mixed origins alone.
const localWidthSet = (context: Context, image: HTMLImageElement): string | undefined => {
    let candidates = image.srcset;
    if (image.parentElement?.tagName === 'PICTURE' && image.previousElementSibling) {
        const node = image.previousElementSibling;
        if (
            node.tagName !== 'SOURCE' ||
            node.previousElementSibling ||
            node.hasAttribute('media') ||
            node.hasAttribute('type') ||
            !startsWithAuto(node.getAttribute('sizes') ?? '')
        )
            return;
        candidates = node.getAttribute('srcset') ?? '';
    }
    try {
        for (const part of candidates.split(',')) {
            const item = /^[\t\n\f\r ]*([^\s,]+)[\t\n\f\r ]+[1-9]\d*w[\t\n\f\r ]*$/.exec(part);
            if (!item?.[1]) return;
            const url = new URL(item[1], image.baseURI);
            if (url.username || url.password || !localRaster(context, url.href)) return;
        }
    } catch {
        return;
    }
    return candidates;
};

// The clone must remain eager. Changing its sizes attribute would also
// change CSS selector matching and the document retained by the caller.
const resizedImage = (
    context: Context,
    image: HTMLImageElement,
    source: HTMLImageElement
): HTMLImageElement | undefined => {
    if (!startsWithAuto(image.sizes) || displayedImage(context, image) !== source) return;
    const style = image.ownerDocument.defaultView?.getComputedStyle(image);
    if (!style?.width.endsWith('px')) return;
    let width = parseFloat(style.width);
    if (style.boxSizing === 'border-box') {
        width -=
            parseFloat(style.borderLeftWidth) +
            parseFloat(style.borderRightWidth) +
            parseFloat(style.paddingLeft) +
            parseFloat(style.paddingRight);
    }
    // Gecko and WebKit include the effective CSS zoom, but not
    // transforms, in the automatic source size. Blink can already have
    // promoted a cached candidate and will not downscale on resize.
    if (isBlink()) {
        if (width < image.naturalWidth) return;
    } else {
        width *= effectiveZoom(image);
    }
    if (!(width > 0) || width === image.naturalWidth) return;
    const candidates = localWidthSet(context, image);
    if (!candidates) return;
    if (width === source.naturalWidth) return source;
    const probe = image.ownerDocument.createElement('img');
    if (image.crossOrigin !== null) probe.crossOrigin = image.crossOrigin;
    if (image.referrerPolicy) probe.referrerPolicy = image.referrerPolicy;
    probe.sizes = width + 'px';
    probe.srcset = candidates;
    return probe;
};

// Eager loading disables sizes="auto". Compare boxes after onclone and
// before parsing or moving the target under a detached foreignObject.
// All writes are to detached probes. No layout writes between images.
export const resolveAutoSizes = (
    context: Context,
    target?: Element,
    signal?: AbortSignal,
    timeout = DEFAULT_IMAGE_TIMEOUT_MS,
    allowResize = true
): Promise<void> | undefined => {
    const images = responsiveImages.get(context);
    if (!images?.pending || signal?.aborted) return;
    let pending: Set<HTMLImageElement> | undefined;
    for (const image of images.pending) {
        // Cloning covers the whole document. Check the composed tree
        // after the hook can move images into or out of the capture.
        if (!inCapture(image, target)) {
            images.selected.delete(image);
            continue;
        }
        const match = images.selected.get(image)!;
        const a = match.source.getBoundingClientRect();
        const b = image.getBoundingClientRect();
        if (a.width > 0 && a.height > 0 && b.width > 0 && b.height > 0) {
            match.auto = true;
            if (a.width === b.width && a.height === b.height) continue;
            if (allowResize && target) {
                const next = resizedImage(context, image, match.source);
                if (next) {
                    if (next === match.source) continue;
                    match.resized = next;
                    if (!next.complete) (pending ??= new Set()).add(next);
                    continue;
                }
            }
        }
        images.selected.delete(image);
    }
    images.pending = undefined;
    return (
        pending &&
        waitForLoads(pending, timeout, signal, {
            discard: (probe) => probe.removeAttribute('srcset')
        })
    );
};

export const releaseResponsiveImages = (context: Context): void => {
    responsiveImages.delete(context);
};

const pictureAttributes = ['srcset', 'sizes', 'media', 'type', 'width', 'height'];

// Blink may promote a cached high-density candidate on the second load.
// Keep the clone's attributes and layout intact, including its natural
// size. Only use the displayed bitmap if the selection inputs still match.
const samePicture = (source: HTMLImageElement, clone: HTMLImageElement): boolean => {
    const picture = source.parentElement?.tagName === 'PICTURE';
    if (picture !== (clone.parentElement?.tagName === 'PICTURE')) return false;
    if (!picture) return true;
    let a = source.previousElementSibling;
    let b = clone.previousElementSibling;
    while (a && b) {
        if (a.tagName !== 'SOURCE' || b.tagName !== 'SOURCE') return false;
        // The foreign-object path inlines CSS on each source. Only its
        // candidate, media and sizing attributes affect image selection.
        for (const name of pictureAttributes) {
            if (a.getAttribute(name) !== b.getAttribute(name)) return false;
        }
        a = a.previousElementSibling;
        b = b.previousElementSibling;
    }
    return !a && !b;
};

export const displayedImage = (context: Context, image: HTMLImageElement): HTMLImageElement => {
    const images = responsiveImages.get(context);
    const match = images?.selected.get(image);
    if (!images || !match || !image.complete) return image;
    const current = image.currentSrc;
    if (!match.auto && match.url === current) return image;
    const { source } = match;
    if (!source.complete || source.currentSrc !== match.url) return image;
    const a = source.ownerDocument.defaultView;
    const b = image.ownerDocument.defaultView;
    if (
        !a ||
        !b ||
        a.devicePixelRatio !== b.devicePixelRatio ||
        a.innerWidth !== b.innerWidth ||
        a.innerHeight !== b.innerHeight ||
        !source.naturalWidth ||
        // Automatic sizes can change the intrinsic size even when both
        // documents selected the same URL. Only the mounted box must match.
        (match.auto
            ? source.loading !== 'lazy' || image.loading !== 'eager'
            : source.naturalWidth !== image.naturalWidth || source.naturalHeight !== image.naturalHeight) ||
        source.baseURI !== image.baseURI ||
        source.src !== image.src ||
        source.srcset !== image.srcset ||
        source.sizes !== image.sizes ||
        source.crossOrigin !== image.crossOrigin ||
        source.referrerPolicy !== image.referrerPolicy ||
        !samePicture(source, image)
    )
        return image;
    // Thumbnails can repeat the same two absolute URLs. Reuse only a
    // verified local raster pair. The image loader still checks access
    // and each image must pass its own layout and decode checks.
    if (match.url !== images.verifiedSource || current !== images.verifiedClone) {
        if (!localRaster(context, match.url) || (current !== match.url && !localRaster(context, current))) return image;
        if (match.url.length <= MAX_REMEMBERED_URL_LENGTH && current.length <= MAX_REMEMBERED_URL_LENGTH) {
            images.verifiedSource = match.url;
            images.verifiedClone = current;
        }
    }
    if (!image.naturalWidth) {
        // WebKit can report zero for a decoded bitmap when the fallback
        // uses viewport units. createPattern checks usability synchronously,
        // without drawing, reading pixels, or starting a new image request.
        if (!match.auto || !isWebKit()) return image;
        try {
            const probe = image.ownerDocument.createElement('canvas');
            probe.width = probe.height = 0;
            if (!probe.getContext('2d')?.createPattern(image, 'no-repeat')) return image;
        } catch {
            return image;
        }
    }
    const candidate = match.resized;
    if (!candidate) return source;
    return candidate.complete &&
        candidate.naturalWidth &&
        candidate.srcset &&
        localRaster(context, candidate.currentSrc)
        ? candidate
        : image;
};

// Keep a snapshot only for requests that actually time out. currentSrc
// may still name a previous bitmap when a hook replaces the request.
type ImageInputs = (string | null)[];
export type ExpiredImages = WeakMap<HTMLImageElement, ImageInputs>;

export const imageInputs = (image: HTMLImageElement): ImageInputs => {
    const inputs: ImageInputs = [
        image.baseURI,
        image.getAttribute('src'),
        image.srcset,
        image.sizes,
        image.crossOrigin,
        image.referrerPolicy
    ];
    if (image.parentElement?.tagName === 'PICTURE') {
        for (let node = image.previousElementSibling; node; node = node.previousElementSibling) {
            if (node.tagName === 'SOURCE') {
                for (const name of pictureAttributes) inputs.push(node.getAttribute(name));
            }
        }
    }
    return inputs;
};

export const sameRequest = (image: HTMLImageElement, previous: ImageInputs): boolean => {
    const next = imageInputs(image);
    return previous.length === next.length && previous.every((value, index) => value === next[index]);
};
