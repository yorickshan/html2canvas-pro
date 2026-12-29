import { throwIfAborted, waitWithAbort } from '../../core/abort-helper';
import { RESOURCE_KEY_LOG_LENGTH } from '../../core/constants';
import type { Context } from '../../core/context';

export type ImageSource = HTMLImageElement | HTMLCanvasElement;

// The cache owns the image, its load and the onError notification. A paint
// operation can stop waiting without cancelling another capture's request.
export async function readCachedImage(
    context: Context,
    url: string,
    usage: string,
    signal?: AbortSignal
): Promise<ImageSource | undefined> {
    throwIfAborted(signal);
    try {
        const work = context.cache.match(url);
        if (work) return await waitWithAbort(work, signal);
    } catch {
        throwIfAborted(signal);
        context.logger.error(`Error loading ${usage} ${url.slice(0, RESOURCE_KEY_LOG_LENGTH)}`);
    }
}
