import type { Logger } from './logger';

// Keep this closure outside the callback's scope. A pending result
// must not retain the listener, its render context or the image cache.
const reporter = (logger: Logger, name: string) => (cause: unknown) => {
    let reason: string;
    try {
        reason = String(cause);
    } catch {
        reason = 'Unknown error';
    }
    logger.error(`${name} callback failed: ${reason}`);
};

// Reusing a pending promise can otherwise retain a rejection handler for
// every notification. A weak key never keeps the caller's promise alive.
let silentResults: WeakSet<Promise<unknown>> | undefined;

export const guardCallback = <Args extends unknown[]>(
    logger: Logger,
    logging: boolean,
    name: 'onError' | 'onProgress',
    callback: (...args: Args) => unknown,
    signal?: AbortSignal
): ((...args: Args) => void) => {
    const report = reporter(logger, name);
    return (...args) => {
        if (signal?.aborted) return;
        try {
            const result = callback(...args);
            if (result === null || (typeof result !== 'object' && typeof result !== 'function')) return;
            const promise = Promise.resolve(result);
            // Always adopt thenables independently. With logging enabled
            // preserve one diagnostic for each failed notification.
            if (logging || promise !== result) promise.catch(report);
            else if (!silentResults?.has(promise)) {
                promise.catch(report);
                (silentResults ??= new WeakSet()).add(promise);
            }
        } catch (error) {
            report(error);
        }
    };
};
