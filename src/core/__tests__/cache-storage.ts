import { deepStrictEqual, fail } from 'assert';
import { expect, vi } from 'vitest';
import { Cache } from '../cache-storage';
import { isSVG, proxyImage } from '../image-loader';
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
    declare complete?: boolean;
    declare decode?: () => Promise<void>;
    src?: string;
    crossOrigin: string | undefined = undefined;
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

describe('cache-storage', () => {
    beforeEach(() => {
        ImageMock.prototype.decode = () => Promise.resolve();
    });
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

        it.each([
            'http://example.com/icon.svg',
            'http://example.com/icon.svg?v=2#shape',
            'http://cdn.example.com/icon.svg',
            'http://cdn.example.com/picture.png',
            'blob:http://example.com/icon.svg',
            'data:image/svg+xml,<svg/>'
        ])('requests only the actual image and needs no canvas readback for %s', async (src) => {
            const { cache } = createMockContext('http://example.com', { proxy: undefined });
            const get = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
                throw new Error('no canvas available');
            });
            const read = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(() => {
                throw new DOMException('Readback blocked', 'SecurityError');
            });
            try {
                await cache.addImage(src);
                await cache.addImage(src);
                expect(images).toHaveLength(1);
                const image = images[0]!;
                expect(image.src).toBe(src);
                if (src.startsWith('http://cdn.')) expect(image.crossOrigin).toBe('anonymous');
                image.onload!();
                await expect(cache.match(src)).resolves.toBe(image);
                expect(image.onload).toBeNull();
                expect(image.onerror).toBeNull();
                expect(get).not.toHaveBeenCalled();
                expect(read).not.toHaveBeenCalled();
            } finally {
                get.mockRestore();
                read.mockRestore();
            }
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

        it.each(['missing', 'ignored'])(
            'does not send a request if the configured image has %s CORS support',
            async (mode) => {
                const { cache, config } = createMockContext('http://example.com', { useCORS: true, proxy: undefined });
                class RestrictedImage extends ImageMock {
                    constructor() {
                        super();
                        Reflect.deleteProperty(this, 'crossOrigin');
                        if (mode === 'ignored')
                            Object.defineProperty(this, 'crossOrigin', { get: () => null, set: () => {} });
                    }
                }
                Object.defineProperty(config.window, 'Image', { value: RestrictedImage });
                const src = new URL('test.jpg', 'http://html2canvas.hertzen.com').href;
                await cache.addImage(src);
                await expect(cache.match(src)).resolves.toBeUndefined();
                expect(images).toHaveLength(1);
                expect(images[0]).toBeInstanceOf(RestrictedImage);
                expect(images[0]?.src).toBeUndefined();
                expect(xhr).toHaveLength(0);
            }
        );

        it.each([false, true])(
            'sets anonymous mode in the configured window before loading (useCORS = %s)',
            async (useCORS) => {
                const { cache, config } = createMockContext('http://example.com', { useCORS, proxy: undefined });
                const src = new URL('icon.svg', 'http://cdn.example.com').href;
                const sent = vi.fn();
                class RealmImage extends ImageMock {
                    constructor() {
                        super();
                        Object.defineProperty(this, 'src', { set: (url: string) => sent(url, this.crossOrigin) });
                    }
                }
                Object.defineProperty(config.window, 'Image', { value: RealmImage });
                await cache.addImage(src);
                expect(sent).toHaveBeenCalledExactlyOnceWith(src, 'anonymous');
                expect(images).toHaveLength(1);
                expect(images[0]).toBeInstanceOf(RealmImage);
                images[0]!.onload!();
                await expect(cache.match(src)).resolves.toBe(images[0]);
                expect(xhr).toHaveLength(0);
            }
        );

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
            ImageMock.prototype.complete = true;
        });
        afterEach(() => {
            delete ImageMock.prototype.complete;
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

        it('defers SVG and bitmap loads and deduplicates each URL', async () => {
            const { cache } = createMockContext('http://example.com', { proxy: null });
            cache.startDefer();
            await cache.addImage('http://example.com/a.jpg');
            await cache.addImage('http://example.com/a.jpg'); // duplicate: already collected
            await cache.addImage('http://example.com/pic.svg');
            await cache.addImage('http://example.com/pic.svg');
            await cache.addImage('blob:http://example.com/uuid'); // blob: collected
            expect(images).toHaveLength(0);
            await cache.preloadAll();

            deepStrictEqual(images.length, 3);
            deepStrictEqual(images.map((img) => img.src).sort(), [
                'blob:http://example.com/uuid',
                'http://example.com/a.jpg',
                'http://example.com/pic.svg'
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

        it('bounds idle entries while overlapping captures keep the shared cache continuously busy', async () => {
            const { cache } = createMockContext('http://example.com', { proxy: null, maxCacheSize: 2 });
            const release = cache.retainForRender();
            const held = ['first', 'second', 'third'].map((name) => `http://example.com/${name}.jpg`);
            cache.startDefer();
            for (const src of held) await cache.addImage(src);
            await cache.preloadAll();
            const loaded = held.map((src) => cache.match(src));
            const recent: string[] = [];
            for (let i = 0; i < 24; i++) {
                const other = createMockContext('http://example.com', { cache }).cache;
                const finish = other.retainForRender();
                const src = `http://example.com/repeated-${i}.jpg`;
                recent.push(src);
                other.startDefer();
                await other.addImage(src);
                await other.preloadAll();
                expect(await other.match(src)).toBeDefined();
                finish();
                finish();
            }
            expect(await cache.keys()).toEqual([...held, ...recent.slice(-2)]);
            held.forEach((src, i) => expect(cache.match(src)).toBe(loaded[i]));
            release();
            expect(await cache.keys()).toEqual(held.slice(-2));
        });

        it('protects a resource shared by active renders without retaining their unrelated entries', async () => {
            const { cache } = createMockContext('http://example.com', { proxy: null, maxCacheSize: 1 });
            const other = createMockContext('http://example.com', { cache }).cache;
            const producer = createMockContext('http://example.com', { cache }).cache;
            const first = cache.retainForRender();
            const second = other.retainForRender();
            const src = 'http://example.com/shared.jpg';
            await cache.addImage(src);
            const value = cache.match(src);
            await other.addImage(src);
            await other.addImage(src);
            first();
            for (const name of ['a', 'b', 'c']) await producer.addImage(`http://example.com/${name}.jpg`);
            expect(await producer.keys()).toEqual([src, 'http://example.com/c.jpg']);
            expect(other.match(src)).toBe(value);
            second();
            expect(await producer.keys()).toEqual([src]);
        });

        it.each([false, true])('protects URLs waiting for a preload slot (render=%s)', async (render) => {
            const { cache } = createMockContext('http://example.com', { proxy: null, maxCacheSize: 1 });
            const other = createMockContext('http://example.com', { cache }).cache;
            const warm = 'http://example.com/warm.jpg';
            const late = 'http://example.com/late.jpg';
            await other.addImage(warm);
            const cached = other.match(warm);
            await cached;
            const release = render ? cache.retainForRender() : undefined;
            cache.startDefer();
            for (const src of ['http://example.com/slow.jpg', warm, late]) await cache.addImage(src);
            const loading = cache.preloadAll(1);
            // The only worker is busy. A different consumer loads the last
            // queued URL and pushes the shared cache over its idle limit.
            void other.addImage(late);
            const arriving = other.match(late);
            void other.addImage('http://example.com/a.jpg');
            void other.addImage('http://example.com/b.jpg');
            expect(other.match(warm)).toBe(cached);
            expect(other.match(late)).toBe(arriving);
            expect(other.size()).toBe(4);
            await loading;
            expect(images).toHaveLength(5);
            release?.();
            expect(await other.keys()).toEqual([late]);
        });

        it('retains an existing deferred queue when painting begins after registration', async () => {
            const { cache } = createMockContext('http://example.com', { proxy: null, maxCacheSize: 1 });
            const other = createMockContext('http://example.com', { cache }).cache;
            const first = 'http://example.com/first.jpg';
            const next = 'http://example.com/next.jpg';
            cache.startDefer();
            await cache.addImage(first);
            await cache.addImage(next);
            const release = cache.retainForRender();
            await cache.preloadAll();
            await other.addImage('http://example.com/idle.jpg');
            expect(await cache.keys()).toEqual([first, next, 'http://example.com/idle.jpg']);
            release();
            expect(await cache.keys()).toEqual(['http://example.com/idle.jpg']);
        });

        it('drops standalone claims after a throwing callback without releasing another render', async () => {
            const { cache } = createMockContext('http://example.com', { proxy: null, maxCacheSize: 1 });
            const other = createMockContext('http://example.com', { cache }).cache;
            const active = 'http://example.com/active.jpg';
            const unused = 'http://example.com/unloaded.jpg';
            const release = cache.retainForRender();
            await cache.addImage(active);
            other.startDefer();
            await other.addImage(active);
            await other.addImage(unused);
            await expect(
                other.preloadAll(1, () => {
                    throw new Error('stopped');
                })
            ).rejects.toThrow('stopped');
            expect(images).toHaveLength(1);
            await other.addImage(unused);
            await other.addImage('http://example.com/last.jpg');
            expect(await cache.keys()).toEqual([active, 'http://example.com/last.jpg']);
            release();
            expect(await cache.keys()).toEqual(['http://example.com/last.jpg']);
        });

        it('does not count cleared or cancelled URLs as cached images when enforcing the idle limit', async () => {
            const { cache } = createMockContext('http://example.com', { proxy: null, maxCacheSize: 1 });
            const other = createMockContext('http://example.com', { cache }).cache;
            const release = cache.retainForRender();
            await cache.addImage('http://example.com/cleared.jpg');
            other.clear();
            const ctrl = new AbortController();
            cache.startDefer();
            await cache.addImage('http://example.com/cancelled.jpg');
            await expect(cache.preloadAll(1, () => ctrl.abort(), ctrl.signal)).rejects.toMatchObject({
                name: 'AbortError'
            });
            await other.addImage('http://example.com/a.jpg');
            await other.addImage('http://example.com/b.jpg');
            expect(await cache.keys()).toEqual(['http://example.com/b.jpg']);
            release();
        });

        it('keeps the queue and resources until the last release on the same cache view', async () => {
            const { cache } = createMockContext('http://example.com', { proxy: null, maxCacheSize: 1 });
            const other = createMockContext('http://example.com', { cache }).cache;
            const first = cache.retainForRender();
            const a = 'http://example.com/first.jpg';
            const b = 'http://example.com/second.jpg';
            const idle = 'http://example.com/idle.jpg';
            cache.startDefer();
            await cache.addImage(a);
            const second = cache.retainForRender();
            await cache.addImage(b);
            first();
            first();
            await cache.preloadAll();
            await other.addImage(idle);
            expect(await cache.keys()).toEqual([a, b, idle]);
            second();
            expect(await cache.keys()).toEqual([idle]);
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
        ImageMock.prototype.complete = true;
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
            delete ImageMock.prototype.complete;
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

        it('enforces anonymous CORS on the actual image after a custom origin check', async () => {
            const { cache, config } = createMockContext('http://example.com', {
                proxy: undefined,
                customIsSameOrigin: async () => false
            });
            const setSrc = vi.fn();
            const create = vi.fn(function Image() {
                return {
                    set src(value: string) {
                        setSrc(value);
                    }
                };
            });
            Object.defineProperty(config.window, 'Image', { value: create });
            const src = 'http://example.com/test.jpg';
            await cache.addImage(src);
            await expect(cache.match(src)).resolves.toBeUndefined();
            expect(create).toHaveBeenCalledOnce();
            expect(setSrc).not.toHaveBeenCalled();
            expect(images).toHaveLength(0);
            expect(xhr).toHaveLength(0);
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
            const src = new URL('test.png', 'http://elsewhere.example.org').href;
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

        it('removes the entire proxy fragment while preserving encoded hashes and the image fragment', async () => {
            const endpoint = '/proxy?token=a%23b';
            const src = 'https://example.org/icon.svg#shape';
            const result = proxyImage(src, { proxy: `${endpoint}#details\n${'#'.repeat(4096)}`, imageTimeout: 0 });
            expect(xhr[0]?.url).toBe(`${endpoint}&url=${encodeURIComponent(src)}&responseType=blob`);
            await xhr[0]!.load(200, new Blob(['image'], { type: 'image/png' }));
            await expect(result).resolves.toMatch(/^data:image\/png;base64,/);
        });

        it.each([undefined, '', '#details'])('rejects a missing or empty proxy endpoint (%s)', (proxy) => {
            expect(() => proxyImage('http://example.com/x.jpg', { proxy, imageTimeout: 0 })).toThrow(
                'No proxy defined'
            );
            expect(xhr).toHaveLength(0);
        });

        it.each(['abort', 'error'])('detaches both proxy listeners on a reader %s', async (outcome) => {
            const controller = new AbortController();
            const add = vi.spyOn(controller.signal, 'addEventListener');
            const remove = vi.spyOn(controller.signal, 'removeEventListener');
            let reader!: FileReader;
            const read = vi.spyOn(FileReader.prototype, 'readAsDataURL').mockImplementation(function (
                this: FileReader
            ) {
                reader = this;
            });
            const abort = vi.spyOn(FileReader.prototype, 'abort').mockImplementation(function (this: FileReader) {
                this.dispatchEvent(new ProgressEvent('abort'));
                this.dispatchEvent(new ProgressEvent('loadend'));
            });
            try {
                const result = proxyImage(
                    'https://cdn.example.org/test.png',
                    { proxy, imageTimeout: 0 },
                    controller.signal
                );
                await xhr[0]!.load(200, new Blob(['image']));
                expect(read).toHaveBeenCalledOnce();
                expect(add).toHaveBeenCalledTimes(2);
                expect(remove).toHaveBeenCalledExactlyOnceWith('abort', add.mock.calls[0]![1]);
                if (outcome === 'abort') {
                    controller.abort();
                    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
                    expect(abort).toHaveBeenCalledOnce();
                } else {
                    const error = new DOMException('Unreadable payload', 'NotReadableError');
                    Object.defineProperty(reader, 'error', { value: error });
                    reader.dispatchEvent(new ProgressEvent('error'));
                    reader.dispatchEvent(new ProgressEvent('loadend'));
                    await expect(result).rejects.toBe(error);
                    controller.abort();
                    expect(abort).not.toHaveBeenCalled();
                }
                expect(remove).toHaveBeenCalledTimes(2);
                expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[1]![1]);
                expect(xhr[0]!.aborted).toBe(false);
            } finally {
                read.mockRestore();
                abort.mockRestore();
            }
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

        it.each([
            ['http://example.com/test.SVG?v=3', true],
            ['http://example.com/test.svg#shape', true],
            ['http://example.com/preview.png?file=source.svg', false],
            ['data:image/svg+xml,<svg/>', true]
        ] as const)('recognizes SVG paths without treating query values as the image type (%s)', (src, svg) => {
            expect(isSVG(src)).toBe(svg);
        });

        it('decodes inline SVG and propagates a real decode failure', async () => {
            const { cache } = createMockContext('http://example.com', { proxy: null });
            const src = 'data:image/svg+xml,<invalid/>';
            await cache.addImage(src);
            expect(images).toHaveLength(1);
            expect(images[0]?.src).toBe(src);
            images[0]!.decode = vi.fn().mockRejectedValue(new Error('broken'));
            images[0]!.onload!();
            await expect(cache.match(src)).rejects.toThrow('Failed to decode image');
            expect(images[0]?.decode).toHaveBeenCalledOnce();
            expect(images[0]?.onload).toBeNull();
            expect(images[0]?.onerror).toBeNull();
        });
    });

    describe('image cleanup', () => {
        it('aborts a stalled proxy request when the overall deadline expires', async () => {
            const { cache } = createMockContext('http://example.com', { imageTimeout: 5 });
            const src = new URL('stuck.jpg', 'http://images.example.org').href;
            cache.addImage(src);
            await expect(cache.match(src)).rejects.toThrow('Timed out');
            expect(xhr[0]?.aborted).toBe(true);
            expect(images).toHaveLength(0);
        });

        it.each([true, false])('waits for decode even when load fires first (cached=%s)', async (cached) => {
            const { cache } = createMockContext('http://example.com');
            const proto = ImageMock.prototype;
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

        it.each([true, false])(
            'releases cancelled and failed subscriptions to the same decode (success=%s)',
            async (success) => {
                const proto = ImageMock.prototype;
                let resolve!: () => void;
                let reject!: (reason: Error) => void;
                const decoded = new Promise<void>((yes, no) => {
                    resolve = yes;
                    reject = no;
                });
                const subscribe = vi.spyOn(decoded, 'then');
                proto.complete = true;
                // A spy around decode() would attach its own handlers to the
                // returned promise and contaminate the subscription count.
                let decodes = 0;
                proto.decode = () => {
                    decodes++;
                    return decoded;
                };
                const onError = vi.fn();
                const { cache } = createMockContext('http://example.com', { onError });
                try {
                    for (let i = 0; i < 4; i++) {
                        const controller = new AbortController();
                        cache.startDefer();
                        cache.addImage('http://example.com/aborted.png');
                        const wait = cache.preloadAll(1, undefined, controller.signal);
                        await sleep(0);
                        controller.abort();
                        await expect(wait).rejects.toMatchObject({ name: 'AbortError' });
                    }
                    cache.addImage('http://example.com/failed.png');
                    await sleep(0);
                    images[4]?.onerror?.(new Error('image error'));
                    await expect(cache.match('http://example.com/failed.png')).rejects.toThrow('image error');
                    const src = 'http://example.com/live.png';
                    cache.addImage(src);
                    await sleep(0);
                    expect(decodes).toBe(6);
                    expect(subscribe).toHaveBeenCalledOnce();
                    if (success) {
                        resolve();
                        await expect(cache.match(src)).resolves.toBe(images[5]);
                    } else {
                        reject(new Error('decode failed'));
                        await expect(cache.match(src)).rejects.toThrow('Failed to decode image');
                    }
                    expect(onError).toHaveBeenCalledTimes(success ? 1 : 2);
                    for (const img of images) {
                        expect(img.onload).toBeNull();
                        expect(img.onerror).toBeNull();
                    }
                } finally {
                    resolve();
                    delete proto.complete;
                    delete proto.decode;
                    subscribe.mockRestore();
                }
            }
        );

        it('disposes image handlers after a cached decode failure', async () => {
            const { cache } = createMockContext('http://example.com');
            const proto = ImageMock.prototype;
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

        it('starts exactly one decode for cached images without scheduling a delay', async () => {
            const proto = ImageMock.prototype;
            proto.complete = true;
            proto.decode = vi.fn(() => Promise.resolve());
            vi.useFakeTimers();
            try {
                const { cache } = createMockContext('http://example.com');
                const src = 'http://example.com/cached.png';
                cache.addImage(src);
                expect(vi.getTimerCount()).toBe(0);
                await expect(cache.match(src)).resolves.toBe(images[0]);
                expect(vi.getTimerCount()).toBe(0);
                cache.addImage(src + '?second');
                images[1]?.onload?.();
                await expect(cache.match(src + '?second')).resolves.toBe(images[1]);
                expect(proto.decode).toHaveBeenCalledTimes(2);
                expect(vi.getTimerCount()).toBe(0);
            } finally {
                delete proto.complete;
                vi.useRealTimers();
            }
        });

        it('cleans up a synchronous decode failure without issuing a second request', async () => {
            const { cache } = createMockContext('http://example.com');
            ImageMock.prototype.decode = () => {
                throw new Error('invalid image');
            };
            const src = 'http://example.com/image.png';
            cache.addImage(src);
            images[0]?.onload?.();
            await expect(cache.match(src)).rejects.toThrow('Failed to decode image');
            expect(images).toHaveLength(1);
            expect(images[0]?.onload).toBeNull();
            expect(images[0]?.onerror).toBeNull();
        });
    });

    describe('onError hook', () => {
        it('delivers every resource error when silent hooks share a pending result', async () => {
            let fail!: (error: Error) => void;
            const result = new Promise<void>((_, reject) => {
                fail = reject;
            });
            const subscribe = vi.spyOn(result, 'then');
            let calls = 0;
            const onError = () => {
                calls++;
                return result;
            };
            const a = createMockContext('http://example.com', { onError });
            const b = createMockContext('http://example.com', { onError });
            try {
                a.onError!(new Error('first'));
                b.onError!(new Error('second'));
                a.onError!(new Error('third'));
                expect(calls).toBe(3);
                expect(subscribe).toHaveBeenCalledTimes(1);
            } finally {
                subscribe.mockRestore();
                fail(new Error('reported later'));
                await Promise.resolve();
            }
        });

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
        it('isolates onError exceptions with no string conversion', () => {
            const context = createMockContext('http://example.com', {
                onError: () => {
                    throw Object.create(null);
                }
            });
            const logged = vi.spyOn(context.logger, 'error');
            context.onError!(new Error('original'));
            expect(logged).toHaveBeenCalledWith(expect.stringContaining('onError callback failed'));
        });

        it.each([
            ['no primitive value', Object.create(null)],
            [
                'single read',
                Object.defineProperty(new Error(), 'message', {
                    get: vi
                        .fn((): string => {
                            throw new Error('second read');
                        })
                        .mockReturnValueOnce('failure')
                })
            ],
            [
                'throwing message',
                Object.defineProperty(new Error(), 'message', {
                    get: () => {
                        throw new Error('read');
                    }
                })
            ]
        ] as const)('reports an unprintable origin check failure (%s) and finishes the queue', async (_, reason) => {
            const onError = vi.fn();
            const { cache } = createMockContext('http://example.com', {
                customIsSameOrigin: () => Promise.reject(reason),
                onError
            });
            const src = 'http://example.com/unavailable.png';
            cache.startDefer();
            await cache.addImage(src);
            await expect(cache.preloadAll()).resolves.toBeUndefined();
            expect(onError).toHaveBeenCalledOnce();
            expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(Error);
            expect(onError.mock.calls[0]?.[0].message).toContain(src);
            await expect(cache.match(src)).rejects.toBe(reason);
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

        it('uses one abort listener across parallel loads and cached batches', async () => {
            const seed = createMockContext('http://example.com');
            for (const cached of [false, true]) {
                const controller = new AbortController();
                const add = vi.spyOn(controller.signal, 'addEventListener');
                const remove = vi.spyOn(controller.signal, 'removeEventListener');
                const { cache } = createMockContext('http://example.com', { cache: seed.cache });
                await collect(cache);
                const progress = vi.fn();
                const loading = cache.preloadAll(4, progress, controller.signal);
                if (!cached) for (const img of images) img.onload?.();
                await loading;
                expect(images).toHaveLength(4);
                expect(progress.mock.calls).toEqual([
                    [0, 4],
                    [4, 4]
                ]);
                expect(add).toHaveBeenCalledOnce();
                expect(remove).toHaveBeenCalledExactlyOnceWith('abort', add.mock.calls[0]![1]);
            }
        });

        it('stops a cached queue before reporting the next batch when aborted between hits', async () => {
            const { cache } = createMockContext('http://example.com');
            await collect(cache);
            const filled = cache.preloadAll(4);
            for (const img of images) img.onload?.();
            await filled;
            await collect(cache);
            const progress = vi.fn();
            const controller = new AbortController();
            const loading = cache.preloadAll(2, progress, controller.signal);
            controller.abort();
            await expect(loading).rejects.toMatchObject({ name: 'AbortError' });
            expect(progress.mock.calls).toEqual([[0, 4]]);
            expect(images).toHaveLength(4);
        });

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
                const src = new URL('image.jpg', 'http://elsewhere.example.org').href;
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

        it('keeps the last queued image alive when a second queue exits through its progress hook', async () => {
            const first = createMockContext('http://example.com', { imageTimeout: 0 }).cache;
            const middle = createMockContext('http://example.com', { cache: first }).cache;
            const last = createMockContext('http://example.com', { cache: first }).cache;
            const signal = new AbortController();
            const shared = urls[0]!;
            first.startDefer();
            await first.addImage(shared);
            const original = first.preloadAll(1, undefined, signal.signal);
            middle.startDefer();
            await middle.addImage(urls[1]!);
            await middle.addImage(shared);
            const stopped = middle.preloadAll(1, (loaded) => {
                if (loaded) throw new Error('stop this queue');
            });
            last.startDefer();
            await last.addImage(urls[2]!);
            await last.addImage(shared);
            const survivor = last.preloadAll(1);
            signal.abort();
            await expect(original).rejects.toMatchObject({ name: 'AbortError' });
            images[1]?.onload?.();
            await expect(stopped).rejects.toThrow('stop this queue');
            expect(images[0]?.onload).toBeTypeOf('function');
            images[0]?.onload?.();
            images[2]?.onload?.();
            await survivor;
            expect(images).toHaveLength(3);
            await expect(last.match(shared)).resolves.toBe(images[0]);
        });

        it('releases a queued retry when the worker can only use its earlier failure', async () => {
            const first = createMockContext('http://example.com', { imageTimeout: 0 }).cache;
            const second = createMockContext('http://example.com', { cache: first }).cache;
            const shared = urls[0]!;
            const release = first.retainForRender();
            first.startDefer();
            await first.addImage(shared);
            const attempt = first.preloadAll(1);
            images[0]?.onerror?.(new Error('first failed'));
            await attempt;
            const failed = first.match(shared);
            await expect(failed).rejects.toThrow('first failed');

            second.startDefer();
            await second.addImage(shared);
            const controller = new AbortController();
            const retry = second.preloadAll(1, undefined, controller.signal);
            first.startDefer();
            await first.addImage(urls[1]!);
            await first.addImage(shared);
            const repeat = first.preloadAll(1);
            controller.abort();
            await expect(retry).rejects.toMatchObject({ name: 'AbortError' });
            expect(images).toHaveLength(3);
            images[2]?.onload?.();
            await repeat;
            expect(first.match(shared)).toBe(failed);
            expect(images[1]?.onload).toBeNull();
            expect(second.match(shared)).toBeUndefined();
            release();
        });

        it.each(['finish', 'abort', 'clear', 'direct', 'retry'])(
            'keeps an image needed by a queued consumer until the last owner releases it (%s)',
            async (outcome) => {
                const firstError = vi.fn();
                const secondError = vi.fn();
                const first = createMockContext('http://example.com', { onError: firstError });
                const second = createMockContext('http://example.com', { cache: first.cache, onError: secondError });
                const a = new AbortController();
                const b = new AbortController();
                const shared = urls[0]!;
                const release = outcome === 'abort' || outcome === 'retry' ? undefined : second.cache.retainForRender();
                first.cache.startDefer();
                await first.cache.addImage(shared);
                const firstLoad = first.cache.preloadAll(1, undefined, a.signal);

                // The shared URL is already registered but the only worker
                // cannot subscribe until the first image in this queue loads.
                second.cache.startDefer();
                await second.cache.addImage(urls[1]!);
                await second.cache.addImage(shared);
                const secondLoad = second.cache.preloadAll(1, undefined, b.signal);
                expect(images).toHaveLength(2);
                a.abort();
                await expect(firstLoad).rejects.toMatchObject({ name: 'AbortError' });
                expect(images[0]?.onload).toBeTypeOf('function');

                if (outcome === 'abort' || outcome === 'clear' || outcome === 'direct') {
                    const direct = outcome === 'direct' ? first.cache.match(shared) : undefined;
                    if (outcome === 'clear') {
                        first.cache.clear();
                        // The image loader detaches its callbacks in the
                        // rejection microtask after aborting the request.
                        await Promise.resolve();
                        expect(images[0]?.onload).toBeNull();
                        expect(images[1]?.onload).toBeTypeOf('function');
                    }
                    b.abort();
                    await expect(secondLoad).rejects.toMatchObject({ name: 'AbortError' });
                    release?.();
                    if (outcome === 'direct') {
                        images[0]?.onload?.();
                        await expect(direct).resolves.toBe(images[0]);
                    } else {
                        expect(first.cache.size()).toBe(0);
                        expect(images[0]?.onload).toBeNull();
                    }
                    expect(images[1]?.onerror).toBeNull();
                } else {
                    if (outcome === 'retry') {
                        images[0]?.onerror?.(new Error('failed before dequeue'));
                        await sleep(0);
                    }
                    images[1]?.onload?.();
                    await sleep(0);
                    expect(images).toHaveLength(outcome === 'retry' ? 3 : 2);
                    const index = outcome === 'retry' ? 2 : 0;
                    images[index]?.onload?.();
                    await secondLoad;
                    await expect(second.cache.match(shared)).resolves.toBe(images[index]);
                    release?.();
                }
                expect(firstError).not.toHaveBeenCalled();
                expect(secondError).not.toHaveBeenCalled();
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

        it('retries a pinned load that failed after its only preloader was cancelled', async () => {
            const onError = vi.fn();
            const first = createMockContext('http://example.com', { onError });
            const second = createMockContext('http://example.com', { cache: first.cache });
            const controller = new AbortController();
            const src = urls[0]!;
            first.cache.startDefer();
            await first.cache.addImage(src);
            const loading = first.cache.preloadAll(1, undefined, controller.signal);
            const pinned = second.cache.match(src);
            controller.abort();
            await expect(loading).rejects.toMatchObject({ name: 'AbortError' });
            images[0]?.onerror?.(new Error('pinned failure'));
            await expect(pinned).rejects.toThrow('pinned failure');
            expect(onError).not.toHaveBeenCalled();
            await second.cache.addImage(src);
            expect(images).toHaveLength(2);
            images[1]?.onload?.();
            await expect(second.cache.match(src)).resolves.toBe(images[1]);
        });

        it('releases each cancelled waiter before the surviving request completes', async () => {
            const src = urls[0]!;
            const seed = createMockContext('http://example.com');
            const onError = vi.fn();
            seed.cache.startDefer();
            await seed.cache.addImage(src);
            const loading = seed.cache.preloadAll();
            for (let i = 0; i < 3; i++) {
                const { cache } = createMockContext('http://example.com', { cache: seed.cache, onError });
                const controller = new AbortController();
                const add = vi.spyOn(controller.signal, 'addEventListener');
                const remove = vi.spyOn(controller.signal, 'removeEventListener');
                cache.startDefer();
                await cache.addImage(src);
                const cancelled = cache.preloadAll(1, undefined, controller.signal);
                controller.abort();
                await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
                expect(add).toHaveBeenCalled();
                for (const [, handler] of add.mock.calls) expect(remove).toHaveBeenCalledWith('abort', handler);
            }
            expect(images).toHaveLength(1);
            images[0]?.onerror?.(new Error('late failure'));
            await loading;
            expect(onError).not.toHaveBeenCalled();
        });

        it('shares the original promise when the origin hook returns a Promise subclass', async () => {
            class Check extends Promise<boolean> {}
            let done!: (value: boolean) => void;
            const result = new Check((resolve) => {
                done = resolve;
            });
            const then = vi.spyOn(result, 'then');
            try {
                const { cache } = createMockContext('http://example.com', { customIsSameOrigin: () => result });
                for (let n = 0; n < 4; n++) {
                    const controller = new AbortController();
                    await collect(cache);
                    const wait = cache.preloadAll(2, undefined, controller.signal);
                    controller.abort();
                    await expect(wait).rejects.toMatchObject({ name: 'AbortError' });
                }
                expect(images).toHaveLength(0);
                expect(then).toHaveBeenCalledOnce();
            } finally {
                done(true);
                then.mockRestore();
            }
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

        it('does not let a later retry replace a failed image while the first render is painting', async () => {
            const src = urls[0]!;
            const onError = vi.fn();
            const first = createMockContext('http://example.com', { onError }).cache;
            const second = createMockContext('http://example.com', { cache: first }).cache;
            const release = first.retainForRender();
            first.startDefer();
            await first.addImage(src);
            const loading = first.preloadAll();
            images[0]?.onerror?.(new Error('first load failed'));
            await loading;
            const failed = first.match(src);
            await expect(failed).rejects.toThrow('first load failed');

            const retry = new AbortController();
            second.startDefer();
            await second.addImage(src);
            const retrying = second.preloadAll(1, undefined, retry.signal);
            expect(images).toHaveLength(2);
            const painted = first.match(src);
            retry.abort();
            await expect(retrying).rejects.toMatchObject({ name: 'AbortError' });
            expect(painted).toBe(failed);
            expect(images[1]?.onload).toBeNull();
            expect(first.size()).toBe(0);
            expect(onError).toHaveBeenCalledOnce();
            release();
            expect(first.match(src)).toBeUndefined();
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

        it('distinguishes SVG file extensions from arbitrary suffixes and data payloads', () => {
            expect(isSVG('http://example.com/remote.SVG?version=12')).toBe(true);
            expect(isSVG('http://example.com/other.svg#icon')).toBe(true);
            expect(isSVG('http://example.com/notsvg')).toBe(false);
            expect(isSVG('data:image/png;name=fake.svg;base64,svg')).toBe(false);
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
