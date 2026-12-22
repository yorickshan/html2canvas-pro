import { describe, expect, it, vi } from 'vitest';
import { paintGradient, stackRepeatingStops, toCanvasStops } from '../gradient-rasterizer';
import { FIFTY_PERCENT, HUNDRED_PERCENT, ZERO_LENGTH } from '../../../css/types/length-percentage';
import { CSSImageType, CSSRadialShape, type CSSRadialGradientImage } from '../../../css/types/image';
import { createMockContext } from '../../__mocks__/canvas';

const BLACK = 0x000000ff;
const WHITE = 0xffffffff;
const RED = 0xff0000ff;

describe('stackRepeatingStops', () => {
    it('interpolates the colour at the end of a partial cycle', () => {
        const stacked = stackRepeatingStops([
            { color: BLACK, stop: 0 },
            { color: WHITE, stop: 0.375 }
        ]);
        expect(stacked?.map((s) => s.stop)).toEqual([0, 0.375, 0.375, 0.75, 0.75, 1]);
        // The visible portion of the last cycle covers two thirds of a turn.
        expect(stacked?.at(-1)?.color).toBe('rgb(170,170,170)');
    });

    it.each([0.25, -0.25, 1.25])('preserves the phase of an offset cycle at %s', (start) => {
        const stacked = stackRepeatingStops([
            { color: BLACK, stop: start },
            { color: WHITE, stop: start + 0.5 }
        ]);
        expect(stacked?.map((s) => s.stop)).toEqual([0, 0.25, 0.25, 0.75, 0.75, 1]);
        expect(stacked?.[0]?.color).toBe('rgb(128,128,128)');
        expect(stacked?.at(-1)?.color).toBe('rgb(128,128,128)');
    });

    it('averages very dense repeats without expanding thousands of cycles', () => {
        expect(
            stackRepeatingStops([
                { color: BLACK, stop: 0 },
                { color: WHITE, stop: 0.00001 }
            ])
        ).toEqual([
            { stop: 0, color: 'rgb(128,128,128)' },
            { stop: 1, color: 'rgb(128,128,128)' }
        ]);
    });

    it('returns null for a degenerate period', () => {
        expect(
            stackRepeatingStops([
                { color: BLACK, stop: 0.3 },
                { color: WHITE, stop: 0.3 }
            ])
        ).toBeNull();
    });
});

describe('toCanvasStops', () => {
    it('retains the visible colour on both sides of a transparent stop', () => {
        const stops = toCanvasStops([
            { color: RED, stop: 0 },
            { color: 0, stop: 0.5 },
            { color: WHITE, stop: 1 }
        ]);
        expect(stops.filter((s) => s.stop === 0.5).map((s) => s.color)).toEqual([
            'rgba(255,0,0,0)',
            'rgba(0,0,0,0)',
            'rgba(255,255,255,0)'
        ]);
    });

    it('samples colour at the two bounds of the visible range', () => {
        const stops = toCanvasStops([
            { color: BLACK, stop: -0.2 },
            { color: WHITE, stop: 1.4 }
        ]);
        expect(stops).toEqual([
            { stop: 0, color: 'rgb(32,32,32)' },
            { stop: 1, color: 'rgb(191,191,191)' }
        ]);
    });

    it('fills from the nearest stop outside the visible range', () => {
        expect(
            toCanvasStops([
                { color: WHITE, stop: -0.2 },
                { color: RED, stop: -0.1 }
            ])
        ).toEqual([{ stop: 0, color: 'rgb(255,0,0)' }]);
        expect(
            toCanvasStops([
                { color: BLACK, stop: 1.1 },
                { color: RED, stop: 1.2 }
            ])
        ).toEqual([{ stop: 1, color: 'rgb(0,0,0)' }]);
    });

    it('approximates premultiplied colours for mixed opacity stops', () => {
        const stops = toCanvasStops([
            { color: 0xff000080, stop: 0 },
            { color: 0x0000ffff, stop: 1 }
        ]);
        expect(stops.find((s) => s.stop === 0.5)?.color).toMatch(/^rgba\(85,0,170,0\.75/);
    });
});

describe('paintGradient', () => {
    const area = { left: 10, top: 20, width: 400, height: 100 };
    const radial = (overrides: Partial<CSSRadialGradientImage> = {}): CSSRadialGradientImage => ({
        type: CSSImageType.RADIAL_GRADIENT,
        shape: CSSRadialShape.ELLIPSE,
        size: [FIFTY_PERCENT, FIFTY_PERCENT],
        position: [],
        stops: [
            { color: BLACK, stop: ZERO_LENGTH },
            { color: WHITE, stop: FIFTY_PERCENT }
        ],
        ...overrides
    });

    it('normalises stops against the radius, not the diameter', () => {
        const ctx = createMockContext();
        paintGradient(ctx, radial(), area);
        expect(ctx.createRadialGradient).toHaveBeenCalledWith(0, 0, 0, 0, 0, 200);
        const gradient = vi.mocked(ctx.createRadialGradient).mock.results[0]!.value as CanvasGradient;
        expect(gradient.addColorStop).toHaveBeenCalledWith(0.5, 'rgb(255,255,255)');
    });

    it('covers the full destination when scaled vertically', () => {
        const ctx = createMockContext();
        paintGradient(ctx, radial(), area);
        expect(ctx.translate).toHaveBeenCalledWith(210, 70);
        expect(ctx.scale).toHaveBeenCalledWith(1, 0.25);
        expect(ctx.fillRect).toHaveBeenCalledWith(-200, -200, 400, 400);
        expect(ctx.fillRect).toHaveBeenCalledTimes(1);
        expect(ctx.restore).toHaveBeenCalledTimes(1);
    });

    it('skips the y scale for a circle', () => {
        const ctx = createMockContext();
        paintGradient(ctx, radial({ size: [FIFTY_PERCENT] }), area);
        expect(ctx.scale).not.toHaveBeenCalled();
    });

    it('uses a solid fill when all colour stops are identical', () => {
        const ctx = createMockContext();
        paintGradient(
            ctx,
            radial({
                stops: [
                    { color: RED, stop: ZERO_LENGTH },
                    { color: RED, stop: HUNDRED_PERCENT }
                ]
            }),
            area
        );
        expect(ctx.createRadialGradient).not.toHaveBeenCalled();
        expect(ctx.fillStyle).toBe('rgb(255,0,0)');
        expect(ctx.fillRect).toHaveBeenCalledWith(10, 20, 400, 100);
    });

    it('extends repeating gradients to the farthest corner without stretching the period', () => {
        const ctx = createMockContext();
        paintGradient(ctx, radial({ type: CSSImageType.REPEATING_RADIAL_GRADIENT }), area);
        const gradient = vi.mocked(ctx.createRadialGradient).mock.results[0]!.value as CanvasGradient;
        const calls = vi.mocked(gradient.addColorStop).mock.calls;
        expect(calls[1]?.[0]).toBeCloseTo(0.5 / Math.SQRT2);
        expect(calls[4]?.[0]).toBeCloseTo(1 / Math.SQRT2);
        expect(calls.at(-1)?.[0]).toBe(1);
    });

    it('uses the last stop when the repeating period vanishes', () => {
        const ctx = createMockContext();
        paintGradient(
            ctx,
            radial({
                type: CSSImageType.REPEATING_RADIAL_GRADIENT,
                stops: [
                    { color: BLACK, stop: ZERO_LENGTH },
                    { color: WHITE, stop: ZERO_LENGTH }
                ]
            }),
            area
        );
        const gradient = vi.mocked(ctx.createRadialGradient).mock.results[0]!.value as CanvasGradient;
        expect(gradient.addColorStop).toHaveBeenCalledWith(0, 'rgb(255,255,255)');
        expect(gradient.addColorStop).toHaveBeenCalledWith(1, 'rgb(255,255,255)');
    });

    it('restores the destination transform if a gradient cannot be created', () => {
        const ctx = createMockContext();
        vi.mocked(ctx.createRadialGradient).mockImplementationOnce(() => {
            throw new Error('failed');
        });
        expect(() => paintGradient(ctx, radial(), area)).toThrow('failed');
        expect(ctx.restore).toHaveBeenCalledTimes(1);
    });

    it('uses the specified conic centre and area offset', () => {
        const ctx = createMockContext();
        paintGradient(
            ctx,
            {
                type: CSSImageType.CONIC_GRADIENT,
                angle: Math.PI / 2,
                position: [FIFTY_PERCENT, ZERO_LENGTH],
                stops: radial().stops
            },
            area
        );
        expect(ctx.createConicGradient).toHaveBeenCalledWith(0, 210, 20);
    });
});
