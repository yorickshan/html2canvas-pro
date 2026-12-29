import { strictEqual, ok, deepStrictEqual } from 'assert';
import { vi } from 'vitest';
import { Cache, ResourceOptions } from '../cache-storage';
import { Context } from '../context';
import { Bounds } from '../../css/layout/bounds';
import { Html2CanvasConfig } from '../../config';

describe('Cache LRU', () => {
    let context: Context;
    let cache: Cache;

    beforeEach(() => {
        const mockWindow = {
            document: {
                createElement: (_name: string) => {
                    let _href = '';
                    return {
                        set href(value: string) {
                            _href = value;
                        },
                        get href() {
                            return _href;
                        },
                        get protocol() {
                            return 'http:';
                        },
                        get hostname() {
                            return 'localhost';
                        },
                        get port() {
                            return '';
                        }
                    };
                }
            },
            location: { href: 'http://localhost/' }
        } as unknown as Window;

        const config = new Html2CanvasConfig({ window: mockWindow });
        context = new Context(
            {
                logging: false,
                imageTimeout: 15000,
                useCORS: false,
                allowTaint: false
            },
            new Bounds(0, 0, 800, 600),
            config
        );

        const options: ResourceOptions = {
            imageTimeout: 15000,
            useCORS: false,
            allowTaint: false,
            maxCacheSize: 3 // Small size for testing
        };

        cache = new Cache(context, options);
    });

    it('should enforce maximum cache size', () => {
        strictEqual(cache.getMaxSize(), 3);
        strictEqual(cache.size(), 0);
    });

    it('should add images to cache', () => {
        const blob1 = 'blob:http://localhost/image1';
        const blob2 = 'blob:http://localhost/image2';

        cache.addImage(blob1);
        strictEqual(cache.size(), 1);

        cache.addImage(blob2);
        strictEqual(cache.size(), 2);
    });

    it('should not exceed max cache size', () => {
        const blobs = [
            'blob:http://localhost/image1',
            'blob:http://localhost/image2',
            'blob:http://localhost/image3',
            'blob:http://localhost/image4' // This should trigger eviction
        ];

        blobs.forEach((blob) => cache.addImage(blob));

        // Should not exceed max size (3)
        strictEqual(cache.size(), 3);
    });

    it('should evict least recently used entry when full', async () => {
        const blob1 = 'blob:http://localhost/image1';
        const blob2 = 'blob:http://localhost/image2';
        const blob3 = 'blob:http://localhost/image3';
        const blob4 = 'blob:http://localhost/image4';

        // Add 3 images (fill cache)
        cache.addImage(blob1);
        await new Promise((resolve) => setTimeout(resolve, 10));

        cache.addImage(blob2);
        await new Promise((resolve) => setTimeout(resolve, 10));

        cache.addImage(blob3);
        await new Promise((resolve) => setTimeout(resolve, 10));

        strictEqual(cache.size(), 3);

        // Access blob2 and blob3 (update their access time)
        cache.match(blob2);
        await new Promise((resolve) => setTimeout(resolve, 10));

        cache.match(blob3);
        await new Promise((resolve) => setTimeout(resolve, 10));

        // Add blob4 - should evict blob1 (oldest, never accessed)
        cache.addImage(blob4);

        strictEqual(cache.size(), 3);

        // blob1 should be evicted
        strictEqual(cache.match(blob1), undefined);

        // blob2, blob3, blob4 should exist
        ok(cache.match(blob2) !== undefined);
        ok(cache.match(blob3) !== undefined);
        ok(cache.match(blob4) !== undefined);
    });

    it('should update access time on repeated access', async () => {
        const blob1 = 'blob:http://localhost/image1';
        const blob2 = 'blob:http://localhost/image2';
        const blob3 = 'blob:http://localhost/image3';

        cache.addImage(blob1);
        await new Promise((resolve) => setTimeout(resolve, 10));

        cache.addImage(blob2);
        await new Promise((resolve) => setTimeout(resolve, 10));

        cache.addImage(blob3);
        strictEqual(cache.size(), 3);

        // Access blob1 multiple times (update access time)
        cache.match(blob1);
        await new Promise((resolve) => setTimeout(resolve, 10));

        cache.addImage(blob1); // Should update access time
        await new Promise((resolve) => setTimeout(resolve, 10));

        // Add 4th image - should evict blob2 (oldest unaccessed)
        const blob4 = 'blob:http://localhost/image4';
        cache.addImage(blob4);

        strictEqual(cache.size(), 3);
        strictEqual(cache.match(blob2), undefined); // Evicted
        ok(cache.match(blob1) !== undefined); // Still exists
    });

    it('should clear all cache entries', () => {
        cache.addImage('blob:http://localhost/image1');
        cache.addImage('blob:http://localhost/image2');
        strictEqual(cache.size(), 2);

        cache.clear();
        strictEqual(cache.size(), 0);
    });

    it('should return cache keys', async () => {
        const blob1 = 'blob:http://localhost/image1';
        const blob2 = 'blob:http://localhost/image2';

        cache.addImage(blob1);
        cache.addImage(blob2);

        deepStrictEqual(await cache.keys(), [blob1, blob2]);
    });

    it('should throw error for invalid max size', () => {
        const options: ResourceOptions = {
            imageTimeout: 15000,
            useCORS: false,
            allowTaint: false,
            maxCacheSize: 0 // Invalid
        };

        try {
            new Cache(context, options);
            ok(false, 'Should have thrown error');
        } catch (error: any) {
            ok(error.message.includes('at least 1'));
        }
    });

    it('should use default max size if not specified', () => {
        const options: ResourceOptions = {
            imageTimeout: 15000,
            useCORS: false,
            allowTaint: false
            // maxCacheSize not specified
        };

        const cacheWithDefault = new Cache(context, options);
        strictEqual(cacheWithDefault.getMaxSize(), 100); // Default
    });
});

describe('Cache cross-origin image loading (issue #229)', () => {
    let context: Context;
    let cache: Cache;

    beforeEach(() => {
        // Use the real jsdom window so URL origins are parsed correctly.
        const config = new Html2CanvasConfig({ window: window });
        context = new Context(
            { logging: false, imageTimeout: 15000, useCORS: false, allowTaint: false },
            new Bounds(0, 0, 800, 600),
            config
        );

        cache = new Cache(context, {
            imageTimeout: 15000,
            useCORS: false,
            allowTaint: false
        });
    });

    it('attempts a CORS load for cross-origin images when allowTaint is disabled', async () => {
        // With allowTaint disabled, cross-origin images used to be skipped
        // entirely. They are now loaded with crossOrigin='anonymous', which is
        // safe (never taints the canvas) and succeeds for CORS-enabled hosts.
        const instances: MockImage[] = [];
        class MockImage {
            decode = vi.fn(() => Promise.resolve());
            crossOrigin: string | null = null;
            complete = false;
            onload: (() => void) | null = null;
            onerror: (() => void) | null = null;
            private _src = '';
            constructor() {
                instances.push(this);
            }
            set src(v: string) {
                this._src = v;
                setTimeout(() => {
                    this.complete = true;
                    this.onload?.();
                }, 0);
            }
            get src() {
                return this._src;
            }
        }
        vi.stubGlobal('Image', MockImage);
        try {
            const url = 'https://example.com/image.png';
            await cache.addImage(url);
            const image = await cache.match(url);
            ok(image, 'cross-origin image should be loaded (CORS attempt)');
            const loaderImage = instances.find((i) => i.src === url);
            ok(loaderImage, 'the image load should have been attempted');
            // the loader sets crossOrigin='anonymous' so the canvas stays clean
            strictEqual(loaderImage.crossOrigin, 'anonymous');
            strictEqual(loaderImage.decode.mock.calls.length, 1);
        } finally {
            vi.unstubAllGlobals();
        }
    });
});

describe('Cache.preloadAll progress callback', () => {
    it('reports (0, total) once upfront and (settled, total) after each batch', async () => {
        const config = new Html2CanvasConfig({ window: window });
        const context = new Context(
            { logging: false, imageTimeout: 15000, useCORS: false, allowTaint: false },
            new Bounds(0, 0, 800, 600),
            config
        );
        const cache = new Cache(context, { imageTimeout: 15000, useCORS: false, allowTaint: false });

        class MockImage {
            crossOrigin: string | null = null;
            complete = false;
            onload: (() => void) | null = null;
            onerror: (() => void) | null = null;
            set src(_v: string) {
                setTimeout(() => {
                    this.complete = true;
                    this.onload?.();
                }, 0);
            }
        }
        vi.stubGlobal('Image', MockImage);
        try {
            cache.startDefer();
            cache.addImage('https://example.com/a.png');
            cache.addImage('https://example.com/b.png');
            cache.addImage('https://example.com/c.png');

            const events: Array<[number, number]> = [];
            await cache.preloadAll(2, (loaded, total) => events.push([loaded, total]));

            // 3 URLs at concurrency 2 → batches of 2 then 1.
            deepStrictEqual(events, [
                [0, 3],
                [2, 3],
                [3, 3]
            ]);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('does not invoke the callback when nothing was collected', async () => {
        const config = new Html2CanvasConfig({ window: window });
        const context = new Context(
            { logging: false, imageTimeout: 15000, useCORS: false, allowTaint: false },
            new Bounds(0, 0, 800, 600),
            config
        );
        const cache = new Cache(context, { imageTimeout: 15000, useCORS: false, allowTaint: false });

        const onProgress = vi.fn();
        await cache.preloadAll(10, onProgress);
        strictEqual(onProgress.mock.calls.length, 0);
    });
});

describe('Cache.defer-mode eviction exemption', () => {
    const makeCache = (maxCacheSize: number) => {
        const config = new Html2CanvasConfig({ window: window });
        const context = new Context(
            { logging: false, imageTimeout: 15000, useCORS: false, allowTaint: false },
            new Bounds(0, 0, 800, 600),
            config
        );
        return new Cache(context, { imageTimeout: 15000, useCORS: false, allowTaint: false, maxCacheSize });
    };

    class MockImage {
        crossOrigin: string | null = null;
        complete = false;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_v: string) {
            setTimeout(() => {
                this.complete = true;
                this.onload?.();
            }, 0);
        }
    }

    it('keeps every deferred image when more unique URLs are collected than maxSize', async () => {
        const cache = makeCache(3);
        vi.stubGlobal('Image', MockImage);
        try {
            const release = cache.retainForRender();
            cache.startDefer();
            const urls = [
                'https://example.com/1.png',
                'https://example.com/2.png',
                'https://example.com/3.png',
                'https://example.com/4.png',
                'https://example.com/5.png'
            ];
            urls.forEach((url) => cache.addImage(url));
            // Collected, not loaded yet.
            strictEqual(cache.size(), 0);

            await cache.preloadAll(2);

            // The renderer never reloads on match(); every collected image
            // must still be present even though maxSize is 3.
            strictEqual(cache.size(), 5);
            for (const url of urls) {
                ok(cache.match(url) !== undefined, `${url} must survive the preload window`);
            }
            release();
            strictEqual(cache.size(), 3);
            strictEqual(cache.match(urls[0]!), undefined);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('resumes LRU eviction after preloadAll completes', async () => {
        const cache = makeCache(3);
        vi.stubGlobal('Image', MockImage);
        try {
            cache.startDefer();
            const urls = [
                'https://example.com/1.png',
                'https://example.com/2.png',
                'https://example.com/3.png',
                'https://example.com/4.png'
            ];
            urls.forEach((url) => cache.addImage(url));
            await cache.preloadAll(2);
            strictEqual(cache.size(), 3);

            // Normal-mode loads evict again (shared-cache memory bound).
            cache.addImage('https://example.com/5.png');
            strictEqual(cache.size(), 3);
            strictEqual(cache.match('https://example.com/1.png'), undefined);
            ok(cache.match('https://example.com/5.png') !== undefined);
        } finally {
            vi.unstubAllGlobals();
        }
    });
});

describe('Cache image decoding', () => {
    it('resolves synchronously-complete images via decode() without the 500ms timer', async () => {
        const decode = vi.fn(() => Promise.resolve());
        class FakeImage {
            decode = decode;
            complete = true;
            crossOrigin = '';
            onload: (() => void) | null = null;
            onerror: (() => void) | null = null;
            src = '';
        }
        const src = 'data:image/png;base64,AAAA';
        const mockWindow = {
            Image: FakeImage,
            document: {
                createElement: (_name: string) => {
                    let _href = '';
                    return {
                        set href(value: string) {
                            _href = value;
                        },
                        get href() {
                            return _href;
                        },
                        get protocol() {
                            return 'http:';
                        },
                        get hostname() {
                            return 'localhost';
                        },
                        get port() {
                            return '';
                        }
                    };
                }
            },
            location: { href: 'http://localhost/' }
        } as unknown as Window;

        const context = new Context(
            { logging: false, imageTimeout: 5000, useCORS: false, allowTaint: false },
            new Bounds(0, 0, 800, 600),
            new Html2CanvasConfig({ window: mockWindow })
        );
        const cache = new Cache(context, {
            imageTimeout: 5000,
            useCORS: false,
            allowTaint: false
        });

        await cache.addImage(src);
        const image = await cache.match(src);
        expect(image).toBeInstanceOf(FakeImage);
        expect(decode).toHaveBeenCalledTimes(1);
    });
});
