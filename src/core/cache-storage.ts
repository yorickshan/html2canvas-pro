import { ImageLoader, type ImagePolicy } from './image-loader';
import { errorDetails } from './util';
import { Context } from './context';
import { throwIfAborted, waitWithAbort } from './abort-helper';
import { DEFAULT_IMAGE_CACHE_SIZE, MAX_IMAGE_CACHE_SIZE, RESOURCE_KEY_LOG_LENGTH } from './constants';

export interface ResourceOptions {
    imageTimeout: number;
    useCORS: boolean;
    allowTaint: boolean;
    proxy?: string;
    customIsSameOrigin?: (this: void, src: string, oldFn: (src: string) => boolean) => boolean | Promise<boolean>;
    /**
     * Maximum number of images retained between renders. Defaults to 100.
     * Active renders may temporarily retain more until painting completes.
     */
    maxCacheSize?: number;
}

interface CacheEntry {
    value: Promise<HTMLImageElement | HTMLCanvasElement | undefined>;
    state: 'loading' | 'loaded' | 'failed';
    waiters?: Set<() => void>;
    // Only signal-bound preloads can be cancelled. A direct consumer of
    // the same URL pins the request until it settles or times out.
    controller?: AbortController;
}

interface CacheStore {
    entries: Map<string, CacheEntry>;
    renders: number;
    users?: Set<string> | Map<string, number>;
    // Only unclaimed work counts here. A finished render can still pin
    // a failed URL for painting without needing a later retry.
    queues?: Set<Set<string>>;
}

// A CSS background may register the same URL before an <img>. The
// deferred loader needs the explicit policy when a worker claims it.
// Do not retain DOM nodes or store attributes on a shared cache entry.
const imagePolicies = new WeakMap<Context, Map<string, ImagePolicy>>();

export const recordImagePolicy = (context: Context, url: string, image: HTMLImageElement): void => {
    const cors = image.crossOrigin;
    const anonymous = cors === 'anonymous' || cors === '';
    const policy = image.referrerPolicy;
    if ((!policy && !anonymous) || !/^https?:/i.test(url)) return;
    const referrerPolicy =
        policy === 'no-referrer' || policy === 'same-origin' || policy === 'strict-origin' || policy === 'origin'
            ? policy
            : '';
    if (!anonymous && !referrerPolicy) return;
    let policies = imagePolicies.get(context);
    if (!policies) imagePolicies.set(context, (policies = new Map()));
    const previous = policies.get(url);
    // Conflicting restrictions on a single request must not cause
    // either element to send more referrer information.
    const saved = previous?.referrerPolicy;
    policies.set(url, {
        referrerPolicy: saved && referrerPolicy && referrerPolicy !== saved ? 'no-referrer' : saved || referrerPolicy,
        anonymous: anonymous || !!previous?.anonymous
    });
};

export class Cache {
    private get _cache(): Map<string, CacheEntry> {
        return this.store.entries;
    }
    private readonly store: CacheStore;
    private readonly maxSize: number;
    private loader?: ImageLoader;
    private readonly observed = new WeakSet<CacheEntry>();
    // A URL waiting for a worker must be protected even if another capture
    // loads it first. Never keep a reference to another render's context.
    private retained?: Set<string>;
    private holds = 0;
    // A retry can replace an entry in the shared store before a previous
    // render paints. Only failed loads need a render-local snapshot.
    private renderFailures?: Map<string, CacheEntry>;
    // Registering an image is synchronous. match() exposes the actual load.
    private static readonly registered = /* @__PURE__ */ Promise.resolve();

    /** When true, addImage() collects URLs without starting loads. */
    private _deferMode = false;
    /** Unique URLs awaiting preload. */
    private _collectedUrls = new Set<string>();
    // Concurrent renders share entries and eviction protection. Each render
    // keeps its own deferred URLs, progress, logger and error callback.
    forContext(context: Context): Cache {
        return new Cache(context, this._options, this.store);
    }

    retainForRender(): () => void {
        // Nested holds on one view share its queue and lifetime.
        const retained = (this.retained ??= this.register(this._collectedUrls));
        this.holds++;
        let released = false;
        return () => {
            if (released) return;
            released = true;
            if (--this.holds) return;
            // A parse failure can skip preloadAll entirely.
            this._deferMode = false;
            this._collectedUrls.clear();
            this.renderFailures = undefined;
            imagePolicies.delete(this.context);
            this.retained = undefined;
            this.release(retained);
        };
    }

    constructor(
        private readonly context: Context,
        private readonly _options: ResourceOptions,
        store = { entries: new Map<string, CacheEntry>(), renders: 0 }
    ) {
        this.store = store;
        // Default cache size: 100 items
        this.maxSize = _options.maxCacheSize ?? DEFAULT_IMAGE_CACHE_SIZE;

        if (!Number.isInteger(this.maxSize) || this.maxSize < 1) {
            throw new Error('Cache maxSize must be at least 1');
        }

        if (this.maxSize > MAX_IMAGE_CACHE_SIZE) {
            this.context.logger.warn(
                `Cache maxSize ${this.maxSize} is very large and may cause memory issues. ` +
                    `Consider using a smaller value (recommended: 100-1000).`
            );
        }
    }

    /**
     * Enter defer mode: subsequent addImage() calls only collect URLs.
     * Call preloadAll() to exit defer mode and load the queue.
     */
    startDefer(): void {
        this._deferMode = true;
    }

    /**
     * Exit defer mode and load all collected URLs in parallel, respecting
     * an optional concurrency cap to avoid overwhelming the browser's network
     * stack (default: 10 concurrent loads).
     * After this call returns, all images are either loaded (cache hit) or
     * failed (logged and reported via onError). Subsequent cache.match()
     * calls return immediately.
     *
     * @param concurrency - Max concurrent image loads (1–100, default 10).
     * @param onProgress - Called before the first load, once per group of
     *   `concurrency` settled loads, and after any remaining images.
     * @param signal - Stops scheduling and waiting for further images.
     */
    async preloadAll(
        concurrency = 10,
        onProgress?: (loaded: number, total: number) => void,
        signal?: AbortSignal
    ): Promise<void> {
        this._deferMode = false;
        const urls = this._collectedUrls;
        const total = urls.size;
        if (total) this._collectedUrls = new Set();
        throwIfAborted(signal);
        if (!total) return;

        const limit = Math.max(1, Math.min(Math.floor(concurrency) || 1, 100));
        this.context.logger.debug(`Preloading ${total} image(s) with concurrency ${limit}`);
        // Workers share one iterator. Removing each claimed URL lets
        // overlapping captures see exactly which images are still queued.
        const next = urls.values();
        let settled = 0;
        let active = true;
        const pending = signal ? new Map<CacheEntry, { src: string; resume: () => void }>() : undefined;
        // Keep every slot busy. A slow request should occupy only its own
        // slot, even if it was the first URL encountered in the DOM.
        const worker = async (): Promise<void> => {
            while (active && !signal?.aborted) {
                const item = next.next();
                if (item.done) return;
                const src = item.value;
                urls.delete(src);
                const entry = this.getOrLoad(src, signal);
                if (pending && entry.state === 'loading') {
                    // One abort listener covers the entire batch. Each pending
                    // request can independently release a cancelled worker.
                    await new Promise<void>((resume) => {
                        (entry.waiters ??= new Set()).add(resume);
                        pending.set(entry, { src, resume });
                    });
                    pending.delete(entry);
                    if (!active || signal?.aborted) return;
                }
                // Even a cache hit yields so progress and cancellation can
                // interleave with a long queue.
                if (entry.state === 'loaded') await entry.value;
                else await this.observe(src, entry, signal);
                if (!active || signal?.aborted) return;
                settled++;
                if (settled % limit === 0 || settled === total) onProgress?.(settled, total);
            }
        };

        // Standalone preloads also need eviction protection. In-flight
        // loads may still be needed by another render after cancellation.
        const batch = this.retained ? undefined : this.register(urls);
        if (total > limit) (this.store.queues ??= new Set()).add(urls);
        try {
            onProgress?.(0, total);
            throwIfAborted(signal);
            const workers = Array.from({ length: Math.min(limit, total) }, worker);
            await waitWithAbort(Promise.all(workers), signal);
            throwIfAborted(signal);
        } finally {
            active = false;
            // Another worker may have left a request for this queue.
            // Release it even if we never got a slot to install a waiter.
            if (this.store.queues?.delete(urls)) {
                for (const src of urls) this.abortUnused(src, this._cache.get(src));
            }
            pending?.forEach(({ src, resume }, entry) => {
                entry.waiters?.delete(resume);
                resume();
                this.abortUnused(src, entry);
            });
            if (batch) this.release(batch);
        }
    }

    private abortUnused(src: string, entry?: CacheEntry): void {
        if (!entry?.controller || entry.waiters?.size) return;
        if (this._cache.get(src) === entry) {
            // A second capture may need the image but still be waiting for
            // a worker. Only the entry currently in the cache can be shared.
            const { queues } = this.store;
            if (queues) {
                for (const queue of queues) if (queue.has(src)) return;
            }
            this._cache.delete(src);
        }
        entry.controller.abort();
    }

    addImage(src: string): Promise<void> {
        this.retain(src, this.retained);
        if (this._deferMode) this._collectedUrls.add(src);
        else {
            const entry = this.getOrLoad(src);
            if (entry.state !== 'loaded' && !this.observed.has(entry)) void this.observe(src, entry);
        }
        return Cache.registered;
    }

    private getOrLoad(src: string, signal?: AbortSignal): CacheEntry {
        const failed = this.renderFailures?.get(src);
        if (failed) {
            // A previous failure in this render takes precedence. No worker
            // will subscribe to a retry left for this URL by another render.
            this.abortUnused(src, this._cache.get(src));
            return failed;
        }
        let entry = this._cache.get(src);
        // Paint sites in this render must still see the rejected promise.
        // A later render sharing the store can retry a transient failure.
        if (!entry || (entry.state === 'failed' && !this.observed.has(entry))) {
            const controller = signal ? new AbortController() : undefined;
            this.loader ??= new ImageLoader(this.context, this._options);
            entry = this.set(src, this.loader.load(src, controller, imagePolicies.get(this.context)?.get(src)));
            entry.controller = controller;
        } else {
            if (!signal) entry.controller = undefined;
            this.touch(src, entry);
        }

        return entry;
    }

    private async observe(src: string, entry: CacheEntry, signal?: AbortSignal): Promise<void> {
        const first = !this.observed.has(entry);
        if (first) this.observed.add(entry);
        try {
            await entry.value;
        } catch (error) {
            if (!first || signal?.aborted) return;
            if (this.retained) (this.renderFailures ??= new Map()).set(src, entry);
            const { message: reason } = errorDetails(error);
            const message = `Failed to load image ${src.substring(0, RESOURCE_KEY_LOG_LENGTH)}: ${reason}`;
            this.context.logger.error(message);
            this.context.onError?.(new Error(message));
        }
    }

    match(src: string): Promise<HTMLImageElement | HTMLCanvasElement | undefined> | undefined {
        const failed = this.renderFailures?.get(src);
        if (failed) return failed.value;
        const entry = this._cache.get(src);
        if (entry) {
            entry.controller = undefined;
            this.touch(src, entry);
            this.retain(src, this.retained);
            return entry.value;
        }
        return undefined;
    }

    /**
     * Map insertion order tracks global LRU. An idle insert normally
     * evicts just the first key. Overlapping renders can pin older keys.
     */
    private set(key: string, value: CacheEntry['value']): CacheEntry {
        // Track settlement once per request. A direct match() can outlive
        // every preloader and a later render must still be able to retry.
        const entry: CacheEntry = { value, state: 'loading' };
        const settle = (state: 'loaded' | 'failed') => {
            entry.state = state;
            entry.controller = undefined;
            entry.waiters?.forEach((resume) => resume());
            entry.waiters = undefined;
        };
        value.then(
            () => settle('loaded'),
            () => settle('failed')
        );
        this.touch(key, entry);
        if (this._cache.size > this.maxSize && !this.store.users?.has(key)) this.trim();
        return entry;
    }

    private touch(key: string, entry: CacheEntry): void {
        this._cache.delete(key);
        this._cache.set(key, entry);
    }

    private register(initial: Iterable<string>): Set<string> {
        const urls = new Set<string>();
        const { users } = this.store;
        // A single capture needs only its own URL set. Create shared
        // reference counts when a second capture starts.
        if (!users) this.store.users = urls;
        else if (users instanceof Set) {
            const counts = new Map<string, number>();
            for (const src of users) counts.set(src, 1);
            this.store.users = counts;
        }
        this.store.renders++;
        for (const src of initial) this.retain(src, urls);
        return urls;
    }

    private retain(src: string, entries?: Set<string>): void {
        if (!entries) return;
        const { users } = this.store;
        if (users instanceof Map && !entries.has(src)) users.set(src, (users.get(src) ?? 0) + 1);
        entries.add(src);
    }

    private release(entries: Set<string>): void {
        const { users } = this.store;
        this.store.renders--;
        if (!this.store.renders) this.store.users = undefined;
        else if (users instanceof Map) {
            for (const src of entries) {
                const count = users.get(src) ?? 0;
                if (count > 1) users.set(src, count - 1);
                else users.delete(src);
            }
        }
        entries.clear();
        this.trim();
    }

    private trim(): void {
        let excess = this._cache.size - this.maxSize;
        if (excess <= 0) return;

        // A slow render must not suspend eviction for every other capture.
        // Only count idle entries against the limit. Keep global LRU order
        // so the final release also evicts the least recently used images.
        const { users } = this.store;
        // A registered URL may not be cached yet, or may have been cleared.
        if (users?.size) {
            for (const src of this._cache.keys()) {
                if (users.has(src) && --excess === 0) return;
            }
        }
        for (const src of this._cache.keys()) {
            if (users?.has(src)) continue;
            this._cache.delete(src);
            if (--excess === 0) return;
        }
    }

    /**
     * Get cache size
     */
    size(): number {
        return this._cache.size;
    }

    /**
     * Get max cache size
     */
    getMaxSize(): number {
        return this.maxSize;
    }

    /**
     * Clear all cache entries
     */
    clear(): void {
        this.renderFailures?.clear();
        // Queued consumers can no longer pick up a removed request.
        if (this.store.queues?.size) {
            for (const entry of this._cache.values()) {
                if (!entry.waiters?.size) entry.controller?.abort();
            }
        }
        this._cache.clear();
    }

    keys(): Promise<string[]> {
        return Promise.resolve(Array.from(this._cache.keys()));
    }
}
