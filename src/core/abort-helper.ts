/**
 * AbortSignal helper utilities.
 */

/**
 * Throw a DOMException if the given AbortSignal is already aborted.
 * Used at checkpoints throughout the rendering pipeline to support
 * cancellable renders.
 *
 * @param signal - The AbortSignal to check. If undefined or not aborted, this is a no-op.
 * @throws {DOMException} With name 'AbortError' if the signal has been aborted.
 */
export const throwIfAborted = (signal?: AbortSignal): void => {
    if (signal?.aborted) {
        throw new DOMException('The operation was aborted.', 'AbortError');
    }
};

/** Stop waiting immediately on cancellation. Always observe the underlying
 * promise and release the listener, even if the underlying work never settles. */
export const waitWithAbort = <T>(work: Promise<T>, signal?: AbortSignal): Promise<T> => {
    if (!signal) return work;
    return new Promise<T>((resolve, reject) => {
        const onAbort = () => reject(new DOMException('The operation was aborted.', 'AbortError'));
        const cleanup = () => signal.removeEventListener('abort', onAbort);
        work.then(
            (value) => {
                cleanup();
                resolve(value);
            },
            (error) => {
                cleanup();
                reject(error);
            }
        );
        if (signal.aborted) onAbort();
        else signal.addEventListener('abort', onAbort, { once: true });
    });
};
