import { PATTERN_CACHE_MAX } from '../../../core/constants';
import { BORDER_STYLE } from '../../../css/property-descriptors/border-style';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BackgroundRenderer, BackgroundRendererDependencies } from '../background-renderer';
import { Context } from '../../../core/context';
import { FEATURES } from '../../../core/features';
import { Cache } from '../../../core/cache-storage';
import { ImageLoader } from '../../../core/image-loader';
import { Bounds } from '../../../css/layout/bounds';
import { ElementContainer } from '../../../dom/element-container';
import { Html2CanvasConfig } from '../../../config';
import { createMockContext } from '../../__mocks__/canvas';
import { BoundCurves } from '../../bound-curves';
import { Parser } from '../../../css/syntax/parser';
import { FLAG_INTEGER, TokenType } from '../../../css/syntax/token-types';
import { color } from '../../../css/types/color';
import { CLIP_PATH_TYPE } from '../../../css/property-descriptors/clip-path';
import * as gradients from '../../../css/types/functions/gradient';
import { CSSImageType, CSSRadialExtent, CSSRadialShape } from '../../../css/types/image';
import { backgroundPosition } from '../../../css/property-descriptors/background-position';
import type { LengthPercentage } from '../../../css/types/length-percentage';
import { backgroundSize } from '../../../css/property-descriptors/background-size';
import { BACKGROUND_REPEAT } from '../../../css/property-descriptors/background-repeat';
import { BACKGROUND_ORIGIN } from '../../../css/property-descriptors/background-origin';
import { IMAGE_RENDERING } from '../../../css/property-descriptors/image-rendering';
import { releaseImageSample, type SurfaceBudget, MAX_SURFACE_PIXELS } from '../surface-bounds';

const parseColor = (value: string) => color.parse({} as Context, Parser.parseValue(value));

const px = (n: number) => ({
    type: TokenType.DIMENSION_TOKEN as const,
    number: n,
    flags: FLAG_INTEGER,
    unit: 'px'
});

const parseSizeLayer = (value: string) => backgroundSize.parse({} as Context, Parser.parseValues(value))[0];
const parsePositionLayer = (value: string): LengthPercentage[] =>
    backgroundPosition.parse({} as Context, Parser.parseValues(value))[0]!;

const AUTO_TOKEN = { type: TokenType.IDENT_TOKEN, value: 'auto', flags: 0 };

const urlImage = (url: string) => ({ url, type: CSSImageType.URL });

const linearGradientImage = (first: string, second: string) => ({
    angle: 0,
    type: CSSImageType.LINEAR_GRADIENT,
    stops: [
        { color: parseColor(first), stop: null },
        { color: parseColor(second), stop: null }
    ]
});

const repeatingGradientImage = (firstStop: number, secondStop: number) => ({
    angle: 0,
    type: CSSImageType.REPEATING_LINEAR_GRADIENT,
    stops: [
        { color: parseColor('red'), stop: px(firstStop) },
        { color: parseColor('blue'), stop: px(secondStop) }
    ]
});

const radialGradientImage = (overrides: Record<string, unknown> = {}) => ({
    angle: 0,
    type: CSSImageType.RADIAL_GRADIENT,
    shape: CSSRadialShape.ELLIPSE,
    size: CSSRadialExtent.FARTHEST_CORNER,
    position: [],
    stops: [
        { color: parseColor('red'), stop: null },
        { color: parseColor('blue'), stop: null }
    ],
    ...overrides
});

describe('BackgroundRenderer', () => {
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

    let context: Context;
    let cache: { match: ReturnType<typeof vi.fn> };
    let onError: ReturnType<typeof vi.fn> = vi.fn();
    let loggerError: ReturnType<typeof vi.fn>;
    let loggerDebug: ReturnType<typeof vi.fn>;
    let createdContexts: CanvasRenderingContext2D[];

    beforeEach(() => {
        createdContexts = [];
        cache = { match: vi.fn() };
        onError = vi.fn();
        loggerError = vi.fn();
        loggerDebug = vi.fn();
        const config = new Html2CanvasConfig({ window: mockWindow });
        context = new Context(
            {
                logging: false,
                imageTimeout: 15000,
                useCORS: false,
                allowTaint: false,
                cache: cache as unknown as Cache,
                onError: onError as unknown as (error: Error) => void
            },
            new Bounds(0, 0, 800, 600),
            config
        );
        (context.logger as unknown as { error: ReturnType<typeof vi.fn> }).error = loggerError;
        (context.logger as unknown as { debug: ReturnType<typeof vi.fn> }).debug = loggerDebug;

        // Offscreen canvases created by the renderer get a mock 2d context,
        // recorded in creation order for assertions.
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
            const mock = createMockContext();
            createdContexts.push(mock);
            return mock;
        });
    });

    afterEach(() => vi.restoreAllMocks());

    const createRenderer = (ctx = createMockContext(), unclipped?: BackgroundRendererDependencies['unclipped']) => {
        const canvas = document.createElement('canvas');
        canvas.width = 800;
        canvas.height = 600;
        const deps: BackgroundRendererDependencies = {
            unclipped,
            ctx,
            context,
            canvas,
            options: { width: 800, height: 600, scale: 1 }
        };
        return { renderer: new BackgroundRenderer(deps), ctx, canvas };
    };

    const container = (styles: Record<string, unknown>): ElementContainer =>
        ({
            bounds: new Bounds(0, 0, 100, 50),
            styles: {
                backgroundImage: [],
                backgroundOrigin: [0],
                backgroundClip: [0],
                backgroundSize: [[AUTO_TOKEN]],
                backgroundPosition: [parsePositionLayer('0px 0px')],
                backgroundRepeat: [BACKGROUND_REPEAT.REPEAT],
                backgroundBlendMode: [],
                imageRendering: IMAGE_RENDERING.AUTO,
                ...styles
            }
        }) as unknown as ElementContainer;

    it('should be instantiated', () => {
        const { renderer } = createRenderer();
        expect(renderer).toBeTruthy();
    });

    it('bounds the SVG cache per renderer and promotes recent sources', async () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const urls = Array.from(
            { length: 9 },
            (_, i) =>
                'data:image/svg+xml,' +
                encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8" id="n${i}"/>`)
        );
        const sources = new Map(
            urls.map((url) => {
                const image = document.createElement('img');
                image.width = image.height = 150;
                image.src = url;
                return [url, image] as const;
            })
        );
        cache.match.mockImplementation(async (url: string) => sources.get(url));
        const load = vi.spyOn(ImageLoader.prototype, 'load').mockImplementation(async () =>
            Object.defineProperties(document.createElement('img'), {
                naturalWidth: { value: 80 },
                naturalHeight: { value: 40 }
            })
        );
        const paint = (painter: BackgroundRenderer, i: number) =>
            painter.renderBackgroundImage(
                container({
                    backgroundImage: [urlImage(urls[i]!)],
                    backgroundSize: [parseSizeLayer('80px 40px')],
                    backgroundRepeat: [BACKGROUND_REPEAT.NO_REPEAT]
                })
            );
        const { renderer } = createRenderer();
        for (let i = 0; i < urls.length - 1; i++) await paint(renderer, i);
        await paint(renderer, 0);
        await paint(renderer, 8);
        await paint(renderer, 0);
        expect(load).toHaveBeenCalledTimes(9);
        await paint(renderer, 1);
        expect(load).toHaveBeenCalledTimes(10);
        await paint(createRenderer().renderer, 0);
        expect(load).toHaveBeenCalledTimes(11);
    });

    it('keeps a substituted URL separate even when the custom cache returns the previous SVG', async () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const { renderer, ctx } = createRenderer();
        const source = document.createElement('img');
        const url =
            'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"/>');
        source.src = url;
        source.width = source.height = 150;
        cache.match.mockResolvedValue(source);
        for (const key of [url, 'https://example.invalid/image.svg']) {
            await renderer.renderBackgroundImage(
                container({ backgroundImage: [urlImage(key)], backgroundRepeat: [BACKGROUND_REPEAT.NO_REPEAT] })
            );
        }
        const draws = vi.mocked(ctx.drawImage).mock.calls;
        expect(draws.map((args) => args.slice(-2))).toEqual([
            [50, 50],
            [150, 150]
        ]);
    });

    it.each([BACKGROUND_REPEAT.NO_REPEAT, BACKGROUND_REPEAT.REPEAT])(
        'paints a covering viewport gradient without a stretched scratch bitmap (repeat=%i)',
        async (repeat) => {
            const { renderer, ctx } = createRenderer();
            const element = container({
                backgroundImage: [linearGradientImage('red', 'blue')],
                backgroundAttachment: ['fixed'],
                backgroundRepeat: [repeat]
            });
            element.backgroundViewport = new Bounds(-20, -40, 240, 160);
            await renderer.renderBackgroundImage(element);
            expect(ctx.createLinearGradient).toHaveBeenCalledOnce();
            expect(createdContexts).toHaveLength(0);
        }
    );

    it('uses the visible scrollport for a local gradient behind a long bordered list', async () => {
        const { renderer, ctx } = createRenderer();
        const element = container({
            backgroundImage: [linearGradientImage('red', 'blue')],
            backgroundAttachment: ['local'],
            backgroundOrigin: [BACKGROUND_ORIGIN.PADDING_BOX],
            borderLeftWidth: 2,
            borderTopWidth: 2,
            borderRightWidth: 2,
            borderBottomWidth: 2
        });
        element.backgroundScroll = new Bounds(0, -18000, 100, 40000);
        await renderer.renderBackgroundImage(element);
        expect(ctx.createLinearGradient).toHaveBeenCalledOnce();
        expect(createdContexts).toHaveLength(0);
    });

    const rounded = (radius: number) =>
        container({
            backgroundColor: parseColor('red'),
            borderTopLeftRadius: [px(radius)],
            borderTopRightRadius: [px(radius)],
            borderBottomLeftRadius: [px(radius)],
            borderBottomRightRadius: [px(radius)],
            maskImage: []
        });

    it.each([
        ['scaled', [2, 0, 0, 2, -23.25, -19], [-21, -13, 201, 101]],
        ['quarter turn', [0, 2, -2, 0, 30, -10], [-76, -7, 101, 200]],
        ['reflected', [-1, 0, 0, 1, 80, 0], [-21, 3, 100, 50]]
    ] as const)('aligns the edges of a %s Gecko fill in device space', async (_name, matrix, expected) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const { renderer, ctx } = createRenderer();
        const [a, b, c, d, e, f] = matrix;
        vi.mocked(ctx.getTransform).mockReturnValue({ a, b, c, d, e, f } as DOMMatrix);
        const element = rounded(0);
        const initial = (element.bounds = new Bounds(1.25, 2.75, 100.25, 50.5));
        await renderer.renderBackground(element, new BoundCurves(element), { pixels: 0 });
        expect(ctx.fillRect).toHaveBeenCalledWith(...expected);
        expect(ctx.setTransform).toHaveBeenCalledWith(1, 0, 0, 1, 0, 0);
        expect(ctx.restore).toHaveBeenCalledOnce();
        expect(element.bounds).toBe(initial);
    });

    it.each([
        ['skewed', 1, 0.125, 0, 1],
        ['collapsed', 0, 0, 0, 1],
        ['subpixel', 0.0001, 0, 0, 1]
    ] as const)('preserves the fractional path for a %s Gecko fill', async (_name, a, b, c, d) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const { renderer, ctx } = createRenderer();
        vi.mocked(ctx.getTransform).mockReturnValue({ a, b, c, d, e: 0, f: 0 } as DOMMatrix);
        const element = rounded(0);
        element.bounds = new Bounds(1.25, 2.75, 100.25, 50.5);
        await renderer.renderBackground(element, new BoundCurves(element), { pixels: 0 });
        expect(ctx.fill).toHaveBeenCalledOnce();
        expect(ctx.fillRect).not.toHaveBeenCalled();
    });

    it.each([
        ['blur', { filter: 'blur(1px)' }],
        ['inset shadow', { boxShadow: [{ inset: true }] }],
        ['border', { borderTopWidth: 1 }],
        ['clip', { clipPath: { type: CLIP_PATH_TYPE.INSET } }]
    ] as const)('keeps the original Gecko path when a %s needs the same fractional edges', async (_label, styles) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const { renderer, ctx } = createRenderer();
        const element = rounded(0);
        Object.assign(element.styles, styles);
        element.bounds = new Bounds(0.5, 0.5, 20, 10);
        await renderer.renderBackground(element, new BoundCurves(element), { pixels: 0 });
        expect(ctx.fill).toHaveBeenCalledOnce();
        expect(ctx.fillRect).not.toHaveBeenCalled();
        expect(ctx.getTransform).not.toHaveBeenCalled();
    });

    it('restores the Gecko transform if a device-aligned fill fails', async () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const { renderer, ctx } = createRenderer();
        const element = rounded(0);
        const failure = new Error('device fill');
        vi.mocked(ctx.fillRect).mockImplementation(() => {
            throw failure;
        });
        await expect(renderer.renderBackground(element, new BoundCurves(element), { pixels: 0 })).rejects.toBe(failure);
        expect(ctx.restore).toHaveBeenCalledOnce();
    });

    it('fills a snapped rounded box once and preserves its fractional layout size', async () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const { renderer, ctx } = createRenderer();
        const element = rounded(8);
        element.bounds = new Bounds(1.25, 2.75, 100.25, 50.5);
        await renderer.renderBackground(element, new BoundCurves(element, 1), { pixels: 0 });
        expect(ctx.roundRect).toHaveBeenCalledWith(1, 3, 101, 50, Array(4).fill({ x: 8, y: 8 }));
        expect(ctx.fill).toHaveBeenCalledOnce();
        expect(ctx.clip).not.toHaveBeenCalled();
        expect(element.bounds.width).toBe(100.25);
    });

    it('uses the native ellipse for a fully rounded Blink circle', async () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const { renderer, ctx } = createRenderer();
        const element = rounded(100);
        element.bounds = new Bounds(10, 20, 44, 44);
        await renderer.renderBackground(element, new BoundCurves(element, 1), { pixels: 0 });
        expect(ctx.ellipse).toHaveBeenCalledWith(32, 42, 22, 22, 0, 0, Math.PI * 2);
        expect(ctx.bezierCurveTo).not.toHaveBeenCalled();
    });

    it.each(['hit', 'budget', 'null', 'throw', 'transform', 'fractional', 'small', 'oversized'])(
        'uses a bounded device-pixel pattern for an aligned WebKit Skia oval (%s)',
        async (mode) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(true);
            const { ctx, canvas } = createRenderer();
            if (mode === 'small') canvas.width = canvas.height = 256;
            const budget = { pixels: mode === 'budget' ? 16 * 1024 * 1024 : 17 };
            const initial = budget.pixels;
            const renderer = new BackgroundRenderer({
                ctx,
                context,
                canvas,
                budget,
                options: { width: 400, height: 300, scale: 2 }
            });
            vi.mocked(ctx.getTransform).mockReturnValue({
                a: 2,
                b: mode === 'transform' ? 1 : 0,
                c: 0,
                d: 2,
                e: mode === 'fractional' ? 1.5 : 1,
                f: 2
            } as DOMMatrix);
            if (mode === 'null') vi.mocked(ctx.createPattern).mockReturnValue(null);
            if (mode === 'throw')
                vi.mocked(ctx.createPattern).mockImplementation(() => {
                    throw Error('allocation failed');
                });
            const element = rounded(500);
            const side = mode === 'oversized' ? 500 : 40;
            element.bounds = new Bounds(10, 20, side, side);
            const paint = () => renderer.renderBackground(element, new BoundCurves(element, 1), budget);
            await paint();
            expect(budget.pixels).toBe(initial);
            if (mode === 'hit') {
                element.bounds = new Bounds(90, 20, 40, 40);
                await paint();
                expect(ctx.fillRect).toHaveBeenCalledTimes(2);
                expect(ctx.fillRect).toHaveBeenLastCalledWith(0, 0, 80, 80);
                expect(ctx.setTransform).toHaveBeenLastCalledWith(1, 0, 0, 1, 181, 42);
                expect(ctx.fill).not.toHaveBeenCalled();
                expect(createdContexts[0]?.ellipse).toHaveBeenCalledWith(40, 40, 40, 40, 0, 0, Math.PI * 2);
                expect(ctx.createPattern).toHaveBeenCalledOnce();
                element.styles.backgroundColor = parseColor('green');
                await paint();
                expect(ctx.createPattern).toHaveBeenCalledTimes(2);
                expect(budget.pixels).toBe(initial);
            } else {
                expect(ctx.fill).toHaveBeenCalledOnce();
                expect(ctx.ellipse).toHaveBeenCalledOnce();
                expect(ctx.createPattern).toHaveBeenCalledTimes(mode === 'null' || mode === 'throw' ? 1 : 0);
            }
            for (const [tile] of vi.mocked(ctx.createPattern).mock.calls)
                expect(tile).toMatchObject({ width: 0, height: 0 });
        }
    );

    it('uses WebKit Skia ellipse coverage for unequal axes', async () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(true);
        const { renderer, ctx } = createRenderer();
        const element = rounded(10);
        element.bounds = new Bounds(10, 20, 44, 20);
        const radius = [px(22), px(10)];
        Object.assign(element.styles, {
            borderTopLeftRadius: radius,
            borderTopRightRadius: radius,
            borderBottomLeftRadius: radius,
            borderBottomRightRadius: radius
        });
        await renderer.renderBackground(element, new BoundCurves(element, 1), { pixels: 0 });
        expect(ctx.ellipse).toHaveBeenCalledWith(32, 30, 22, 10, 0, 0, Math.PI * 2);
        expect(ctx.fill).toHaveBeenCalledOnce();
    });

    it('preserves each corner radius when painting an asymmetric native rounded rectangle', async () => {
        const { renderer, ctx } = createRenderer();
        const element = rounded(8);
        element.styles.borderTopRightRadius = [px(5), px(4)];
        element.styles.borderBottomLeftRadius = [px(2), px(3)];
        await renderer.renderBackground(element, new BoundCurves(element, 1), { pixels: 0 });
        expect(vi.mocked(ctx.roundRect).mock.calls[0]?.[4]).toEqual([
            { x: 8, y: 8 },
            { x: 5, y: 4 },
            { x: 8, y: 8 },
            { x: 2, y: 3 }
        ]);
        expect(ctx.bezierCurveTo).not.toHaveBeenCalled();
        expect(ctx.fill).toHaveBeenCalledOnce();
        expect(ctx.restore).toHaveBeenCalledOnce();
    });

    it.each([
        ['radial', 'auto', BACKGROUND_REPEAT.REPEAT, 0],
        ['radial', '100% 100%', BACKGROUND_REPEAT.NO_REPEAT, 0],
        ['linear', '10px 10px', BACKGROUND_REPEAT.REPEAT, 0],
        ['linear', '10px 10px', BACKGROUND_REPEAT.REPEAT_X, 1],
        ['radial', '10px 10px', BACKGROUND_REPEAT.NO_REPEAT, 1]
    ] as const)(
        'only fills the rounded path for a covering %s gradient (%s, repeat=%i)',
        async (kind, size, repeat, clips) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
            const { renderer, ctx } = createRenderer();
            const element = rounded(8);
            Object.assign(element.styles, {
                backgroundColor: parseColor('transparent'),
                backgroundImage: [kind === 'radial' ? radialGradientImage() : linearGradientImage('red', 'blue')],
                backgroundSize: [parseSizeLayer(size)],
                backgroundRepeat: [repeat]
            });
            await renderer.renderBackground(element, new BoundCurves(element, 1), { pixels: 0 });
            expect(ctx.roundRect).toHaveBeenCalledOnce();
            expect(ctx.clip).toHaveBeenCalledTimes(clips);
            expect(ctx.fill).toHaveBeenCalledOnce();
            expect(ctx.beginPath).toHaveBeenCalledTimes(1 + clips);
        }
    );

    it.each([
        [88, 16383, 'auto', 1],
        [88, 16384, 'auto', 0],
        [17000, 44, 'auto', 0],
        [17000, 44, '10px 10px', 1]
    ] as const)('preserves WebKit gradient coverage at %i × %i with size %s', async (width, height, size, clips) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const { renderer, ctx, canvas } = createRenderer();
        canvas.width = width;
        canvas.height = height;
        const element = rounded(8);
        Object.assign(element.styles, {
            backgroundColor: parseColor('transparent'),
            backgroundImage: [radialGradientImage()],
            backgroundRepeat: [BACKGROUND_REPEAT.NO_REPEAT],
            backgroundSize: [parseSizeLayer(size)]
        });
        await renderer.renderBackground(element, new BoundCurves(element, 1), { pixels: 0 });
        expect(ctx.clip).toHaveBeenCalledTimes(clips);
        expect(ctx.fill).toHaveBeenCalledOnce();
    });

    it.each([
        [true, undefined, 'low'],
        [false, undefined, 'high'],
        [true, 'high', 'high'],
        [false, 'medium', 'medium']
    ] as const)('uses WebKit CSS downsampling (Skia=%s, override=%s)', async (skia, quality, expected) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(skia);
        const { ctx, canvas } = createRenderer();
        if (quality) ctx.imageSmoothingQuality = quality;
        const renderer = new BackgroundRenderer({
            ctx,
            context,
            canvas,
            options: { width: 100, height: 50, scale: 2, imageSmoothingQuality: quality }
        });
        cache.match.mockResolvedValue({ width: 300, height: 120, naturalWidth: 300, naturalHeight: 120 });
        await renderer.renderBackgroundImage(
            container({
                backgroundImage: [urlImage('stripes.png')],
                backgroundSize: [parseSizeLayer('100px 40px')]
            })
        );
        expect(createdContexts[0]!.imageSmoothingEnabled).toBe(true);
        expect(createdContexts[0]!.imageSmoothingQuality).toBe(expected);
        expect(createdContexts[0]!.scale).toHaveBeenCalledWith(2, 2);
    });

    it('snaps the WebKit phase before rounding a fractional tile onto device pixels', async () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const { renderer, ctx } = createRenderer();
        const styles = {
            backgroundImage: [linearGradientImage('blue', 'red')],
            backgroundSize: [parseSizeLayer('16px 15px')],
            backgroundRepeat: [['round', 'round']],
            backgroundPosition: [parsePositionLayer('50% 0px')]
        };
        await renderer.renderBackgroundImage(container(styles));
        // Six tiles across 100px. The 42px position places the preceding
        // tile 8px to the left before the tile itself snaps to 17px.
        expect(ctx.translate).toHaveBeenNthCalledWith(1, -8, -0);
        expect(createdContexts[0]?.fillRect).toHaveBeenCalledWith(0, 0, 17, 17);
    });

    it.each([
        [BACKGROUND_REPEAT.REPEAT, 1, 1],
        [BACKGROUND_REPEAT.REPEAT_X, 1, 0],
        [BACKGROUND_REPEAT.REPEAT_Y, 0, 1]
    ] as const)('wraps only the repeated axes of an enlarged WebKit Skia tile (%s)', async (repeat, x, y) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(true);
        const { ctx, canvas } = createRenderer();
        const budget = { pixels: 0 };
        const renderer = new BackgroundRenderer({
            ctx,
            context,
            canvas,
            budget,
            options: { width: 100, height: 50, scale: 2 }
        });
        const image = { width: 8, height: 6, naturalWidth: 8, naturalHeight: 6 };
        cache.match.mockResolvedValue(image);
        const layer = container({
            backgroundImage: [urlImage('striped.png')],
            backgroundRepeat: [repeat],
            backgroundPosition: [parsePositionLayer('0.5px 0px')]
        });
        await renderer.renderBackgroundImage(layer);
        await renderer.renderBackgroundImage(layer);
        expect(createdContexts).toHaveLength(2);
        const source = createdContexts.find((c) => vi.mocked(c.drawImage).mock.calls[0]?.[0] === image)!;
        const sample = createdContexts.find((c) => c !== source)!;
        expect(source.drawImage).toHaveBeenCalledWith(image, x, y);
        if (x) expect(source.drawImage).toHaveBeenCalledWith(image, 7, 0, 1, 6, 0, y, 1, 6);
        expect(sample.drawImage).toHaveBeenCalledWith(expect.anything(), -x, -y, 8 + 2 * x, 6 + 2 * y);
        expect(ctx.createPattern).toHaveBeenCalledOnce();
        expect(ctx.fill).toHaveBeenCalledTimes(2);
        expect(budget.pixels).toBe(0);
    });

    it('keeps clamped and wrapped samples separate when the clip crosses the last source pixel', async () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(true);
        const { ctx, canvas } = createRenderer();
        const budget = { pixels: 0 };
        const renderer = new BackgroundRenderer({
            ctx,
            context,
            canvas,
            budget,
            options: { width: 100, height: 50, scale: 2 }
        });
        const image = { width: 33, height: 10, naturalWidth: 33, naturalHeight: 10 };
        cache.match.mockResolvedValue(image);
        const layer = container({
            backgroundImage: [urlImage('striped.png')],
            backgroundSize: [parseSizeLayer('99px 20px')]
        });
        await renderer.renderBackgroundImage(layer);
        layer.bounds = new Bounds(0, 0, 102, 50);
        await renderer.renderBackgroundImage(layer);
        expect(ctx.createPattern).toHaveBeenCalledTimes(2);
        expect(
            createdContexts.some((c) =>
                vi.mocked(c.drawImage).mock.calls.some((args) => args[0] === image && args[1] === 32 && args[5] === 33)
            )
        ).toBe(true);
        expect(budget.pixels).toBe(0);
    });

    it.each([
        [true, 8, BACKGROUND_REPEAT.REPEAT, 1, 1],
        [false, 8, BACKGROUND_REPEAT.REPEAT, 1, 2],
        [true, 8, BACKGROUND_REPEAT.REPEAT_X, 1, 1],
        [false, 8, BACKGROUND_REPEAT.REPEAT_X, 1, 2],
        [false, 26, BACKGROUND_REPEAT.REPEAT, 0, 1],
        [false, 8, BACKGROUND_REPEAT.NO_REPEAT, 0, 0]
    ] as const)(
        'selects a Gecko bitmap grid (wrap=%s, size=%i, repeat=%i)',
        async (wrap, size, repeat, calls, ratio) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
            const probe = vi.spyOn(FEATURES, 'SAMPLES_ACROSS_TILES', 'get').mockReturnValue(Promise.resolve(wrap));
            const { ctx, canvas } = createRenderer();
            const renderer = new BackgroundRenderer({
                ctx,
                context,
                canvas,
                options: { width: 100, height: 50, scale: 2 }
            });
            cache.match.mockResolvedValue({ width: size, height: size, naturalWidth: size, naturalHeight: size });
            await renderer.renderBackgroundImage(
                container({
                    backgroundImage: [urlImage('tile.png')],
                    backgroundRepeat: [repeat]
                })
            );
            expect(probe).toHaveBeenCalledTimes(calls);
            if (ratio === 2) expect(createdContexts[0]!.scale).toHaveBeenCalledWith(2, 2);
            else if (ratio === 1) expect(createdContexts[0]!.scale).not.toHaveBeenCalled();
            else expect(createdContexts).toHaveLength(0);
        }
    );

    it('allows one renderer to stop waiting for the tile probe without interrupting another', async () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        let finish!: (wrap: boolean) => void;
        const pending = new Promise<boolean>((resolve) => {
            finish = resolve;
        });
        const probe = vi.spyOn(FEATURES, 'SAMPLES_ACROSS_TILES', 'get').mockReturnValue(pending);
        const abort = new AbortController();
        cache.match.mockResolvedValue({ width: 8, height: 8, naturalWidth: 8, naturalHeight: 8 });
        const render = (signal?: AbortSignal) => {
            const { ctx, canvas } = createRenderer();
            const options = { width: 100, height: 50, scale: 2, signal };
            const renderer = new BackgroundRenderer({ ctx, context, canvas, options });
            return {
                ctx,
                work: renderer.renderBackgroundImage(container({ backgroundImage: [urlImage('tile.png')] }))
            };
        };
        const first = render(abort.signal);
        const second = render();
        await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(2), { interval: 1 });
        abort.abort();
        await expect(first.work).rejects.toMatchObject({ name: 'AbortError' });
        finish(true);
        await second.work;
        expect(first.ctx.fill).not.toHaveBeenCalled();
        expect(second.ctx.fill).toHaveBeenCalledOnce();
    });

    it.each([
        ['mirror', [-1, 0, 0, 1, 100, 0]],
        ['quarter turn', [0, 1, -1, 0, 50, 0]],
        ['oblique', [0.8, 0.6, -0.6, 0.8, 0, 0]]
    ] as const)('preserves the fractional origin of a Gecko background under a %s', async (_label, matrix) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const { ctx, renderer } = createRenderer();
        vi.mocked(ctx.getTransform).mockReturnValue(new DOMMatrix([...matrix]));
        const image = { width: 100, height: 50, naturalWidth: 100, naturalHeight: 50 };
        cache.match.mockResolvedValue(image);
        await renderer.renderBackgroundImage(
            container({
                backgroundImage: [urlImage('cover.png')],
                backgroundSize: [parseSizeLayer('101px 52px')],
                backgroundRepeat: [BACKGROUND_REPEAT.NO_REPEAT],
                backgroundPosition: [parsePositionLayer('25% 33%')]
            })
        );
        expect(ctx.drawImage).toHaveBeenCalledWith(image, -0.25, expect.closeTo(-0.66), 101, 52);
    });

    it.each([true, false])(
        'aligns a Gecko background to the available samples (resize succeeds: %s)',
        async (success) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
            const { ctx, canvas } = createRenderer();
            Object.assign(ctx, { canvas });
            vi.mocked(ctx.getTransform).mockReturnValue(new DOMMatrix().scale(1.5));
            const budget: SurfaceBudget = { pixels: 0 };
            const renderer = new BackgroundRenderer({
                ctx,
                context,
                canvas,
                budget,
                options: { width: 100, height: 50, scale: 1 }
            });
            const image = { width: 300, height: 120, naturalWidth: 300, naturalHeight: 120 };
            cache.match.mockResolvedValue(image);
            const thumb = { width: 151, height: 75, close: vi.fn() };
            const resize = success ? vi.fn().mockResolvedValue(thumb) : vi.fn().mockRejectedValue(new Error('decode'));
            vi.stubGlobal('createImageBitmap', resize);
            try {
                await renderer.renderBackgroundImage(
                    container({
                        backgroundImage: [urlImage('cover.png')],
                        backgroundSize: [parseSizeLayer('101px 50px')],
                        backgroundRepeat: [BACKGROUND_REPEAT.NO_REPEAT],
                        backgroundPosition: [parsePositionLayer('25% 0%')]
                    })
                );
                // The clipped tile spans 151.5 device pixels, but its two
                // snapped edges are 151 pixels apart. Use the actual sample.
                expect(resize).toHaveBeenCalledExactlyOnceWith(image, {
                    resizeWidth: 151,
                    resizeHeight: 75,
                    resizeQuality: 'high'
                });
                const fraction = success ? 38 / 151 : 75 / 300;
                expect(ctx.drawImage).toHaveBeenCalledWith(
                    success ? thumb : image,
                    expect.closeTo(38 / 1.5 - 101 * fraction, 6),
                    0,
                    101,
                    50
                );
            } finally {
                releaseImageSample(budget);
                vi.unstubAllGlobals();
            }
            expect(budget.pixels).toBe(0);
        }
    );

    it.each(['local', 'fixed'])('keeps the independent grid of a %s Gecko background', async (backgroundAttachment) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const { ctx, renderer } = createRenderer();
        vi.mocked(ctx.getTransform).mockReturnValue(new DOMMatrix().scale(-1, 1));
        const image = { width: 30, height: 20, naturalWidth: 30, naturalHeight: 20 };
        cache.match.mockResolvedValue(image);
        const element = container({
            backgroundAttachment: [backgroundAttachment],
            backgroundImage: [urlImage('t.png')],
            backgroundSize: [parseSizeLayer('30px 20px')],
            backgroundRepeat: [BACKGROUND_REPEAT.NO_REPEAT],
            backgroundPosition: [parsePositionLayer('-.25px 1.25px')]
        });
        await renderer.renderBackgroundImage(element);
        expect(ctx.drawImage).toHaveBeenCalledWith(image, expect.closeTo(0), 1, 30, 20);
    });

    it.each([
        [IMAGE_RENDERING.PIXELATED, true, 300, 120, true, true],
        [IMAGE_RENDERING.AUTO, false, 300, 120, true, true],
        [IMAGE_RENDERING.CRISP_EDGES, true, 300, 120, false, false],
        [IMAGE_RENDERING.AUTO, true, 300, 120, true, false],
        [IMAGE_RENDERING.PIXELATED, true, 50, 20, true, false],
        [IMAGE_RENDERING.PIXELATED, true, 300, 20, true, false]
    ] as const)(
        'samples a single Gecko background (rendering %i, smoothing %s, %i × %i, pattern %s)',
        async (imageRendering, enabled, width, height, supported, nearest) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
            const { ctx, renderer } = createRenderer();
            const setTransform = vi.fn();
            vi.mocked(ctx.createPattern).mockReturnValue(supported ? ({ setTransform } as CanvasPattern) : null);
            vi.mocked(ctx.getTransform).mockReturnValue(new DOMMatrix());
            ctx.imageSmoothingEnabled = enabled;
            const image = { width, height, naturalWidth: width, naturalHeight: height };
            cache.match.mockResolvedValue(image);
            await renderer.renderBackgroundImage(
                container({
                    backgroundImage: [urlImage('sample.png')],
                    backgroundSize: [parseSizeLayer('100px 40px')],
                    backgroundRepeat: [BACKGROUND_REPEAT.NO_REPEAT],
                    imageRendering
                })
            );
            if (nearest) {
                expect(ctx.createPattern).toHaveBeenCalledWith(image, 'no-repeat');
                expect(setTransform).toHaveBeenCalledWith({ a: 1 / 3, d: 1 / 3, e: 0, f: 0 });
                expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, 100, 40);
                expect(ctx.drawImage).not.toHaveBeenCalled();
            } else {
                if (!supported) expect(ctx.createPattern).toHaveBeenCalledOnce();
                else expect(ctx.createPattern).not.toHaveBeenCalled();
                expect(ctx.drawImage).toHaveBeenCalledWith(image, 0, 0, 100, 40);
            }
            expect(createdContexts).toHaveLength(0);
        }
    );

    const renderGeckoTile = async (bounds: Bounds, size: string, styles: Record<string, unknown> = {}) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const { ctx, renderer } = createRenderer();
        vi.mocked(ctx.getTransform).mockReturnValue(new DOMMatrix());
        ctx.imageSmoothingEnabled = true;
        const image = { width: 15, height: 15, naturalWidth: 15, naturalHeight: 15 };
        cache.match.mockResolvedValue(image);
        const item = container({
            backgroundImage: [urlImage('small.png')],
            backgroundSize: [parseSizeLayer(size)],
            backgroundRepeat: [BACKGROUND_REPEAT.NO_REPEAT],
            backgroundPosition: [parsePositionLayer('center')],
            ...styles
        });
        item.bounds = bounds;
        await renderer.renderBackgroundImage(item);
        return { ctx, image };
    };

    it.each([BACKGROUND_REPEAT.REPEAT, BACKGROUND_REPEAT.NO_REPEAT])(
        'clamps the exposed edges of a magnified Gecko background (repeat %i)',
        async (repeat) => {
            const { ctx, image } = await renderGeckoTile(new Bounds(0, 0, 40, 40), 'contain', {
                backgroundRepeat: [repeat]
            });
            // Pixel 8 maps to 21 rather than 21 1/3. Preserve that phase
            // inside the image and extend the last texel to the box edge.
            expect(ctx.rect).toHaveBeenCalledWith(0, 0, 39, 39);
            expect(ctx.drawImage).toHaveBeenCalledWith(
                image,
                0,
                0,
                15,
                15,
                expect.closeTo(-1 / 3),
                expect.closeTo(-1 / 3),
                40,
                40
            );
            expect(ctx.drawImage).toHaveBeenCalledWith(image, 14, 14, 1, 1, 39, 39, 1, 1);
            expect(ctx.drawImage).toHaveBeenCalledTimes(4);
        }
    );

    it.each([
        ['mask', { maskImage: [linearGradientImage('black', 'transparent')] }],
        ['filter', { filter: 'brightness(.9)' }],
        ['backdrop filter', { backdropFilter: 'brightness(.9)' }],
        ['clip', { clipPath: { type: CLIP_PATH_TYPE.INSET } }],
        ['inset shadow', { boxShadow: [{ inset: true }] }],
        ['border', { borderTopWidth: 1 }],
        ['blend', { backgroundBlendMode: ['multiply'], backgroundColor: parseColor('red') }]
    ] as const)('preserves shared Gecko background coverage (%s)', async (_label, styles) => {
        const { ctx } = await renderGeckoTile(new Bounds(0.25, 0.25, 40, 40), 'contain', styles);
        expect(ctx.drawImage).toHaveBeenCalledOnce();
    });

    it.each([false, true])('clamps a reduced Gecko edge centred on its first texel (vertical=%s)', async (vertical) => {
        // 15 source pixels over 5 device pixels. After the one-texel
        // shift the first sample centre is exactly 0.5 in the source.
        const { ctx, image } = await renderGeckoTile(
            new Bounds(0, 0, vertical ? 30 : 5, vertical ? 5 : 30),
            '100% 100%'
        );
        const w = vertical ? 15 : 1;
        const h = vertical ? 1 : 15;
        expect(ctx.drawImage).toHaveBeenCalledWith(
            image,
            expect.closeTo(0),
            expect.closeTo(0),
            w,
            h,
            0,
            0,
            vertical ? 30 : 1,
            vertical ? 1 : 30
        );
        expect(ctx.drawImage).toHaveBeenCalledTimes(2);
        expect(ctx.rect).toHaveBeenCalledWith(vertical ? 0 : 1, vertical ? 1 : 0, vertical ? 30 : 4, vertical ? 4 : 30);
    });

    it('preserves a reduced sample offset spanning more than one source pixel', async () => {
        const { ctx, image } = await renderGeckoTile(new Bounds(0, 0, 3, 30), '100% 100%');
        expect(ctx.drawImage).toHaveBeenCalledOnce();
        expect(ctx.drawImage).toHaveBeenCalledWith(image, expect.closeTo(0.4), 0, 3, 30);
    });

    it('keeps the full filter footprint on a shifted, reduced Gecko axis', async () => {
        const { ctx, image } = await renderGeckoTile(new Bounds(0, 0, 2, 40), '100% 100%');
        expect(ctx.drawImage).toHaveBeenCalledOnce();
        expect(ctx.drawImage).toHaveBeenCalledWith(image, expect.closeTo(-1 / 15), expect.closeTo(-1 / 3), 2, 40);
    });

    it('leaves a Gecko tile cropped by the positioning area on its original grid', async () => {
        const { ctx, image } = await renderGeckoTile(new Bounds(0, 0, 40, 30), 'cover');
        expect(ctx.drawImage).toHaveBeenCalledOnce();
        expect(ctx.drawImage).toHaveBeenCalledWith(image, expect.closeTo(-1 / 3), expect.closeTo(-5 - 1 / 3), 40, 40);
    });

    it.each(['cover', '100% 100%', '100% auto'])(
        'uses a single draw grid when one Gecko tile fills both axes (%s)',
        async (size) => {
            const { ctx, image } = await renderGeckoTile(new Bounds(0, 0, 40, 40), size, {
                backgroundRepeat: [BACKGROUND_REPEAT.REPEAT]
            });
            expect(ctx.createPattern).not.toHaveBeenCalled();
            expect(ctx.drawImage).toHaveBeenCalledWith(image, 14, 14, 1, 1, 39, 39, 1, 1);
            expect(createdContexts).toHaveLength(0);
        }
    );

    it.each([BACKGROUND_REPEAT.REPEAT, BACKGROUND_REPEAT.NO_REPEAT])(
        'keeps the layout width for an exact Gecko percentage fit (%i)',
        async (repeat) => {
            // A measured width just below 1568/60 CSS pixels still spans
            // 1568 layout units. Truncating to 1567 changes texel 8 to 7.
            const { ctx, image } = await renderGeckoTile(new Bounds(0, 0, 26.133331, 40), '100% 100%', {
                backgroundRepeat: [repeat]
            });
            expect(ctx.drawImage).toHaveBeenCalledWith(
                image,
                0,
                0,
                15,
                15,
                expect.closeTo(14 - (26 * 8) / 15),
                expect.closeTo(-1 / 3),
                26,
                40
            );
            expect(ctx.createPattern).not.toHaveBeenCalled();
        }
    );

    it.each([
        ['cover', new Bounds(0, 0, 45, 40), {}],
        ['100% 100%', new Bounds(0, 0, 9, 40), {}],
        ['100% 100%', new Bounds(0, 0, 40, 40), { imageRendering: IMAGE_RENDERING.PIXELATED }],
        ['100% 100%', new Bounds(0, 0, 40, 40), { backgroundPosition: [parsePositionLayer('1px 0%')] }],
        ['100% 100%', new Bounds(0, 0, 40, 40), { maskImage: [urlImage('mask.png')] }],
        ['100% 100%', new Bounds(0, 0, 40, 40), { backgroundRepeat: [BACKGROUND_REPEAT.REPEAT_X] }]
    ] as const)(
        'keeps the ordinary grid for a cropped, reduced or independently sampled Gecko layer %s %o %o',
        async (size, bounds, styles) => {
            const { ctx } = await renderGeckoTile(bounds, size, {
                backgroundRepeat: [BACKGROUND_REPEAT.REPEAT],
                ...styles
            });
            expect(ctx.createPattern).toHaveBeenCalledOnce();
            expect(ctx.drawImage).not.toHaveBeenCalled();
        }
    );

    it.each([
        [IMAGE_RENDERING.PIXELATED, true, true],
        [IMAGE_RENDERING.CRISP_EDGES, true, true],
        [IMAGE_RENDERING.AUTO, false, true],
        [IMAGE_RENDERING.AUTO, true, false],
        [IMAGE_RENDERING.SMOOTH, false, false]
    ] as const)(
        'samples reduced Gecko repeats directly only for nearest rendering (%i, enabled=%s)',
        async (imageRendering, enabled, nearest) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
            const { ctx, renderer } = createRenderer();
            vi.mocked(ctx.getTransform).mockReturnValue(new DOMMatrix());
            ctx.imageSmoothingEnabled = enabled;
            const image = { width: 300, height: 120, naturalWidth: 300, naturalHeight: 120 };
            cache.match.mockResolvedValue(image);
            const item = container({
                backgroundImage: [urlImage('stripes.png')],
                backgroundSize: [parseSizeLayer('80px 32px')],
                backgroundPosition: [parsePositionLayer('4px 2px')],
                backgroundRepeat: [BACKGROUND_REPEAT.REPEAT],
                imageRendering
            });
            item.bounds = new Bounds(0, 0, 100, 40);
            const modes: boolean[] = [];
            vi.mocked(ctx.fill).mockImplementation(() => {
                modes.push(ctx.imageSmoothingEnabled);
            });
            await renderer.renderBackgroundImage(item);
            await renderer.renderBackgroundImage(item);
            if (nearest) {
                expect(ctx.createPattern).toHaveBeenCalledWith(image, 'repeat');
                const pattern = vi.mocked(ctx.createPattern).mock.results[0]!.value as CanvasPattern;
                expect(pattern.setTransform).toHaveBeenCalledWith({ a: 80 / 300, d: 32 / 120 });
                expect(ctx.translate).toHaveBeenCalledWith(4, 2);
                expect(createdContexts).toHaveLength(0);
                expect(modes).toEqual([false, false]);
            } else {
                expect(ctx.createPattern).not.toHaveBeenCalledWith(image, 'repeat');
                expect(createdContexts).toHaveLength(1);
            }
            expect(ctx.createPattern).toHaveBeenCalledOnce();
            expect(ctx.imageSmoothingEnabled).toBe(enabled);
        }
    );

    it.each([
        { backgroundRepeat: [BACKGROUND_REPEAT.REPEAT_X] },
        { backgroundSize: [parseSizeLayer('12.5px 10px')] },
        { maskImage: [urlImage('mask.png')] }
    ])('keeps the Gecko tile fallback for an independent nearest grid %o', async (styles) => {
        const { ctx, image } = await renderGeckoTile(new Bounds(0, 0, 30, 30), '10px 10px', {
            backgroundRepeat: [BACKGROUND_REPEAT.REPEAT],
            imageRendering: IMAGE_RENDERING.PIXELATED,
            ...styles
        });
        expect(ctx.createPattern).not.toHaveBeenCalledWith(image, 'repeat');
        expect(createdContexts).toHaveLength(1);
    });

    it.each([
        ['38px 32px', '0% 0%'],
        ['80px 34px', '0% 0%'],
        ['80px 32px', 'center'],
        ['80px 32px', '25% 75%'],
        ['80px 32px', 'calc(50% - 2px) 0%'],
        ['64px 16px', '0% 0%', 600, 120],
        ['64px 16px', '0% 0%', 300, 240]
    ] as const)(
        'keeps independent sample grids on a scratch tile (%s %s)',
        async (size, position, sw = 300, sh = 120) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
            const { ctx, renderer } = createRenderer();
            vi.mocked(ctx.getTransform).mockReturnValue(new DOMMatrix());
            ctx.imageSmoothingEnabled = false;
            const image = { width: 300, height: 120, naturalWidth: sw, naturalHeight: sh };
            cache.match.mockResolvedValue(image);
            await renderer.renderBackgroundImage(
                container({
                    backgroundImage: [urlImage('sample.png')],
                    backgroundSize: [parseSizeLayer(size)],
                    backgroundPosition: [parsePositionLayer(position)],
                    backgroundRepeat: [BACKGROUND_REPEAT.REPEAT]
                })
            );
            expect(ctx.createPattern).not.toHaveBeenCalledWith(image, 'repeat');
            expect(createdContexts).toHaveLength(1);
        }
    );

    it('keeps the uniform tile for a one-device-pixel Gecko repeat', async () => {
        const { ctx, image } = await renderGeckoTile(new Bounds(0, 0, 30, 30), '1px 1px', {
            backgroundRepeat: [BACKGROUND_REPEAT.REPEAT],
            backgroundPosition: [parsePositionLayer('0% 0%')],
            imageRendering: IMAGE_RENDERING.PIXELATED
        });
        expect(ctx.createPattern).not.toHaveBeenCalledWith(image, 'repeat');
        expect(createdContexts).toHaveLength(1);
    });

    it.each([IMAGE_RENDERING.PIXELATED, IMAGE_RENDERING.CRISP_EDGES])(
        'anchors a reduced Gecko texture on a source pixel before repeating (%i)',
        async (imageRendering) => {
            const { ctx, image } = await renderGeckoTile(new Bounds(0, 0, 30, 30), '10px 10px', {
                backgroundRepeat: [BACKGROUND_REPEAT.REPEAT],
                imageRendering
            });
            expect(ctx.createPattern).toHaveBeenCalledWith(image, 'repeat');
            // The centre of a 15px source snaps to pixel 8. Its device
            // anchor stays at 15 even though the tile origin is fractional.
            expect(ctx.translate).toHaveBeenCalledWith(expect.closeTo(15 - 80 / 15), expect.closeTo(15 - 80 / 15));
            expect(createdContexts).toHaveLength(0);
        }
    );

    it.each([
        [49, 30],
        [30, 49],
        [60, 30],
        [30, 60]
    ])('retains the independent grid when a fifth nearest tile may be visible (%i by %i)', async (w, h) => {
        const { ctx, image } = await renderGeckoTile(new Bounds(0, 0, w, h), '10px 10px', {
            imageRendering: IMAGE_RENDERING.PIXELATED,
            backgroundRepeat: [BACKGROUND_REPEAT.REPEAT]
        });
        expect(ctx.createPattern).not.toHaveBeenCalledWith(image, 'repeat');
        expect(createdContexts).toHaveLength(1);
    });

    it.each([
        ['pre-scaled', '3px 1px', '25% 75%', false, true, 11, 26],
        ['direct', '3px 1px', '25% 75%', true, true, 12 - 57 / 75, 27 - 56 / 75],
        ['inexact vertical scale', '2px 2px', 'center', false, true, 24 - 76 / 75, 18 - 76 / 75],
        ['blocked probe', '3px 1px', '25% 75%', undefined, true, undefined, undefined],
        ['clipped', '3px 1px', '25% 75%', false, false, undefined, undefined],
        ['exposed edge', '8px 6px', '90% 80%', false, true, undefined, undefined]
    ] as const)('selects a dense Gecko sampling grid (%s)', async (_name, size, position, wrap, visible, x, y) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const probe = vi.spyOn(FEATURES, 'SAMPLES_ACROSS_TILES', 'get').mockReturnValue(Promise.resolve(wrap));
        const { ctx, renderer } = createRenderer(createMockContext(), () => visible);
        vi.mocked(ctx.getTransform).mockReturnValue(new DOMMatrix());
        const image = { width: 75, height: 75, naturalWidth: 75, naturalHeight: 75 };
        cache.match.mockResolvedValue(image);
        const item = container({
            backgroundImage: [urlImage('dense.png')],
            backgroundRepeat: [BACKGROUND_REPEAT.REPEAT],
            backgroundPosition: [parsePositionLayer(position)],
            backgroundSize: [parseSizeLayer(size)],
            imageRendering: IMAGE_RENDERING.PIXELATED
        });
        item.bounds = new Bounds(0, 0, 48, 36);
        await renderer.renderBackgroundImage(item);
        expect(probe).toHaveBeenCalledTimes(visible && size === '3px 1px' ? 1 : 0);
        if (x === undefined || y === undefined) {
            expect(ctx.createPattern).not.toHaveBeenCalledWith(image, 'repeat');
            expect(createdContexts).toHaveLength(1);
        } else {
            expect(ctx.createPattern).toHaveBeenCalledWith(image, 'repeat');
            expect(ctx.translate).toHaveBeenCalledWith(expect.closeTo(x), expect.closeTo(y));
            expect(createdContexts).toHaveLength(0);
        }
        expect(ctx.fill).toHaveBeenCalledOnce();
    });

    it.each([
        ['vertical', 118, 76, '6px 2px', false, 1, [26, 62 + 1 / 76]],
        ['horizontal', 76, 118, '2px 6px', false, 1, [62 + 1 / 76, 26], '75% 25%'],
        ['unscaled source grid', 118, 76, '6px 2px', true, 1, undefined],
        ['unknown grid', 118, 76, '6px 2px', undefined, 1, undefined],
        ['two uniform axes', 120, 96, '4px 2px', false, 1, [27 + 2 / 120, 62 + 1 / 96]],
        ['two uniform axes on source grid', 120, 96, '4px 2px', true, 1, undefined],
        ['power-of-two source grid', 64, 64, '2px 4px', true, 1, [27.5, 60]],
        ['power-of-two pre-scaled grid', 64, 64, '2px 4px', false, 1, [28 + 1 / 64, 60 + 2 / 64]],
        ['exact width only on source grid', 64, 96, '2px 4px', true, 1, undefined],
        ['exact height only on source grid', 96, 64, '2px 4px', true, 1, undefined],
        ['two uniform axes on unknown grid', 120, 96, '4px 2px', undefined, 1, undefined],
        ['two axes with unstable horizontal period', 120, 96, '6px 2px', false, 0, undefined],
        ['two axes with unstable vertical period', 120, 96, '2px 6px', false, 0, undefined],
        ['two axes with single-pixel period', 120, 96, '1px 2px', false, 0, undefined],
        ['unit row at a half-pixel column', 120, 96, '2px 1px', false, 0, undefined],
        ['centered column', 64, 64, '1px 2px', false, 1, [56 + 0.5 / 64, 41 + 1 / 64], 'center'],
        ['centered row', 64, 64, '2px 1px', false, 1, [55 + 1 / 64, 42 + 0.5 / 64], 'center'],
        ['centered column on inexact source grid', 60, 120, '1px 2px', true, 1, undefined, 'center'],
        ['centered column on exact source grid', 64, 64, '1px 2px', true, 1, [55.5, 41], 'center'],
        ['centered row on exact source grid', 64, 64, '2px 1px', true, 1, [55, 41.5], 'center'],
        ['centered row on unknown grid', 64, 64, '2px 1px', undefined, 1, undefined, 'center'],
        ['unit column', 120, 96, '1px 4px', false, 1, [28 + 0.5 / 120, 60 + 2 / 96]],
        ['unit row', 120, 96, '4px 1px', false, 1, [27 + 2 / 120, 62 + 0.5 / 96]],
        ['unit column on source grid', 120, 96, '1px 4px', true, 1, undefined],
        ['unit row on unknown grid', 120, 96, '4px 1px', undefined, 1, undefined],
        ['unit column with distinct source centres', 120, 98, '1px 4px', false, 0, undefined],
        ['unit row with partial ties', 120, 96, '6px 1px', false, 0, undefined],
        ['unit column with subpixel tiles', 120, 96, '1px 4.5px', false, 0, undefined],
        ['odd device period', 118, 76, '6px 1px', false, 0, undefined],
        ['unstable horizontal period', 1248, 185, '6px 2px', false, 0, undefined],
        ['unstable vertical period', 118, 96, '6px 6px', false, 0, undefined],
        ['partial tie', 118, 76, '6px 6px', false, 0, undefined]
    ] as const)(
        'resolves a uniform Gecko texel tie on a verified sampling grid (%s)',
        async (_name, sw, sh, size, wrap, calls, expected, position: string = '25% 75%') => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
            const probe = vi.spyOn(FEATURES, 'SAMPLES_ACROSS_TILES', 'get').mockReturnValue(Promise.resolve(wrap));
            const { ctx, renderer } = createRenderer(createMockContext(), () => true);
            vi.mocked(ctx.getTransform).mockReturnValue(new DOMMatrix());
            const image = { width: sw, height: sh, naturalWidth: sw, naturalHeight: sh };
            cache.match.mockResolvedValue(image);
            const horizontal = position === '75% 25%';
            const item = container({
                backgroundImage: [urlImage('tie.png')],
                backgroundRepeat: [BACKGROUND_REPEAT.REPEAT],
                backgroundPosition: [parsePositionLayer(position)],
                backgroundSize: [parseSizeLayer(size)],
                imageRendering: IMAGE_RENDERING.PIXELATED
            });
            item.bounds = horizontal ? new Bounds(0, 0, 84, 112) : new Bounds(0, 0, 112, 84);
            await renderer.renderBackgroundImage(item);
            expect(ctx.fill).toHaveBeenCalledOnce();
            expect(probe).toHaveBeenCalledTimes(calls);
            if (!expected) {
                expect(ctx.createPattern).not.toHaveBeenCalledWith(image, 'repeat');
                expect(createdContexts).toHaveLength(1);
            } else {
                expect(ctx.createPattern).toHaveBeenCalledWith(image, 'repeat');
                expect(ctx.translate).toHaveBeenCalledWith(
                    expect.closeTo(expected[0], 6),
                    expect.closeTo(expected[1], 6)
                );
                expect(createdContexts).toHaveLength(0);
            }
        }
    );

    it.each([
        ['mask', 75, { maskImage: [urlImage('mask.png')] }],
        ['filter', 75, { filter: 'brightness(.9)' }],
        ['cache budget', 601, {}]
    ] as const)('skips the tile probe for an ineligible dense texture (%s)', async (_name, size, styles) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const probe = vi.spyOn(FEATURES, 'SAMPLES_ACROSS_TILES', 'get').mockReturnValue(Promise.resolve(false));
        const unclipped = vi.fn(() => true);
        const { ctx, renderer } = createRenderer(createMockContext(), unclipped);
        vi.mocked(ctx.getTransform).mockReturnValue(new DOMMatrix());
        const image = { width: size, height: size, naturalWidth: size, naturalHeight: size };
        cache.match.mockResolvedValue(image);
        const item = container({
            backgroundImage: [urlImage('dense.png')],
            backgroundRepeat: [BACKGROUND_REPEAT.REPEAT],
            backgroundPosition: [parsePositionLayer('25% 75%')],
            backgroundSize: [parseSizeLayer('3px 1px')],
            imageRendering: IMAGE_RENDERING.PIXELATED,
            ...styles
        });
        item.bounds = new Bounds(0, 0, 48, 36);
        await renderer.renderBackgroundImage(item);
        expect(ctx.fill).toHaveBeenCalledOnce();
        expect(ctx.createPattern).not.toHaveBeenCalledWith(image, 'repeat');
        expect(createdContexts).toHaveLength(1);
        expect(probe).not.toHaveBeenCalled();
        expect(unclipped).not.toHaveBeenCalled();
    });

    it.each([
        ['round', 'round'],
        ['repeat', 'round'],
        ['round', 'repeat']
    ])('uses the resolved Gecko repeat grid after sizing %s %s', async (x, y) => {
        const { ctx, image } = await renderGeckoTile(new Bounds(0, 0, 30, 30), '5px 5px', {
            backgroundRepeat: [[x, y]],
            backgroundPosition: [parsePositionLayer('0% 0%')],
            imageRendering: IMAGE_RENDERING.PIXELATED
        });
        expect(ctx.createPattern).toHaveBeenCalledWith(image, 'repeat');
        expect(createdContexts).toHaveLength(0);
    });

    it('samples a repeated Gecko contain bitmap across its edges without an intermediate canvas', async () => {
        const { ctx, image } = await renderGeckoTile(new Bounds(0, 0, 60, 40), 'contain', {
            backgroundRepeat: [BACKGROUND_REPEAT.REPEAT]
        });
        expect(ctx.createPattern).toHaveBeenCalledWith(image, 'repeat');
        const pattern = vi.mocked(ctx.createPattern).mock.results[0]!.value as CanvasPattern;
        expect(pattern.setTransform).toHaveBeenCalledWith({ a: 40 / 15, d: 40 / 15 });
        expect(ctx.translate).toHaveBeenCalledWith(expect.closeTo(10 - 1 / 3), expect.closeTo(-1 / 3));
        expect(createdContexts).toHaveLength(0);
    });

    it('keeps the fractional period on the repeated Gecko axis only', async () => {
        // The centred tile starts at 9.75. Its eighth texel boundary
        // snaps to device x=26. Only the vertical axis spans the box.
        const { ctx, image } = await renderGeckoTile(new Bounds(0, 0, 50, 30.5), 'contain', {
            backgroundRepeat: [BACKGROUND_REPEAT.REPEAT]
        });
        expect(ctx.createPattern).toHaveBeenCalledWith(image, 'repeat');
        const pattern = vi.mocked(ctx.createPattern).mock.results[0]!.value as CanvasPattern;
        expect(pattern.setTransform).toHaveBeenCalledWith({ a: 30.5 / 15, d: 31 / 15 });
        expect(ctx.translate).toHaveBeenCalledWith(
            expect.closeTo(26 - (30.5 * 8) / 15),
            expect.closeTo(16 - (31 * 8) / 15)
        );
        expect(createdContexts).toHaveLength(0);
    });

    it('preserves the tiled sampling path when multiple full copies fit a Gecko axis', async () => {
        const { ctx, image } = await renderGeckoTile(new Bounds(0, 0, 100, 32), 'contain', {
            backgroundRepeat: [BACKGROUND_REPEAT.REPEAT]
        });
        expect(ctx.createPattern).not.toHaveBeenCalledWith(image, 'repeat');
        expect(createdContexts).toHaveLength(1);
    });

    it('reuses the Gecko texture across positions but updates its phase', async () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const { ctx, renderer } = createRenderer();
        vi.mocked(ctx.getTransform).mockReturnValue(new DOMMatrix());
        ctx.imageSmoothingEnabled = true;
        const image = { width: 15, height: 15, naturalWidth: 15, naturalHeight: 15 };
        cache.match.mockResolvedValue(image);
        for (const pos of ['center', '0% 0%']) {
            const item = container({
                backgroundImage: [urlImage('small.png')],
                backgroundPosition: [parsePositionLayer(pos)],
                backgroundSize: [parseSizeLayer('contain')]
            });
            item.bounds = new Bounds(0, 0, 60, 40);
            await renderer.renderBackgroundImage(item);
        }
        expect(ctx.createPattern).toHaveBeenCalledOnce();
        expect(ctx.createPattern).toHaveBeenCalledWith(image, 'repeat');
        expect(ctx.translate).toHaveBeenCalledWith(expect.closeTo(10 - 1 / 3), expect.closeTo(-1 / 3));
        expect(ctx.translate).toHaveBeenCalledWith(0, 0);
        expect(createdContexts).toHaveLength(0);
    });

    it('keeps the Gecko resampling path when a repeating image shrinks', async () => {
        const { ctx, image } = await renderGeckoTile(new Bounds(0.5, 0.5, 17, 12), 'contain', {
            backgroundRepeat: [BACKGROUND_REPEAT.REPEAT]
        });
        expect(ctx.createPattern).not.toHaveBeenCalledWith(image, 'repeat');
        expect(createdContexts).toHaveLength(1);
    });

    it.each(['missing', 'throwing', 'unsupported'] as const)(
        'falls back to a tile canvas for a %s Gecko image pattern',
        async (mode) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
            const { ctx, renderer } = createRenderer();
            vi.mocked(ctx.getTransform).mockReturnValue(new DOMMatrix());
            ctx.imageSmoothingEnabled = true;
            const image = { width: 15, height: 15, naturalWidth: 15, naturalHeight: 15 };
            cache.match.mockResolvedValue(image);
            const item = container({
                backgroundImage: [urlImage('small.png')],
                backgroundSize: [parseSizeLayer('contain')]
            });
            item.bounds = new Bounds(0, 0, 60, 40);
            const fail = () => {
                throw Error('unsupported image pattern');
            };
            vi.mocked(ctx.createPattern).mockReturnValueOnce(
                mode === 'missing' ? null : mode === 'throwing' ? { setTransform: fail } : ({} as CanvasPattern)
            );
            await renderer.renderBackgroundImage(item);
            expect(ctx.createPattern).toHaveBeenCalledTimes(2);
            expect(createdContexts).toHaveLength(1);
            expect(ctx.fill).toHaveBeenCalledOnce();
        }
    );

    it.each([
        { imageRendering: IMAGE_RENDERING.PIXELATED },
        { backgroundRepeat: [BACKGROUND_REPEAT.REPEAT_X] },
        { backgroundAttachment: ['fixed'] },
        { maskImage: [urlImage('mask.png')] },
        { backgroundPosition: [parsePositionLayer('105% 20%')] },
        { backgroundPosition: [parsePositionLayer('3px 1px')] }
    ])('keeps the ordinary Gecko pattern for a different sampling grid %o', async (styles) => {
        const { ctx, image } = await renderGeckoTile(new Bounds(0, 0, 60, 40), 'contain', {
            backgroundRepeat: [BACKGROUND_REPEAT.REPEAT],
            ...styles
        });
        expect(ctx.createPattern).not.toHaveBeenCalledWith(image, 'repeat');
        expect(createdContexts).toHaveLength(1);
    });

    it('rounds Gecko contain geometry in layout units before aligning its far edge', async () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const { ctx, canvas } = createRenderer();
        vi.mocked(ctx.getTransform).mockReturnValue(new DOMMatrix().scale(2));
        const renderer = new BackgroundRenderer({
            ctx,
            context,
            canvas,
            options: { width: 100, height: 50, scale: 2 }
        });
        const image = { width: 215, height: 23, naturalWidth: 215, naturalHeight: 23 };
        cache.match.mockResolvedValue(image);
        const item = container({
            backgroundImage: [urlImage('wide.png')],
            backgroundSize: [parseSizeLayer('contain')],
            backgroundRepeat: [BACKGROUND_REPEAT.NO_REPEAT]
        });
        item.bounds = new Bounds(20.25, 27.75, 42, 28);
        await renderer.renderBackgroundImage(item);
        // 42 * 23 / 215 rounds to 4.5 CSS pixels in the layout grid.
        // The far edge at 32.25 ties at 64.5 device pixels.
        expect(ctx.drawImage).toHaveBeenCalledWith(image, 20.5, 28, 42, 4.5);
    });

    it.each([
        ['scale', [2, 0, 0, 2, -23.25, -19], 0, [-21, -13, 201, 101]],
        ['translation', [1, 0, 0, 1, 0.375, 0.25], 0, [2, 3, 100, 51]],
        ['oblique', [1, 0.15, -0.15, 1, 0, 0], 0, null],
        ['reversed', [-1, 0, 0, 1, 80, 0], 0, null],
        ['radius', [2, 0, 0, 2, 0, 0], 4, null]
    ] as const)('selects a Gecko bitmap clip for %s', async (_label, values, radius, expected) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const { ctx, renderer } = createRenderer();
        vi.mocked(ctx.getTransform).mockReturnValue(new DOMMatrix([...values]));
        const item = rounded(radius);
        item.bounds = new Bounds(1.25, 2.75, 100.25, 50.5);
        Object.assign(item.styles, {
            backgroundImage: [urlImage('layer.png')],
            backgroundRepeat: [BACKGROUND_REPEAT.NO_REPEAT],
            backgroundColor: parseColor('transparent')
        });
        cache.match.mockResolvedValue({ width: 30, height: 20, naturalWidth: 30, naturalHeight: 20 });
        await renderer.renderBackground(item, new BoundCurves(item), { pixels: 0 });
        if (expected) {
            expect(ctx.rect).toHaveBeenCalledWith(...expected);
            expect(ctx.setTransform).toHaveBeenCalledWith(1, 0, 0, 1, 0, 0);
            expect(ctx.rect).toHaveBeenCalledBefore(vi.mocked(ctx.clip));
        } else expect(ctx.setTransform).not.toHaveBeenCalled();
        expect(ctx.fillRect).not.toHaveBeenCalled();
        expect(ctx.clip).toHaveBeenCalledOnce();
        expect(ctx.drawImage).toHaveBeenCalledOnce();
        expect(vi.mocked(ctx.save).mock.calls.length).toBe(vi.mocked(ctx.restore).mock.calls.length);
    });

    it.each([BACKGROUND_REPEAT.NO_REPEAT, BACKGROUND_REPEAT.REPEAT])(
        'respects the tile grid when a Firefox background shrinks after layout (%i)',
        async (repeat) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
            const { ctx, canvas } = createRenderer();
            Object.assign(ctx, { canvas });
            vi.mocked(ctx.getTransform).mockReturnValue(new DOMMatrix().scale(0.5));
            const budget: SurfaceBudget = { pixels: 9 };
            const renderer = new BackgroundRenderer({
                ctx,
                context,
                canvas,
                budget,
                options: { width: 100, height: 50, scale: 2 }
            });
            const image = { width: 150, height: 75, naturalWidth: 150, naturalHeight: 75 };
            cache.match.mockResolvedValue(image);
            const thumb = { width: 50, height: 25, close: vi.fn() };
            const resize = vi.fn().mockResolvedValue(thumb);
            vi.stubGlobal('createImageBitmap', resize);
            try {
                await renderer.renderBackgroundImage(
                    container({
                        backgroundImage: [urlImage('downscale.png')],
                        backgroundSize: [parseSizeLayer('100px 50px')],
                        backgroundRepeat: [repeat]
                    })
                );
                if (repeat === BACKGROUND_REPEAT.NO_REPEAT) {
                    expect(resize).toHaveBeenCalledExactlyOnceWith(image, {
                        resizeWidth: 50,
                        resizeHeight: 25,
                        resizeQuality: 'high'
                    });
                    expect(ctx.drawImage).toHaveBeenCalledWith(thumb, 0, 0, 100, 50);
                    releaseImageSample(budget);
                    expect(thumb.close).toHaveBeenCalledOnce();
                } else {
                    expect(resize).not.toHaveBeenCalled();
                    expect(ctx.fill).toHaveBeenCalledOnce();
                }
                expect(budget.pixels).toBe(9);
            } finally {
                vi.unstubAllGlobals();
            }
        }
    );

    it.each([BACKGROUND_REPEAT.REPEAT, BACKGROUND_REPEAT.NO_REPEAT])(
        'cancels an in-flight background resize and closes late pixels without filling (repeat %s)',
        async (repeat) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
            const { ctx, canvas } = createRenderer();
            Object.assign(ctx, { canvas });
            const controller = new AbortController();
            const budget: SurfaceBudget = { pixels: 40 };
            const renderer = new BackgroundRenderer({
                ctx,
                context,
                canvas,
                budget,
                options: { width: 100, height: 50, scale: 1, signal: controller.signal }
            });
            const thumb = { width: 20, height: 10, close: vi.fn() };
            let resolve!: (bitmap: typeof thumb) => void;
            const pending = new Promise<typeof thumb>((done) => {
                resolve = done;
            });
            const resize = vi.fn(() => pending);
            vi.stubGlobal('createImageBitmap', resize);
            try {
                cache.match.mockResolvedValue({ width: 100, height: 50, naturalWidth: 100, naturalHeight: 50 });
                const work = renderer.renderBackgroundImage(
                    container({
                        backgroundImage: [urlImage('sprite.png')],
                        backgroundSize: [parseSizeLayer('20px 10px')],
                        backgroundRepeat: [repeat]
                    })
                );
                await vi.waitFor(() => expect(resize).toHaveBeenCalledOnce(), { interval: 1 });
                expect(budget.pixels).toBe(840);
                controller.abort();
                await expect(work).rejects.toMatchObject({ name: 'AbortError' });
                expect(budget.pixels).toBe(40);
                resolve(thumb);
                await Promise.resolve();
                expect(thumb.close).toHaveBeenCalledOnce();
                expect(ctx.fill).not.toHaveBeenCalled();
                expect(ctx.drawImage).not.toHaveBeenCalled();
                expect(loggerError).not.toHaveBeenCalled();
            } finally {
                releaseImageSample(budget);
                vi.unstubAllGlobals();
            }
        }
    );

    it.each(['ready', 'blocked', 'blank', 'tainted', 'unaffected', 'smooth'])(
        'isolates a spaced Core Graphics gradient and caches only the finished pattern (%s)',
        async (mode) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            vi.spyOn(FEATURES, 'WEBKIT_GRADIENT_DITHER', 'get').mockReturnValue(mode !== 'unaffected');
            const { renderer, ctx } = createRenderer();
            Object.assign(ctx.canvas, { ownerDocument: document });
            const source = Object.defineProperties(document.createElement('img'), {
                naturalWidth: { value: 28 },
                naturalHeight: { value: 18 }
            });
            const load = vi.spyOn(ImageLoader.prototype, 'load').mockImplementation(async () => {
                if (mode === 'blocked') throw new Error('Blocked by CSP');
                source.src = 'data:,';
                return source;
            });
            const tile = createMockContext();
            vi.mocked(HTMLCanvasElement.prototype.getContext).mockReturnValueOnce(tile);
            vi.mocked(tile.getImageData).mockImplementation(() => {
                if (mode === 'tainted') throw new DOMException('Tainted', 'SecurityError');
                return { data: new Uint8ClampedArray([0, 0, 255, mode === 'blank' ? 0 : 254]) } as ImageData;
            });
            const element = container({
                backgroundImage: [
                    {
                        type: CSSImageType.LINEAR_GRADIENT,
                        angle: Math.PI / 2,
                        stops: [
                            { color: 0x0000ffff, stop: px(14) },
                            { color: 0xff0000ff, stop: px(mode === 'smooth' ? 19 : 14) }
                        ]
                    }
                ],
                backgroundSize: [parseSizeLayer('28px 18px')],
                backgroundRepeat: [['space', 'no-repeat']]
            });
            const work = renderer.renderBackgroundImage(element);
            const eligible = mode !== 'unaffected' && mode !== 'smooth';
            if (eligible) expect(ctx.fill).not.toHaveBeenCalled();
            await work;
            await renderer.renderBackgroundImage(element);
            expect(load).toHaveBeenCalledTimes(eligible ? 1 : 0);
            if (eligible) {
                const url = decodeURIComponent(load.mock.calls[0]![0]);
                expect(url).toContain('<foreignObject width="28" height="18">');
                expect(url).toContain(
                    'linear-gradient(to right,rgb(0,0,255) 50%,rgb(255,0,0) 50%) 0 0 / 28px 18px no-repeat'
                );
            }
            expect(source.hasAttribute('src')).toBe(false);
            expect(ctx.getImageData).not.toHaveBeenCalled();
            expect(ctx.createPattern).toHaveBeenCalledOnce();
            expect(ctx.fill).toHaveBeenCalledTimes(2);
            if (mode === 'ready') {
                expect(tile.drawImage).toHaveBeenCalledWith(source, 0, 0, 28, 18);
                expect(tile.createLinearGradient).not.toHaveBeenCalled();
            } else {
                expect((createdContexts[0] ?? tile).createLinearGradient).toHaveBeenCalledOnce();
            }
        }
    );

    it('keeps both the drawn size and the transparent gap in the tile cache key', async () => {
        const { renderer, ctx } = createRenderer();
        const image = { width: 28, height: 18 } as HTMLImageElement;
        cache.match.mockResolvedValue(image);
        const paint = (span: number, width: number) => {
            const element = container({
                backgroundImage: [urlImage('tile.png')],
                backgroundSize: [parseSizeLayer(width + 'px 18px')],
                backgroundRepeat: [['space', 'no-repeat']]
            });
            element.bounds = new Bounds(0, 0, span, 50);
            return renderer.renderBackgroundImage(element);
        };
        await paint(100, 28);
        await paint(98, 26);
        await paint(98, 28);
        await paint(100, 28);
        expect(ctx.createPattern).toHaveBeenCalledTimes(3);
        expect(ctx.fill).toHaveBeenCalledTimes(4);
        expect(createdContexts[1]?.drawImage).toHaveBeenCalledWith(image, 0, 0, 28, 18, 0, 0, 26, 18);
    });

    describe('renderBackgroundImage', () => {
        it('does nothing for an empty background-image list', async () => {
            const { renderer, ctx } = createRenderer();
            await renderer.renderBackgroundImage(container({ backgroundImage: [] }));
            expect(ctx.createPattern).not.toHaveBeenCalled();
            expect(ctx.fill).not.toHaveBeenCalled();
        });

        it('skips image types it cannot render', async () => {
            const { renderer, ctx } = createRenderer();
            await renderer.renderBackgroundImage(container({ backgroundImage: [{ type: 99 }] as never[] }));
            expect(ctx.createPattern).not.toHaveBeenCalled();
            expect(ctx.fill).not.toHaveBeenCalled();
        });
    });

    describe('URL background images', () => {
        it('uses nearest sampling through the final pattern fill and restores the caller on failure', async () => {
            cache.match.mockResolvedValue({ width: 8, height: 8 });
            const { renderer, ctx } = createRenderer();
            ctx.imageSmoothingEnabled = true;
            const samples: boolean[] = [];
            vi.mocked(ctx.fill).mockImplementation(() => {
                samples.push(ctx.imageSmoothingEnabled);
                throw new Error('fill failed');
            });
            const item = container({
                backgroundImage: [urlImage('tile.png')],
                imageRendering: IMAGE_RENDERING.PIXELATED
            });
            await expect(renderer.renderBackgroundImage(item)).rejects.toThrow('fill failed');
            expect(samples).toEqual([false]);
            expect(ctx.imageSmoothingEnabled).toBe(true);
        });

        it('resizes the image and fills with a pattern', async () => {
            const image = { width: 50, height: 100 } as HTMLImageElement;
            cache.match.mockResolvedValue(image);
            const { renderer, ctx } = createRenderer();
            await renderer.renderBackgroundImage(
                container({
                    backgroundImage: [urlImage('http://localhost/img.png')],
                    backgroundSize: [parseSizeLayer('50% 50%')],
                    backgroundPosition: [parsePositionLayer('10px 20px')],
                    backgroundRepeat: [BACKGROUND_REPEAT.REPEAT]
                })
            );

            expect(cache.match).toHaveBeenCalledWith('http://localhost/img.png');
            // pattern created from a resized canvas of the computed size
            expect(ctx.createPattern).toHaveBeenCalledTimes(1);
            const [patternSource, repeatMode] = vi.mocked(ctx.createPattern).mock.calls[0]! as [
                HTMLCanvasElement,
                string
            ];
            expect(patternSource.width).toBe(0);
            expect(patternSource.height).toBe(0);
            expect(repeatMode).toBe('repeat');

            // the image was drawn into the resize canvas
            const resizeCtx = createdContexts[0] as CanvasRenderingContext2D;
            expect(resizeCtx.drawImage).toHaveBeenCalledWith(image, 0, 0, 50, 100, 0, 0, 50, 25);

            // the pattern was used to fill the translated tile path
            expect(ctx.fillStyle).toBe(vi.mocked(ctx.createPattern).mock.results[0]!.value);
            expect(ctx.translate).toHaveBeenCalledWith(10, 20);
            expect(ctx.translate).toHaveBeenCalledWith(-10, -20);
            expect(ctx.fill).toHaveBeenCalledTimes(1);
        });

        it('draws a single covering fixed image without a viewport-sized scratch bitmap', async () => {
            const { renderer, ctx } = createRenderer();
            const image = { width: 180, height: 100 };
            cache.match.mockResolvedValue(image);
            const element = container({
                backgroundImage: [urlImage('viewport.png')],
                backgroundAttachment: ['fixed'],
                backgroundSize: [parseSizeLayer('100% 100%')]
            });
            element.backgroundViewport = new Bounds(-25, -20, 640, 360);
            await renderer.renderBackgroundImage(element);
            expect(ctx.drawImage).toHaveBeenCalledWith(image, -25, -20, 640, 360);
            expect(createdContexts).toHaveLength(0);
        });

        it('draws a single image-set layer at its CSS size and position without a scratch bitmap', async () => {
            const image = { width: 80, height: 40 } as HTMLImageElement;
            cache.match.mockResolvedValue(image);
            const { renderer, ctx } = createRenderer();
            await renderer.renderBackgroundImage(
                container({
                    backgroundImage: [{ ...urlImage('a.png'), resolution: 2 }],
                    backgroundPosition: [parsePositionLayer('50% 50%')],
                    backgroundRepeat: [BACKGROUND_REPEAT.NO_REPEAT]
                })
            );
            expect(createdContexts).toHaveLength(0);
            expect(ctx.createPattern).not.toHaveBeenCalled();
            expect(ctx.drawImage).toHaveBeenCalledWith(image, 30, 15, 40, 20);
            expect(ctx.restore).toHaveBeenCalledOnce();
        });

        describe('Blink single bitmap sampling', () => {
            const image = { width: 200, height: 80, naturalWidth: 200, naturalHeight: 80 };
            const layer = (overrides: Record<string, unknown> = {}) =>
                container({
                    backgroundImage: [urlImage('sprite.png')],
                    backgroundPosition: [parsePositionLayer('-4.5px -2px')],
                    backgroundRepeat: [BACKGROUND_REPEAT.NO_REPEAT],
                    ...overrides
                });
            beforeEach(() => {
                vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
                cache.match.mockResolvedValue(image);
            });

            it.each([
                ['auto', '-4.5px -2px', [4.5, 2, 100, 50, 0, 0, 100, 50]],
                ['cover', 'center', [20, 0, 160, 80, 0, 0, 100, 50]],
                ['contain', 'center', [0, 5, 100, 40]],
                ['auto', '10.5px 2px', [0, 0, 89.5, 48, 11, 2, 89, 48]]
            ] as const)('maps the visible %s tile at %s without a scratch canvas', async (size, position, args) => {
                const { renderer, ctx } = createRenderer();
                const item = layer({
                    backgroundSize: [parseSizeLayer(size)],
                    backgroundPosition: [parsePositionLayer(position)]
                });
                await renderer.renderBackgroundImage(item);
                expect(ctx.drawImage).toHaveBeenCalledWith(image, ...args);
                expect(ctx.createPattern).not.toHaveBeenCalled();
                expect(createdContexts).toHaveLength(0);
            });

            it('keeps image-set source coordinates in bitmap pixels', async () => {
                const { renderer, ctx } = createRenderer();
                const large = { width: 400, height: 160, naturalWidth: 400, naturalHeight: 160 };
                cache.match.mockResolvedValue(large);
                await renderer.renderBackgroundImage(
                    layer({ backgroundImage: [{ ...urlImage('sprite.png'), resolution: 2 }] })
                );
                expect(ctx.drawImage).toHaveBeenCalledWith(large, 9, 4, 200, 100, 0, 0, 100, 50);
            });

            it('derives the phase from layout, aligning the destination edges independently', async () => {
                const { renderer, ctx } = createRenderer();
                const bitmap = { width: 150, height: 112, naturalWidth: 150, naturalHeight: 112 };
                cache.match.mockResolvedValue(bitmap);
                const item = layer({
                    backgroundSize: [parseSizeLayer('75px 56px')],
                    backgroundPosition: [parsePositionLayer('50% 50%')]
                });
                const bounds = (item.bounds = new Bounds(13.125, 20.75, 56.5, 42.5));
                await renderer.renderBackgroundImage(item);
                expect(ctx.drawImage).toHaveBeenCalledWith(bitmap, 18.5, 13.5, 113, 85, 13, 21, 57, 42);
                expect(item.bounds).toBe(bounds);
                expect(bounds.width).toBe(56.5);
            });

            it.each([
                ['red', BORDER_STYLE.SOLID, [6, 8, 96, 45, 4, 5, 96, 45]],
                ['#f008', BORDER_STYLE.SOLID, [2, 3, 100, 50, 0, 0, 100, 50]],
                ['red', BORDER_STYLE.DASHED, [2, 3, 100, 50, 0, 0, 100, 50]]
            ] as const)('respects visibility under a %s border (style %i)', async (color, style, args) => {
                const { renderer, ctx } = createRenderer();
                const item = layer({
                    backgroundOrigin: [BACKGROUND_ORIGIN.PADDING_BOX],
                    backgroundPosition: [parsePositionLayer('-6px -8px')],
                    borderLeftWidth: 4,
                    borderTopWidth: 5,
                    borderRightWidth: 3,
                    borderBottomWidth: 2,
                    borderLeftColor: parseColor(color),
                    borderTopColor: parseColor(color),
                    borderLeftStyle: style,
                    borderTopStyle: style
                });
                await renderer.renderBackgroundImage(item);
                expect(ctx.drawImage).toHaveBeenCalledWith(image, ...args);
            });

            it('keeps the content origin fractional when clipping to the outer box', async () => {
                const { renderer, ctx } = createRenderer();
                const small = { width: 43, height: 33, naturalWidth: 43, naturalHeight: 33 };
                cache.match.mockResolvedValue(small);
                const item = layer({
                    backgroundOrigin: [BACKGROUND_ORIGIN.CONTENT_BOX],
                    backgroundPosition: [parsePositionLayer('-1.375px -3.5px')],
                    borderLeftWidth: 0,
                    borderRightWidth: 0,
                    borderTopWidth: 0,
                    borderBottomWidth: 0,
                    paddingTop: px(2),
                    paddingRight: px(2),
                    paddingBottom: px(2),
                    paddingLeft: px(2)
                });
                item.bounds = new Bounds(13.125, 20.75, 56.5, 42.5);
                await renderer.renderBackgroundImage(item);
                expect(ctx.drawImage).toHaveBeenCalledWith(small, 0, 1.5, 43, 31.5, 14, 21, 43, 31);
            });

            it('maps a reduced sprite directly after a quarter turn', async () => {
                const { renderer, ctx } = createRenderer();
                vi.mocked(ctx.getTransform).mockReturnValue({ a: 0, b: 0.55, c: -0.55, d: 0, e: 0, f: 0 } as DOMMatrix);
                await renderer.renderBackgroundImage(layer());
                expect(ctx.drawImage).toHaveBeenCalledWith(image, 4.5, 2, 100, 50, 0, 0, 100, 50);
            });

            it('uses the layer offset only for rounding device edges', async () => {
                const { renderer, ctx } = createRenderer();
                const item = layer();
                item.paintOffset = { scale: 1, x: 0.625, y: 0.25, dx: 0.625, dy: 0.25 };
                await renderer.renderBackgroundImage(item);
                expect(ctx.drawImage).toHaveBeenCalledWith(image, 4.5, 2, 100, 50, 0.375, -0.25, 100, 50);
            });

            it('allows the existing clip to trim a magnified texture on a rotated layer', async () => {
                const { renderer, ctx } = createRenderer();
                vi.mocked(ctx.getTransform).mockReturnValue({ a: 1, b: 1, c: -1, d: 1, e: 5, f: 6 } as DOMMatrix);
                await renderer.renderBackgroundImage(layer());
                expect(ctx.drawImage).toHaveBeenCalledWith(image, -4.5, -2, 200, 80);
            });

            it('keeps SVG on the vector path even with intrinsic dimensions', async () => {
                const { renderer, ctx } = createRenderer();
                await renderer.renderBackgroundImage(layer({ backgroundImage: [urlImage('sprite.svg')] }));
                expect(ctx.drawImage).toHaveBeenCalledWith(image, -4, -2, 200, 80);
            });

            it('keeps the attachment origin of a fixed layer', async () => {
                const { renderer, ctx } = createRenderer();
                const item = layer({ backgroundAttachment: ['fixed'] });
                item.backgroundViewport = new Bounds(-25, -20, 640, 360);
                await renderer.renderBackgroundImage(item);
                expect(ctx.drawImage).toHaveBeenCalledWith(image, -29, -22, 200, 80);
            });

            it('skips an explicitly zero tile', async () => {
                const { renderer, ctx } = createRenderer();
                await renderer.renderBackgroundImage(layer({ backgroundSize: [parseSizeLayer('0px 80px')] }));
                expect(ctx.drawImage).not.toHaveBeenCalled();
            });
        });

        it('honours explicit sizing and restores smoothing when a single draw fails', async () => {
            const image = { width: 80, height: 40 } as HTMLImageElement;
            cache.match.mockResolvedValue(image);
            const { renderer, ctx } = createRenderer();
            vi.mocked(ctx.drawImage).mockImplementationOnce(() => {
                throw new Error('draw failed');
            });
            await expect(
                renderer.renderBackgroundImage(
                    container({
                        backgroundImage: [{ ...urlImage('a.png'), resolution: 2 }],
                        backgroundSize: [parseSizeLayer('50% 50%')],
                        backgroundRepeat: [BACKGROUND_REPEAT.NO_REPEAT],
                        imageRendering: IMAGE_RENDERING.PIXELATED
                    })
                )
            ).rejects.toThrow('draw failed');
            expect(ctx.drawImage).toHaveBeenCalledWith(image, 0, 0, 50, 25);
            expect(ctx.save).toHaveBeenCalledOnce();
            expect(ctx.restore).toHaveBeenCalledOnce();
        });

        it.each([
            [BACKGROUND_REPEAT.REPEAT, 'repeat'],
            [BACKGROUND_REPEAT.REPEAT_X, 'repeat-x'],
            [BACKGROUND_REPEAT.REPEAT_Y, 'repeat-y']
        ])('maps background-repeat %s to canvas pattern mode %s', async (repeat, expected) => {
            cache.match.mockResolvedValue({ width: 10, height: 10 } as HTMLImageElement);
            const { renderer, ctx } = createRenderer();
            await renderer.renderBackgroundImage(
                container({ backgroundImage: [urlImage('http://localhost/img.png')], backgroundRepeat: [repeat] })
            );
            expect(ctx.createPattern).toHaveBeenCalledTimes(1);
            expect(vi.mocked(ctx.createPattern).mock.calls[0]![1]).toBe(expected);
        });

        it('treats NaN/zero intrinsic dimensions as one pixel', async () => {
            cache.match.mockResolvedValue({ width: NaN, height: 0 } as HTMLImageElement);
            const { renderer, ctx } = createRenderer();
            await renderer.renderBackgroundImage(
                container({ backgroundImage: [urlImage('http://localhost/img.png')] })
            );
            // auto size with 1x1 intrinsic dimensions renders at 1x1
            expect(ctx.createPattern).toHaveBeenCalledTimes(1);
            expect(createdContexts[0]?.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 1, 1, 0, 0, 1, 1);
        });

        it('reuses the cached pattern for identical rendering parameters', async () => {
            cache.match.mockResolvedValue({ width: 50, height: 100 } as HTMLImageElement);
            const { renderer, ctx } = createRenderer();
            const styles = {
                backgroundImage: [urlImage('http://localhost/img.png')],
                backgroundSize: [parseSizeLayer('50% 50%')]
            };
            await renderer.renderBackgroundImage(container(styles));
            await renderer.renderBackgroundImage(container(styles));
            expect(ctx.createPattern).toHaveBeenCalledTimes(1);
            expect(ctx.fill).toHaveBeenCalledTimes(2);
        });

        it('invalidates a cached tile when a shared cache replaces the source behind the same URL', async () => {
            const first = { width: 25, height: 10 };
            const second = { width: 25, height: 10 };
            cache.match.mockResolvedValueOnce(first).mockResolvedValue(second);
            const { renderer, ctx } = createRenderer();
            const element = container({ backgroundImage: [urlImage('sprite.png')] });
            await renderer.renderBackgroundImage(element);
            await renderer.renderBackgroundImage(element);
            await renderer.renderBackgroundImage(element);
            expect(ctx.createPattern).toHaveBeenCalledTimes(2);
            expect(vi.mocked(createdContexts[0]!.drawImage).mock.calls[0]![0]).toBe(first);
            expect(vi.mocked(createdContexts[1]!.drawImage).mock.calls[0]![0]).toBe(second);
        });

        it('resamples a covering image only once and keeps fractional repeats on wider elements', async () => {
            const image = { width: 200, height: 100 } as HTMLImageElement;
            cache.match.mockResolvedValue(image);
            const { renderer, ctx } = createRenderer();
            const layout = container({
                backgroundImage: [urlImage('cover.png')],
                backgroundSize: [parseSizeLayer('100.75px 50px')]
            });
            await renderer.renderBackgroundImage(layout);
            expect(createdContexts[0]?.scale).not.toHaveBeenCalled();
            expect(createdContexts[0]?.drawImage).toHaveBeenCalledWith(image, 0, 0, 200, 100, 0, 0, 100.75, 50);

            layout.bounds = new Bounds(0, 0, 500, 50);
            await renderer.renderBackgroundImage(layout);
            expect(ctx.createPattern).toHaveBeenCalledTimes(2);
            expect(createdContexts[1]?.scale).toHaveBeenCalledWith(100 / 100.75, 1);
        });

        it('creates a new pattern when image-rendering changes', async () => {
            cache.match.mockResolvedValue({ width: 50, height: 100 } as HTMLImageElement);
            const { renderer, ctx } = createRenderer();
            await renderer.renderBackgroundImage(
                container({ backgroundImage: [urlImage('http://localhost/img.png')] })
            );
            await renderer.renderBackgroundImage(
                container({
                    backgroundImage: [urlImage('http://localhost/img.png')],
                    imageRendering: IMAGE_RENDERING.PIXELATED
                })
            );
            expect(ctx.createPattern).toHaveBeenCalledTimes(2);
        });

        it('disables image smoothing for pixelated and crisp-edges rendering', async () => {
            cache.match.mockResolvedValue({ width: 50, height: 100 } as HTMLImageElement);
            const { renderer } = createRenderer();
            await renderer.renderBackgroundImage(
                container({
                    backgroundImage: [urlImage('http://localhost/img.png')],
                    imageRendering: IMAGE_RENDERING.PIXELATED
                })
            );
            expect(createdContexts[0]?.imageSmoothingEnabled).toBe(false);
            expect(loggerError).not.toHaveBeenCalled();
            expect(loggerDebug).toHaveBeenCalledWith(
                'Disabling image smoothing for background image due to CSS image-rendering'
            );

            await renderer.renderBackgroundImage(
                container({
                    backgroundImage: [urlImage('http://localhost/img.png')],
                    backgroundSize: [parseSizeLayer('51% 51%')],
                    imageRendering: IMAGE_RENDERING.CRISP_EDGES
                })
            );
            expect(createdContexts[1]?.imageSmoothingEnabled).toBe(false);
        });

        it('enables image smoothing for smooth rendering and inherits quality', async () => {
            cache.match.mockResolvedValue({ width: 50, height: 100 } as HTMLImageElement);
            const { renderer } = createRenderer();
            await renderer.renderBackgroundImage(
                container({
                    backgroundImage: [urlImage('http://localhost/img.png')],
                    imageRendering: IMAGE_RENDERING.SMOOTH
                })
            );
            expect(createdContexts[0]?.imageSmoothingEnabled).toBe(true);
            expect(createdContexts[0]?.imageSmoothingQuality).toBe('low');
        });

        it('inherits smoothing from the renderer context for auto rendering', async () => {
            cache.match.mockResolvedValue({ width: 50, height: 100 } as HTMLImageElement);
            const ctx = createMockContext();
            ctx.imageSmoothingEnabled = false;
            const { renderer } = createRenderer(ctx);
            await renderer.renderBackgroundImage(
                container({ backgroundImage: [urlImage('http://localhost/img.png')] })
            );
            expect(createdContexts[0]?.imageSmoothingEnabled).toBe(false);
        });

        it('logs an error and skips rendering when the image fails to load', async () => {
            cache.match.mockRejectedValue(new Error('network down'));
            const { renderer, ctx } = createRenderer();
            await renderer.renderBackgroundImage(
                container({ backgroundImage: [urlImage('http://localhost/missing.png')] })
            );
            expect(loggerError).toHaveBeenCalledWith('Error loading background-image http://localhost/missing.png');
            // Load failures are reported to onError exactly once, by the
            // resource cache at load time; the paint site only logs.
            expect(onError).not.toHaveBeenCalled();
            expect(ctx.createPattern).not.toHaveBeenCalled();
            expect(ctx.fill).not.toHaveBeenCalled();
        });

        it('does nothing when the cache has no image for the url', async () => {
            cache.match.mockResolvedValue(undefined);
            const { renderer, ctx } = createRenderer();
            await renderer.renderBackgroundImage(
                container({ backgroundImage: [urlImage('http://localhost/missing.png')] })
            );
            expect(loggerError).not.toHaveBeenCalled();
            expect(onError).not.toHaveBeenCalled();
            expect(ctx.createPattern).not.toHaveBeenCalled();
            expect(ctx.fill).not.toHaveBeenCalled();
        });
    });

    describe('linear gradients', () => {
        it.each([
            'success',
            'large',
            'reuse',
            'lost context',
            'exhausted',
            'transfer lost',
            'rounded',
            'clipped',
            'unsupported',
            'no context',
            'transfer failure',
            'draw failure',
            'budget'
        ])('bounds a one-use WebKit gradient after the cache fills (%s)', async (mode) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(false);
            const { ctx, canvas } = createRenderer();
            if (mode === 'large') canvas.width = 16384;
            const initial = mode === 'budget' ? MAX_SURFACE_PIXELS : 3;
            const budget: SurfaceBudget = { pixels: initial };
            const renderer = new BackgroundRenderer({
                ctx,
                context,
                canvas,
                budget,
                unclipped: () => mode !== 'clipped',
                options: { width: 100, height: 50, scale: 1 }
            });
            const close = vi.fn();
            const scratch = createMockContext();
            const transfers = vi.fn();
            const allocated: { width: number; height: number }[] = [];
            class Raster {
                constructor(
                    public width: number,
                    public height: number
                ) {
                    allocated.push(this);
                }
                getContext() {
                    return mode === 'no context' || (mode === 'lost context' && transfers.mock.calls.length)
                        ? null
                        : scratch;
                }
                transferToImageBitmap() {
                    transfers(this.width, this.height, budget.pixels);
                    if (mode === 'transfer failure' || (mode === 'transfer lost' && transfers.mock.calls.length === 2))
                        throw new Error('transfer failed');
                    return { close };
                }
            }
            const draw = (red: number) => {
                const element = rounded(mode === 'rounded' ? 6 : 0);
                Object.assign(element.styles, {
                    backgroundColor: 0,
                    clipPath: { type: CLIP_PATH_TYPE.NONE },
                    opacity: 1,
                    backgroundImage: [linearGradientImage(`rgb(${red},1,2)`, 'blue')]
                });
                return renderer.renderBackground(element, new BoundCurves(element, 1), budget);
            };
            vi.stubGlobal('OffscreenCanvas', mode === 'unsupported' ? undefined : Raster);
            try {
                for (let i = 0; i < PATTERN_CACHE_MAX; i++) await draw(i);
                expect(ctx.createPattern).toHaveBeenCalledTimes(PATTERN_CACHE_MAX);
                expect(transfers).not.toHaveBeenCalled();
                if (mode === 'reuse' || mode === 'exhausted' || mode === 'transfer lost' || mode === 'lost context') {
                    await draw(101);
                    expect(budget.sample).toBeUndefined();
                    expect(budget.pixels).toBe(initial);
                    expect(allocated[0]).toMatchObject({ width: 0, height: 0 });
                    expect(close).toHaveBeenCalledTimes(1);
                    if (mode === 'exhausted') budget.pixels = MAX_SURFACE_PIXELS;
                    await draw(102);
                    expect(allocated).toHaveLength(1);
                    expect(allocated[0]).toMatchObject({ width: 0, height: 0 });
                    if (mode === 'reuse') {
                        expect(budget.sample).toBeUndefined();
                        expect(ctx.createPattern).toHaveBeenCalledTimes(PATTERN_CACHE_MAX);
                        expect(close).toHaveBeenCalledTimes(2);
                    } else {
                        expect(ctx.createPattern).toHaveBeenCalledTimes(PATTERN_CACHE_MAX + 1);
                        expect(close).toHaveBeenCalledTimes(1);
                    }
                    releaseImageSample(budget);
                    expect(budget.pixels).toBe(mode === 'exhausted' ? MAX_SURFACE_PIXELS : initial);
                    return;
                }
                if (mode === 'draw failure') {
                    vi.mocked(ctx.drawImage).mockImplementationOnce(() => {
                        throw new Error('paint failed');
                    });
                    await expect(draw(101)).rejects.toThrow('paint failed');
                } else {
                    await draw(101);
                    // Repeat a previously unseen tile. It should now be a normal cache hit.
                    await draw(101);
                    await draw(101);
                    expect(ctx.createPattern).toHaveBeenCalledTimes(PATTERN_CACHE_MAX + 1);
                    if (['no context', 'transfer failure', 'success', 'large'].includes(mode)) {
                        // A rejected API should not be retried for each new ramp.
                        await draw(102);
                        await draw(103);
                        expect(ctx.createPattern).toHaveBeenCalledTimes(PATTERN_CACHE_MAX + 3);
                    }
                }
                const painted = mode === 'success' || mode === 'large' || mode === 'draw failure';
                if (painted || mode === 'transfer failure') {
                    expect(transfers).toHaveBeenCalledExactlyOnceWith(100, 50, initial + 20000);
                    expect(scratch.fillRect).toHaveBeenCalledExactlyOnceWith(0, 0, 100, 50);
                } else expect(transfers).not.toHaveBeenCalled();
                expect(ctx.drawImage).toHaveBeenCalledTimes(painted ? 1 : 0);
                expect(close).toHaveBeenCalledTimes(painted ? 1 : 0);
                if (painted) expect(ctx.drawImage).toHaveBeenCalledWith({ close }, 0, 0, 100, 50);
                if (mode === 'no context') expect(allocated).toHaveLength(1);
                for (const tile of allocated) expect([tile.width, tile.height]).toEqual([0, 0]);
            } finally {
                vi.unstubAllGlobals();
                releaseImageSample(budget);
            }
            expect(budget.pixels).toBe(initial);
        });

        it('shares a software bitmap between misses and releases it when the sampling mode changes', async () => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(false);
            const { ctx, canvas } = createRenderer();
            const budget: SurfaceBudget = { pixels: 11 };
            const renderer = new BackgroundRenderer({
                ctx,
                context,
                canvas,
                budget,
                options: { width: 100, height: 50, scale: 1 }
            });
            const draw = (red: number, opacity = 1) =>
                renderer.renderBackgroundImage(
                    container({
                        clipPath: { type: CLIP_PATH_TYPE.NONE },
                        opacity,
                        maskImage: [],
                        backgroundImage: [linearGradientImage(`rgb(${red},1,2)`, 'blue')]
                    })
                );
            for (let i = 0; i < PATTERN_CACHE_MAX; i++) await draw(i);
            expect(budget.pixels).toBe(11);
            await draw(0);
            expect(ctx.createPattern).toHaveBeenCalledTimes(PATTERN_CACHE_MAX);
            await draw(PATTERN_CACHE_MAX);
            const tile = vi.mocked(ctx.createPattern).mock.calls.at(-1)![0] as HTMLCanvasElement;
            expect(budget.sample?.bitmap).toBe(tile);
            expect(budget.pixels).toBe(11 + 100 * 50 * 4);
            await draw(PATTERN_CACHE_MAX + 1);
            expect(budget.sample?.bitmap).toBe(tile);
            const pattern = ctx.createPattern;
            vi.mocked(pattern).mockImplementationOnce(() => {
                expect(tile).toMatchObject({ width: 0, height: 0 });
                expect(budget.pixels).toBe(11);
                return { setTransform: vi.fn() };
            });
            await draw(PATTERN_CACHE_MAX + 2, 0.5);
            const other = vi.mocked(ctx.createPattern).mock.calls.at(-1)![0];
            expect(other).not.toBe(tile);
            expect(other).toMatchObject({ width: 0, height: 0 });
            expect(budget.sample).toBeUndefined();
            await draw(PATTERN_CACHE_MAX + 3);
            expect(budget.sample?.bitmap).toBe(tile);
            releaseImageSample(budget);
            expect(tile).toMatchObject({ width: 0, height: 0 });
            expect(budget.pixels).toBe(11);
        });

        it('keeps aligned WebKit ramps separate from resampled and composited patterns', async () => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(false);
            const { renderer, ctx } = createRenderer();
            const style = {
                clipPath: { type: CLIP_PATH_TYPE.NONE },
                opacity: 1,
                maskImage: [],
                backgroundImage: [linearGradientImage('red', 'blue')]
            };
            vi.mocked(ctx.createPattern).mockImplementation(() => ({ setTransform: vi.fn() }) as CanvasPattern);
            const aligned = container(style);
            await renderer.renderBackgroundImage(aligned);
            const get = HTMLCanvasElement.prototype.getContext;
            expect(get).toHaveBeenNthCalledWith(1, '2d', { willReadFrequently: true });

            await renderer.renderBackgroundImage(container({ ...style, opacity: 0.5 }));
            expect(get).toHaveBeenNthCalledWith(2, '2d', undefined);
            await renderer.renderBackgroundImage(aligned);
            vi.mocked(ctx.getTransform).mockReturnValue({ a: 1, d: 1, e: 0.25, f: 0 } as DOMMatrix);
            await renderer.renderBackgroundImage(aligned);
            expect(ctx.createPattern).toHaveBeenCalledTimes(2);
            const [software, resampled] = vi.mocked(ctx.createPattern).mock.calls;
            expect(software![0]).not.toBe(resampled![0]);
            const patterns = vi.mocked(ctx.createPattern).mock.results;
            expect(ctx.fillStyle).toBe(patterns[1]!.value);
        });

        it('preserves WebKit gradient sampling across tile seams and out-of-range stops', async () => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(false);
            const { renderer } = createRenderer();
            const style = {
                clipPath: { type: CLIP_PATH_TYPE.NONE },
                opacity: 1,
                maskImage: [],
                backgroundImage: [linearGradientImage('red', 'blue')]
            };
            await renderer.renderBackgroundImage(container({ ...style, backgroundSize: [parseSizeLayer('50% 50%')] }));
            const gradient = linearGradientImage('green', 'red');
            const extended = {
                ...gradient,
                stops: gradient.stops.map((stop, i) => ({ ...stop, stop: px(i ? 120 : -5) }))
            };
            await renderer.renderBackgroundImage(container({ ...style, backgroundImage: [extended] }));
            expect(vi.mocked(HTMLCanvasElement.prototype.getContext).mock.calls).toEqual([
                ['2d', undefined],
                ['2d', undefined]
            ]);
        });

        it('reuses an empty gradient canvas per renderer and releases its bitmap on failure', async () => {
            const { renderer, ctx } = createRenderer();
            const layer = container({ backgroundImage: [linearGradientImage('red', 'blue')] });
            await renderer.renderBackgroundImage(layer);
            const create = vi.mocked(ctx.createPattern);
            const tile = create.mock.calls[0]![0];
            expect(tile).toMatchObject({ width: 0, height: 0 });
            create.mockImplementationOnce((source) => {
                expect(source).toMatchObject({ width: 50, height: 25 });
                throw new Error('lost pattern');
            });
            const smaller = container({
                backgroundImage: layer.styles.backgroundImage,
                backgroundSize: [parseSizeLayer('50% 50%')]
            });
            await expect(renderer.renderBackgroundImage(smaller)).rejects.toThrow('lost pattern');
            expect(create.mock.calls[1]![0]).toBe(tile);
            expect(tile).toMatchObject({ width: 0, height: 0 });

            const other = createRenderer();
            await other.renderer.renderBackgroundImage(smaller);
            expect(vi.mocked(other.ctx.createPattern).mock.calls[0]![0]).not.toBe(tile);
        });

        it('paints a linear gradient pattern over the background area', async () => {
            const { renderer, ctx } = createRenderer();
            const gradient = linearGradientImage('red', 'blue');
            await renderer.renderBackgroundImage(container({ backgroundImage: [gradient] }));

            const offCtx = createdContexts[0] as CanvasRenderingContext2D;
            expect(offCtx.createLinearGradient).toHaveBeenCalledTimes(1);
            const offscreenGradient = (offCtx.createLinearGradient as ReturnType<typeof vi.fn>).mock.results[0]?.value;
            expect(offscreenGradient.addColorStop).toHaveBeenCalledWith(0, 'rgb(255,0,0)');
            expect(offscreenGradient.addColorStop).toHaveBeenCalledWith(1, 'rgb(0,0,255)');
            expect(offCtx.fillRect).toHaveBeenCalledWith(0, 0, 100, 50);

            expect(ctx.createPattern).toHaveBeenCalledTimes(1);
            const [patternSource, repeatMode] = vi.mocked(ctx.createPattern).mock.calls[0]! as [
                HTMLCanvasElement,
                string
            ];
            // CanvasPattern retains its snapshot after we release the bitmap.
            expect(patternSource.width).toBe(0);
            expect(patternSource.height).toBe(0);
            expect(repeatMode).toBe('repeat');
            expect(ctx.fill).toHaveBeenCalledTimes(1);
        });

        it('reuses the cached gradient pattern for identical layers', async () => {
            const { renderer, ctx } = createRenderer();
            const gradient = linearGradientImage('red', 'blue');
            await renderer.renderBackgroundImage(container({ backgroundImage: [gradient] }));
            await renderer.renderBackgroundImage(container({ backgroundImage: [gradient] }));
            expect(ctx.createPattern).toHaveBeenCalledTimes(1);
            expect(ctx.fill).toHaveBeenCalledTimes(2);
        });

        it('reuses the serialized tile key and still matches a separately parsed gradient', async () => {
            const { renderer, ctx } = createRenderer();
            const colors = linearGradientImage('red', 'blue');
            const toJSON = vi.fn(() => colors);
            const layer = container({ backgroundImage: [{ ...colors, toJSON }] });
            await renderer.renderBackgroundImage(layer);
            await renderer.renderBackgroundImage(layer);
            await renderer.renderBackgroundImage(container({ backgroundImage: [colors] }));
            expect(toJSON).toHaveBeenCalledOnce();
            expect(ctx.createPattern).toHaveBeenCalledOnce();
            await renderer.renderBackgroundImage(container({ backgroundImage: [linearGradientImage('red', 'white')] }));
            expect(ctx.createPattern).toHaveBeenCalledTimes(2);
        });

        it('creates a different pattern when the gradient dimensions change', async () => {
            const { renderer, ctx } = createRenderer();
            const gradient = linearGradientImage('red', 'blue');
            await renderer.renderBackgroundImage(container({ backgroundImage: [gradient] }));
            await renderer.renderBackgroundImage(
                container({ backgroundImage: [gradient], backgroundSize: [parseSizeLayer('50% 50%')] })
            );
            expect(ctx.createPattern).toHaveBeenCalledTimes(2);
        });

        it('does not allocate or paint a zero-sized tile', async () => {
            const { renderer, ctx } = createRenderer();
            const gradient = linearGradientImage('red', 'blue');
            const element = container({ backgroundImage: [gradient] });
            (element as { bounds: Bounds }).bounds = new Bounds(0, 0, 0, 0);
            await renderer.renderBackgroundImage(element);
            expect(ctx.createPattern).not.toHaveBeenCalled();
            expect(createdContexts).toHaveLength(0);
            expect(ctx.fill).not.toHaveBeenCalled();
        });
    });

    describe('repeating linear gradients', () => {
        it('reuses stop positions only within one renderer at a matching length and gradient', async () => {
            const resolve = vi.spyOn(gradients, 'processColorStops');
            const { renderer, ctx } = createRenderer();
            const gradient = repeatingGradientImage(0, 25);
            const layer = container({ backgroundImage: [gradient] });
            await renderer.renderBackgroundImage(layer);
            await renderer.renderBackgroundImage(layer);
            expect(resolve).toHaveBeenCalledTimes(1);
            expect(ctx.createLinearGradient).toHaveBeenCalledTimes(2);
            const backgroundSize = [parseSizeLayer('100px 100px')];
            const taller = container({ backgroundImage: [gradient], backgroundSize });
            await renderer.renderBackgroundImage(taller);
            expect(resolve.mock.calls.map(([, length]) => length)).toEqual([50, 100]);
            await createRenderer().renderer.renderBackgroundImage(taller);
            await renderer.renderBackgroundImage(
                container({ backgroundImage: [repeatingGradientImage(0, 10)], backgroundSize })
            );
            expect(resolve).toHaveBeenCalledTimes(4);
        });

        it('stacks whole cycle stops onto the gradient line', async () => {
            const { renderer, ctx } = createRenderer();
            // angle 0 -> line length is the element height (50); stops at 0px and 25px
            const gradient = repeatingGradientImage(0, 25);
            await renderer.renderBackgroundImage(container({ backgroundImage: [gradient] }));

            // The cycle period is 25px of a 50px line, so exactly two cycles
            // are stacked as stops (0, 0.5, then 0.5, 1) plus the tail fill.
            expect(ctx.createLinearGradient).toHaveBeenCalledTimes(1);
            const repeatingGradient = (ctx.createLinearGradient as ReturnType<typeof vi.fn>).mock.results[0]!.value as {
                addColorStop: ReturnType<typeof vi.fn>;
            };
            const calls = (repeatingGradient.addColorStop as ReturnType<typeof vi.fn>).mock.calls;
            expect(calls[0]).toEqual([0, 'rgb(255,0,0)']);
            expect(calls[1]).toEqual([0.5, 'rgb(0,0,255)']);
            expect(calls[2]).toEqual([0.5, 'rgb(255,0,0)']);
            expect(calls[3]).toEqual([1, 'rgb(0,0,255)']);
            // The tail continues the last colour to the line end.
            expect(calls[calls.length - 1]).toEqual([1, 'rgb(0,0,255)']);
            // Painted directly as one gradient fill — no pattern tiling.
            expect(ctx.createPattern).not.toHaveBeenCalled();
            expect(ctx.fill).toHaveBeenCalledTimes(1);
        });

        it('collapses to the last colour when the stop span is empty', async () => {
            const { renderer, ctx } = createRenderer();
            // the second stop is clamped up to the first, so the repeating span is zero
            const gradient = repeatingGradientImage(20, 5);
            await renderer.renderBackgroundImage(container({ backgroundImage: [gradient] }));

            // A degenerate period paints the last colour across the area.
            expect(ctx.createLinearGradient).toHaveBeenCalledTimes(1);
            const repeatingGradient = (ctx.createLinearGradient as ReturnType<typeof vi.fn>).mock.results[0]!.value as {
                addColorStop: ReturnType<typeof vi.fn>;
            };
            const calls = (repeatingGradient.addColorStop as ReturnType<typeof vi.fn>).mock.calls;
            expect(calls[0]).toEqual([0, 'rgb(0,0,255)']);
            expect(calls[calls.length - 1]).toEqual([1, 'rgb(0,0,255)']);
            expect(ctx.fill).toHaveBeenCalledTimes(1);
        });
    });

    describe('radial gradients', () => {
        it('uses the native repeat radius only for aligned opaque WebKit ellipses', async () => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(false);
            const { renderer, ctx } = createRenderer();
            vi.mocked(ctx.createPattern).mockImplementation(() => ({ setTransform: vi.fn() }) as CanvasPattern);
            const gradient = radialGradientImage({
                type: CSSImageType.REPEATING_RADIAL_GRADIENT,
                size: [px(50), px(10)],
                position: [px(50), px(0)]
            });
            const paint = (overrides: Record<string, unknown> = {}) =>
                renderer.renderBackgroundImage(
                    container({
                        clipPath: { type: CLIP_PATH_TYPE.NONE },
                        opacity: 1,
                        maskImage: [],
                        backgroundImage: [{ ...gradient, ...overrides }]
                    })
                );
            await paint();
            expect(HTMLCanvasElement.prototype.getContext).toHaveBeenCalledWith('2d', { willReadFrequently: true });
            expect(createdContexts[0]?.createRadialGradient).toHaveBeenCalledWith(0, 0, 0, 0, 0, 100);
            expect(ctx.createRadialGradient).not.toHaveBeenCalled();
            await paint({ stops: [{ color: 0, stop: null }, gradient.stops[1]] });
            await paint({ stops: [{ color: 0xff, stop: px(2) }, gradient.stops[1]] });
            await paint({ position: [px(50), px(-4)] });
            await paint({ size: [px(10), px(50)] });
            vi.mocked(ctx.getTransform).mockReturnValue({ a: 1, d: 1, e: 0.25, f: 0 } as DOMMatrix);
            await paint();
            expect(ctx.createRadialGradient).toHaveBeenCalledTimes(5);
            expect(ctx.createPattern).toHaveBeenCalledOnce();
        });

        it('falls back to drawing a single gradient if its backing pattern is unavailable', async () => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(false);
            const { renderer, ctx } = createRenderer();
            const image = radialGradientImage({ type: CSSImageType.REPEATING_RADIAL_GRADIENT, size: [px(50), px(10)] });
            const style = { clipPath: { type: CLIP_PATH_TYPE.NONE }, opacity: 1, maskImage: [] };
            vi.mocked(ctx.createPattern).mockReturnValue(null);
            await renderer.renderBackgroundImage(container({ ...style, backgroundImage: [image] }));
            await renderer.renderBackgroundImage(
                container({ ...style, backgroundImage: [linearGradientImage('black', 'white')] })
            );
            expect(ctx.createPattern).toHaveBeenCalledTimes(2);
            const [tile] = vi.mocked(ctx.createPattern).mock.calls[0]!;
            expect(tile).toMatchObject({ width: 0, height: 0 });
            expect(ctx.createRadialGradient).toHaveBeenCalledOnce();
            expect(ctx.createLinearGradient).toHaveBeenCalledOnce();
            expect(ctx.fill).toHaveBeenCalledTimes(2);
        });

        it('does not shrink a long thin radial repeat to fit a sampler canvas', async () => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(false);
            const { renderer, ctx } = createRenderer();
            const image = radialGradientImage({ type: CSSImageType.REPEATING_RADIAL_GRADIENT, size: [px(50), px(1)] });
            const wide = container({
                clipPath: { type: CLIP_PATH_TYPE.NONE },
                opacity: 1,
                maskImage: [],
                backgroundImage: [image]
            });
            wide.bounds = new Bounds(0, 0, 8300, 2);
            await renderer.renderBackgroundImage(wide);
            expect(ctx.createPattern).not.toHaveBeenCalled();
            expect(ctx.createRadialGradient).toHaveBeenCalledOnce();
        });

        it('keeps the terminal colour when a WebKit background repeats under the border', async () => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(false);
            const { renderer, ctx } = createRenderer();
            const image = radialGradientImage({ size: [px(0), px(0)] });
            const bordered = container({
                backgroundImage: [image],
                backgroundOrigin: [BACKGROUND_ORIGIN.PADDING_BOX],
                borderLeftWidth: 1,
                borderRightWidth: 1,
                borderTopWidth: 1,
                borderBottomWidth: 1
            });
            await renderer.renderBackgroundImage(bordered);
            expect(createdContexts[0]?.fillStyle).toBe('rgb(0,0,255)');
            expect(ctx.createPattern).toHaveBeenCalledOnce();
            await renderer.renderBackgroundImage(container({ backgroundImage: [image] }));
            expect(ctx.fillStyle).toBe('rgba(0,0,0,0)');
            expect(image.stops).toHaveLength(2);
        });

        it('draws an ellipse at output scale without a backing canvas', async () => {
            const { renderer, ctx } = createRenderer();
            await renderer.renderBackgroundImage(container({ backgroundImage: [radialGradientImage()] }));
            const rx = Math.sqrt(5000);
            expect(ctx.createRadialGradient).toHaveBeenCalledWith(0, 0, 0, 0, 0, rx);
            expect(ctx.translate).toHaveBeenCalledWith(50, 25);
            expect(ctx.scale).toHaveBeenCalledWith(1, 0.5);
            expect(ctx.createPattern).not.toHaveBeenCalled();
            expect(ctx.fill).toHaveBeenCalledTimes(1);
            expect(ctx.fillRect).not.toHaveBeenCalled();
            expect(ctx.restore).toHaveBeenCalledTimes(1);
        });

        it('fills a zero-radius circle with its last colour', async () => {
            const { renderer, ctx } = createRenderer();
            const centerPosition = parsePositionLayer('50px 50px');
            await renderer.renderBackgroundImage(
                container({
                    backgroundImage: [
                        radialGradientImage({
                            shape: CSSRadialShape.CIRCLE,
                            size: CSSRadialExtent.CLOSEST_SIDE,
                            // center at the bottom edge -> zero closest-side radius
                            position: [centerPosition[0]!, centerPosition[1]!]
                        })
                    ]
                })
            );

            expect(ctx.createRadialGradient).not.toHaveBeenCalled();
            expect(ctx.fillStyle).toBe('rgb(0,0,255)');
            expect(ctx.fill).toHaveBeenCalledTimes(1);
        });
    });

    describe('background blend modes', () => {
        const twoLayers = {
            backgroundImage: [linearGradientImage('red', 'blue'), linearGradientImage('green', 'yellow')]
        };

        it('uses the top layer’s own blend mode when painting back to front', async () => {
            const { renderer, ctx } = createRenderer();
            await renderer.renderBackgroundImage(
                container({ ...twoLayers, backgroundBlendMode: ['multiply', 'normal'] })
            );

            expect(ctx.save).toHaveBeenCalledTimes(1);
            expect(ctx.restore).toHaveBeenCalledTimes(1);
            expect(ctx.globalCompositeOperation).toBe('multiply');
            expect(ctx.createPattern).toHaveBeenCalledTimes(2);
        });

        it('cycles a single blend mode across layers', async () => {
            const { renderer, ctx } = createRenderer();
            await renderer.renderBackgroundImage(container({ ...twoLayers, backgroundBlendMode: ['multiply'] }));
            expect(ctx.save).toHaveBeenCalledTimes(1);
            expect(ctx.globalCompositeOperation).toBe('multiply');
        });

        it('blends a single image with the background colour', async () => {
            const { renderer, ctx } = createRenderer();
            await renderer.renderBackgroundImage(
                container({
                    backgroundImage: [linearGradientImage('blue', 'blue')],
                    backgroundColor: parseColor('red'),
                    backgroundBlendMode: ['multiply']
                })
            );
            expect(ctx.globalCompositeOperation).toBe('multiply');
            expect(ctx.createPattern).not.toHaveBeenCalled();
            expect(ctx.restore).toHaveBeenCalledTimes(1);
        });

        it('restores the blend mode even if painting fails', async () => {
            const { renderer, ctx } = createRenderer();
            vi.mocked(ctx.fill).mockImplementationOnce(() => {
                throw new Error('paint failed');
            });
            await expect(
                renderer.renderBackgroundImage(
                    container({
                        backgroundImage: [linearGradientImage('blue', 'blue')],
                        backgroundColor: parseColor('red'),
                        backgroundBlendMode: ['multiply']
                    })
                )
            ).rejects.toThrow('paint failed');
            expect(ctx.restore).toHaveBeenCalledTimes(1);
        });

        it('does not save the context for normal blending', async () => {
            const { renderer, ctx } = createRenderer();
            await renderer.renderBackgroundImage(container({ ...twoLayers, backgroundBlendMode: [] }));
            expect(ctx.save).not.toHaveBeenCalled();
            expect(ctx.restore).not.toHaveBeenCalled();
            expect(ctx.createPattern).toHaveBeenCalledTimes(2);
        });
    });
});
