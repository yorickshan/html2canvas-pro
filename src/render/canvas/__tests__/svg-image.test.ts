import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRealContext } from '../../../core/__mocks__/render-context';
import { ImageLoader } from '../../../core/image-loader';
import { MAX_SURFACE_PIXELS, MAX_SURFACE_SIDE } from '../../../core/constants';
import { FEATURES } from '../../../core/features';
import { TokenType } from '../../../css/syntax/token-types';
import { Bounds } from '../../../css/layout/bounds';
import { OBJECT_FIT } from '../../../css/property-descriptors/object-fit';
import { ImageElementContainer } from '../../../dom/replaced-elements/image-element-container';
import { needsWebKitImageSizing, placeReplacedImage } from '../replaced-image';
import { emptySvgViewport, needsSvgTile, prepareSvgTile, readSvgImage, svgViewport } from '../svg-image';

const xml = (attrs = '', body = '') => '<svg xmlns="http://www.w3.org/2000/svg" ' + attrs + '>' + body + '</svg>';
const uri = (s: string) => 'data:image/svg+xml,' + encodeURIComponent(s);
const source = (url: string, width = 300, height = 150) => {
    const image = document.createElement('img');
    image.width = width;
    image.height = height;
    image.src = url;
    return image;
};
const read = (url = uri(xml())) => readSvgImage(source(url), url, 1);
const decoded = () =>
    Object.defineProperties(source(''), {
        naturalWidth: { value: 80 },
        naturalHeight: { value: 40 }
    });

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

describe('static SVG images', () => {
    it.each([
        ['decoded', 'viewBox="0 0 6 12"', 75, 150, 1, OBJECT_FIT.NONE, 75, 150],
        ['decoded', '', 300, 150, 1, OBJECT_FIT.CONTAIN, 80, 40],
        ['decoded', 'width="32" viewBox="0 0 12 12"', 32, 32, 2, OBJECT_FIT.SCALE_DOWN, 32, 32],
        ['decoded', 'viewBox="0 0 48 12"', 300, 75, 2, OBJECT_FIT.NONE, 150, 38],
        ['decoded', 'viewBox="0 0 48 12"', 300, 75, 2, OBJECT_FIT.CONTAIN, 100, 25],
        ['decoded', 'width="27" viewBox="0 0 35 13"', 27, 10, 3, OBJECT_FIT.CONTAIN, 100, 36],
        ['decoded', 'width="50%" height="20" viewBox="0 0 32 16"', 40, 20, 3, OBJECT_FIT.NONE, 14, 6],
        ['density', 'width="32" viewBox="0 0 12 12"', 32, 32, 2, OBJECT_FIT.SCALE_DOWN, 40, 40],
        ['density', 'height="24" viewBox="0 0 12 12"', 24, 24, 2, OBJECT_FIT.SCALE_DOWN, 24, 24],
        ['density', 'width="50%" height="24" viewBox="0 0 12 12"', 24, 24, 2, OBJECT_FIT.SCALE_DOWN, 24, 24],
        ['density', 'width="24" height="24" viewBox="0 0 12 12"', 24, 24, 2, OBJECT_FIT.SCALE_DOWN, 40, 40],
        ['density', 'width="24" height="24" viewBox="0 0 12 12"', 24, 24, 1, OBJECT_FIT.SCALE_DOWN, 24, 24],
        ['density', 'height="72" viewBox="0 0 12 12"', 72, 72, 2, OBJECT_FIT.SCALE_DOWN, 72, 72],
        ['density', 'height="72" viewBox="0 0 12 12"', 72, 72, 1, OBJECT_FIT.SCALE_DOWN, 72, 72],
        ['density', 'height="72" width="50%" viewBox="0 0 12 12"', 72, 72, 1, OBJECT_FIT.SCALE_DOWN, 72, 72],
        ['natural', 'height="72" viewBox="0 0 12 12"', 72, 72, 1, OBJECT_FIT.SCALE_DOWN, 40, 40],
        ['density', 'width="5" viewBox="0 0 12 12"', 5, 5, 3, OBJECT_FIT.SCALE_DOWN, 5, 5],
        // A non-integral estimate cannot reliably recover a second density factor.
        ['density', 'width="9" height="9" viewBox="0 0 12 12"', 9, 9, 1.25, OBJECT_FIT.SCALE_DOWN, 9, 9],
        ['natural', 'width="32" viewBox="0 0 12 12"', 32, 32, 2, OBJECT_FIT.SCALE_DOWN, 16, 16],
        ['natural', 'width="24" height="24" viewBox="0 0 12 12"', 24, 24, 2, OBJECT_FIT.SCALE_DOWN, 24, 24],
        ['density', 'width="24" height="24" viewBox="0 0 12 12"', 24, 24, 2, OBJECT_FIT.NONE, 12, 12]
    ] as const)(
        'uses %s SVG sizing for %s at %sx%s and %sx, fit %s',
        (sizing, attrs, w, h, density, fit, width, height) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
            vi.spyOn(FEATURES, 'SVG_OBJECT_SIZE', 'get').mockReturnValue(sizing);
            const url = uri(xml(attrs));
            const img = Object.defineProperties(source(url, w, h), {
                naturalWidth: { value: w },
                naturalHeight: { value: h }
            });
            const item = new ImageElementContainer(createRealContext(), img);
            item.bounds = new Bounds(0, 0, 100, 40);
            item.intrinsicWidth = Math.floor(w / density);
            item.intrinsicHeight = Math.floor(h / density);
            item.styles.objectFit = fit;
            const svg = readSvgImage(img, url, 1);
            expect(svg).toBeDefined();
            const result = placeReplacedImage(item, img, 1, undefined, true, undefined, svg);
            expect(result?.rect).toMatchObject({ width, height });
        }
    );

    it.each([
        ['viewBox="0 0 12 12"', 0, 0, 1, OBJECT_FIT.FILL, 100, 40, [null, null, 1]],
        ['viewBox="0 0 48 12"', 0, 0, 1, OBJECT_FIT.CONTAIN, 100, 25, [null, null, 4]],
        ['viewBox="0 0 6 12"', 0, 0, 1, OBJECT_FIT.NONE, 20, 40, [null, null, 0.5]],
        ['width="100%" height="100%" viewBox="0 0 12 12"', 0, 0, 1, OBJECT_FIT.COVER, 100, 100, [null, null, 1]],
        ['', 0, 0, 1, OBJECT_FIT.CONTAIN, 100, 40, [null, null, null]],
        ['width="32"', 32, 0, 1, OBJECT_FIT.COVER, 100, 40, [32, null, null]],
        ['height="18"', 0, 18, 1, OBJECT_FIT.FILL, 100, 40, [null, 18, null]],
        ['width="32" viewBox="0 0 12 12"', 32, 0, 2, OBJECT_FIT.SCALE_DOWN, 16, 16, [32, 32, 1]],
        ['height="24" viewBox="0 0 24 12"', 0, 24, 2, OBJECT_FIT.SCALE_DOWN, 24, 12, [48, 24, 2]],
        ['width="50%" height="24" viewBox="0 0 12 12"', 0, 24, 2, OBJECT_FIT.SCALE_DOWN, 12, 12, [null, 24, 1]]
    ] as const)(
        'places a decoded Gecko SVG with missing axes (%s, fit %d x %d)',
        (attrs, w, h, density, fit, width, height, size) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
            const url = uri(xml(attrs));
            const img = Object.defineProperties(source(url, w, h), {
                naturalWidth: { value: w },
                naturalHeight: { value: h },
                complete: { value: true }
            });
            const item = new ImageElementContainer(createRealContext(), img);
            item.bounds = new Bounds(0, 0, 100, 40);
            item.intrinsicWidth = w / density;
            item.intrinsicHeight = h / density;
            item.styles.objectFit = fit;
            const svg = readSvgImage(img, url, 1);
            expect(svg?.size).toEqual(size);
            expect(placeReplacedImage(item, img, 1, undefined, true, undefined, svg)?.rect).toMatchObject({
                width,
                height
            });
            expect([img.width, img.height]).toEqual([w, h]);
            expect(readSvgImage(img, url, 2)?.size).toEqual(size.map((n, i) => (i < 2 && n !== null ? n / 2 : n)));
        }
    );

    it.each(['width="0"', 'height="0px"', 'width="0%"', 'viewBox="0 0 0 12"', 'style="width:2px"', 'width="10"'])(
        'does not infer a missing Gecko viewport for %s',
        (attrs) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
            const url = uri(xml(attrs));
            const img = Object.defineProperty(source(url, 0, 0), 'complete', { value: true });
            expect(readSvgImage(img, url, 1)).toBeUndefined();
        }
    );

    it.each([
        ['width="100" viewBox="0 0 1e-307 1"', 100, 0],
        ['height="100" viewBox="0 0 1e307 1"', 0, 100],
        ['width="25%" height="100" viewBox="0 0 1e307 1"', 0, 100]
    ] as const)('rejects nonfinite inferred SVG axes (%s)', (attrs, w, h) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const url = uri(xml(attrs));
        const img = Object.defineProperty(source(url, w, h), 'complete', { value: true });
        expect(readSvgImage(img, url, 1)).toBeUndefined();
    });

    it('does not turn a pending or alternate source into a drawable Gecko SVG', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const url = uri(xml('viewBox="0 0 12 12"'));
        const pending = Object.defineProperty(source(url, 0, 0), 'complete', { value: false });
        expect(readSvgImage(pending, url, 1)).toBeUndefined();
        const other = Object.defineProperties(source(url, 0, 0), {
            complete: { value: true },
            currentSrc: { value: url + '#other' }
        });
        expect(readSvgImage(other, url, 1)).toBeUndefined();
    });

    it.each([
        [32, 0],
        [0, 24]
    ] as const)('sets both SVG axes before drawing a fitted %d × %d Gecko image', async (w, h) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const url = uri(xml((w ? 'width="32"' : 'height="24"') + ' viewBox="0 0 12 12"'));
        const img = Object.defineProperty(source(url, w, h), 'complete', { value: true });
        const svg = readSvgImage(img, url, 1)!;
        const result = decoded();
        const load = vi.spyOn(ImageLoader.prototype, 'load').mockResolvedValue(result);
        const fit = () => svgViewport(svg, 40, 40, 2, createRealContext(), undefined, undefined, 'object');
        expect(await fit()).toBe(result);
        expect(await fit()).toBe(result);
        expect(load).toHaveBeenCalledTimes(1);
        expect(decodeURIComponent(load.mock.calls[0]![0])).toContain('width="40" height="40"');
        expect(img.getAttribute('src')).toBe(url);
    });

    it('probes WebKit sizing only for an image whose placement can change', () => {
        const image = decoded();
        const item = new ImageElementContainer(createRealContext(), image);
        const ratio = read(uri(xml('viewBox="0 0 20 10"')));
        const fixed = read(uri(xml('width="80" height="40"')));
        const flexible = read();
        for (const fit of [OBJECT_FIT.NONE, OBJECT_FIT.SCALE_DOWN]) {
            item.styles.objectFit = fit;
            expect(needsWebKitImageSizing(item, image)).toBe(false);
            expect(needsWebKitImageSizing(item, image, fixed)).toBe(false);
            expect(needsWebKitImageSizing(item, image, ratio)).toBe(true);
            expect(needsWebKitImageSizing(item, image, flexible)).toBe(true);
            expect(needsWebKitImageSizing(item, document.createElement('canvas'))).toBe(false);
        }
        item.intrinsicWidth = 40;
        item.intrinsicHeight = 20;
        expect(needsWebKitImageSizing(item, image)).toBe(true);
        item.styles.objectFit = OBJECT_FIT.CONTAIN;
        expect(needsWebKitImageSizing(item, image, ratio)).toBe(false);
        expect(needsWebKitImageSizing(item, image, flexible)).toBe(true);
        for (const fit of [OBJECT_FIT.FILL, OBJECT_FIT.COVER]) {
            item.styles.objectFit = fit;
            expect(needsWebKitImageSizing(item, image, flexible)).toBe(false);
        }
        item.intrinsicWidth = 0;
        item.styles.objectFit = OBJECT_FIT.NONE;
        expect(needsWebKitImageSizing(item, image)).toBe(false);
    });

    it.each([
        ['layout', 'viewBox="0 0 20 10"', 20, 10, 13, 6, OBJECT_FIT.NONE, 14, 6],
        ['density', 'viewBox="0 0 20 10"', 20, 10, 13, 6, OBJECT_FIT.NONE, 14, 6],
        ['layout', 'viewBox="0 0 6 12"', 6, 12, 6, 12, OBJECT_FIT.NONE, 6, 12],
        ['layout', '', 300, 150, 80, 40, OBJECT_FIT.CONTAIN, 80, 40],
        ['layout', '', 300, 150, 100, 40, OBJECT_FIT.CONTAIN, 100, 40],
        ['layout', 'width="32" viewBox="0 0 12 12"', 12, 12, 6, 6, OBJECT_FIT.SCALE_DOWN, 6, 6],
        ['layout', 'width="24" height="24" viewBox="0 0 12 12"', 24, 24, 12, 12, OBJECT_FIT.NONE, 12, 12],
        ['density', '', 300, 150, 300, 150, OBJECT_FIT.CONTAIN, 100, 40],
        ['density', 'viewBox="0 0 6 12"', 75, 150, 75, 150, OBJECT_FIT.NONE, 75, 150],
        ['density', 'width="32" viewBox="0 0 12 12"', 32, 32, 16, 16, OBJECT_FIT.SCALE_DOWN, 16, 16],
        ['decoded', 'viewBox="0 0 6 12"', 75, 150, 75, 150, OBJECT_FIT.NONE, 20, 40],
        ['decoded', 'width="32" viewBox="0 0 12 12"', 32, 32, 16, 16, OBJECT_FIT.SCALE_DOWN, 32, 32],
        ['density', undefined, 200, 80, 50, 20, OBJECT_FIT.NONE, 50, 20],
        ['layout', undefined, 200, 80, 50, 20, OBJECT_FIT.SCALE_DOWN, 50, 20],
        ['decoded', undefined, 200, 80, 50, 20, OBJECT_FIT.SCALE_DOWN, 100, 40]
    ] as const)(
        'fits WebKit %s for %s (%sx%s decoded, %sx%s in CSS)',
        (sizing, attrs, w, h, iw, ih, fit, width, height) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            const url = attrs === undefined ? 'sample.png' : uri(xml(attrs));
            const img = Object.defineProperties(source(url, w, h), {
                naturalWidth: { value: w },
                naturalHeight: { value: h }
            });
            const item = new ImageElementContainer(createRealContext(), img);
            item.bounds = new Bounds(0, 0, 100, 40);
            item.intrinsicWidth = iw;
            item.intrinsicHeight = ih;
            item.styles.objectFit = fit;
            const result = placeReplacedImage(
                item,
                img,
                1,
                undefined,
                true,
                undefined,
                readSvgImage(img, url, 1),
                sizing
            );
            expect(result?.rect).toMatchObject({ width, height });
        }
    );

    it('requires a matching WebKit SVG for a zero natural viewport', () => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const url = uri(xml('width="1" height="2"'));
        const img = Object.defineProperties(source(url, 1, 2), {
            naturalWidth: { value: 1 },
            naturalHeight: { value: 2 }
        });
        expect(emptySvgViewport(img, url, 3)).toBe(true);
        expect(emptySvgViewport(img, url, 2)).toBe(false);
        expect(emptySvgViewport(img, url, 1, true)).toBe(true);
        expect(emptySvgViewport(img, uri(xml()), 1, true)).toBe(false);
        expect(emptySvgViewport(img, uri(xml()), 3)).toBe(false);
        expect(emptySvgViewport(document.createElement('canvas'), url, 3)).toBe(false);
        img.srcset = 'other.png 1x';
        expect(emptySvgViewport(img, url, 3)).toBe(false);
        img.removeAttribute('srcset');
        model.mockReturnValue('gecko');
        expect(emptySvgViewport(img, url, 3)).toBe(false);
        expect(emptySvgViewport(img, url, 1, true)).toBe(false);
    });

    it('does not read layout dimensions for bitmap or external sources', () => {
        const img = source('photo.webp');
        const width = vi.spyOn(img, 'width', 'get');
        for (const url of ['photo.webp', 'https://example.invalid/icon.svg', 'data:image/png;base64,AAAA']) {
            expect(readSvgImage(img, url, 1)).toBeUndefined();
        }
        expect(width).not.toHaveBeenCalled();
    });

    it('shares only matching loaded sources within a painter', () => {
        const cache = {};
        const url = uri(xml('width="32" viewBox="0 0 4 3"'));
        const img = source(url, 32, 24);
        const svg = readSvgImage(img, url, 1, cache);
        expect(svg).toBeDefined();
        expect(readSvgImage(img, url, 1, cache)).toBe(svg);
        expect(readSvgImage(img, url, 1, {})).not.toBe(svg);
        expect(readSvgImage(img, url, 2, cache)?.size).toEqual([16, 12, 4 / 3]);
        expect(readSvgImage(img, url, 1, cache)?.size).toEqual([32, 24, 4 / 3]);
        img.src = uri(xml());
        expect(readSvgImage(img, url, 1, cache)).toBeUndefined();
    });

    it('evicts the least recently used source when a ninth SVG is painted', () => {
        const cache = {};
        const url = uri(xml());
        const images = Array.from({ length: 9 }, () => source(url));
        const lookup = (i: number) => readSvgImage(images[i]!, url, 1, cache);
        const first = lookup(0);
        const second = lookup(1);
        for (let i = 2; i < 8; i++) lookup(i);
        expect(lookup(0)).toBe(first);
        lookup(8);
        expect(lookup(0)).toBe(first);
        expect(lookup(1)).not.toBe(second);
    });

    it('distinguishes browser fallback sizes from natural dimensions', () => {
        expect(read()?.size).toEqual([null, null, null]);
        const url = uri(xml('height="auto" width="40px"'));
        expect(readSvgImage(source(url, 40), url, 2)?.size).toEqual([20, null, null]);
        const relative = uri(xml("width = '100%' height='50%' viewBox='-2 0 2.4e1,8'"));
        expect(read(relative)?.size).toEqual([null, null, 3]);
    });

    it('preserves the original image for external URLs and cache substitutions', () => {
        const url = uri(xml());
        const proxy = source(uri(xml('width="20"')));
        expect(readSvgImage(proxy, url, 1)).toBeUndefined();
        expect(read('https://example.invalid/tile.svg')).toBeUndefined();
        expect(read('blob:https://example.invalid/tile')).toBeUndefined();
        expect(readSvgImage(source(url, 0), url, 1)).toBeUndefined();
        const alternate = source(url);
        alternate.srcset = 'tile.png 2x';
        expect(readSvgImage(alternate, url, 1)).toBeUndefined();
        const picture = source(url);
        Object.defineProperty(picture, 'currentSrc', { value: 'https://example.invalid/selected.svg' });
        expect(readSvgImage(picture, url, 1)).toBeUndefined();
    });

    it('leaves unsupported markup, explicit coordinates and invalid inputs untouched', () => {
        for (const url of [
            uri(xml('width="32" height="20"')),
            uri(xml('width="0%" height="28"')),
            uri(xml('width="2em"')),
            uri(xml('height="calc(50% - 1px)"')),
            uri(xml('style="width:12px"')),
            uri(xml('viewBox="0 0 0 2"')),
            uri(xml('viewBox="0 0 1e999 3"')),
            uri(xml('viewBox="0 0 10"')),
            uri(xml('width="1" broken')),
            uri(xml('', '<style>svg{height:10px}</style>')),
            uri(xml('', '<animate attributeName="width"/>')),
            uri(xml('', '<image href="icon.png"/>')),
            uri(xml('', '<foreignObject/>')),
            uri(xml('', '<rect/>'.repeat(10000))),
            uri(xml()) + '#part',
            'data:image/svg+xml,%E0',
            'data:image/svg+xml;base64,###',
            uri('<!DOCTYPE svg>' + xml())
        ])
            expect(read(url)).toBeUndefined();
    });

    it('fits a mixed SVG once on Blink before M134, keeping masks and backgrounds independent', async () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        vi.spyOn(FEATURES, 'SVG_OBJECT_SIZE', 'get').mockReturnValue('decoded');
        const context = createRealContext();
        const svg = read(uri(xml('width="50%" height="20" viewBox="0 0 32 16"')))!;
        const other = decoded();
        const load = vi.spyOn(ImageLoader.prototype, 'load').mockResolvedValue(other);
        const sample = (use?: 'mask' | 'object') => svgViewport(svg, 14, 6, 1, context, undefined, undefined, use);
        expect(await sample('object')).toBe(svg.image);
        expect(load).not.toHaveBeenCalled();
        expect(await sample()).toBe(other);
        expect(await sample('mask')).toBe(other);
        expect(await sample('object')).toBe(svg.image);
        expect(load).toHaveBeenCalledOnce();
    });

    it('keeps alternating mask and ordinary viewports distinct at identical dimensions', async () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const context = createRealContext();
        const svg = read(uri(xml('viewBox="0 0 16 3"')))!;
        const fitted = decoded();
        const ordinary = decoded();
        const load = vi
            .spyOn(ImageLoader.prototype, 'load')
            .mockResolvedValueOnce(fitted)
            .mockResolvedValueOnce(ordinary);
        const sample = (use?: 'mask' | 'object') => svgViewport(svg, 160, 30, 1, context, undefined, undefined, use);
        expect(await sample('mask')).toBe(fitted);
        expect(await sample()).toBe(ordinary);
        expect(await sample('mask')).toBe(fitted);
        expect(await sample('object')).toBe(ordinary);
        expect(load).toHaveBeenCalledTimes(2);
        expect(decodeURIComponent(load.mock.calls[0]![0])).toContain('preserveAspectRatio="none"');
        expect(decodeURIComponent(load.mock.calls[1]![0])).not.toContain('preserveAspectRatio');
    });

    it('keeps unrelated attributes and the tree intact, including UTF-8 in base64', async () => {
        const bytes = String.fromCharCode(
            ...new TextEncoder().encode(xml('data-note="width=\'99\'" width="100%"', '<text>蓝色</text>'))
        );
        const url = 'data:image/svg+xml;base64,' + btoa(bytes);
        const svg = read(url)!;
        const image = decoded();
        const load = vi.spyOn(ImageLoader.prototype, 'load').mockResolvedValue(image);
        const context = createRealContext();
        const initial = svg.image.src;
        expect(await svgViewport(svg, 80, 40, 1, context)).toBe(image);
        expect(await svgViewport(svg, 80, 40, 2, context)).toBe(image);
        expect(load).toHaveBeenCalledTimes(1);
        const data = load.mock.calls[0]![0].split(',')[1]!;
        expect(atob(data)).toBe(bytes.replace('width="100%"', 'width="80" height="40"'));
        expect(svg.image.src).toBe(initial);
        await svgViewport(svg, 40, 40, 1, context);
        await svgViewport(svg, 80, 40, 1, context);
        expect(load).toHaveBeenCalledTimes(2);
        await svgViewport(svg, 96, 40, 1, context);
        expect(load).toHaveBeenCalledTimes(3);
    });

    it('reuses the two most recently decoded sizes and bypasses storage for large viewports', async () => {
        const svg = read()!;
        const context = createRealContext();
        const images = Array.from({ length: 6 }, decoded);
        let count = 0;
        const load = vi.spyOn(ImageLoader.prototype, 'load').mockImplementation(async () => images[count++]);
        const results = [];
        for (const width of [32, 64, 32, 96, 32, 1024, 1024, 32]) {
            results.push(await svgViewport(svg, width, 96, 1, context));
        }
        expect(load).toHaveBeenCalledTimes(6);
        for (const [i, ref] of [0, 1, 0, 2, 3, 4, 5, 3].entries()) expect(results[i]).toBe(images[ref]);
    });

    it('resolves only the missing axis without a viewBox', async () => {
        const url = uri(xml('width="36"'));
        const svg = readSvgImage(source(url, 36), url, 1)!;
        const load = vi.spyOn(ImageLoader.prototype, 'load').mockResolvedValue(decoded());
        await svgViewport(svg, 120, 45, 1, createRealContext());
        expect(decodeURIComponent(load.mock.calls[0]![0])).toContain('width="36" height="45"');
    });

    it.each([
        ['layout', false, 1, true, 120, 45],
        ['layout', false, 2, true, 120, 45],
        ['density', false, 1, false, 120, 45],
        ['density', false, 2, true, 120, 45],
        ['decoded', false, 2, false, 120, 45],
        ['decoded', true, 2, undefined, 60, 45],
        ['decoded', undefined, 2, undefined, 60, 45],
        [undefined, undefined, 2, undefined, 60, 45]
    ] as const)(
        'keeps the tile viewport separate from the object for %s, percentages %s, %sx',
        async (objectFit, percentageViewport, density, deriveRatio, w, h) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            const probe = vi
                .spyOn(FEATURES, 'WEBKIT_IMAGE_SIZING', 'get')
                .mockResolvedValue(objectFit ? { objectFit, percentageViewport } : undefined);
            const url = uri(xml('width="50%"'));
            const img = source(url);
            const cache = {};
            const svg = readSvgImage(img, url, density, cache)!;
            const load = vi.spyOn(ImageLoader.prototype, 'load').mockResolvedValue(decoded());
            expect(needsSvgTile(svg)).toBe(true);
            await prepareSvgTile(svg);
            expect(needsSvgTile(svg)).toBe(false);
            expect(svg.tileSize?.[4]?.fromArea).toBe(deriveRatio);
            expect(svg.size[4]).toBeUndefined();
            const context = createRealContext();
            for (const purpose of ['tile', 'object', 'tile'] as const) {
                await svgViewport(svg, 120, 45, 1, context, undefined, undefined, purpose);
            }
            expect(readSvgImage(img, url, density, cache)).toBe(svg);
            expect(probe).toHaveBeenCalledOnce();
            expect(decodeURIComponent(load.mock.calls[0]![0])).toContain(`width="${w}" height="${h}"`);
            expect(load).toHaveBeenCalledTimes(w === 60 ? 1 : 2);
            if (w !== 60) expect(decodeURIComponent(load.mock.calls[1]![0])).toContain('width="60" height="45"');
        }
    );

    it('probes a viewBox only for a size below one device pixel and retains both image ratios', async () => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const probe = vi
            .spyOn(FEATURES, 'WEBKIT_IMAGE_SIZING', 'get')
            .mockResolvedValue({ objectFit: 'layout', percentageViewport: false, fractional: true });
        const svg = read(uri(xml('viewBox="0 0 20 10"')))!;
        const size = (n: number) => [{ type: TokenType.DIMENSION_TOKEN, number: n, unit: 'px', flags: 0 }] as const;
        expect(needsSvgTile(svg)).toBe(false);
        expect(needsSvgTile(svg, [...size(8)], 2)).toBe(false);
        expect(needsSvgTile(svg, [...size(0.5)], 2)).toBe(false);
        expect(needsSvgTile(svg, [...size(0.25)], 2)).toBe(true);
        await prepareSvgTile(svg);
        expect(needsSvgTile(svg, [...size(0.25)], 2)).toBe(false);
        expect(probe).toHaveBeenCalledOnce();
        expect(svg.tileSize?.slice(0, 3)).toEqual([null, null, 2]);
        expect(svg.tileSize?.[4]?.fractional).toBe(true);
        expect(svg.size).toEqual([null, null, 2]);
        model.mockReturnValue('blink');
        expect(needsSvgTile(read(uri(xml('viewBox="0 0 1 2"')))!, [...size(0.25)], 2)).toBe(false);
    });

    it.each([
        ['width="24px"', 2, 12, null, null],
        ['height="48"', 3, null, 16, null],
        ['width="50%" height="24"', 2, null, 12, null],
        ['height="50%" width="24" viewBox="0 0 8 4"', 2, 12, null, 2]
    ] as const)(
        'retains a single WebKit %s at %sx separately from the decoded image',
        async (attrs, density, w, h, ratio) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            vi.spyOn(FEATURES, 'WEBKIT_IMAGE_SIZING', 'get').mockResolvedValue({
                objectFit: 'layout',
                percentageViewport: false,
                fractional: true
            });
            const url = uri(xml(attrs));
            const svg = readSvgImage(source(url), url, density)!;
            const original = svg.size.slice();
            expect(needsSvgTile(svg)).toBe(true);
            await prepareSvgTile(svg);
            expect(svg.tileSize?.slice(0, 4)).toEqual([w, h, ratio, density]);
            expect(svg.size).toEqual(original);
            if (ratio === null) {
                const load = vi.spyOn(ImageLoader.prototype, 'load').mockResolvedValue(decoded());
                await svgViewport(svg, 20.5, 22.5, 2, createRealContext(), undefined, undefined, 'tile');
                expect(decodeURIComponent(load.mock.calls[0]![0])).toContain('width="21" height="23"');
            }
        }
    );

    it('leaves ambiguous or extreme SVG dimensions on the decoded path', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        for (const attrs of [
            'width="1"',
            'width="0"',
            'width="99999999"',
            'width="2" height="30%" viewBox="0 0 1 2" preserveAspectRatio="none"',
            'height="25" viewBox="0 0 4 2"'
        ]) {
            const url = uri(xml(attrs));
            const svg = readSvgImage(source(url), url, 2)!;
            expect(needsSvgTile(svg)).toBe(false);
        }
    });

    it('scales the SVG coordinate space on the percentage axis alone', async () => {
        const url = uri(xml('width="50%" height="28"'));
        const svg = readSvgImage(source(url, 300, 28), url, 1)!;
        expect(svg.size).toEqual([null, 28, null]);
        const load = vi.spyOn(ImageLoader.prototype, 'load').mockResolvedValue(decoded());
        await svgViewport(svg, 120, 45, 1, createRealContext());
        expect(decodeURIComponent(load.mock.calls[0]![0])).toContain('width="60" height="28"');
    });

    it('does not request oversized or empty viewports', () => {
        const load = vi.spyOn(ImageLoader.prototype, 'load');
        const svg = read()!;
        const context = createRealContext();
        expect(svgViewport(svg, 0, 1, 1, context)).toBe(svg.image);
        expect(svgViewport(svg, MAX_SURFACE_SIDE + 1, 1, 1, context)).toBe(svg.image);
        const edge = Math.sqrt(MAX_SURFACE_PIXELS) + 1;
        expect(svgViewport(svg, edge, edge, 1, context)).toBe(svg.image);
        expect(load).not.toHaveBeenCalled();
    });

    it('uses the original on failure, allows retry and detaches the cancellation listener', async () => {
        const svg = read()!;
        const context = createRealContext();
        const controller = new AbortController();
        const remove = vi.spyOn(controller.signal, 'removeEventListener');
        const next = decoded();
        vi.spyOn(ImageLoader.prototype, 'load').mockRejectedValueOnce(new Error('blocked')).mockResolvedValueOnce(next);
        expect(await svgViewport(svg, 80, 40, 1, context, controller.signal)).toBe(svg.image);
        expect(remove).toHaveBeenCalledTimes(1);
        expect(await svgViewport(svg, 80, 40, 1, context, controller.signal)).toBe(next);
        expect(remove).toHaveBeenCalledTimes(2);
    });

    it('observes cancellation inside listener registration before starting another decoder', async () => {
        const controller = new AbortController();
        const { signal } = controller;
        const add = signal.addEventListener.bind(signal);
        const remove = vi.spyOn(signal, 'removeEventListener');
        vi.spyOn(signal, 'addEventListener').mockImplementation((type, listener, options) => {
            controller.abort();
            add(type, listener, options);
        });
        const load = vi.spyOn(ImageLoader.prototype, 'load').mockResolvedValue(decoded());
        await expect(svgViewport(read()!, 80, 40, 1, createRealContext(), signal, 0)).rejects.toMatchObject({
            name: 'AbortError'
        });
        expect(load).not.toHaveBeenCalled();
        expect(remove).toHaveBeenCalledTimes(1);
    });

    it.each(['abort', 'timeout'])('releases only the private decoder on %s', async (reason) => {
        vi.useFakeTimers();
        const svg = read()!;
        const context = createRealContext();
        const original = svg.image.src;
        const image = document.createElement('img');
        Object.defineProperty(image, 'complete', { value: false });
        vi.stubGlobal('Image', function () {
            return image;
        });
        const controller = new AbortController();
        const result = svgViewport(svg, 80, 40, 1, context, controller.signal, 10);
        expect(image.onload).toBeTypeOf('function');
        if (reason === 'abort') {
            controller.abort();
            await expect(result).rejects.toMatchObject({ name: 'AbortError' });
        } else {
            await vi.advanceTimersByTimeAsync(10);
            expect(await result).toBe(svg.image);
        }
        expect(image.onload).toBeNull();
        expect(image.onerror).toBeNull();
        expect(image.hasAttribute('src')).toBe(false);
        expect(svg.image.src).toBe(original);
        expect(svg.last).toBeUndefined();
        expect(vi.getTimerCount()).toBe(0);
    });
});
