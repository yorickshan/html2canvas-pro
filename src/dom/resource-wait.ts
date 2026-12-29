import { STYLESHEET_READY_POLL_MS } from '../core/constants';
import { isImageElement } from './node-type-guards';

// One deadline and abort listener per group, even on image-heavy pages.
// Preserve the page's own onload/onerror handlers and detach ours on every exit.
export const waitForLoads = <T extends Element>(
    pending: Set<T>,
    timeoutMs: number,
    signal?: AbortSignal,
    handlers?: {
        ready?: (element: T) => boolean;
        onLoad?: (element: T) => void;
        timedOut?: (element: T) => void;
        discard?: (element: T) => void;
    }
): Promise<void> => {
    if (!pending.size) return Promise.resolve();
    return new Promise<void>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        let poll: ReturnType<typeof setInterval> | undefined;
        let done = false;
        const remove = (element: T): void => {
            pending.delete(element);
            element.removeEventListener('load', loaded);
            element.removeEventListener('error', loaded);
        };
        const finish = (): void => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            clearInterval(poll);
            signal?.removeEventListener('abort', finish);
            for (const element of pending) {
                try {
                    remove(element);
                    handlers?.discard?.(element);
                } catch (error) {
                    // Continue detaching other elements if a hook replaced a DOM method.
                    reject(error);
                }
            }
            resolve();
        };
        // Timer and event callbacks run outside the Promise executor.
        // Settle their failures here, then release the whole group.
        const guarded =
            <A extends unknown[]>(callback: (...args: A) => void) =>
            (...args: A): void => {
                if (done) return;
                try {
                    callback(...args);
                } catch (error) {
                    reject(error);
                    finish();
                }
            };
        const loaded = guarded((event: Event): void => {
            const element = event.currentTarget as T;
            // A cloned image may dispatch a queued event for its old URL
            // after a replacement request has started. In Gecko currentSrc
            // still names that old bitmap while complete is false.
            if (isImageElement(element) && !element.complete && element.currentSrc) return;
            if (event.type === 'load') handlers?.onLoad?.(element);
            remove(element);
            if (!pending.size) finish();
        });
        guarded(() => {
            for (const element of pending) {
                if (signal?.aborted) break;
                element.addEventListener('load', loaded);
                if (pending.has(element)) element.addEventListener('error', loaded);
            }
            // A clone hook can cancel synchronously inside addEventListener.
            // AbortSignal does not replay an abort that already happened.
            if (signal?.aborted || done) return finish();
            signal?.addEventListener('abort', finish, { once: true });
            if (timeoutMs > 0) {
                timer = setTimeout(
                    guarded(() => {
                        if (handlers?.timedOut) pending.forEach(handlers.timedOut);
                        finish();
                    }),
                    timeoutMs
                );
            }
            const ready = handlers?.ready;
            if (ready) {
                // An @import can finish without a load event on its parent.
                poll = setInterval(
                    guarded(() => {
                        for (const element of pending) {
                            if (ready(element)) remove(element);
                        }
                        if (!pending.size) finish();
                    }),
                    STYLESHEET_READY_POLL_MS
                );
            }
        })();
    });
};
