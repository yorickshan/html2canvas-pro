import { deepStrictEqual, fail } from 'assert';
import { expect, vi } from 'vitest';
import { FEATURES } from '../features';
import { Cache } from '../cache-storage';
import { Context } from '../context';
import { Bounds } from '../../css/layout/bounds';
import { Html2CanvasConfig } from '../../config';

const proxy = 'http://example.com/proxy';

const createMockContext = (origin: string, opts = {}) => {
    const mockWindow = {
        location: {
            href: origin
        },
        document: {
            createElement(_name: string) {
                let _href = '';
                return {
                    set href(value: string) {
                        _href = value;
                    },
                    get href() {
                        return _href;
                    },
                    get protocol() {
                        return new URL(_href).protocol;
                    },
                    get hostname() {
                        return new URL(_href).hostname;
                    },
                    get port() {
                        return new URL(_href).port;
                    }
                };
            }
        }
    };

    const config = new Html2CanvasConfig({ window: mockWindow as Window });

    return new Context(
        {
            logging: false,
            imageTimeout: 0,
            useCORS: false,
            allowTaint: false,
            proxy,
            ...opts
        },
        new Bounds(0, 0, 0, 0),
        config
    );
};

const images: ImageMock[] = [];
const xhr: XMLHttpRequestMock[] = [];
const sleep = async (timeout: number) => await new Promise((resolve) => setTimeout(resolve, timeout));

class ImageMock {
    src?: string;
    crossOrigin?: string;
    onload?: () => void;
    onerror?: (error?: Error) => void;
    constructor() {
        images.push(this);
    }
}

class XMLHttpRequestMock {
    sent: boolean;
    status: number;
    timeout: number;
    method?: string;
    url?: string;
    response?: string | Blob;
    onload?: () => void;
    ontimeout?: () => void;
    onabort?: () => void;
    onloadend?: () => void;
    aborted = false;

    abort() {
        this.aborted = true;
        this.onabort?.();
        this.onloadend?.();
    }

    constructor() {
        this.sent = false;
        this.status = 500;
        this.timeout = 5000;
        xhr.push(this);
    }

    async load(status: number, response: string | Blob) {
        this.response = response;
        this.status = status;
        if (this.onload) {
            this.onload();
        }
        this.onloadend?.();
        await sleep(0);
    }

    open(method: string, url: string) {
        this.method = method;
        this.url = url;
    }
    send() {
        this.sent = true;
    }
}

Object.defineProperty(global, 'Image', { value: ImageMock, writable: true });
Object.defineProperty(global, 'XMLHttpRequest', {
    value: XMLHttpRequestMock,
    writable: true
});

const setFeatures = (opts: { [key: string]: boolean } = {}) => {
    const defaults: { [key: string]: boolean } = {
        SUPPORT_SVG_DRAWING: true,
        SUPPORT_CORS_IMAGES: true
    };

    Object.keys(defaults).forEach((key) => {
        Object.defineProperty(FEATURES, key, {
            value: typeof opts[key] === 'boolean' ? opts[key] : defaults[key],
            writable: true
        });
    });
};

describe('cache-storage', () => {
    beforeEach(() => setFeatures());
    afterEach(() => {
        xhr.splice(0, xhr.length);
        images.splice(0, images.length);
    });
    it('addImage adds images to cache', async () => {
        const { cache } = createMockContext('http://example.com', { proxy: null });
        await cache.addImage('http://example.com/test.jpg');
        await cache.addImage('http://example.com/test2.jpg');

        deepStrictEqual(images.length, 2);
        deepStrictEqual(images[0]?.src, 'http://example.com/test.jpg');
        deepStrictEqual(images[1]?.src, 'http://example.com/test2.jpg');
    });

    it('addImage should not add duplicate entries', async () => {
        const { cache } = createMockContext('http://example.com');
        await cache.addImage('http://example.com/test.jpg');
        await cache.addImage('http://example.com/test.jpg');

        deepStrictEqual(images.length, 1);
        deepStrictEqual(images[0]?.src, 'http://example.com/test.jpg');
    });

    describe('svg', () => {
        it('should add svg images correctly', async () => {
            const { cache } = createMockContext('http://example.com');
            await cache.addImage('http://example.com/test.svg');
            await cache.addImage('http://example.com/test2.svg');

            deepStrictEqual(images.length, 2);
            deepStrictEqual(images[0]?.src, 'http://example.com/test.svg');
            deepStrictEqual(images[1]?.src, 'http://example.com/test2.svg');
        });

        it('should omit svg images if not supported', async () => {
            setFeatures({ SUPPORT_SVG_DRAWING: false });
            const { cache } = createMockContext('http://example.com');
            await cache.addImage('http://example.com/test.svg');
            await cache.addImage('http://example.com/test2.svg');

            deepStrictEqual(images.length, 0);
        });
    });

    describe('cross-origin', () => {
        it('addImage should attempt a CORS load for cross-origin images by default (issue #229)', async () => {
            // With allowTaint disabled (the default), cross-origin images used to
            // be skipped outright. They are now loaded with crossOrigin='anonymous',
            // which is safe (never taints the canvas) and succeeds for
            // CORS-enabled hosts (issue #229).
            const { cache } = createMockContext('http://example.com', {
                proxy: undefined
            });
            await cache.addImage('http://html2canvas.hertzen.com/test.jpg');
            deepStrictEqual(images.length, 1);
            deepStrictEqual(images[0]?.src, 'http://html2canvas.hertzen.com/test.jpg');
            deepStrictEqual(images[0]?.crossOrigin, 'anonymous');
        });

        it('addImage should add images if tainting enabled', async () => {
            const { cache } = createMockContext('http://example.com', {
                allowTaint: true,
                proxy: undefined
            });
            await cache.addImage('http://html2canvas.hertzen.com/test.jpg');
            deepStrictEqual(images.length, 1);
            deepStrictEqual(images[0]?.src, 'http://html2canvas.hertzen.com/test.jpg');
            deepStrictEqual(images[0]?.crossOrigin, undefined);
        });

        it('addImage should add images if cors enabled', async () => {
            const { cache } = createMockContext('http://example.com', { useCORS: true });
            await cache.addImage('http://html2canvas.hertzen.com/test.jpg');
            deepStrictEqual(images.length, 1);
            deepStrictEqual(images[0]?.src, 'http://html2canvas.hertzen.com/test.jpg');
            deepStrictEqual(images[0]?.crossOrigin, 'anonymous');
        });

        it('addImage should not add images if cors enabled but not supported', async () => {
            setFeatures({ SUPPORT_CORS_IMAGES: false });

            const { cache } = createMockContext('http://example.com', {
                useCORS: true,
                proxy: undefined
            });
            await cache.addImage('http://html2canvas.hertzen.com/test.jpg');
            deepStrictEqual(images.length, 0);
        });

        it('addImage should not add images to proxy if cors enabled', async () => {
            const { cache } = createMockContext('http://example.com', { useCORS: true });
            await cache.addImage('http://html2canvas.hertzen.com/test.jpg');
            deepStrictEqual(images.length, 1);
            deepStrictEqual(images[0]?.src, 'http://html2canvas.hertzen.com/test.jpg');
            deepStrictEqual(images[0]?.crossOrigin, 'anonymous');
        });

        it('addImage should use proxy ', async () => {
            const { cache } = createMockContext('http://example.com');
            await cache.addImage('http://html2canvas.hertzen.com/test.jpg');
            deepStrictEqual(xhr.length, 1);
            deepStrictEqual(
                xhr[0]?.url,
                `${proxy}?url=${encodeURIComponent('http://html2canvas.hertzen.com/test.jpg')}&responseType=blob`
            );
            await xhr[0]?.load(200, new Blob(['image-bytes'], { type: 'image/png' }));

            for (let i = 0; i < 20 && images.length === 0; i++) {
                await sleep(5);
            }
            deepStrictEqual(images.length, 1);
            expect((images[0]?.src ?? '').startsWith('data:image/png;base64,')).toBe(true);
        });

        it('proxy should respect imageTimeout', async () => {
            const { cache } = createMockContext('http://example.com', {
                imageTimeout: 10
            });
            await cache.addImage('http://html2canvas.hertzen.com/test.jpg');

            deepStrictEqual(xhr.length, 1);
            deepStrictEqual(
                xhr[0]?.url,
                `${proxy}?url=${encodeURIComponent('http://html2canvas.hertzen.com/test.jpg')}&responseType=blob`
            );
            deepStrictEqual(xhr[0]?.timeout, 10);
            if (xhr[0]?.ontimeout) {
                xhr[0]?.ontimeout();
            }
            try {
                await cache.match('http://html2canvas.hertzen.com/test.jpg');
                fail('Expected result to timeout');
            } catch (e) {}
        });
    });

    it('match should return cache entry', async () => {
        const { cache } = createMockContext('http://example.com');
        await cache.addImage('http://example.com/test.jpg');

        if (images[0]?.onload) {
            images[0]?.onload();
        }

        const response = await cache.match('http://example.com/test.jpg');

        deepStrictEqual((response as HTMLImageElement).src, 'http://example.com/test.jpg');
    });

    it('image should respect imageTimeout', async () => {
        const { cache } = createMockContext('http://example.com', { imageTimeout: 10 });
        cache.addImage('http://example.com/test.jpg');

        try {
            await cache.match('http://example.com/test.jpg');
            fail('Expected result to timeout');
        } catch (e) {}
    });

    describe('constructor', () => {
        const baseOptions = { imageTimeout: 0, useCORS: false, allowTaint: false };

        it('should throw when maxCacheSize is below 1', () => {
            const context = createMockContext('http://example.com', { proxy: null });
            expect(() => new Cache(context, { ...baseOptions, maxCacheSize: 0 })).toThrow(
                'Cache maxSize must be at least 1'
            );
            expect(() => new Cache(context, { ...baseOptions, maxCacheSize: -5 })).toThrow(
                'Cache maxSize must be at least 1'
            );
        });

        it('should warn when maxCacheSize is very large', () => {
            const context = createMockContext('http://example.com', { proxy: null });
            const warn = vi.spyOn(context.logger, 'warn');
            const cache = new Cache(context, { ...baseOptions, maxCacheSize: 20000 });
            expect(warn).toHaveBeenCalledTimes(1);
            expect(String(warn.mock.calls[0]?.[0])).toContain('20000');
            expect(cache.getMaxSize()).toBe(20000);
        });

        it('should not warn for reasonable sizes', () => {
            const context = createMockContext('http://example.com', { proxy: null });
            const warn = vi.spyOn(context.logger, 'warn');
            const cache = new Cache(context, { ...baseOptions, maxCacheSize: 100 });
            expect(warn).not.toHaveBeenCalled();
            expect(cache.getMaxSize()).toBe(100);
        });
    });

    describe('defer mode', () => {
        beforeEach(() => {
            // preloadAll now waits for real load completion (its documented
            // contract), so give the mock images an auto-settling decode path.
            (ImageMock.prototype as any).complete = true;
            (ImageMock.prototype as any).decode = () => Promise.resolve();
        });
        afterEach(() => {
            delete (ImageMock.prototype as any).complete;
            delete (ImageMock.prototype as any).decode;
        });

        it('should collect URLs without loading and batch load them in preloadAll', async () => {
            const { cache } = createMockContext('http://example.com', { proxy: null });
            cache.startDefer();
            await cache.addImage('http://example.com/a.jpg');
            await cache.addImage('http://example.com/b.jpg');
            deepStrictEqual(images.length, 0);

            await cache.preloadAll(); // default concurrency

            deepStrictEqual(images.length, 2);
            deepStrictEqual(await cache.keys(), ['http://example.com/a.jpg', 'http://example.com/b.jpg']);
        });

        it('should ignore duplicates and non-renderable URLs while deferring', async () => {
            setFeatures({ SUPPORT_SVG_DRAWING: false });
            const { cache } = createMockContext('http://example.com', { proxy: null });
            cache.startDefer();
            await cache.addImage('http://example.com/a.jpg');
            await cache.addImage('http://example.com/a.jpg'); // duplicate: already collected
            await cache.addImage('http://example.com/pic.svg'); // svg unsupported: not renderable
            await cache.addImage('blob:http://example.com/uuid'); // blob: collected

            await cache.preloadAll();

            deepStrictEqual(images.length, 2);
            deepStrictEqual(images.map((img) => img.src).sort(), [
                'blob:http://example.com/uuid',
                'http://example.com/a.jpg'
            ]);
        });

        it('should return immediately from preloadAll when nothing was collected', async () => {
            const { cache } = createMockContext('http://example.com', { proxy: null });
            cache.startDefer();
            const debug = vi.spyOn((cache as unknown as { context: Context }).context.logger, 'debug');
            await cache.preloadAll();
            expect(debug).not.toHaveBeenCalled();
            deepStrictEqual(images.length, 0);
        });

        it('keeps every image until the last concurrent render finishes painting', async () => {
            const { cache } = createMockContext('http://example.com', { proxy: null, maxCacheSize: 1 });
            const second = createMockContext('http://example.com', { cache }).cache;
            const finishFirst = cache.retainForRender();
            const finishSecond = second.retainForRender();
            cache.startDefer();
            second.startDefer();
            await cache.addImage('http://example.com/a.jpg');
            await second.addImage('http://example.com/b.jpg');
            await cache.preloadAll();
            expect(cache.size()).toBe(1);
            await second.preloadAll();
            finishFirst();
            expect(cache.size()).toBe(2);
            expect(second.match('http://example.com/a.jpg')).toBeDefined();
            finishSecond();
            expect(cache.size()).toBe(1);
            expect(cache.match('http://example.com/b.jpg')).toBeUndefined();
        });

        it('drops unfinished parse state and restores eviction on failure', async () => {
            const { cache } = createMockContext('http://example.com', { proxy: null, maxCacheSize: 1 });
            const release = cache.retainForRender();
            cache.startDefer();
            await cache.addImage('http://example.com/unused.jpg');
            release();
            await cache.addImage('http://example.com/a.jpg');
            await cache.addImage('http://example.com/b.jpg');
            await cache.preloadAll();
            expect(images.map((img) => img.src)).toEqual(['http://example.com/a.jpg', 'http://example.com/b.jpg']);
            expect(cache.size()).toBe(1);
        });

        it('should cap the concurrency between 1 and 100', async () => {
            const { cache } = createMockContext('http://example.com', { proxy: null });
            cache.startDefer();
            for (const name of ['a.jpg', 'b.jpg', 'c.jpg']) {
                await cache.addImage(`http://example.com/${name}`);
            }
            const debug = vi.spyOn((cache as unknown as { context: Context }).context.logger, 'debug');
            await cache.preloadAll(500);
            expect(debug).toHaveBeenCalledWith('Preloading 3 image(s) with concurrency 100');

            const { cache: cache2 } = createMockContext('http://example.com', { proxy: null });
            cache2.startDefer();
            await cache2.addImage('http://example.com/a.jpg');
            const debug2 = vi.spyOn((cache2 as unknown as { context: Context }).context.logger, 'debug');
            await cache2.preloadAll(0);
            expect(debug2).toHaveBeenCalledWith('Preloading 1 image(s) with concurrency 1');
        });
    });

    describe('pending operation deduplication', () => {
        it('should return the same pending promise for concurrent duplicate addImage calls', async () => {
            const { cache } = createMockContext('http://example.com', { proxy: null });
            const first = cache.addImage('http://example.com/test.jpg');
            const second = cache.addImage('http://example.com/test.jpg');
            expect(second).toBe(first);

            const entry = cache.match('http://example.com/test.jpg');
            await first;
            await cache.addImage('http://example.com/test.jpg');
            expect(entry).toBeDefined();
            expect(cache.match('http://example.com/test.jpg')).toBe(entry);
            deepStrictEqual(images.length, 1);
        });
    });

    describe('LRU cache behaviour', () => {
        it('should evict the least recently used entry when full', async () => {
            const { cache } = createMockContext('http://example.com', { proxy: null, maxCacheSize: 2 });
            await cache.addImage('http://example.com/a.jpg');
            await cache.addImage('http://example.com/b.jpg');
            await cache.addImage('http://example.com/c.jpg'); // evicts a

            deepStrictEqual(cache.size(), 2);
            deepStrictEqual(await cache.keys(), ['http://example.com/b.jpg', 'http://example.com/c.jpg']);
            expect(cache.match('http://example.com/a.jpg')).toBeUndefined();
        });

        it('should refresh recency on match so refreshed entries survive eviction', async () => {
            const { cache } = createMockContext('http://example.com', { proxy: null, maxCacheSize: 2 });
            await cache.addImage('http://example.com/a.jpg');
            await cache.addImage('http://example.com/b.jpg');
            const pendingA = cache.match('http://example.com/a.jpg'); // moves a to the end
            expect(pendingA).toBeDefined();

            await cache.addImage('http://example.com/c.jpg'); // evicts b now
            deepStrictEqual(await cache.keys(), ['http://example.com/a.jpg', 'http://example.com/c.jpg']);
        });

        it('should refresh recency when addImage is called for an existing key', async () => {
            const { cache } = createMockContext('http://example.com', { proxy: null, maxCacheSize: 2 });
            await cache.addImage('http://example.com/a.jpg');
            await cache.addImage('http://example.com/b.jpg');
            await cache.addImage('http://example.com/a.jpg'); // refresh a
            await cache.addImage('http://example.com/c.jpg'); // evicts b
            deepStrictEqual(await cache.keys(), ['http://example.com/a.jpg', 'http://example.com/c.jpg']);
        });

        it('should update an existing key without growing the cache', async () => {
            const { cache } = createMockContext('http://example.com', { proxy: null });
            (cache as any).set('http://example.com/x', Promise.resolve({ src: 'first' }));
            (cache as any).set('http://example.com/x', Promise.resolve({ src: 'second' }));
            deepStrictEqual(cache.size(), 1);
            const entry = await cache.match('http://example.com/x');
            deepStrictEqual((entry as any).src, 'second');
        });

        it('should empty the cache on clear', async () => {
            const { cache } = createMockContext('http://example.com', { proxy: null });
            await cache.addImage('http://example.com/a.jpg');
            await cache.addImage('http://example.com/b.jpg');
            deepStrictEqual(cache.size(), 2);
            cache.clear();
            deepStrictEqual(cache.size(), 0);
            deepStrictEqual(await cache.keys(), []);
        });
    });

    it('should default the image timeout to 15s when imageTimeout is undefined', async () => {
        const { cache } = createMockContext('http://example.com', {
            proxy: null,
            imageTimeout: undefined as any
        });
        const operation = cache.addImage('http://example.com/test.jpg');
        await sleep(0);
        deepStrictEqual(images.length, 1);
        if (images[0]?.onload) {
            images[0]?.onload();
        }
        await operation;

        const response = await cache.match('http://example.com/test.jpg');
        deepStrictEqual((response as HTMLImageElement).src, 'http://example.com/test.jpg');
    });

    it('should resolve via the img.complete fallback for already-cached images', async () => {
        (ImageMock.prototype as any).complete = true;
        try {
            const { cache } = createMockContext('http://example.com', { proxy: null });
            const operation = cache.addImage('http://example.com/test.jpg');
            await sleep(0);
            deepStrictEqual(images.length, 1);
            if (images[0]?.onload) {
                images[0]?.onload();
            }
            await operation;
            const response = await cache.match('http://example.com/test.jpg');
            deepStrictEqual((response as HTMLImageElement).src, 'http://example.com/test.jpg');
        } finally {
            delete (ImageMock.prototype as any).complete;
        }
    });

    describe('customIsSameOrigin', () => {
        it('should use the custom origin checker instead of the default', async () => {
            const calls: Array<[string, (src: string) => boolean]> = [];
            const { cache } = createMockContext('http://example.com', {
                proxy: undefined as any,
                customIsSameOrigin: function (this: void, src: string, oldFn: (src: string) => boolean) {
                    calls.push([src, oldFn]);
                    return true;
                }
            });
            await cache.addImage('http://other.example.com/test.jpg');

            deepStrictEqual(images.length, 1);
            deepStrictEqual(images[0]?.src, 'http://other.example.com/test.jpg');
            deepStrictEqual(images[0]?.crossOrigin, undefined); // treated as same-origin
            deepStrictEqual(calls.length, 1);
            deepStrictEqual(calls[0]?.[0], 'http://other.example.com/test.jpg');
            deepStrictEqual(calls[0]?.[1]('http://example.com/test.jpg'), true);
            deepStrictEqual(calls[0]?.[1]('http://other.example.com/test.jpg'), false);
        });

        it('should support promise-returning custom origin checkers', async () => {
            const { cache } = createMockContext('http://example.com', {
                proxy: undefined as any,
                customIsSameOrigin: async () => false
            });
            await cache.addImage('http://other.example.com/test.jpg');

            deepStrictEqual(images.length, 1);
            deepStrictEqual(images[0]?.crossOrigin, 'anonymous'); // CORS attempt (issue #229)
        });

        it('should skip images when the custom check reports cross-origin and CORS is unsupported', async () => {
            setFeatures({ SUPPORT_CORS_IMAGES: false });
            const { cache } = createMockContext('http://example.com', {
                proxy: undefined as any,
                customIsSameOrigin: () => false
            });
            await cache.addImage('http://other.example.com/test.jpg');
            deepStrictEqual(images.length, 0);
        });
    });

    describe('proxy requests', () => {
        it('should append the url param with & when the proxy already has a query string', async () => {
            const { cache } = createMockContext('http://example.com', {
                proxy: 'http://example.com/proxy?token=abc'
            });
            await cache.addImage('http://html2canvas.hertzen.com/test.jpg');

            deepStrictEqual(xhr.length, 1);
            deepStrictEqual(
                xhr[0]?.url,
                `http://example.com/proxy?token=abc&url=${encodeURIComponent(
                    'http://html2canvas.hertzen.com/test.jpg'
                )}&responseType=blob`
            );
        });

        it('drops fragments and reports a malformed successful response even without a timeout', async () => {
            const onError = vi.fn();
            const { cache } = createMockContext('http://example.com', {
                proxy: proxy + '#details',
                imageTimeout: 0,
                onError
            });
            const src = 'http://elsewhere.example.org/test.png';
            await cache.addImage(src);
            expect(xhr[0]?.url).toBe(`${proxy}?url=${encodeURIComponent(src)}&responseType=blob`);
            await xhr[0]?.load(200, 'invalid blob');
            await expect(cache.match(src)).rejects.toThrow();
            expect(onError).toHaveBeenCalledTimes(1);
        });

        it('should use the blob response type and a FileReader data URL', async () => {
            const { cache } = createMockContext('http://example.com');
            await cache.addImage('http://html2canvas.hertzen.com/test.jpg');

            deepStrictEqual(xhr.length, 1);
            deepStrictEqual(
                xhr[0]?.url,
                `${proxy}?url=${encodeURIComponent('http://html2canvas.hertzen.com/test.jpg')}&responseType=blob`
            );
            await xhr[0]?.load(200, new Blob(['image-bytes'], { type: 'image/png' }));

            for (let i = 0; i < 20 && images.length === 0; i++) {
                await sleep(5);
            }
            deepStrictEqual(images.length, 1);
            expect((images[0]?.src ?? '').startsWith('data:image/png;base64,')).toBe(true);
        });

        it('should reject the cache entry when the proxy responds with a non-200 status', async () => {
            const { cache } = createMockContext('http://example.com');
            await cache.addImage('http://html2canvas.hertzen.com/test.jpg');
            await xhr[0]?.load(404, 'not found');

            try {
                await cache.match('http://html2canvas.hertzen.com/test.jpg');
                fail('Expected proxy rejection');
            } catch (e) {
                deepStrictEqual(
                    e,
                    `Failed to proxy resource http://html2canvas.hertzen.com/test.jpg with status code 404`
                );
            }
        });

        it('should throw when proxy() is invoked without a proxy option', () => {
            const { cache } = createMockContext('http://example.com', { proxy: undefined as any });
            expect(() => (cache as any).proxy('http://example.com/x.jpg')).toThrow('No proxy defined');
        });
    });

    describe('inline images', () => {
        it('should load inline SVG data URLs when SVG drawing is supported', async () => {
            const { cache } = createMockContext('http://example.com', { proxy: null });
            const src = "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'></svg>";
            await cache.addImage(src);

            deepStrictEqual(images.length, 1);
            deepStrictEqual(images[0]?.src, src);
            deepStrictEqual(images[0]?.crossOrigin, undefined);
        });

        it('recognizes SVG paths without treating query values as the image type', async () => {
            setFeatures({ SUPPORT_SVG_DRAWING: false });
            const { cache } = createMockContext('http://example.com');
            await cache.addImage('http://example.com/test.SVG?v=3');
            await cache.addImage('http://example.com/test.svg#shape');
            const png = 'http://example.com/preview.png?file=source.svg';
            await cache.addImage(png);
            expect(images.map((img) => img.src)).toEqual([png]);
        });

        it('should skip inline SVG data URLs when SVG drawing is unsupported', async () => {
            setFeatures({ SUPPORT_SVG_DRAWING: false });
            const { cache } = createMockContext('http://example.com', { proxy: null });
            await cache.addImage("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'></svg>");
            deepStrictEqual(images.length, 0);
        });
    });

    describe('image cleanup', () => {
        it('aborts a stalled proxy request when the overall deadline expires', async () => {
            const { cache } = createMockContext('http://example.com', { imageTimeout: 5 });
            const src = 'http://images.example.org/stuck.jpg';
            cache.addImage(src);
            await expect(cache.match(src)).rejects.toThrow('Timed out');
            expect(xhr[0]?.aborted).toBe(true);
            expect(images).toHaveLength(0);
        });

        it.each([true, false])('waits for decode even when load fires first (cached=%s)', async (cached) => {
            const { cache } = createMockContext('http://example.com');
            const proto = ImageMock.prototype as ImageMock & { complete?: boolean; decode?: () => Promise<void> };
            let ready!: () => void;
            const decoded = new Promise<void>((resolve) => {
                ready = resolve;
            });
            proto.complete = cached;
            proto.decode = vi.fn(() => decoded);
            try {
                const src = 'http://example.com/image.png';
                cache.startDefer();
                await cache.addImage(src);
                const done = vi.fn();
                const loading = cache.preloadAll().then(done);
                images[0]?.onload?.();
                await sleep(0);
                expect(proto.decode).toHaveBeenCalledTimes(1);
                expect(done).not.toHaveBeenCalled();
                ready();
                await loading;
                await expect(cache.match(src)).resolves.toBe(images[0]);
                expect(images[0]?.onload).toBeNull();
                expect(images[0]?.onerror).toBeNull();
            } finally {
                ready();
                delete proto.complete;
                delete proto.decode;
            }
        });

        it('disposes image handlers after a cached decode failure', async () => {
            const { cache } = createMockContext('http://example.com');
            const proto = ImageMock.prototype as ImageMock & { complete?: boolean; decode?: () => Promise<void> };
            proto.complete = true;
            proto.decode = () => Promise.reject(new Error('malformed bitmap'));
            const src = 'http://example.com/invalid.png';
            try {
                cache.addImage(src);
                await expect(cache.match(src)).rejects.toThrow('Failed to decode image');
                expect(images[0]?.onload).toBeNull();
                expect(images[0]?.onerror).toBeNull();
            } finally {
                delete proto.complete;
                delete proto.decode;
            }
        });

        it('uses and clears the fallback timer on images without decode()', async () => {
            const proto = ImageMock.prototype as ImageMock & { complete?: boolean };
            proto.complete = true;
            vi.useFakeTimers();
            try {
                const { cache } = createMockContext('http://example.com');
                const src = 'http://example.com/cached.png';
                cache.addImage(src);
                await vi.runAllTimersAsync();
                await expect(cache.match(src)).resolves.toBe(images[0]);
                expect(vi.getTimerCount()).toBe(0);
                cache.addImage(src + '?second');
                images[1]?.onload?.();
                await cache.match(src + '?second');
                expect(vi.getTimerCount()).toBe(0);
            } finally {
                delete proto.complete;
                vi.useRealTimers();
            }
        });
    });

    describe('onError hook', () => {
        it.each([false, true])('isolates failing resource callbacks (async=%s)', async (asyncFailure) => {
            const onError = () => {
                if (asyncFailure) return Promise.reject(new Error('async callback'));
                throw new Error('sync callback');
            };
            const context = createMockContext('http://example.com', { onError });
            const logged = vi.spyOn(context.logger, 'error');
            const src = 'http://example.com/broken.jpg';
            context.cache.addImage(src);
            images[0]?.onerror?.(new Error('load failed'));
            await expect(context.cache.match(src)).rejects.toThrow('load failed');
            expect(logged).toHaveBeenCalledWith(expect.stringContaining('onError callback failed'));
        });
        it('reports failed image loads to onError exactly once', async () => {
            const onError = vi.fn();
            const { cache } = createMockContext('http://example.com', { proxy: null, onError });
            cache.addImage('http://example.com/broken.jpg');
            await sleep(0);
            deepStrictEqual(images.length, 1);

            images[0]?.onerror?.(new Error('load failed'));
            await sleep(0);

            deepStrictEqual(onError.mock.calls.length, 1);
            const reported = onError.mock.calls[0]?.[0] as Error;
            expect(reported.message).toContain('http://example.com/broken.jpg');
            expect(reported.message).toContain('load failed');
            // The stored entry still rejects for paint-site consumers.
            await expect(cache.match('http://example.com/broken.jpg')).rejects.toThrow('load failed');
        });

        it('reports timed-out image loads to onError', async () => {
            const onError = vi.fn();
            const { cache } = createMockContext('http://example.com', {
                proxy: null,
                imageTimeout: 5,
                onError
            });
            cache.addImage('http://example.com/slow.jpg');
            await sleep(30);

            deepStrictEqual(onError.mock.calls.length, 1);
            expect(String(onError.mock.calls[0]?.[0])).toContain('Timed out');
            await expect(cache.match('http://example.com/slow.jpg')).rejects.toThrow('Timed out');
            expect(images[0]?.onload).toBeNull();
            expect(images[0]?.onerror).toBeNull();
        });

        it('does not call onError for successful loads', async () => {
            const onError = vi.fn();
            const { cache } = createMockContext('http://example.com', { proxy: null, onError });
            const operation = cache.addImage('http://example.com/ok.jpg');
            await sleep(0);
            images[0]?.onload?.();
            await operation;

            deepStrictEqual(onError.mock.calls.length, 0);
            expect(await cache.match('http://example.com/ok.jpg')).toBeDefined();
        });

        it('reports proxy failures to onError', async () => {
            const onError = vi.fn();
            const { cache } = createMockContext('http://example.com', { onError });
            await cache.addImage('http://html2canvas.hertzen.com/test.jpg');
            await sleep(0);
            await xhr[0]?.load(500, 'server error');
            await sleep(0);

            deepStrictEqual(onError.mock.calls.length, 1);
            expect(String(onError.mock.calls[0]?.[0])).toContain('Failed to proxy resource');
        });
    });

    describe('concurrent preloading', () => {
        const urls = ['a', 'b', 'c', 'd'].map((name) => `http://example.com/${name}.png`);
        const collect = async (cache: Cache) => {
            cache.startDefer();
            for (const url of urls) await cache.addImage(url);
        };

        it('fills a free slot without waiting for the slowest URL', async () => {
            const onError = vi.fn();
            const progress = vi.fn();
            const { cache } = createMockContext('http://example.com', { onError });
            await collect(cache);
            const loading = cache.preloadAll(2, progress);
            expect(images.map((img) => img.src)).toEqual(urls.slice(0, 2));
            images[1]?.onload?.();
            await sleep(0);
            expect(images.map((img) => img.src)).toEqual(urls.slice(0, 3));
            expect(progress.mock.calls).toEqual([[0, 4]]);
            images[2]?.onerror?.(new Error('broken'));
            await sleep(0);
            expect(images.map((img) => img.src)).toEqual(urls);
            expect(progress.mock.calls).toEqual([
                [0, 4],
                [2, 4]
            ]);
            images[3]?.onload?.();
            images[0]?.onload?.();
            await loading;
            expect(progress.mock.calls).toEqual([
                [0, 4],
                [2, 4],
                [4, 4]
            ]);
            expect(onError).toHaveBeenCalledTimes(1);
            expect(images[0]?.onload).toBeNull();
            expect(images[2]?.onerror).toBeNull();
        });

        it('stops scheduling and reporting after abort even if an image settles later', async () => {
            const controller = new AbortController();
            const progress = vi.fn();
            const { cache } = createMockContext('http://example.com');
            await collect(cache);
            const loading = cache.preloadAll(2, progress, controller.signal);
            images[1]?.onload?.();
            await sleep(0);
            expect(images).toHaveLength(3);
            controller.abort();
            await expect(loading).rejects.toMatchObject({ name: 'AbortError' });
            images[0]?.onload?.();
            images[2]?.onload?.();
            await sleep(0);
            expect(images).toHaveLength(3);
            expect(progress.mock.calls).toEqual([[0, 4]]);
        });

        it('releases abandoned image requests without reporting spurious failures', async () => {
            const onError = vi.fn();
            const { cache } = createMockContext('http://example.com', { imageTimeout: 0, onError });
            const controller = new AbortController();
            await collect(cache);
            const loading = cache.preloadAll(2, undefined, controller.signal);
            controller.abort();
            await expect(loading).rejects.toMatchObject({ name: 'AbortError' });
            expect(cache.size()).toBe(0);
            expect(images).toHaveLength(2);
            expect(images[0]?.onload).toBeNull();
            expect(images[1]?.onerror).toBeNull();
            expect(onError).not.toHaveBeenCalled();

            await cache.addImage(urls[0]!);
            images[2]?.onload?.();
            await expect(cache.match(urls[0]!)).resolves.toBe(images[2]);
        });

        it.each(['success', 'failure', 'abort'])(
            'keeps a shared request for its remaining consumer until %s',
            async (outcome) => {
                const onFirst = vi.fn();
                const onSecond = vi.fn();
                const first = createMockContext('http://example.com', { onError: onFirst });
                const second = createMockContext('http://example.com', { cache: first.cache, onError: onSecond });
                const a = new AbortController();
                const b = new AbortController();
                const src = 'http://elsewhere.example.org/image.jpg';
                for (const { cache } of [first, second]) {
                    cache.startDefer();
                    await cache.addImage(src);
                }
                const firstLoad = first.cache.preloadAll(1, undefined, a.signal);
                const secondLoad = second.cache.preloadAll(1, undefined, b.signal);
                expect(xhr).toHaveLength(1);
                a.abort();
                await expect(firstLoad).rejects.toMatchObject({ name: 'AbortError' });
                expect(xhr[0]?.aborted).toBe(false);
                if (outcome === 'abort') {
                    b.abort();
                    await expect(secondLoad).rejects.toMatchObject({ name: 'AbortError' });
                    expect(xhr[0]?.aborted).toBe(true);
                    expect(first.cache.size()).toBe(0);
                } else {
                    await xhr[0]!.load(outcome === 'failure' ? 500 : 200, new Blob(['image'], { type: 'image/png' }));
                    if (outcome === 'success') {
                        await vi.waitFor(() => expect(images).toHaveLength(1));
                        images[0]?.onload?.();
                    }
                    await secondLoad;
                    if (outcome === 'success') await expect(second.cache.match(src)).resolves.toBe(images[0]);
                }
                expect(onFirst).not.toHaveBeenCalled();
                expect(onSecond).toHaveBeenCalledTimes(outcome === 'failure' ? 1 : 0);
            }
        );

        it.each(['addImage', 'match'])('keeps independent %s consumers alive after abort', async (type) => {
            const first = createMockContext('http://example.com');
            const second = createMockContext('http://example.com', { cache: first.cache });
            const controller = new AbortController();
            const src = urls[0]!;
            first.cache.startDefer();
            await first.cache.addImage(src);
            const loading = first.cache.preloadAll(1, undefined, controller.signal);
            if (type === 'addImage') await second.cache.addImage(src);
            else second.cache.match(src);
            controller.abort();
            await expect(loading).rejects.toMatchObject({ name: 'AbortError' });
            expect(images).toHaveLength(1);
            images[0]?.onload?.();
            await expect(second.cache.match(src)).resolves.toBe(images[0]);
        });

        it('will not start a delayed origin check result after cancellation', async () => {
            const controller = new AbortController();
            let answer!: (same: boolean) => void;
            const origin = new Promise<boolean>((resolve) => {
                answer = resolve;
            });
            const { cache } = createMockContext('http://example.com', { customIsSameOrigin: () => origin });
            await collect(cache);
            const loading = cache.preloadAll(2, undefined, controller.signal);
            controller.abort();
            await expect(loading).rejects.toMatchObject({ name: 'AbortError' });
            answer(true);
            await sleep(0);
            expect(images).toHaveLength(0);
            expect(cache.size()).toBe(0);
        });

        it('does not start the first request if the initial progress callback aborts', async () => {
            const controller = new AbortController();
            const { cache } = createMockContext('http://example.com');
            await collect(cache);
            await expect(cache.preloadAll(2, () => controller.abort(), controller.signal)).rejects.toMatchObject({
                name: 'AbortError'
            });
            expect(images).toHaveLength(0);
        });

        it('reports a shared error once to each render and lets a later render retry', async () => {
            const onFirst = vi.fn();
            const onSecond = vi.fn();
            const first = createMockContext('http://example.com', { onError: onFirst });
            const second = createMockContext('http://example.com', { cache: first.cache, onError: onSecond });
            const src = 'http://example.com/flaky.jpg';
            first.cache.addImage(src);
            second.cache.addImage(src);
            second.cache.addImage(src);
            expect(images).toHaveLength(1);
            images[0]?.onerror?.(new Error('temporary failure'));
            await expect(first.cache.match(src)).rejects.toThrow('temporary failure');
            await expect(second.cache.match(src)).rejects.toThrow('temporary failure');
            expect(onFirst).toHaveBeenCalledTimes(1);
            expect(onSecond).toHaveBeenCalledTimes(1);

            const third = createMockContext('http://example.com', { cache: first.cache });
            await third.cache.addImage(src);
            expect(images).toHaveLength(2);
            images[1]?.onload?.();
            await expect(third.cache.match(src)).resolves.toBe(images[1]);
        });

        it('does not begin loading after an async origin check times out', async () => {
            let resolve!: (value: boolean) => void;
            const check = new Promise<boolean>((done) => {
                resolve = done;
            });
            const { cache } = createMockContext('http://example.com', {
                imageTimeout: 5,
                customIsSameOrigin: () => check
            });
            const src = 'http://example.com/slow-origin.jpg';
            cache.addImage(src);
            await expect(cache.match(src)).rejects.toThrow('Timed out');
            resolve(true);
            await sleep(0);
            expect(images).toHaveLength(0);
        });

        it('distinguishes SVG file extensions from arbitrary suffixes and data payloads', async () => {
            setFeatures({ SUPPORT_SVG_DRAWING: false });
            const { cache } = createMockContext('http://example.com');
            await cache.addImage('http://example.com/remote.SVG?version=12');
            await cache.addImage('http://example.com/other.svg#icon');
            await cache.addImage('http://example.com/notsvg');
            await cache.addImage('data:image/png;name=fake.svg;base64,svg');
            expect(images.map((image) => image.src)).toEqual([
                'http://example.com/notsvg',
                'data:image/png;name=fake.svg;base64,svg'
            ]);
        });
    });

    describe('preloadAll abort', () => {
        it('rejects immediately when the signal is already aborted', async () => {
            const { cache } = createMockContext('http://example.com', { proxy: null });
            cache.startDefer();
            await cache.addImage('http://example.com/a.jpg');

            const controller = new AbortController();
            controller.abort();
            await expect(cache.preloadAll(10, undefined, controller.signal)).rejects.toThrow();
            deepStrictEqual(images.length, 0);
        });

        it('stops between batches when aborted mid-preload', async () => {
            const { cache } = createMockContext('http://example.com', { proxy: null });
            cache.startDefer();
            for (const name of ['a.jpg', 'b.jpg']) {
                await cache.addImage(`http://example.com/${name}`);
            }

            const controller = new AbortController();
            const loading = cache.preloadAll(1, undefined, controller.signal); // one image per batch
            await sleep(0); // first batch starts
            controller.abort();
            await expect(loading).rejects.toThrow();
            // Only the first batch's image was started.
            deepStrictEqual(images.length, 1);
        });
    });
});
