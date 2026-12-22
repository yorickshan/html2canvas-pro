import { FEATURES } from './features';
import { at } from './util';
import { Context } from './context';
import { throwIfAborted, waitWithAbort } from './abort-helper';
import {
    DEFAULT_IMAGE_CACHE_SIZE,
    DEFAULT_IMAGE_TIMEOUT_MS,
    INLINE_IMAGE_RESOLVE_DELAY_MS,
    MAX_IMAGE_CACHE_SIZE,
    RESOURCE_KEY_LOG_LENGTH
} from './constants';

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
    failed?: boolean;
    // Only signal-bound preloads can be cancelled. A direct consumer of
    // the same URL pins the request until it settles or times out.
    pending?: { controller: AbortController; consumers: number };
}

export class Cache {
    private get _cache(): Map<string, CacheEntry> {
        return this.store.entries;
    }
    private readonly maxSize: number;
    private readonly observed = new WeakSet<CacheEntry>();
    // Registering an image is synchronous. match() exposes the actual load.
    private static readonly registered = Promise.resolve();

    /** When true, addImage() collects URLs without starting loads. */
    private _deferMode = false;
    /** Unique URLs awaiting preload. */
    private readonly _collectedUrls = new Set<string>();
    // Concurrent renders share entries and eviction protection. Each render
    // keeps its own deferred URLs, progress, logger and error callback.
    forContext(context: Context): Cache {
        return new Cache(context, this._options, this.store);
    }

    retainForRender(): () => void {
        this.store.renders++;
        let released = false;
        return () => {
            if (released) return;
            released = true;
            // A parse failure can skip preloadAll entirely.
            this._deferMode = false;
            this._collectedUrls.clear();
            this.store.renders--;
            this.trim();
        };
    }

    constructor(
        private readonly context: Context,
        private readonly _options: ResourceOptions,
        private readonly store = { entries: new Map<string, CacheEntry>(), renders: 0 }
    ) {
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
        const urls = Array.from(this._collectedUrls);
        this._collectedUrls.clear();
        throwIfAborted(signal);
        if (urls.length === 0) return;

        const limit = Math.max(1, Math.min(Math.floor(concurrency) || 1, 100));
        this.context.logger.debug(`Preloading ${urls.length} image(s) with concurrency ${limit}`);
        let next = 0;
        let settled = 0;
        let active = true;
        const pending = signal ? new Map<CacheEntry, string>() : undefined;
        // Keep every slot busy. A slow request should occupy only its own
        // slot, even if it was the first URL encountered in the DOM.
        const worker = async (): Promise<void> => {
            while (active && !signal?.aborted && next < urls.length) {
                const src = at(urls, next++);
                const entry = this.getOrLoad(src, signal);
                if (pending && entry.pending) {
                    entry.pending.consumers++;
                    pending.set(entry, src);
                }
                try {
                    await entry.value;
                } catch {
                    // Failures are reported once per render by getOrLoad.
                } finally {
                    pending?.delete(entry);
                }
                if (!active || signal?.aborted) return;
                settled++;
                if (settled % limit === 0 || settled === urls.length) onProgress?.(settled, urls.length);
            }
        };

        // Standalone preloads also need eviction protection. In-flight
        // loads may still be needed by another render after cancellation.
        this.store.renders++;
        try {
            onProgress?.(0, urls.length);
            throwIfAborted(signal);
            const workers = Array.from({ length: Math.min(limit, urls.length) }, worker);
            await waitWithAbort(Promise.all(workers), signal);
        } finally {
            active = false;
            // A cancelled render can release its requests immediately,
            // even if imageTimeout is disabled. Never cancel a shared load.
            pending?.forEach((src, entry) => {
                if (entry.pending && --entry.pending.consumers === 0) {
                    if (this._cache.get(src) === entry) this._cache.delete(src);
                    entry.pending.controller.abort();
                }
            });
            this.store.renders--;
            this.trim();
        }
    }

    addImage(src: string): Promise<void> {
        if (this.has(src) || isRenderable(src)) {
            if (this._deferMode) this._collectedUrls.add(src);
            else this.getOrLoad(src);
        }
        return Cache.registered;
    }

    private getOrLoad(src: string, signal?: AbortSignal): CacheEntry {
        let entry = this._cache.get(src);
        // Paint sites in this render must still see the rejected promise.
        // A later render sharing the store can retry a transient failure.
        if (!entry || (entry.failed && !this.observed.has(entry))) {
            const controller = signal ? new AbortController() : undefined;
            entry = this.set(src, this.loadWithTimeout(src, controller));
            if (controller) entry.pending = { controller, consumers: 0 };
        } else {
            if (!signal) entry.pending = undefined;
            this.touch(src, entry);
        }

        if (!this.observed.has(entry)) {
            this.observed.add(entry);
            entry.value.then(
                () => {
                    entry.pending = undefined;
                },
                (error) => {
                    entry.pending = undefined;
                    entry.failed = true;
                    if (signal?.aborted) return;
                    const reason = error instanceof Error ? error.message : String(error);
                    const message = `Failed to load image ${src.substring(0, RESOURCE_KEY_LOG_LENGTH)}: ${reason}`;
                    this.context.logger.error(message);
                    this.context.onError?.(new Error(message));
                }
            );
        }
        return entry;
    }

    private loadWithTimeout(src: string, request?: AbortController): Promise<HTMLImageElement | undefined> {
        const timeoutMs = this._options.imageTimeout ?? DEFAULT_IMAGE_TIMEOUT_MS;
        const controller = request ?? (timeoutMs > 0 ? new AbortController() : undefined);
        const load = this.loadImage(src, controller?.signal);
        // A custom origin check can be an arbitrary promise. Stop waiting
        // for it even when the caller's callback does not itself support abort.
        const result = request ? waitWithAbort(load, request.signal) : load;
        if (timeoutMs <= 0) return result;

        let timer: ReturnType<typeof setTimeout>;
        const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
                reject(new Error(`Timed out (${timeoutMs}ms) loading image`));
                controller?.abort();
            }, timeoutMs);
        });
        return Promise.race([result, timeout]).finally(() => clearTimeout(timer));
    }

    match(src: string): Promise<HTMLImageElement | HTMLCanvasElement | undefined> | undefined {
        const entry = this._cache.get(src);
        if (entry) {
            entry.pending = undefined;
            this.touch(src, entry);
            return entry.value;
        }
        return undefined;
    }

    /**
     * Set a value in cache with LRU eviction (O(1) via Map insertion order).
     * Map preserves insertion order; delete+set on access moves items to the end.
     * The first key in Map.keys() is always the least recently used.
     */
    private set(key: string, value: CacheEntry['value']): CacheEntry {
        const entry = { value };
        this.touch(key, entry);
        this.trim();
        return entry;
    }

    private touch(key: string, entry: CacheEntry): void {
        this._cache.delete(key);
        this._cache.set(key, entry);
    }

    private trim(): void {
        if (this.store.renders) return;
        while (this._cache.size > this.maxSize) {
            const oldest = this._cache.keys().next();
            if (oldest.done) break;
            this._cache.delete(oldest.value);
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
        this._cache.clear();
    }

    private async loadImage(key: string, signal?: AbortSignal): Promise<HTMLImageElement | undefined> {
        const inline = isInlineImage(key);
        const blob = isBlobImage(key);
        const isSameOrigin =
            typeof this._options.customIsSameOrigin === 'function'
                ? await this._options.customIsSameOrigin(key, (src) => this.context.originChecker.isSameOrigin(src))
                : !inline && this.context.originChecker.isSameOrigin(key);
        throwIfAborted(signal);

        // With allowTaint disabled (the default), a cross-origin image is safe to
        // draw only when the server sends CORS headers. Instead of skipping such
        // images outright, still ATTEMPT a CORS load: it succeeds for CORS-enabled
        // hosts (CDNs, avatar services, picsum, ...) and fails cleanly for hosts
        // without CORS headers, where the image is skipped exactly as before
        // (issue #229). An explicit proxy takes precedence so existing setups
        // that rely on proxying keep working.
        const remote = !isSameOrigin && !inline && !blob;
        const hasProxy = typeof this._options.proxy === 'string' && this._options.proxy.length > 0;
        const canAttemptCors = !this._options.allowTaint && !hasProxy;
        const useCORS = remote && (this._options.useCORS || canAttemptCors) && FEATURES.SUPPORT_CORS_IMAGES;
        const useProxy = remote && hasProxy && !useCORS;
        if (remote && !this._options.allowTaint && !useProxy && !useCORS) return;

        const src = useProxy ? await this.proxy(key, signal) : key;
        throwIfAborted(signal);
        this.context.logger.debug(`Added image ${key.substring(0, RESOURCE_KEY_LOG_LENGTH)}`);

        // Allocate the image in the configured window's realm when available
        // so multi-window captures do not depend on the global constructor.
        const imageConstructor = (this.context.config.window as Window & { Image?: typeof Image }).Image ?? Image;

        const img = new imageConstructor();
        let fallback: ReturnType<typeof setTimeout> | undefined;
        let cancel: (() => void) | undefined;
        try {
            return await new Promise<HTMLImageElement>((resolve, reject) => {
                cancel = () => {
                    img.removeAttribute?.('src');
                    reject(new DOMException('The image load was aborted.', 'AbortError'));
                };
                signal?.addEventListener('abort', cancel, { once: true });
                let decoding = false;
                const ready = () => {
                    if (decoding) return;
                    if (typeof img.decode !== 'function') {
                        resolve(img);
                        return;
                    }
                    // WebKit can fire load with non-zero dimensions before the
                    // bitmap is drawable. Both cached and fresh images must
                    // wait for decoding, even if load races the initial check.
                    decoding = true;
                    Promise.resolve()
                        .then(() => img.decode())
                        .then(
                            () => resolve(img),
                            () =>
                                reject(new Error(`Failed to decode image ${src.substring(0, RESOURCE_KEY_LOG_LENGTH)}`))
                        );
                };
                img.onload = ready;
                img.onerror = reject;
                if (isInlineBase64Image(src) || useCORS) img.crossOrigin = 'anonymous';
                img.src = src;
                if (img.complete) {
                    if (typeof img.decode === 'function') ready();
                    else fallback = setTimeout(ready, INLINE_IMAGE_RESOLVE_DELAY_MS);
                }
            });
        } finally {
            img.onload = img.onerror = null;
            if (fallback !== undefined) clearTimeout(fallback);
            if (cancel) signal?.removeEventListener('abort', cancel);
        }
    }

    private has(key: string): boolean {
        return this._cache.has(key);
    }

    keys(): Promise<string[]> {
        return Promise.resolve(Array.from(this._cache.keys()));
    }

    private proxy(src: string, signal?: AbortSignal): Promise<string> {
        const proxy = this._options.proxy?.replace(/#.*$/, '');
        if (!proxy) throw new Error('No proxy defined');
        const key = src.substring(0, RESOURCE_KEY_LOG_LENGTH);

        const response = new Promise<Blob>((resolve, reject) => {
            const xhr = new XMLHttpRequest();
            const abort = () => xhr.abort();
            xhr.onloadend = () => signal?.removeEventListener('abort', abort);
            xhr.onabort = () => reject(new DOMException('The proxy request was aborted.', 'AbortError'));
            xhr.onload = () => {
                if (xhr.status === 200) resolve(xhr.response as Blob);
                else reject(`Failed to proxy resource ${key} with status code ${xhr.status}`);
            };
            xhr.onerror = reject;
            const queryString = proxy.includes('?') ? '&' : '?';
            // The responseType query parameter is part of the proxy server
            // contract (tests/proxy.cjs and the upstream html2canvas proxy).
            xhr.open('GET', `${proxy}${queryString}url=${encodeURIComponent(src)}&responseType=blob`);
            xhr.responseType = 'blob';
            if (this._options.imageTimeout) {
                const timeout = this._options.imageTimeout;
                xhr.timeout = timeout;
                xhr.ontimeout = () => reject(`Timed out (${timeout}ms) proxying ${key}`);
            }
            xhr.send();
            signal?.addEventListener('abort', abort, { once: true });
        });

        // A missing or invalid blob can throw synchronously during reading.
        // Run that step in a promise so the cache observes the failure too.
        return response.then(
            (blob) =>
                new Promise<string>((resolve, reject) => {
                    throwIfAborted(signal);
                    const reader = new FileReader();
                    const abort = () => reader.abort();
                    reader.onloadend = () => signal?.removeEventListener('abort', abort);
                    reader.onabort = () => reject(new DOMException('The proxy response was aborted.', 'AbortError'));
                    reader.onload = () => resolve(reader.result as string);
                    reader.onerror = () => reject(reader.error);
                    reader.readAsDataURL(blob);
                    signal?.addEventListener('abort', abort, { once: true });
                })
        );
    }
}

const INLINE_SVG = /^data:image\/svg\+xml/i;
const INLINE_BASE64 = /^data:image\/[^,]*;base64,/i;
const INLINE_IMG = /^data:image\//i;

const isRenderable = (src: string): boolean => isBlobImage(src) || !isSVG(src) || FEATURES.SUPPORT_SVG_DRAWING;
const isInlineImage = (src: string): boolean => INLINE_IMG.test(src);
const isInlineBase64Image = (src: string): boolean => INLINE_BASE64.test(src);
const isBlobImage = (src: string): boolean => /^blob:/i.test(src);

const isSVG = (src: string): boolean =>
    INLINE_SVG.test(src) || (!isInlineImage(src) && /^[^?#]*\.svg(?:[?#]|$)/i.test(src));
