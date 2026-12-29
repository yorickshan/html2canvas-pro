import { afterEach, describe, expect, it, vi } from 'vitest';
import { FEATURES } from '../../../core/features';
import { paintGradient, resolveGradientTile, stackRepeatingStops, toCanvasStops } from '../gradient-rasterizer';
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
    afterEach(() => vi.restoreAllMocks());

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

    it('fills a zero-length legacy line with the terminal colour', () => {
        const ctx = createMockContext();
        paintGradient(
            ctx,
            {
                type: CSSImageType.LINEAR_GRADIENT,
                line: [
                    [ZERO_LENGTH, ZERO_LENGTH],
                    [ZERO_LENGTH, ZERO_LENGTH]
                ],
                angle: 0,
                stops: radial().stops
            },
            area
        );
        expect(ctx.fillStyle).toBe('rgb(255,255,255)');
        expect(ctx.fillRect).toHaveBeenCalledWith(10, 20, 400, 100);
    });

    it('handles a pair of zero-radius legacy circles and an empty colour list', () => {
        const ctx = createMockContext();
        const image = radial({
            position: [FIFTY_PERCENT, FIFTY_PERCENT],
            size: [ZERO_LENGTH],
            startCircle: { position: [FIFTY_PERCENT, FIFTY_PERCENT], radius: 0 }
        });
        paintGradient(ctx, image, area);
        expect(ctx.fillStyle).toBe('rgb(255,255,255)');
        paintGradient(ctx, { ...image, stops: [] }, area);
        expect(ctx.fillRect).toHaveBeenCalledTimes(1);
    });

    it('paints the distinct colours on each side of two coincident nonzero circles', () => {
        const ctx = createMockContext();
        const image = radial({
            size: [FIFTY_PERCENT],
            startCircle: { position: [FIFTY_PERCENT, FIFTY_PERCENT], radius: 200 }
        });
        paintGradient(ctx, image, area);
        expect(ctx.createRadialGradient).toHaveBeenCalledWith(210, 70, 0, 210, 70, 200);
        const gradient = vi.mocked(ctx.createRadialGradient).mock.results[0]!.value as CanvasGradient;
        expect(gradient.addColorStop).toHaveBeenCalledWith(1, 'rgb(0,0,0)');
        expect(gradient.addColorStop).toHaveBeenCalledWith(1, 'rgb(255,255,255)');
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

    it('averages a collapsed Blink repeat by stop distance, keeping alpha independent', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const image = radial({
            type: CSSImageType.REPEATING_RADIAL_GRADIENT,
            size: [FIFTY_PERCENT, ZERO_LENGTH],
            stops: [
                { color: RED, stop: null },
                { color: RED, stop: FIFTY_PERCENT },
                { color: 0, stop: null }
            ]
        });
        const ctx = createMockContext();
        paintGradient(ctx, image, area, true);
        expect(ctx.fillStyle).toBe(`rgba(191,0,0,${191 / 255})`);
        expect(ctx.fill).toHaveBeenCalledOnce();
        expect(ctx.createRadialGradient).not.toHaveBeenCalled();
    });

    it('collapses lengths but preserves percentage stops and hard edges in Blink', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const ctx = createMockContext();
        const end = { color: WHITE, stop: { ...ZERO_LENGTH, number: 8 } };
        const image = radial({
            type: CSSImageType.REPEATING_RADIAL_GRADIENT,
            size: [ZERO_LENGTH],
            interpolation: { space: 'hsl', hueMethod: 'longer' },
            stops: [{ color: RED, stop: null }, { color: 0x0000ffff, stop: FIFTY_PERCENT }, end]
        });
        paintGradient(ctx, image, area);
        expect(ctx.fillStyle).toBe('rgb(128,0,128)');
        expect(end.stop.number).toBe(8);
        paintGradient(ctx, { ...image, stops: [{ color: RED, stop: null }, end] }, area);
        expect(ctx.fillStyle).toBe('rgb(255,255,255)');
    });

    it('keeps the terminal colour for a zero-radius repeat in Gecko', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const ctx = createMockContext();
        paintGradient(ctx, radial({ type: CSSImageType.REPEATING_RADIAL_GRADIENT, size: [ZERO_LENGTH] }), area);
        expect(ctx.fillStyle).toBe('rgb(255,255,255)');
    });

    it.each([
        [false, 'rgba(0,0,0,0)'],
        [true, 'rgb(0,0,0)']
    ] as const)('resolves a collapsed WebKit ellipse before the flat colour shortcut (Skia %s)', (skia, color) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(skia);
        const ctx = createMockContext();
        const paint = (image: CSSRadialGradientImage) =>
            paintGradient(ctx, resolveGradientTile(image, area, true), area);
        paint(radial({ size: [ZERO_LENGTH] }));
        expect(ctx.fillStyle).toBe('rgb(255,255,255)');
        const image = radial({ size: [ZERO_LENGTH, FIFTY_PERCENT] });
        paint(image);
        expect(ctx.fillStyle).toBe(color);
        const stops = [
            { color: RED, stop: null },
            { color: RED, stop: null }
        ];
        paint({ ...image, stops });
        expect(ctx.fillStyle).toBe(color);
        paint(radial({ stops }));
        expect(ctx.fillStyle).toBe('rgb(255,0,0)');
        expect(ctx.createRadialGradient).not.toHaveBeenCalled();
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

    const areaForRepeat = { left: 0, top: 0, width: 100, height: 40 };
    const repeatingEllipse = (overrides: Partial<CSSRadialGradientImage> = {}): CSSRadialGradientImage =>
        radial({
            type: CSSImageType.REPEATING_RADIAL_GRADIENT,
            size: [FIFTY_PERCENT, { ...ZERO_LENGTH, number: 10 }],
            position: [FIFTY_PERCENT, ZERO_LENGTH],
            stops: [
                { color: BLACK, stop: ZERO_LENGTH },
                { color: WHITE, stop: FIFTY_PERCENT },
                { color: BLACK, stop: HUNDRED_PERCENT }
            ],
            ...overrides
        });
    const paintEllipse = (image: CSSRadialGradientImage) => {
        const ctx = createMockContext();
        paintGradient(ctx, image, areaForRepeat);
        const gradient = vi.mocked(ctx.createRadialGradient).mock.results[0]!.value as CanvasGradient;
        return vi.mocked(gradient.addColorStop).mock.calls;
    };
    it('ends WebKit ellipse repeats at the next colour after the unscaled corner', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const stops = paintEllipse(repeatingEllipse());
        expect(stops).toHaveLength(5);
        expect(stops.at(-1)?.[0]).toBeCloseTo(1.5 / Math.sqrt(17));
        expect(stops.at(-1)?.[1]).toBe('rgb(255,255,255)');
    });
    it('keeps interior interpolation samples without using them to end the cycle', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const stops = paintEllipse(repeatingEllipse({ interpolation: { space: 'oklab', hueMethod: 'shorter' } }));
        expect(stops.length).toBeGreaterThan(5);
        expect(stops.at(-1)?.[0]).toBeCloseTo(1.5 / Math.sqrt(17));
        expect(stops.at(-1)?.[1]).toBe('rgb(255,255,255)');
    });
    it('preserves the full original cycle when it already spans the WebKit corner', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const stops = paintEllipse(
            repeatingEllipse({
                stops: [
                    { color: RED, stop: ZERO_LENGTH },
                    { color: BLACK, stop: { ...ZERO_LENGTH, number: 70 } },
                    { color: WHITE, stop: { ...ZERO_LENGTH, number: 90 } }
                ]
            })
        );
        expect(stops).toHaveLength(3);
        expect(stops[2]?.[0]).toBeCloseTo(1.8 / Math.sqrt(17));
        expect(stops[2]?.[1]).toBe('rgb(255,255,255)');
    });
    it('stops on the near side of a doubled colour stop at the WebKit limit', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const stops = paintEllipse(
            repeatingEllipse({
                stops: [
                    { color: RED, stop: ZERO_LENGTH },
                    { color: BLACK, stop: FIFTY_PERCENT },
                    { color: WHITE, stop: FIFTY_PERCENT },
                    { color: WHITE, stop: HUNDRED_PERCENT }
                ]
            })
        );
        expect(stops).toHaveLength(6);
        expect(stops.at(-1)?.[1]).toBe('rgb(0,0,0)');
    });
    it('preserves the full ellipse for transition hints and centres outside the WebKit tile', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const hinted = paintEllipse(
            repeatingEllipse({
                stops: [
                    { color: BLACK, stop: ZERO_LENGTH },
                    { color: 0, hint: true, stop: { ...ZERO_LENGTH, number: 14 } },
                    { color: WHITE, stop: HUNDRED_PERCENT }
                ]
            })
        );
        expect(hinted.at(-1)?.[0]).toBe(1);
        expect(
            paintEllipse(repeatingEllipse({ position: [FIFTY_PERCENT, { ...ZERO_LENGTH, number: -10 }] })).at(-1)?.[0]
        ).toBe(1);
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
