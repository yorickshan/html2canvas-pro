import type { Context } from '../core/context';
import type { CloneConfigurations } from './document-cloner';
import { isVideoElement } from './node-type-guards';

// Keep the layout distinction without adding selector-visible attributes
// or retaining a video, a decoded frame or its document after a capture.
const videoFrames = new WeakSet<HTMLCanvasElement>();
export const isVideoFrame = (canvas: HTMLCanvasElement): boolean => videoFrames.has(canvas);

// Keep layout and selectors intact even outside the captured subtree.
// A caller hook may move any node into the capture, and contains() alone
// cannot account for assigned slots or other shadow boundaries.
export const needsBitmap = (target: HTMLElement, source: HTMLElement, options: CloneConfigurations): boolean =>
    !options.temporaryCanvases ||
    target.contains(source) ||
    target.getRootNode() !== target.ownerDocument ||
    source.getRootNode() !== source.ownerDocument;

export const inlineBitmap = (canvas: HTMLCanvasElement, context: Context): HTMLImageElement | undefined => {
    try {
        const data = canvas.toDataURL();
        if (data === 'data:,') return;
        const img = canvas.ownerDocument.createElement('img');
        img.src = data;
        return img;
    } catch {
        context.logger.info('Unable to inline canvas contents', canvas);
    }
};

export const copyBitmap = (
    source: HTMLVideoElement | HTMLCanvasElement,
    clone: HTMLCanvasElement,
    context: Context,
    options: CloneConfigurations
): HTMLCanvasElement => {
    if (!clone.width || !clone.height) return clone;
    try {
        // Asking the source for a context would permanently select 2D on
        // an unused canvas and throws on an OffscreenCanvas placeholder.
        const ctx = clone.getContext('2d');
        if (ctx) {
            ctx.drawImage(source, 0, 0);
            // Origin cleanliness applies to the entire bitmap. Check the
            // copy without allocating a second full-size RGBA buffer.
            if (!options.allowTaint) ctx.getImageData(0, 0, 1, 1);
            if (isVideoElement(source)) videoFrames.add(clone);
            options.temporaryCanvases?.push(clone);
        }
    } catch {
        context.logger.info('Unable to copy bitmap contents', source);
        // Discard the tainted backing store. Preserve the exact width
        // attribute (including its absence) for attribute selectors.
        const blank = clone.cloneNode(false) as HTMLCanvasElement;
        clone.width = 0;
        return blank;
    }
    return clone;
};

// HTML does not expose the "show poster" flag. Avoid replacing a paused
// or previously played frame with its poster just because it is at time 0.
export const initialPoster = (video: HTMLVideoElement): HTMLImageElement | undefined => {
    if (
        video.getAttribute('poster')?.trim() &&
        (video.readyState < video.HAVE_CURRENT_DATA ||
            (video.paused && video.currentTime === 0 && !video.played.length))
    ) {
        const img = video.ownerDocument.createElement('img');
        img.src = video.poster;
        return img;
    }
};
