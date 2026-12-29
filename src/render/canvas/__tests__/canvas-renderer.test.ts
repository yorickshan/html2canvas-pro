import { afterEach, describe, expect, it, vi } from 'vitest';
import { Html2CanvasConfig } from '../../../config';
import { Bounds } from '../../../css/layout/bounds';
import { BoundCurves } from '../../bound-curves';
import { OBJECT_FIT } from '../../../css/property-descriptors/object-fit';
import { IMAGE_RENDERING } from '../../../css/property-descriptors/image-rendering';
import { ImageElementContainer } from '../../../dom/replaced-elements/image-element-container';
import { SVGElementContainer } from '../../../dom/replaced-elements/svg-element-container';
import { Context } from '../../../core/context';
import { FEATURES } from '../../../core/features';
import { LRUMap } from '../../../core/lru-map';
import { OVERFLOW } from '../../../css/property-descriptors/overflow';
import { createMockContext } from '../../__mocks__/canvas';
import { TextRenderer } from '../text-renderer';
import { WILL_CHANGE } from '../../../css/property-descriptors/will-change';
import { POSITION } from '../../../css/property-descriptors/position';
import { CanvasRenderer } from '../canvas-renderer';
import { MAX_SURFACE_PIXELS } from '../surface-bounds';
import { asString } from '../../../css/types/color-utilities';
import * as stacking from '../../stacking-context';
import { ElementContainer } from '../../../dom/element-container';

describe('CanvasRenderer', () => {
    afterEach(() => vi.restoreAllMocks());

    it.each([
        ['layout', 'fractional', true, true],
        ['density', 'fractional', true, true],
        ['decoded', 'fractional', true, false],
        [undefined, 'fractional', true, false],
        ['layout', 'integer', false, false],
        ['layout', 'transformed', false, false],
        ['layout', 'zoom', false, false],
        ['layout', 'fill', false, false],
        ['layout', 'cancelled', true, false]
    ] as const)(
        'clips unscaled WebKit rasters without moving the source (%s, %s)',
        async (mode, variant, probed, soft) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            const sizing = vi
                .spyOn(FEATURES, 'WEBKIT_IMAGE_SIZING', 'get')
                .mockResolvedValue(mode && { objectFit: mode, percentageViewport: false });
            const context = new Context(
                { logging: false, imageTimeout: 0, useCORS: false, allowTaint: false },
                new Bounds(0, 0, 100, 40),
                new Html2CanvasConfig({ window })
            );
            const image = Object.defineProperties(document.createElement('img'), {
                naturalWidth: { value: 200 },
                naturalHeight: { value: 80 }
            });
            const item = new ImageElementContainer(context, image);
            item.bounds = variant === 'integer' ? new Bounds(4, 2, 81, 31) : new Bounds(4.25, 2.25, 80.5, 30.5);
            item.styles.objectFit = variant === 'fill' ? OBJECT_FIT.FILL : OBJECT_FIT.NONE;
            if (variant === 'transformed') item.styles.rotate = 45;
            if (variant === 'zoom') item.layoutZoom = { scale: 1.25, x: 0, y: 0 };
            const ctx = createMockContext();
            vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
            const controller = new AbortController();
            const renderer = new CanvasRenderer(context, {
                scale: 1,
                x: 0,
                y: 0,
                width: 100,
                height: 40,
                backgroundColor: null,
                signal: controller.signal
            });
            const painted = renderer.renderReplacedElement(item, new BoundCurves(item), image);
            if (variant === 'cancelled') {
                controller.abort();
                await expect(painted).rejects.toMatchObject({ name: 'AbortError' });
                expect(ctx.drawImage).not.toHaveBeenCalled();
            } else {
                await painted;
                if (soft) {
                    expect(ctx.moveTo).toHaveBeenCalledWith(4.25, 2.25);
                    expect(ctx.lineTo).toHaveBeenCalledWith(44.5, 32.75);
                    expect(ctx.lineTo).toHaveBeenCalledWith(84.75, 32.75);
                    expect(ctx.closePath).toHaveBeenCalledOnce();
                    expect(ctx.clip).toHaveBeenCalledOnce();
                    expect(ctx.drawImage).toHaveBeenCalledWith(image, expect.any(Number), expect.any(Number), 200, 80);
                } else if (variant !== 'fill') expect(ctx.rect).toHaveBeenCalledWith(4, 2, 81, 31);
            }
            expect(sizing).toHaveBeenCalledTimes(probed ? 1 : 0);
        }
    );

    it.each([
        'opaque',
        'gecko',
        'webkit',
        'caller',
        'transparent',
        'partial',
        'scroll',
        'auto',
        'large',
        'empty',
        'svg',
        'failure',
        'unavailable'
    ])('keeps subpixel text in a bounded, temporary opaque canvas (%s)', async (mode) => {
        const model = mode === 'gecko' || mode === 'webkit' ? mode : 'blink';
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
        const lcd = vi.spyOn(FEATURES, 'SUPPORT_LCD_TEXT', 'get').mockReturnValue(true);
        const context = new Context(
            { logging: false, imageTimeout: 0, useCORS: false, allowTaint: false },
            new Bounds(0, 0, 200, 100),
            new Html2CanvasConfig({ window })
        );
        const root = new ElementContainer(context, document.createElement('div'));
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.innerHTML = '<text y="20">Testing</text>';
        const child =
            mode === 'svg'
                ? new SVGElementContainer(context, svg)
                : new ElementContainer(context, document.createElement('span'));
        root.elements.push(child);
        if (mode !== 'empty' && mode !== 'svg')
            child.textNodes.push({ text: 'test', textBounds: [{ text: 'test', bounds: child.bounds }] });
        if (mode === 'scroll') child.styles.overflowX = OVERFLOW.SCROLL;
        if (mode === 'auto') root.styles.overflowY = OVERFLOW.AUTO;
        const canvases: HTMLCanvasElement[] = [];
        const ctx = createMockContext();
        const opaque = createMockContext();
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
            this: HTMLCanvasElement,
            _name,
            options
        ) {
            if (options?.alpha === false) {
                canvases.push(this);
                if (mode === 'unavailable') return null;
            }
            return canvases.includes(this) ? opaque : ctx;
        });
        const caller = mode === 'caller' ? document.createElement('canvas') : undefined;
        const renderer = new CanvasRenderer(context, {
            width: mode === 'large' ? 2000 : 200,
            height: mode === 'large' ? 1500 : 100,
            x: 10,
            y: 10,
            scale: 2,
            canvas: caller,
            backgroundColor: mode === 'transparent' ? null : mode === 'partial' ? 0xfffffffe : 0xffffffff
        });
        const paint = vi.spyOn(CanvasRenderer.prototype, 'renderStack').mockResolvedValue(undefined);
        const staged = mode === 'opaque' || mode === 'svg';
        let outputSizeWhilePainting = 0;
        paint.mockImplementation(async () => {
            outputSizeWhilePainting = renderer.canvas.width * renderer.canvas.height;
        });
        if (mode === 'failure') {
            paint.mockRejectedValueOnce(new Error('Paint failed'));
            await expect(renderer.render(root)).rejects.toThrow('Paint failed');
            expect(renderer.canvas.width).toBe(0);
        } else {
            const output = await renderer.render(root);
            expect(output).toBe(caller ?? renderer.canvas);
            expect(output.width).toBe(mode === 'large' ? 4000 : caller ? 300 : 400);
            expect(ctx.drawImage).toHaveBeenCalledTimes(staged ? 1 : 0);
            if (staged) {
                expect(outputSizeWhilePainting).toBeLessThan(400 * 200);
                expect(ctx.drawImage).toHaveBeenCalledWith(canvases[0], 0, 0);
                expect(opaque.fillRect).toHaveBeenCalledExactlyOnceWith(10, 10, 200, 100);
            }
        }
        expect(paint).toHaveBeenCalledOnce();
        if (model !== 'blink') expect(lcd).not.toHaveBeenCalled();
        expect(canvases).toHaveLength(staged || ['failure', 'unavailable'].includes(mode) ? 1 : 0);
        for (const canvas of canvases) expect([canvas.width, canvas.height]).toEqual([0, 0]);
    });

    it.each(['scaled', 'normal', 'failure', 'existing filter', 'independent', 'will-change', 'fixed'])(
        'isolates the antialiasing of scaled text on an opaque Blink layer (%s)',
        async (mode) => {
            vi.spyOn(FEATURES, 'SUPPORT_LCD_TEXT', 'get').mockReturnValue(true);
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
            const context = new Context(
                { logging: false, imageTimeout: 0, useCORS: false, allowTaint: false },
                new Bounds(0, 0, 100, 40),
                new Html2CanvasConfig({ window })
            );
            const opaque = createMockContext();
            const initial = mode === 'existing filter' ? 'invert(1)' : 'none';
            opaque.filter = initial;
            let layer: HTMLCanvasElement | undefined;
            vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
                this: HTMLCanvasElement,
                _name,
                options
            ) {
                if (options?.alpha === false) layer = this;
                return this === layer ? opaque : createMockContext();
            });
            const element = () => new ElementContainer(context, document.createElement('div'));
            const root = element();
            const scale = element();
            const child = element();
            const sibling = element();
            root.elements.push(scale, sibling);
            scale.elements.push(child);
            if (mode !== 'normal') scale.styles.scale = [1.27, 1.27];
            child.textNodes.push({ text: 'abc', textBounds: [{ text: 'abc', bounds: child.bounds }] });
            sibling.bounds = new Bounds(88, 0, 12, 12);
            sibling.styles.backgroundColor = 255;
            if (mode !== 'independent') sibling.styles.filter = 'opacity(1)';
            if (mode === 'will-change') sibling.styles.willChange = WILL_CHANGE.STACKING;
            if (mode === 'fixed') sibling.styles.position = POSITION.FIXED;
            const renderer = new CanvasRenderer(context, {
                width: 100,
                height: 40,
                x: 0,
                y: 0,
                scale: 1,
                backgroundColor: 0xffffffff
            });
            const observed: string[] = [];
            const restored: string[] = [];
            // Check immediately after drawing. Later siblings apply their own
            // filters and the effects renderer clears those on exit.
            const draw = CanvasRenderer.prototype.renderNodeContent;
            vi.spyOn(CanvasRenderer.prototype, 'renderNodeContent').mockImplementation(async function (
                this: CanvasRenderer,
                paint
            ) {
                try {
                    await draw.call(this, paint);
                } finally {
                    if (paint.container === child) restored.push(this.ctx.filter);
                }
            });
            vi.spyOn(TextRenderer.prototype, 'renderTextNodes').mockImplementation(() => {
                observed.push(opaque.filter);
                if (mode === 'failure') throw new Error('glyph failed');
            });
            if (mode === 'failure') await expect(renderer.render(root)).rejects.toThrow('glyph failed');
            else await renderer.render(root);
            expect(observed).toEqual([mode === 'failure' || mode === 'scaled' ? 'opacity(1)' : initial]);
            expect(restored).toEqual([initial]);
        }
    );

    it.each(['success', 'failure', 'abort'])(
        'releases mask snapshots and restores the canvas language after %s',
        async (mode) => {
            const canvas = document.createElement('canvas');
            const ctx = Object.assign(createMockContext(), { lang: 'ko' });
            canvas.lang = 'fr';
            const prior = Object.getOwnPropertyDescriptor(ctx, 'lang');
            vi.spyOn(canvas, 'getContext').mockImplementation(() => ctx);
            const context = new Context(
                { logging: false, imageTimeout: 0, useCORS: false, allowTaint: false },
                new Bounds(0, 0, 100, 40),
                new Html2CanvasConfig({ window })
            );
            const controller = new AbortController();
            const maskPatterns = new LRUMap<string, CanvasPattern>(4);
            const renderer = new CanvasRenderer(
                context,
                {
                    canvas,
                    signal: controller.signal,
                    x: 0,
                    y: 0,
                    width: 100,
                    height: 40,
                    scale: 1,
                    backgroundColor: null
                },
                undefined,
                { pixels: 0, maskPatterns }
            );
            const root = new ElementContainer(context, document.createElement('div'));
            vi.spyOn(renderer, 'renderStack').mockImplementation(async () => {
                maskPatterns.set('test', {} as CanvasPattern);
                ctx.lang = 'ja';
                if (mode === 'failure') throw new Error('failed text');
                if (mode === 'abort') controller.abort();
            });
            const result = renderer.render(root);
            if (mode === 'failure') await expect(result).rejects.toThrow('failed text');
            else if (mode === 'abort') await expect(result).rejects.toMatchObject({ name: 'AbortError' });
            else expect(await result).toBe(canvas);
            expect(maskPatterns.size).toBe(0);
            expect(Object.getOwnPropertyDescriptor(ctx, 'lang')).toEqual(prior);
            expect(canvas.lang).toBe('fr');
            expect(canvas.parentNode).toBeNull();
        }
    );

    it.each(['missing', 'shadowed', 'native', 'medium', 'failure'])(
        'preserves caller canvas quality state (%s)',
        async (mode) => {
            const ctx = createMockContext();
            const quality = 'imageSmoothingQuality';
            const supportsQuality = mode === 'native';
            const set = vi.fn();
            if (mode !== 'shadowed') Reflect.deleteProperty(ctx, quality);
            if (supportsQuality)
                Object.setPrototypeOf(ctx, {
                    set imageSmoothingQuality(value: ImageSmoothingQuality) {
                        set(value);
                    }
                });
            const prior = Object.getOwnPropertyDescriptor(ctx, quality);
            vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ctx);
            const context = new Context(
                { logging: false, imageTimeout: 0, useCORS: false, allowTaint: false },
                new Bounds(0, 0, 100, 40),
                new Html2CanvasConfig({ window })
            );
            const canvas = document.createElement('canvas');
            const imageSmoothingQuality = mode === 'medium' ? 'medium' : 'high';
            const options = Object.freeze({
                canvas,
                x: 0,
                y: 0,
                width: 100,
                height: 40,
                scale: 1,
                backgroundColor: null,
                imageSmoothingQuality
            });
            const renderer = new CanvasRenderer(context, options);
            const root = new ElementContainer(context, document.createElement('div'));
            if (mode === 'failure') {
                vi.spyOn(renderer, 'renderStack').mockRejectedValueOnce(new Error('draw failed'));
                await expect(renderer.render(root)).rejects.toThrow('draw failed');
            } else {
                expect(await renderer.render(root)).toBe(canvas);
            }
            expect(Object.getOwnPropertyDescriptor(ctx, quality)).toEqual(prior);
            if (supportsQuality) expect(set).toHaveBeenCalledExactlyOnceWith('high');
            else expect(set).not.toHaveBeenCalled();
        }
    );

    it.each([false, true])('preserves drawing state for unavailable or broken images (loaded=%s)', async (loaded) => {
        const ctx = createMockContext();
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ctx);
        const bounds = new Bounds(0, 0, 100, 40);
        const context = new Context(
            { logging: false, imageTimeout: 0, useCORS: false, allowTaint: false },
            bounds,
            new Html2CanvasConfig({ window })
        );
        const image = document.createElement('img');
        // The cloned page displayed this image. Only the separate cache
        // request or the attempted draw fails, so no fallback frame is due.
        Object.defineProperties(image, {
            naturalWidth: { value: bounds.width },
            naturalHeight: { value: bounds.height }
        });
        const container = new ImageElementContainer(context, image);
        container.bounds = bounds;
        container.styles.imageRendering = IMAGE_RENDERING.PIXELATED;
        vi.spyOn(context.cache, 'match').mockResolvedValue(loaded ? image : undefined);
        const renderer = new CanvasRenderer(context, {
            backgroundColor: null,
            width: 100,
            height: 40,
            x: 0,
            y: 0,
            scale: 1
        });
        let smoothingDuringDraw: boolean | undefined;
        vi.mocked(ctx.drawImage).mockImplementationOnce(() => {
            smoothingDuringDraw = ctx.imageSmoothingEnabled;
            throw new Error('Broken image');
        });
        await renderer.renderNodeContent(new stacking.ElementPaint(container, null));
        expect(ctx.drawImage).toHaveBeenCalledTimes(loaded ? 1 : 0);
        expect(ctx.fillRect).not.toHaveBeenCalled();
        expect(smoothingDuringDraw).toBe(loaded ? false : undefined);
        expect(ctx.imageSmoothingEnabled).toBe(true);
        expect(ctx.save).toHaveBeenCalledTimes(loaded ? 1 : 0);
        expect(ctx.restore).toHaveBeenCalledTimes(loaded ? 1 : 0);
    });

    it.each([false, true])('keeps a document fill when no isolation surface fits (mixed backdrop=%s)', async (mix) => {
        const context = new Context(
            { logging: false, imageTimeout: 0, allowTaint: false, useCORS: false },
            new Bounds(0, 0, 100, 40),
            new Html2CanvasConfig({ window })
        );
        const root = new ElementContainer(context, document.createElement('div'));
        root.bounds = new Bounds(0, 0, 32, 8);
        root.styles.opacity = 0.75;
        root.createsRealStackingContext = true;
        root.documentLayer = { opacity: 0.75, grouped: true, mix, bodyBackdrop: mix ? 0x0000ffff : undefined };
        const ctx = createMockContext();
        ctx.globalAlpha = 1;
        const fills: [string | CanvasGradient | CanvasPattern, number, number, number, number, number][] = [];
        vi.mocked(ctx.fillRect).mockImplementation((x, y, w, h) => {
            fills.push([ctx.fillStyle, ctx.globalAlpha, x, y, w, h]);
        });
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ctx);
        const warn = vi.spyOn(context.logger, 'warn');
        const budget = { pixels: MAX_SURFACE_PIXELS };
        const renderer = new CanvasRenderer(
            context,
            { backgroundColor: 0xff000066, width: 100, height: 40, x: 0, y: 0, scale: 2 },
            undefined,
            budget
        );
        await renderer.render(root);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('budget'));
        expect(fills).toEqual(
            mix
                ? [
                      [asString(0xff000066), 1, 0, 0, 100, 40],
                      [asString(0x0000ffff), 0.25, 0, 0, 100, 40]
                  ]
                : [[asString(0xff000066), 0.75, 0, 0, 100, 40]]
        );
        expect(budget.pixels).toBe(MAX_SURFACE_PIXELS);
        expect(ctx.drawImage).not.toHaveBeenCalled();
        expect(vi.mocked(ctx.save).mock.calls.length).toBeGreaterThan(0);
        expect(ctx.restore).toHaveBeenCalledTimes(vi.mocked(ctx.save).mock.calls.length);
    });

    it.each([false, true])(
        'releases failed internal captures without clearing caller canvases: supplied=%s',
        async (supplied) => {
            vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => createMockContext());
            vi.spyOn(stacking, 'parseStackingContexts').mockReturnValue({} as stacking.StackingContext);
            vi.spyOn(CanvasRenderer.prototype, 'renderStack').mockRejectedValue(new Error('Render failed'));
            const canvas = supplied ? document.createElement('canvas') : undefined;
            if (canvas) {
                canvas.width = 400;
                canvas.height = 300;
            }
            const renderer = new CanvasRenderer(
                { logger: { debug: vi.fn() }, resourceDocument: document } as unknown as Context,
                {
                    backgroundColor: null,
                    canvas,
                    width: 400,
                    height: 300,
                    x: 0,
                    y: 0,
                    scale: 1
                }
            );
            await expect(renderer.render({} as ElementContainer)).rejects.toThrow('Render failed');
            if (supplied) {
                expect(renderer.ctx.save).toHaveBeenCalledOnce();
                expect(renderer.ctx.restore).toHaveBeenCalledOnce();
            }
            expect(renderer.canvas.width).toBe(supplied ? 400 : 0);
            expect(renderer.canvas.height).toBe(supplied ? 300 : 0);
        }
    );
});
