import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMockContext } from '../../__mocks__/canvas';
import { createImagePattern, createTilePattern, imageTileScale, createPaddedPattern, tileEdge } from '../tile-pattern';
import { FEATURES } from '../../../core/features';
import { MAX_SURFACE_PIXELS, MAX_SURFACE_SIDE, reserveSurface, type SurfaceBudget } from '../surface-bounds';

describe('CSS tile rasters', () => {
    afterEach(() => vi.restoreAllMocks());

    it('reuses one charged software bitmap, resets its transform and yields it to the next group', () => {
        const ctx = createMockContext();
        const canvas = document.createElement('canvas');
        const tile = createMockContext();
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(tile);
        const budget: SurfaceBudget = { pixels: 7 };
        const paint = vi.fn();
        const render = (width: number) =>
            createTilePattern(ctx, document, width, 6, 'repeat', paint, 2, { canvas, reuse: budget });
        expect(render(10)).toBeTruthy();
        expect(budget.pixels).toBe(7 + 20 * 12 * 4);
        expect(budget.sample?.bitmap).toBe(canvas);
        const resize = vi.spyOn(canvas, 'width', 'set');
        expect(render(10)).toBeTruthy();
        expect(resize).not.toHaveBeenCalled();
        expect(tile.setTransform).toHaveBeenCalledWith(1, 0, 0, 1, 0, 0);
        expect(tile.clearRect).toHaveBeenCalledWith(0, 0, 20, 12);
        expect(tile.scale).toHaveBeenCalledTimes(2);
        expect(paint).toHaveBeenCalledTimes(2);
        expect(budget.pixels).toBe(7 + 20 * 12 * 4);
        expect(render(7)).toBeTruthy();
        expect(budget.pixels).toBe(7 + 14 * 12 * 4);
        expect(canvas).toMatchObject({ width: 14, height: 12 });
        expect(reserveSurface(budget, 3, 4)).toBe(48);
        expect(budget.pixels).toBe(55);
        expect(budget.sample).toBeUndefined();
        expect(canvas).toMatchObject({ width: 0, height: 0 });
    });

    it.each(['paint', 'context', 'pattern', 'null', 'transform'] as const)(
        'releases a retained scratch bitmap on %s failure',
        (outcome) => {
            const ctx = createMockContext();
            const canvas = document.createElement('canvas');
            const tile = createMockContext();
            const get = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(tile);
            const budget: SurfaceBudget = { pixels: 3 };
            const fail = () => {
                throw new Error('surface failure');
            };
            const paint = vi.fn();
            const draw = () => createTilePattern(ctx, document, 10, 7, 'repeat', paint, 2, { canvas, reuse: budget });
            expect(draw()).toBeTruthy();
            expect(budget.sample?.bitmap).toBe(canvas);
            if (outcome === 'context') get.mockReturnValueOnce(null);
            if (outcome === 'paint') paint.mockImplementationOnce(fail);
            if (outcome === 'pattern') vi.mocked(ctx.createPattern).mockImplementationOnce(fail);
            if (outcome === 'null') vi.mocked(ctx.createPattern).mockReturnValueOnce(null);
            if (outcome === 'transform') vi.mocked(ctx.createPattern).mockReturnValueOnce({ setTransform: fail });
            if (outcome === 'context' || outcome === 'null') expect(draw()).toBeUndefined();
            else expect(draw).toThrow('surface failure');
            expect(budget.sample).toBeUndefined();
            expect(budget.pixels).toBe(3);
            expect(canvas).toMatchObject({ width: 0, height: 0 });
        }
    );

    it.each([true, false])('paints without retaining an extra tile under pressure (image held: %s)', (image) => {
        const ctx = createMockContext();
        const canvas = document.createElement('canvas');
        const tile = createMockContext();
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(tile);
        const held = document.createElement('canvas');
        held.width = held.height = 8;
        const sample = image
            ? { bitmap: held, source: document.createElement('img'), smooth: true, reserved: 256 }
            : undefined;
        const pixels = image ? 256 : MAX_SURFACE_PIXELS;
        const budget: SurfaceBudget = { pixels, sample };
        expect(createTilePattern(ctx, document, 10, 7, 'repeat', vi.fn(), 1, { canvas, reuse: budget })).toBeTruthy();
        expect(canvas).toMatchObject({ width: 0, height: 0 });
        expect(held).toMatchObject({ width: 8, height: 8 });
        expect(budget.pixels).toBe(pixels);
        expect(budget.sample).toBe(sample);
    });

    it('keeps a subpixel overhang until the next whole source pixel is visible', () => {
        // A 10px source spans 20 CSS pixels. The phase is the same
        // after any whole number of repeats, including negative ones.
        for (const offset of [-42, -2, 18, 38]) {
            expect(tileEdge(offset, 20, 10, 0, 19.5, 2)).toEqual({ origin: -2, extra: 1.5, wrap: false });
            expect(tileEdge(offset, 20, 10, 0, 20, 2)).toEqual({ origin: -2, extra: 0, wrap: true });
        }
    });

    it.each(['budget', 'unavailable', 'throw', 'ok'])('releases both WebKit tile surfaces on %s', (outcome) => {
        const ctx = createMockContext();
        const image = document.createElement('img');
        image.width = image.height = 8;
        const start = outcome === 'budget' ? MAX_SURFACE_PIXELS : 12;
        const budget = { pixels: start };
        const get = vi
            .spyOn(HTMLCanvasElement.prototype, 'getContext')
            .mockImplementation(() => (outcome === 'unavailable' ? null : createMockContext()));
        if (outcome === 'throw')
            vi.mocked(ctx.createPattern).mockImplementation(() => {
                throw new Error('lost');
            });
        const axes = tileEdge(0, 8, 8, 0, 16, 2);
        const create = () => createPaddedPattern(ctx, document, image, 8, 8, axes, axes, 2, budget);
        if (outcome === 'throw') expect(create).toThrow('lost');
        else expect(!!create()).toBe(outcome === 'ok');
        expect(budget.pixels).toBe(start);
        expect(get).toHaveBeenCalledTimes(outcome === 'budget' ? 0 : outcome === 'unavailable' ? 1 : 2);
        for (const canvas of get.mock.contexts) expect(canvas).toMatchObject({ width: 0, height: 0 });
    });

    it('falls back to drawing the source when the browser rejects a pattern', () => {
        const ctx = createMockContext();
        vi.mocked(ctx.createPattern).mockImplementation(() => {
            throw new DOMException('Pattern unavailable', 'InvalidStateError');
        });
        expect(createImagePattern(ctx, document.createElement('img'), 'no-repeat')).toBeNull();
    });

    it.each([true, false])('probes WebKit image patterns on a disposable bitmap (readable=%s)', (readable) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const ctx = createMockContext();
        const canvas = document.createElement('canvas');
        Object.defineProperty(ctx, 'canvas', { value: canvas });
        const probe = createMockContext();
        const get = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(probe);
        if (!readable)
            vi.mocked(probe.getImageData).mockImplementation(() => {
                throw new DOMException('Tainted', 'SecurityError');
            });
        const pattern = createImagePattern(ctx, document.createElement('img'), 'no-repeat');
        expect(!!pattern).toBe(readable);
        expect(probe.fillRect).toHaveBeenCalledWith(0, 0, 1, 1);
        expect(probe.getImageData).toHaveBeenCalledWith(0, 0, 1, 1);
        expect(ctx.fillRect).not.toHaveBeenCalled();
        expect(get.mock.contexts[0]).toMatchObject({ width: 0, height: 0 });
    });

    it.each([
        [0, 1],
        [1, -2],
        [Infinity, 10],
        [1, NaN]
    ])('skips invalid dimensions %s by %s', (width, height) => {
        const ctx = createMockContext();
        const paint = vi.fn();
        expect(createTilePattern(ctx, document, width, height, 'repeat', paint)).toBeUndefined();
        expect(paint).not.toHaveBeenCalled();
        expect(ctx.createPattern).not.toHaveBeenCalled();
    });

    it.each([
        [100000, 100000],
        [100000, 5],
        [5.125, 0.5]
    ])('preserves a %s by %s CSS tile with bounded allocation', (width, height) => {
        const ctx = createMockContext();
        const tile = createMockContext();
        const canvas = document.createElement('canvas');
        vi.spyOn(canvas, 'getContext').mockImplementation(() => tile);
        vi.spyOn(document, 'createElement').mockReturnValueOnce(canvas);
        let w = 0,
            h = 0;
        const pattern = createTilePattern(ctx, document, width, height, 'repeat', () => {
            w = canvas.width;
            h = canvas.height;
        });
        expect(w).toBeGreaterThanOrEqual(1);
        expect(h).toBeGreaterThanOrEqual(1);
        expect(Math.max(w, h)).toBeLessThanOrEqual(MAX_SURFACE_SIDE);
        expect(w * h).toBeLessThanOrEqual(MAX_SURFACE_PIXELS);
        expect(tile.scale).toHaveBeenCalledWith(w / width, h / height);
        expect(pattern?.setTransform).toHaveBeenCalledWith({ a: width / w, d: height / h });
        expect(canvas.width).toBe(0);
        expect(canvas.height).toBe(0);
    });

    it('retains source detail up to the output scale and restores the CSS period', () => {
        const ctx = createMockContext();
        const tile = createMockContext();
        const canvas = document.createElement('canvas');
        vi.spyOn(canvas, 'getContext').mockReturnValue(tile);
        vi.spyOn(document, 'createElement').mockReturnValueOnce(canvas);
        const ratio = imageTileScale(3, 20, 10, 40, 20);
        expect(ratio).toBe(2);
        expect(imageTileScale(2, 20, 10, 100, 50)).toBe(2);
        expect(imageTileScale(2, 20, 10, 10, 5)).toBe(1);
        const pattern = createTilePattern(
            ctx,
            document,
            20,
            10,
            'repeat',
            () => {
                expect([canvas.width, canvas.height]).toEqual([40, 20]);
            },
            ratio
        );
        expect(tile.scale).toHaveBeenCalledWith(2, 2);
        expect(pattern?.setTransform).toHaveBeenCalledWith({ a: 0.5, d: 0.5 });
        expect(canvas.width).toBe(0);
    });

    it('maps a nearest-pixel vector tile back to the exact fractional period', () => {
        const ctx = createMockContext();
        const tile = createMockContext();
        const canvas = document.createElement('canvas');
        vi.spyOn(canvas, 'getContext').mockReturnValue(tile);
        const pattern = createTilePattern(
            ctx,
            document,
            3.5,
            6.25,
            'repeat',
            () => expect([canvas.width, canvas.height]).toEqual([4, 6]),
            1,
            { canvas, roundToNearest: true }
        );
        expect(tile.scale).toHaveBeenCalledWith(4 / 3.5, 6 / 6.25);
        expect(pattern?.setTransform).toHaveBeenCalledWith({ a: 3.5 / 4, d: 6.25 / 6 });
        expect(canvas.width).toBe(0);
    });

    it('keeps room for fractional transparent gaps without increasing the CSS period', () => {
        const ctx = createMockContext();
        const tile = createMockContext();
        const canvas = document.createElement('canvas');
        vi.spyOn(canvas, 'getContext').mockReturnValue(tile);
        vi.spyOn(document, 'createElement').mockReturnValueOnce(canvas);
        const pattern = createTilePattern(
            ctx,
            document,
            16.8,
            20,
            'repeat',
            () => {
                expect([canvas.width, canvas.height]).toEqual([17, 20]);
            },
            1,
            { spaced: true }
        );
        expect(pattern?.setTransform).toHaveBeenCalledWith({ a: 16.8 / 17, d: 1 });
        expect(canvas.width).toBe(0);
    });

    it('releases the temporary canvas even when creating a pattern fails', () => {
        const ctx = createMockContext();
        const canvas = document.createElement('canvas');
        vi.spyOn(canvas, 'getContext').mockImplementation(() => createMockContext());
        vi.spyOn(document, 'createElement').mockReturnValueOnce(canvas);
        vi.mocked(ctx.createPattern).mockImplementation(() => {
            throw new Error('pattern failed');
        });
        expect(() => createTilePattern(ctx, document, 100, 20, 'repeat', vi.fn())).toThrow('pattern failed');
        expect(canvas.width).toBe(0);
        expect(canvas.height).toBe(0);
    });
});
