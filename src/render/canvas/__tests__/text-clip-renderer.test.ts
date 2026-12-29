import { afterEach, describe, expect, it, vi } from 'vitest';
import { TextRenderer } from '../text-renderer';
import { TextClipRenderer } from '../text-clip-renderer';
import { Context } from '../../../core/context';
import { Html2CanvasConfig } from '../../../config';
import { Bounds } from '../../../css/layout/bounds';
import { TextBounds } from '../../../css/layout/text';
import { ElementPaint } from '../../stacking-context';
import { CSSParsedDeclaration } from '../../../css';
import { MAX_SURFACE_PIXELS } from '../surface-bounds';
import { createMockContext } from '../../__mocks__/canvas';

const createContext = (): Context => {
    const config = new Html2CanvasConfig({ window: window as unknown as Window });
    return new Context(
        { logging: false, imageTimeout: 15000, useCORS: false, allowTaint: false },
        new Bounds(0, 0, 800, 600),
        config
    );
};

interface PaintOverrides {
    styles?: Record<string, unknown>;
    fragments?: string[];
}

const makePaint = (width: number, height: number, overrides: PaintOverrides = {}): ElementPaint => {
    const fragments = overrides.fragments ?? [];
    return {
        container: {
            elements: [],
            styles: Object.assign(
                new CSSParsedDeclaration(createContext(), {
                    display: 'block',
                    backgroundColor: 'red',
                    backgroundClip: 'text',
                    fontFamily: 'Arial',
                    fontSize: '16px',
                    color: 'transparent'
                } as CSSStyleDeclaration),
                overrides.styles
            ),
            bounds: new Bounds(10, 20, width, height),
            textNodes: fragments.length
                ? [
                      {
                          textBounds: fragments.map(
                              (text, i) => new TextBounds(text, new Bounds(10 + i * 40, 20, 40, height))
                          )
                      }
                  ]
                : []
        }
    } as unknown as ElementPaint;
};

const createRenderer = (signal?: AbortSignal) => {
    const context = createContext();
    const ctx = createMockContext();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 800;
    Object.assign(ctx, { canvas });
    vi.mocked(ctx.getTransform).mockReturnValue({ a: 2, b: 0, c: 0, d: 2, e: 0, f: 0 } as DOMMatrix);
    const renderer = new TextClipRenderer({
        ctx,
        context,
        signal,
        scale: 2
    });
    return { renderer, ctx };
};

/**
 * The renderer creates one canvas per glyph layer. Returns the intercepted
 * contexts in creation order: [offscreen, mask, optional mixed layer],
 * plus a map snapshotting each canvas's dimensions at drawImage call time —
 * the renderer releases its intermediate surfaces (width/height zeroed) once
 * the render completes, so post-render inspection would only see 0.
 */
const setupMockContexts = (): {
    contexts: CanvasRenderingContext2D[];
    drawSizes: Map<HTMLCanvasElement, [number, number]>;
    strokeWidths: number[];
} => {
    const contexts: CanvasRenderingContext2D[] = [];
    const strokeWidths: number[] = [];
    const drawSizes = new Map<HTMLCanvasElement, [number, number]>();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
        const mock = createMockContext();
        vi.mocked(mock.strokeText).mockImplementation(() => {
            strokeWidths.push(mock.lineWidth);
        });
        const original = mock.drawImage as unknown as ReturnType<typeof vi.fn>;
        mock.drawImage = vi.fn((img: HTMLCanvasElement, ...rest: unknown[]) => {
            drawSizes.set(img, [img.width, img.height]);
            return (original as unknown as (...a: unknown[]) => unknown)(img, ...rest);
        }) as unknown as CanvasRenderingContext2D['drawImage'];
        (mock as { canvas: HTMLCanvasElement }).canvas = this;
        contexts.push(mock);
        return mock;
    });
    return { contexts, drawSizes, strokeWidths };
};

/**
 * Snapshot canvas dimensions at drawImage call time on a standalone mock
 * context (the shared map in setupMockContexts only covers layer contexts).
 */
const trackDrawSizes = (mock: CanvasRenderingContext2D): Map<HTMLCanvasElement, [number, number]> => {
    const sizes = new Map<HTMLCanvasElement, [number, number]>();
    const original = mock.drawImage as unknown as ReturnType<typeof vi.fn>;
    mock.drawImage = vi.fn((img: HTMLCanvasElement, ...rest: unknown[]) => {
        sizes.set(img, [img.width, img.height]);
        return (original as unknown as (...a: unknown[]) => unknown)(img, ...rest);
    }) as unknown as CanvasRenderingContext2D['drawImage'];
    return sizes;
};

describe('TextClipRenderer', () => {
    afterEach(() => vi.restoreAllMocks());

    it('skips empty bounds without touching the canvas', async () => {
        const { renderer, ctx } = createRenderer();
        await renderer.render(makePaint(0, 100));
        await renderer.render(makePaint(100, 0));
        expect(ctx.drawImage).not.toHaveBeenCalled();
    });

    it('inherits image sampling settings on the surface that paints text backgrounds', async () => {
        const { contexts } = setupMockContexts();
        const { renderer, ctx } = createRenderer();
        ctx.imageSmoothingEnabled = false;
        ctx.imageSmoothingQuality = 'high';
        await renderer.render(makePaint(200, 50, { fragments: ['A'] }));
        expect(contexts[0]?.imageSmoothingEnabled).toBe(false);
        expect(contexts[0]?.imageSmoothingQuality).toBe('high');
    });

    it('skips silently when no 2D context is available (jsdom)', async () => {
        const { renderer, ctx } = createRenderer();
        // jsdom returns null for getContext('2d') without the canvas package:
        // the renderer must bail out instead of throwing.
        await renderer.render(makePaint(100, 50));
        expect(ctx.drawImage).not.toHaveBeenCalled();
    });

    it('accumulates multiple fragments on the mask before one destination-in pass', async () => {
        // Regression for https://github.com/yorickshan/html2canvas-pro/issues/243:
        // applying destination-in per fragment kept only the pixels of the
        // current fragment, erasing everything drawn before it.
        const { contexts, drawSizes } = setupMockContexts();
        const { renderer, ctx } = createRenderer();
        const mainDrawSizes = trackDrawSizes(ctx);

        await renderer.render(makePaint(200, 50, { fragments: ['also', '-', 'missing'] }));
        expect(contexts.length).toBe(2);
        const [offCtx, maskCtx] = contexts as [CanvasRenderingContext2D, CanvasRenderingContext2D];

        // Glyphs are drawn to the mask with normal compositing, one per fragment.
        expect(maskCtx.fillText).toHaveBeenCalledTimes(3);
        expect(maskCtx.translate).toHaveBeenCalledWith(-10, -20);
        expect(maskCtx.fillText).toHaveBeenNthCalledWith(1, 'also', 10, expect.any(Number));
        expect(maskCtx.fillText).toHaveBeenNthCalledWith(2, '-', 50, expect.any(Number));
        expect(maskCtx.fillText).toHaveBeenNthCalledWith(3, 'missing', 90, expect.any(Number));

        // The background canvas never receives glyphs directly; the combined
        // mask is applied exactly once via destination-in. The mask canvas is
        // device-sized (scale 2) but drawn at CSS size — the offscreen context
        // is already scaled to CSS pixels, so device dimensions would
        // double-scale the clip region.
        expect(offCtx.fillText).not.toHaveBeenCalled();
        expect(offCtx.globalCompositeOperation).toBe('destination-in');
        expect(offCtx.drawImage).toHaveBeenCalledTimes(1);
        const [mask, dx, dy, dw, dh] = (offCtx.drawImage as unknown as ReturnType<typeof vi.fn>).mock
            .calls[0] as unknown as [HTMLCanvasElement, number, number, number, number];
        expect(drawSizes.get(mask)).toEqual([400, 100]);
        expect([dx, dy, dw, dh]).toEqual([0, 0, 200, 50]);

        // Clipped result is composited back onto the main canvas at CSS size
        // (the main context is already scaled), so the device-pixel offscreen
        // maps 1:1 onto the backing store and stays sharp at scale 2.
        expect(ctx.drawImage).toHaveBeenCalledTimes(1);
        const [comp, left, top, compW, compH] = (ctx.drawImage as unknown as ReturnType<typeof vi.fn>).mock
            .calls[0] as unknown as [HTMLCanvasElement, number, number, number, number];
        expect(mainDrawSizes.get(comp)).toEqual([400, 100]);
        expect([left, top, compW, compH]).toEqual([10, 20, 200, 50]);
    });

    it.each([2, -2])('keeps Arabic words joined when painting a mask with spacing %s', async (letterSpacing) => {
        const { contexts } = setupMockContexts();
        const { renderer } = createRenderer();
        await renderer.render(
            makePaint(200, 50, { fragments: ['مرحبا'], styles: { letterSpacing, webkitTextStrokeWidth: 1 } })
        );
        const mask = contexts[1]!;
        expect(mask.fillText).toHaveBeenCalledOnce();
        expect(mask.strokeText).toHaveBeenCalledOnce();
        expect(mask.fillText).toHaveBeenCalledWith('مرحبا', expect.any(Number), expect.any(Number));
    });

    it('draws letter-spaced fragments to the mask instead of the background canvas', async () => {
        const { contexts } = setupMockContexts();
        const { renderer, ctx } = createRenderer();

        await renderer.render(makePaint(200, 50, { fragments: ['a', 'b'], styles: { letterSpacing: 2 } }));
        expect(contexts.length).toBe(2);
        const [offCtx, maskCtx] = contexts as [CanvasRenderingContext2D, CanvasRenderingContext2D];

        expect(maskCtx.fillText).toHaveBeenCalledTimes(2);
        expect(offCtx.fillText).not.toHaveBeenCalled();
        expect(offCtx.globalCompositeOperation).toBe('destination-in');
        expect(offCtx.drawImage).toHaveBeenCalledTimes(1);
        expect(ctx.drawImage).toHaveBeenCalledTimes(1);
    });

    it('includes the stroke band in the mask when -webkit-text-stroke is set', async () => {
        const { contexts, strokeWidths } = setupMockContexts();
        const { renderer, ctx } = createRenderer();

        await renderer.render(
            makePaint(200, 50, {
                fragments: ['A'],
                styles: { webkitTextStrokeWidth: 2, webkitTextStrokeColor: { r: 0, g: 0, b: 0, a: 1 } }
            })
        );
        expect(contexts.length).toBe(2);
        const [offCtx, maskCtx] = contexts as [CanvasRenderingContext2D, CanvasRenderingContext2D];

        // Both fill and stroke contribute to the clip region; the stroke
        // width/lineJoin mirror the main text renderer.
        expect(maskCtx.fillText).toHaveBeenCalledTimes(1);
        expect(maskCtx.strokeText).toHaveBeenCalledTimes(1);
        expect(maskCtx.strokeText).toHaveBeenCalledWith('A', 10, expect.any(Number));
        expect(strokeWidths).toEqual([2]);
        expect(maskCtx.lineJoin).toBe('miter');
        expect(offCtx.drawImage).toHaveBeenCalledTimes(1);
        expect(ctx.drawImage).toHaveBeenCalledTimes(1);
    });

    it('paints each shadow once in the content pass, above the clipped background, without extra bitmaps', async () => {
        const { contexts } = setupMockContexts();
        const { renderer, ctx } = createRenderer();
        const paint = makePaint(200, 50, {
            fragments: ['A'],
            styles: {
                textShadow: [2, 4].map((offset) => ({
                    color: 0xff0000ff,
                    offsetX: { number: offset },
                    offsetY: { number: offset },
                    blur: { number: 0 }
                }))
            }
        });
        await renderer.render(paint);
        expect(contexts).toHaveLength(2);
        expect(contexts[1]!.fillText).toHaveBeenCalledTimes(1);
        expect(ctx.fillText).not.toHaveBeenCalled();
        const offsets: number[] = [];
        vi.mocked(ctx.fillText).mockImplementation(() => {
            offsets.push(ctx.shadowOffsetY);
        });
        const text = new TextRenderer({ ctx, options: { scale: 2 } });
        text.renderTextNode(paint.container.textNodes[0]!, paint.container.styles);
        expect(offsets.slice(0, 2)).toEqual([8, 4]);
        expect(ctx.fillText).toHaveBeenCalledTimes(3);
        expect(vi.mocked(ctx.drawImage).mock.invocationCallOrder[0]!).toBeLessThan(
            vi.mocked(ctx.fillText).mock.invocationCallOrder[0]!
        );
        expect(ctx.drawImage).toHaveBeenCalledOnce();
    });

    it('crops large backgrounds to the capture and returns every reserved pixel', async () => {
        const { contexts, drawSizes } = setupMockContexts();
        const { renderer, ctx } = createRenderer();
        const budget = { pixels: 1234 };
        await renderer.render(makePaint(18000, 50, { fragments: ['A'] }), budget);
        expect([...drawSizes.values()]).toEqual([[780, 100]]);
        expect(ctx.drawImage).toHaveBeenCalledWith(expect.anything(), 10, 20, 390, 50);
        expect(budget.pixels).toBe(1234);
        expect(contexts.every(({ canvas }) => canvas.width === 0 && canvas.height === 0)).toBe(true);
    });

    it('maps the full mask to the same pixel grid at fractional CSS sizes', async () => {
        const { contexts } = setupMockContexts();
        const { renderer, ctx } = createRenderer();
        await renderer.render(makePaint(115.3, 46.3, { fragments: ['A'] }));
        expect(contexts[0]!.drawImage).toHaveBeenCalledWith(expect.anything(), 0, 0, 115.5, 46.5);
        expect(ctx.drawImage).toHaveBeenCalledWith(expect.anything(), 10, 20, 115.5, 46.5);
    });

    it('tiles an oversized surface within the remaining budget and aborts before allocating the next tile', async () => {
        const { contexts } = setupMockContexts();
        const controller = new AbortController();
        const { renderer, ctx } = createRenderer(controller.signal);
        const pixels = MAX_SURFACE_PIXELS - 4 * 400 * 20;
        const budget = { pixels };
        vi.mocked(ctx.drawImage).mockImplementationOnce(() => controller.abort());
        await expect(renderer.render(makePaint(200, 50, { fragments: ['A'] }), budget)).rejects.toMatchObject({
            name: 'AbortError'
        });
        expect(ctx.drawImage).toHaveBeenCalledExactlyOnceWith(expect.anything(), 10, 20, 200, 10);
        expect(contexts).toHaveLength(2);
        expect(contexts.every(({ canvas }) => !canvas.width && !canvas.height)).toBe(true);
        expect(budget.pixels).toBe(pixels);
    });

    it('releases both surfaces and the reservation when the final draw throws', async () => {
        const { contexts } = setupMockContexts();
        const { renderer, ctx } = createRenderer();
        vi.mocked(ctx.drawImage).mockImplementationOnce(() => {
            throw new Error('draw failed');
        });
        const budget = { pixels: 123 };
        await expect(renderer.render(makePaint(200, 50, { fragments: ['A'] }), budget)).rejects.toThrow('draw failed');
        expect(contexts).toHaveLength(2);
        expect(contexts.every(({ canvas }) => !canvas.width && !canvas.height)).toBe(true);
        expect(budget.pixels).toBe(123);
    });

    it('composites straight onto the main canvas when no shadows are present', async () => {
        const { contexts } = setupMockContexts();
        const { renderer, ctx } = createRenderer();

        await renderer.render(makePaint(200, 50, { fragments: ['A'] }));
        expect(contexts.length).toBe(2);
        expect(ctx.drawImage).toHaveBeenCalledTimes(1);
        const [, left, top] = (ctx.drawImage as unknown as ReturnType<typeof vi.fn>).mock
            .calls[0] as unknown as number[];
        expect([left, top]).toEqual([10, 20]);
    });
});
