import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMockContext } from '../../__mocks__/canvas';
import { createTilePattern, imageTileScale } from '../tile-pattern';
import { MAX_SURFACE_PIXELS, MAX_SURFACE_SIDE } from '../surface-bounds';

describe('CSS tile rasters', () => {
    afterEach(() => vi.restoreAllMocks());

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
