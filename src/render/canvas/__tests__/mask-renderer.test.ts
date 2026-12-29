import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMockContext } from '../../__mocks__/canvas';
import { ImageLoader } from '../../../core/image-loader';
import { createRealContext } from '../../../core/__mocks__/render-context';
import { FEATURES } from '../../../core/features';
import { paintMaskLayers, type MaskLayerStyles } from '../mask-renderer';
import type { MaskPatterns } from '../webkit-gradient';
import { TokenType } from '../../../css/syntax/tokenizer';
import { BACKGROUND_REPEAT } from '../../../css/property-descriptors/background-repeat';
import {
    CSSImageType,
    CSSRadialShape,
    type CSSURLImage,
    type CSSLinearGradientImage,
    type CSSRadialGradientImage
} from '../../../css/types/image';
import { FIFTY_PERCENT, HUNDRED_PERCENT, ZERO_LENGTH } from '../../../css/types/length-percentage';

const ctx = createMockContext;

const styles = (overrides: Partial<MaskLayerStyles> = {}): MaskLayerStyles => ({
    maskPosition: [[ZERO_LENGTH, ZERO_LENGTH]],
    maskRepeat: [BACKGROUND_REPEAT.NO_REPEAT],
    maskSize: [],
    ...overrides
});

describe('paintMaskLayers', () => {
    const vector = (attrs: string) => {
        const data = '<svg xmlns="http://www.w3.org/2000/svg" ' + attrs + '><rect width="100%" height="100%"/></svg>';
        const url = 'data:image/svg+xml,' + encodeURIComponent(data);
        const image = document.createElement('img');
        image.src = url;
        image.width = image.height = 8;
        const layer: CSSURLImage = { type: CSSImageType.URL, url };
        return { image, layer };
    };

    it('fits an SVG mask with only a viewBox to its own positioning area', async () => {
        const c = ctx();
        const { image, layer } = vector('viewBox="0 0 8 8"');
        await paintMaskLayers(
            c,
            [layer],
            styles({ maskPosition: [[FIFTY_PERCENT, FIFTY_PERCENT]] }),
            { left: 0, top: 0, width: 100, height: 40 },
            async () => image,
            1,
            undefined,
            { context: createRealContext(), options: {}, svgImages: {} }
        );
        expect(c.drawImage).toHaveBeenCalledWith(image, 30, 0, 40, 40);
    });

    it.each([
        ['gecko', '', true],
        ['gecko', ' preserveAspectRatio="xMinYMid slice"', false],
        ['blink', '', false]
    ] as const)('fits the cropped viewBox once in %s with "%s"', async (model, fit, stretch) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
        const c = ctx();
        const { image, layer } = vector('viewBox="0 0 96 18"' + fit);
        image.width = 300;
        image.height = 56;
        const load = vi.spyOn(ImageLoader.prototype, 'load').mockResolvedValue(image);
        await paintMaskLayers(
            c,
            [layer],
            styles({ maskSize: [[{ type: TokenType.IDENT_TOKEN, value: 'cover' }]] }),
            { left: 0, top: 0, width: 100, height: 60 },
            async () => image,
            1,
            undefined,
            { context: createRealContext(), options: {}, svgImages: {} }
        );
        expect(c.drawImage).toHaveBeenCalledWith(image, 0, 0, 320, 60);
        expect(load).toHaveBeenCalledOnce();
        const url = decodeURIComponent(load.mock.calls[0]![0]);
        expect(url.includes('preserveAspectRatio="none"')).toBe(stretch);
        if (fit) expect(url).toContain(fit);
        expect(image.src).toBe(layer.url);
    });

    it.each([
        [BACKGROUND_REPEAT.REPEAT_Y, 6, 0, 116, 64, 2],
        [BACKGROUND_REPEAT.REPEAT_X, 0, 6, 116, 64, 2],
        [BACKGROUND_REPEAT.REPEAT_Y, 4, 0, 116, 64, 0],
        [BACKGROUND_REPEAT.REPEAT_Y, 6, 0, 115, 64, 0],
        [BACKGROUND_REPEAT.REPEAT_X, 0, 6, 116, 63, 0]
    ] as const)(
        'samples a full SVG mask axis only at a fractional boundary (%s, %s, %s, %s, %s)',
        async (repeat, left, top, width, height, edges) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
            const c = ctx();
            const { image, layer } = vector('');
            const tile = ctx();
            Object.defineProperty(c, 'canvas', { value: document.createElement('canvas') });
            vi.mocked(c.getTransform).mockReturnValue({ a: 1.25, b: 0, c: 0, d: 1.25, e: 0, f: 0 } as DOMMatrix);
            vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
                Object.defineProperty(tile, 'canvas', { value: this, configurable: true });
                return tile;
            });
            vi.spyOn(ImageLoader.prototype, 'load').mockResolvedValue(image);
            const x = repeat === BACKGROUND_REPEAT.REPEAT_X;
            await paintMaskLayers(
                c,
                [layer],
                styles({
                    maskSize: [x ? [FIFTY_PERCENT, HUNDRED_PERCENT] : [HUNDRED_PERCENT, FIFTY_PERCENT]],
                    maskRepeat: [repeat]
                }),
                { left, top, width, height },
                async () => image,
                1.25,
                undefined,
                { context: createRealContext(), options: {}, svgImages: {} }
            );
            expect(tile.drawImage).toHaveBeenCalledTimes(1 + edges);
            expect(c.createPattern).toHaveBeenCalledWith(tile.canvas, x ? 'repeat-x' : 'repeat-y');
            if (edges) {
                const pattern = vi.mocked(c.createPattern).mock.results[0]!.value as CanvasPattern;
                expect(pattern.setTransform).toHaveBeenLastCalledWith(
                    expect.objectContaining({ e: x ? 0 : -0.8, f: x ? -0.8 : 0 })
                );
                expect(tile.canvas.width).toBe(0);
            }
        }
    );

    it('shares the viewport across masks and leaves a cache substitution alone', async () => {
        const c = ctx();
        const { image, layer } = vector('width="8" height="8" viewBox="0 0 8 8"');
        const { image: replacement } = vector('width="4" height="4"');
        const decoded = Object.defineProperties(document.createElement('img'), {
            naturalWidth: { value: 50 },
            naturalHeight: { value: 20 }
        });
        const load = vi.spyOn(ImageLoader.prototype, 'load').mockResolvedValue(decoded);
        const resources = { context: createRealContext(), options: {}, svgImages: {} };
        const size = styles({ maskSize: [[FIFTY_PERCENT, FIFTY_PERCENT]] });
        const area = { left: 0, top: 0, width: 100, height: 40 };
        for (const source of [image, image, replacement])
            await paintMaskLayers(c, [layer], size, area, async () => source, 1, undefined, resources);
        expect(load).toHaveBeenCalledTimes(1);
        expect(c.drawImage).toHaveBeenNthCalledWith(1, decoded, 0, 0, 50, 20);
        expect(c.drawImage).toHaveBeenNthCalledWith(2, decoded, 0, 0, 50, 20);
        expect(c.drawImage).toHaveBeenNthCalledWith(3, replacement, 0, 0, 50, 20);
    });

    it.each(['ready', 'abort', 'luminance', 'oversized', 'single'])(
        'prepares repeated Core Graphics alpha masks before compositing (%s)',
        async (mode) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            vi.spyOn(FEATURES, 'WEBKIT_GRADIENT_DITHER', 'get').mockReturnValue(true);
            const c = ctx();
            Object.assign(c.canvas, { width: 200, height: 80, ownerDocument: document });
            const tile = ctx();
            vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(tile);
            vi.mocked(tile.getImageData).mockReturnValue({ data: new Uint8ClampedArray([0, 0, 0, 255]) } as ImageData);
            const controller = new AbortController();
            const source = Object.defineProperties(document.createElement('img'), {
                naturalWidth: { value: 50 },
                naturalHeight: { value: 20 }
            });
            const load = vi.spyOn(ImageLoader.prototype, 'load').mockImplementation(async () => {
                if (mode === 'abort') controller.abort();
                return source;
            });
            const layer: CSSLinearGradientImage = {
                type: CSSImageType.LINEAR_GRADIENT,
                angle: Math.PI,
                stops: [
                    { color: 0, stop: FIFTY_PERCENT },
                    { color: 0xffffffff, stop: FIFTY_PERCENT }
                ]
            };
            const result = paintMaskLayers(
                c,
                [layer],
                styles({
                    maskRepeat: [mode === 'single' ? BACKGROUND_REPEAT.NO_REPEAT : BACKGROUND_REPEAT.REPEAT_X],
                    maskMode: [mode === 'luminance'],
                    maskSize: [[FIFTY_PERCENT, FIFTY_PERCENT]]
                }),
                { left: 0, top: 0, width: mode === 'oversized' ? 20000 : 100, height: 40 },
                async () => undefined,
                2,
                undefined,
                { context: createRealContext(), options: { signal: controller.signal }, svgImages: {} }
            );
            if (mode === 'abort') {
                await expect(result).rejects.toMatchObject({ name: 'AbortError' });
                expect(load.mock.calls[0]?.[1]?.signal.aborted).toBe(true);
                expect(c.save).not.toHaveBeenCalled();
                expect(c.fillRect).not.toHaveBeenCalled();
                expect(c.createPattern).not.toHaveBeenCalled();
            } else {
                await result;
                if (mode === 'ready') {
                    const url = decodeURIComponent(load.mock.calls[0]![0]);
                    expect(url).toContain('<foreignObject width="100" height="40">');
                    expect(url).toContain('background:linear-gradient(to bottom,');
                    expect(url).toContain('/ 50px 20px repeat');
                    expect(tile.drawImage).toHaveBeenCalledWith(source, 0, 0, 50, 20);
                    expect(tile.getImageData).toHaveBeenCalledWith(0, 39, 1, 1);
                    expect(c.createPattern).toHaveBeenCalledWith(expect.any(HTMLCanvasElement), 'repeat-x');
                    expect(tile.createLinearGradient).not.toHaveBeenCalled();
                } else {
                    expect(load).not.toHaveBeenCalled();
                    expect((mode === 'single' ? c : tile).createLinearGradient).toHaveBeenCalledOnce();
                }
            }
            expect(c.globalCompositeOperation).toBe('source-over');
        }
    );

    it('shares finished mask tiles across groups while bounding entries and separating scales and repeat axes', async () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        vi.spyOn(FEATURES, 'WEBKIT_GRADIENT_DITHER', 'get').mockReturnValue(true);
        const tile = ctx();
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(tile);
        vi.mocked(tile.getImageData).mockReturnValue({ data: new Uint8ClampedArray([0, 0, 0, 255]) } as ImageData);
        const load = vi.spyOn(ImageLoader.prototype, 'load').mockImplementation(async () =>
            Object.defineProperties(document.createElement('img'), {
                naturalWidth: { value: 50 },
                naturalHeight: { value: 20 }
            })
        );
        const tiles: MaskPatterns = {};
        const context = createRealContext();
        const paint = async (width = 100, scale = 1, repeat = BACKGROUND_REPEAT.REPEAT_X) => {
            const c = ctx();
            Object.assign(c.canvas, { ownerDocument: document });
            const layer: CSSLinearGradientImage = {
                type: CSSImageType.LINEAR_GRADIENT,
                angle: Math.PI / 2,
                stops: [
                    { color: 0xff, stop: FIFTY_PERCENT },
                    { color: 0, stop: FIFTY_PERCENT }
                ]
            };
            await paintMaskLayers(
                c,
                [layer],
                styles({ maskRepeat: [repeat], maskSize: [[FIFTY_PERCENT, FIFTY_PERCENT]] }),
                { left: 0, top: 0, width, height: 40 },
                async () => undefined,
                scale,
                undefined,
                { context, options: {}, svgImages: {}, tiles }
            );
            expect(c.fillRect).toHaveBeenCalledOnce();
            return c.fillStyle;
        };
        load.mockRejectedValueOnce(new Error('Blocked'));
        const fallback = await paint();
        expect(tiles.maskPatterns).toBeUndefined();
        const first = await paint();
        expect(first).not.toBe(fallback);
        expect(await paint()).toBe(first);
        expect(load).toHaveBeenCalledTimes(2);
        await paint(100, 2);
        await paint(100, 1, BACKGROUND_REPEAT.REPEAT_Y);
        await paint(120);
        expect(tiles.maskPatterns?.size).toBe(4);
        await paint(140);
        expect(tiles.maskPatterns?.size).toBe(4);
        expect(await paint()).not.toBe(first);
        expect(load).toHaveBeenCalledTimes(7);
    });

    it('aborts a pending viewport before drawing or changing the mask operation', async () => {
        const c = ctx();
        const { image, layer } = vector('width="8" height="8" viewBox="0 0 8 8"');
        const controller = new AbortController();
        c.globalCompositeOperation = 'source-over';
        const load = vi.spyOn(ImageLoader.prototype, 'load').mockImplementation(async () => {
            controller.abort();
            return image;
        });
        const result = paintMaskLayers(
            c,
            [layer],
            styles({ maskSize: [[FIFTY_PERCENT, FIFTY_PERCENT]] }),
            { left: 0, top: 0, width: 100, height: 40 },
            async () => image,
            1,
            undefined,
            { context: createRealContext(), options: { signal: controller.signal }, svgImages: {} }
        );
        await expect(result).rejects.toMatchObject({ name: 'AbortError' });
        expect(load).toHaveBeenCalledTimes(1);
        expect(load.mock.calls[0]?.[1]?.signal.aborted).toBe(true);
        expect(c.drawImage).not.toHaveBeenCalled();
        expect(c.globalCompositeOperation).toBe('source-over');
    });

    it.each([
        [0, 0xffffffff],
        [0x000000ff, 0x000000ff],
        [0xff0000ff, 0xff0000ff]
    ])('paints simple luminance ramps without a readback and leaves stops reusable', async (first, last) => {
        const c = ctx();
        Object.assign(c.canvas, { width: 100, height: 40 });
        const gradient: CSSLinearGradientImage = {
            type: CSSImageType.LINEAR_GRADIENT,
            angle: 0,
            stops: [
                { color: first, stop: ZERO_LENGTH },
                { color: last, stop: null }
            ]
        };
        await paintMaskLayers(
            c,
            [gradient],
            styles({ maskMode: [true] }),
            { left: 0, top: 0, width: 100, height: 40 },
            async () => undefined
        );
        expect(c.fillRect).toHaveBeenCalledOnce();
        expect(c.getImageData).not.toHaveBeenCalled();
        expect(gradient.stops.map(({ color }) => color)).toEqual([first, last]);
        if (first === last) expect(c.fillStyle).toBe(first === 0xff ? 'rgba(0,0,0,0)' : `rgba(0,0,0,${54 / 255})`);
    });
    it('uses zero luminance even when WebKit paints a transparent ellipse as opaque black', async () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(true);
        const c = ctx();
        const layer: CSSRadialGradientImage = {
            type: CSSImageType.RADIAL_GRADIENT,
            shape: CSSRadialShape.ELLIPSE,
            position: [],
            size: [ZERO_LENGTH, FIFTY_PERCENT],
            stops: [
                { color: 0, stop: null },
                { color: 0xffffffff, stop: null }
            ]
        };
        await paintMaskLayers(
            c,
            [layer],
            styles({ maskMode: [true] }),
            { left: 0, top: 0, width: 100, height: 40 },
            async () => undefined
        );
        expect(c.fillStyle).toBe('rgba(0,0,0,0)');
        expect(c.getImageData).not.toHaveBeenCalled();
    });

    it('converts the bottom layer in bounded strips and preserves the source alpha', async () => {
        const c = ctx();
        const image = { width: 1024, height: 100 } as HTMLImageElement;
        Object.assign(c.canvas, { width: 1024, height: 100 });
        const layer: CSSURLImage = { type: CSSImageType.URL, url: 'luminance' };
        const pixels = new Uint8ClampedArray([255, 255, 255, 129, 0, 0, 0, 255, 255, 0, 0, 255, 0, 0, 255, 0]);
        vi.mocked(c.getImageData).mockReturnValueOnce({ data: pixels } as ImageData);
        await paintMaskLayers(
            c,
            [layer],
            styles({ maskMode: [true] }),
            { left: 0, top: 0, width: 1024, height: 100 },
            async () => image
        );
        expect(c.getImageData).toHaveBeenNthCalledWith(1, 0, 0, 1024, 64);
        expect(c.getImageData).toHaveBeenNthCalledWith(2, 0, 64, 1024, 36);
        expect(c.putImageData).toHaveBeenLastCalledWith(expect.anything(), 0, 64);
        expect([pixels[3], pixels[7], pixels[11], pixels[15]]).toEqual([129, 0, 54, 0]);
    });

    it('releases an isolated luminance layer on readback failure without reading the alpha layer', async () => {
        const c = ctx();
        const scratch = document.createElement('canvas');
        const surface = ctx();
        Object.assign(c.canvas, { width: 10, height: 10, ownerDocument: document });
        Object.defineProperty(surface, 'canvas', { value: scratch });
        vi.spyOn(scratch, 'getContext').mockReturnValue(surface);
        vi.spyOn(document, 'createElement').mockReturnValueOnce(scratch);
        vi.mocked(surface.getImageData).mockImplementation(() => {
            throw new DOMException('blocked', 'SecurityError');
        });
        const layer: CSSURLImage = { type: CSSImageType.URL, url: 'image' };
        await expect(
            paintMaskLayers(
                c,
                [layer, layer],
                styles({ maskMode: [true, false], maskComposite: ['source-in'] }),
                { left: 0, top: 0, width: 10, height: 10 },
                async () => ({ width: 10, height: 10 }) as HTMLImageElement
            )
        ).rejects.toThrow('blocked');
        expect(c.getImageData).not.toHaveBeenCalled();
        expect(c.globalCompositeOperation).toBe('source-over');
        expect(scratch.width).toBe(0);
        expect(scratch.height).toBe(0);
    });
    afterEach(() => vi.restoreAllMocks());

    it.each([
        ['blink', 'data:image/png;base64,AAAA', false],
        ['webkit', 'https://example.test/missing.png', false],
        ['webkit', '', true],
        ['webkit', 'unresolved.png', true],
        ['webkit', 'blob:https://other.example/expired', true],
        ['webkit', 'blob:null/expired', true],
        ['gecko', 'https://example.test/missing.png', true]
    ] as const)('composites a failed %s mask layer (%s) over an existing layer', async (model, url, clear) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
        const c = ctx();
        Object.assign(c.canvas, { width: 100, height: 40 });
        const layers: CSSURLImage[] = [url, 'ok'].map((src) => ({ type: CSSImageType.URL, url: src }));
        await paintMaskLayers(c, layers, styles(), { left: 0, top: 0, width: 100, height: 40 }, async (key) =>
            key === 'ok' ? ({ width: 50, height: 40 } as HTMLImageElement) : undefined
        );
        expect(c.drawImage).toHaveBeenCalledOnce();
        expect(c.clearRect).toHaveBeenCalledTimes(clear ? 1 : 0);
    });

    it('cycles composite modes from the top layer, ignores the bottom operator and restores the context', async () => {
        const c = ctx();
        const actions: GlobalCompositeOperation[] = [];
        const image = { width: 10, height: 10 } as HTMLImageElement;
        const layer: CSSURLImage = { type: CSSImageType.URL, url: 'mask' };
        vi.mocked(c.drawImage).mockImplementation(() => {
            actions.push(c.globalCompositeOperation);
            if (actions.length === 4) throw new Error('paint failed');
        });
        await expect(
            paintMaskLayers(
                c,
                [layer, layer, layer, layer],
                styles({ maskComposite: ['source-in', 'xor'] }),
                { left: 0, top: 0, width: 20, height: 20 },
                async () => image
            )
        ).rejects.toThrow('paint failed');
        expect(actions).toEqual(['source-over', 'source-in', 'xor', 'source-in']);
        expect(c.globalCompositeOperation).toBe('source-over');
    });

    it('draws a URL image once for no-repeat with natural sizing', async () => {
        const c = ctx();
        const img = { naturalWidth: 64, naturalHeight: 32, width: 64, height: 32 } as HTMLImageElement;
        await paintMaskLayers(
            c,
            [{ url: 'x.png', type: CSSImageType.URL } as CSSURLImage],
            styles(),
            { left: 0, top: 0, width: 200, height: 100 },
            async () => img
        );
        expect(c.drawImage).toHaveBeenCalledWith(img, 0, 0, 64, 32);
    });

    it('uses the selected image-set density for centred natural sizing', async () => {
        const c = ctx();
        const img = { width: 80, height: 40 } as HTMLImageElement;
        await paintMaskLayers(
            c,
            [{ url: 'mask', type: CSSImageType.URL, resolution: 2 } as CSSURLImage],
            styles({ maskPosition: [[FIFTY_PERCENT, FIFTY_PERCENT]] }),
            { left: 0, top: 0, width: 100, height: 40 },
            async () => img
        );
        expect(c.drawImage).toHaveBeenCalledWith(img, 30, 10, 40, 20);
    });

    it('tiles repeating images across the whole area', async () => {
        const c = ctx();
        const img = { naturalWidth: 50, naturalHeight: 50, width: 50, height: 50 } as HTMLImageElement;
        await paintMaskLayers(
            c,
            [{ url: 'x.png', type: CSSImageType.URL } as CSSURLImage],
            styles({ maskRepeat: [BACKGROUND_REPEAT.REPEAT] }),
            { left: 0, top: 0, width: 200, height: 100 },
            async () => img
        );
        expect(c.drawImage).not.toHaveBeenCalled();
        expect(c.createPattern).toHaveBeenCalledWith(img, 'repeat');
        expect(c.fillRect).toHaveBeenCalledWith(-0, -0, 200, 100);
        expect(c.restore).toHaveBeenCalledOnce();
    });

    it('skips zero-sized tiles and bounds work for very small URL tiles', async () => {
        const c = ctx();
        const img = { width: 100, height: 50 } as HTMLImageElement;
        const layer = { url: 'logo.png', type: CSSImageType.URL } as CSSURLImage;
        const tiny = { ...FIFTY_PERCENT, number: 0.001 };
        Object.defineProperty(c, 'canvas', { value: document.createElement('canvas') });
        const tile = createMockContext();
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => tile);
        await paintMaskLayers(
            c,
            [layer, layer],
            styles({
                maskSize: [
                    [ZERO_LENGTH, ZERO_LENGTH],
                    [tiny, tiny]
                ],
                maskRepeat: [BACKGROUND_REPEAT.REPEAT_X],
                maskPosition: []
            }),
            { left: 0, top: 0, width: 100, height: 100 },
            async () => img
        );
        expect(c.createPattern).toHaveBeenCalledExactlyOnceWith(expect.any(HTMLCanvasElement), 'repeat-x');
        expect(tile.drawImage).toHaveBeenCalledWith(img, 0, 0, 0.001, 0.001);
        const pattern = vi.mocked(c.createPattern).mock.results[0]!.value as CanvasPattern;
        expect(pattern.setTransform).toHaveBeenCalledWith({ a: 0.001, d: 0.001 });
        expect(c.fillRect).toHaveBeenCalledOnce();
        expect(c.drawImage).not.toHaveBeenCalled();
    });

    it('scales percentage mask-size', async () => {
        const c = ctx();
        const img = { naturalWidth: 100, naturalHeight: 100, width: 100, height: 100 } as HTMLImageElement;
        await paintMaskLayers(
            c,
            [{ url: 'x.png', type: CSSImageType.URL } as CSSURLImage],
            styles({ maskSize: [[{ type: 16, number: 50, flags: 4, unit: '%' } as never]] }),
            { left: 0, top: 0, width: 200, height: 100 },
            async () => img
        );
        expect(c.drawImage).toHaveBeenCalledWith(img, 0, 0, 100, 100);
    });

    it('fills the area for gradient layers', async () => {
        const c = ctx();
        await paintMaskLayers(
            c,
            [
                {
                    type: CSSImageType.LINEAR_GRADIENT,
                    angle: 0,
                    stops: [
                        { color: 0, stop: ZERO_LENGTH },
                        { color: 0xffffffff, stop: null }
                    ]
                } as CSSLinearGradientImage
            ],
            styles(),
            { left: 10, top: 20, width: 200, height: 100 },
            async () => undefined
        );
        expect(c.fillRect).toHaveBeenCalledWith(10, 20, 200, 100);
    });

    it('resolves percentage mask positions', async () => {
        const c = ctx();
        const img = { naturalWidth: 100, naturalHeight: 100, width: 100, height: 100 } as HTMLImageElement;
        await paintMaskLayers(
            c,
            [{ url: 'x.png', type: CSSImageType.URL } as CSSURLImage],
            styles({ maskPosition: [[FIFTY_PERCENT, ZERO_LENGTH]] }),
            { left: 0, top: 0, width: 300, height: 100 },
            async () => img
        );
        // 50% of leftover space (300-100)/2 = 100
        expect(c.drawImage).toHaveBeenCalledWith(img, 100, 0, 100, 100);
    });

    it('restores the mask context if clipping an oversized layer fails', async () => {
        const c = ctx();
        c.clip = () => {
            throw new Error('clip failed');
        };
        const image = { naturalWidth: 64, naturalHeight: 32 } as HTMLImageElement;
        const layer: CSSURLImage = { type: CSSImageType.URL, url: 'large.png' };
        await expect(
            paintMaskLayers(c, [layer], styles({}), { left: 0, top: 0, width: 32, height: 32 }, async () => image)
        ).rejects.toThrow('clip failed');
        expect(c.restore).toHaveBeenCalledOnce();
    });

    it('keeps the size and position index after a none layer, clipping oversized gradients', async () => {
        const c = ctx();
        const twice = { ...FIFTY_PERCENT, number: 200 };
        const gradient = {
            type: CSSImageType.LINEAR_GRADIENT,
            angle: 0,
            stops: [
                { color: 0xff, stop: null },
                { color: 0xff, stop: null }
            ]
        } as CSSLinearGradientImage;
        await paintMaskLayers(
            c,
            [{ type: CSSImageType.NONE }, gradient],
            styles({
                maskSize: [[ZERO_LENGTH], [twice, FIFTY_PERCENT]],
                maskPosition: [[FIFTY_PERCENT, FIFTY_PERCENT]]
            }),
            { left: 20, top: 10, width: 80, height: 40 },
            async () => undefined
        );
        expect(c.rect).toHaveBeenCalledWith(20, 10, 80, 40);
        expect(c.clip).toHaveBeenCalledOnce();
        expect(c.fillRect).toHaveBeenCalledWith(-20, 20, 160, 20);
        expect(c.restore).toHaveBeenCalledOnce();
    });

    it('paints radial masks once so transparent centres stay clear', async () => {
        const c = createMockContext();
        await paintMaskLayers(
            c,
            [
                {
                    type: CSSImageType.RADIAL_GRADIENT,
                    shape: 0 /* CIRCLE */,
                    size: 0 /* CLOSEST_SIDE */,
                    position: [],
                    stops: [
                        { color: 0, stop: ZERO_LENGTH },
                        { color: 0xffffffff, stop: null }
                    ]
                } as unknown as CSSRadialGradientImage
            ],
            styles(),
            { left: 0, top: 0, width: 200, height: 100 },
            async () => undefined
        );
        expect(c.createRadialGradient).toHaveBeenCalledWith(0, 0, 0, 0, 0, 50);
        expect(c.translate).toHaveBeenCalledWith(100, 50);
        expect(c.fillRect).toHaveBeenCalledTimes(1);
        expect(c.fillRect).toHaveBeenCalledWith(-100, -50, 200, 100);
        expect(c.drawImage).not.toHaveBeenCalled();
    });
});
