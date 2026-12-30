/**
 * AbortSignal helper utilities.
 */

export const abortError = (): DOMException => new DOMException('The operation was aborted.', 'AbortError');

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
        throw abortError();
    }
};

// A pending Promise retains each .then() pair until it settles. Many
// captures can wait for the same image, font set or custom origin check.
// Keep one subscription and detach individual callers as they cancel.
type Subscriber = (fulfilled: boolean, result: unknown) => void;
const pending = new WeakMap<object, Set<Subscriber>>();

const waitersFor = (work: object): Set<Subscriber> => {
    const active = pending.get(work);
    if (active) return active;
    // Promise.resolve creates a fresh wrapper for subclasses and other
    // realms. Index the original result before adopting its value.
    const promise = Promise.resolve(work);
    const waiters = new Set<Subscriber>();
    pending.set(work, waiters);
    const settle = (fulfilled: boolean, result: unknown) => {
        pending.delete(work);
        for (const resume of waiters) resume(fulfilled, result);
    };
    promise.then(
        (value) => settle(true, value),
        (reason) => settle(false, reason)
    );
    return waiters;
};

// Image errors and cancellation can both end a load before decode()
// settles. Let the loader release its handlers on either path.
export const observeSettlement = (work: Promise<unknown>, resume: Subscriber): (() => void) => {
    const waiters = waitersFor(work);
    waiters.add(resume);
    return () => {
        waiters.delete(resume);
    };
};

/** Stop waiting without cancelling the underlying work. */
export const waitWithAbort = <T>(work: Promise<T>, signal?: AbortSignal): Promise<T> => {
    return signal ? waitForResult(work, signal) : work;
};

/** Allow hooks to return a value or an existing promise from any realm. */
export const waitForResult = <T>(work: T | Promise<T>, signal?: AbortSignal): Promise<T> => {
    if (!signal || work === null || (typeof work !== 'object' && typeof work !== 'function')) {
        return Promise.resolve(work);
    }
    return new Promise<T>((resolve, reject) => {
        const waiters = waitersFor(work);
        const resume: Subscriber = (fulfilled, result) => {
            signal.removeEventListener('abort', onAbort);
            // This subscriber belongs to the original work, which resolves to T.
            if (fulfilled) resolve(result as T);
            else reject(result);
        };
        const onAbort = () => {
            if (waiters.delete(resume)) signal.removeEventListener('abort', onAbort);
            reject(abortError());
        };
        if (signal.aborted) onAbort();
        else {
            waiters.add(resume);
            signal.addEventListener('abort', onAbort, { once: true });
        }
    });
};
