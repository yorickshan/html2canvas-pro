import { strictEqual, throws } from 'assert';
import { vi } from 'vitest';
import { FEATURES } from '../../../core/features';
import { type CanvasFontMetrics, geckoBaseline, measureBaseline, measureFontMetrics } from '../font-utils';

describe('geckoBaseline', () => {
    const sample = () => {
        const font = 'bold 19.6333px "A 123px font"';
        const ctx = {
            font,
            save: vi.fn(),
            restore: vi.fn(() => {
                ctx.font = font;
            }),
            measureText: vi.fn(() => {
                strictEqual(ctx.font, 'bold 1024px "A 123px font"');
                return { fontBoundingBoxAscent: 990, fontBoundingBoxDescent: 216 };
            })
        };
        return ctx as unknown as CanvasRenderingContext2D;
    };

    it('reuses a scaled measurement only for a matching DOM font box', () => {
        const ctx = sample();
        const metrics = { baseline: 20, height: 25 };
        strictEqual(geckoBaseline(ctx, metrics, 19.6333, 24), 19);
        strictEqual(geckoBaseline(ctx, metrics, 19.6333, 26), 20);
        strictEqual(geckoBaseline(ctx, metrics, 19.6333, 24), 19);
        strictEqual(vi.mocked(ctx.measureText).mock.calls.length, 1);
        strictEqual(ctx.font, 'bold 19.6333px "A 123px font"');
    });

    it('leaves matching metrics, integer sizes and expanded fallback ranges alone', () => {
        const ctx = sample();
        const metrics = { baseline: 20, height: 25 };
        strictEqual(geckoBaseline(ctx, metrics, 19.6333, 25), 20);
        strictEqual(geckoBaseline(ctx, metrics, 20, 24), 20);
        strictEqual(geckoBaseline(ctx, metrics, 19.6333, 29), 20);
        strictEqual(vi.mocked(ctx.measureText).mock.calls.length, 0);
    });

    it.each([
        [32.25, 32, 31, 38, 32, 39],
        [52.75, 53, 52, 64, 51, 63]
    ] as const)('matches the tie-to-even Canvas size of %fpx', (css, painted, baseline, height, expected, extent) => {
        const ctx = sample();
        ctx.font = 'bold ' + css + 'px "A 123px font"';
        const metrics: CanvasFontMetrics = { baseline, height };
        strictEqual(geckoBaseline(ctx, metrics, css, extent), expected);
        strictEqual(metrics.layout?.scale, css / painted);
    });

    it('restores the text context if the scaled measurement throws', () => {
        const ctx = sample();
        vi.mocked(ctx.measureText).mockImplementationOnce(() => {
            throw new Error('measure');
        });
        throws(() => geckoBaseline(ctx, { baseline: 20, height: 25 }, 19.6333, 24), /measure/);
        strictEqual(ctx.font, 'bold 19.6333px "A 123px font"');
        strictEqual(vi.mocked(ctx.restore).mock.calls.length, 1);
    });
});

describe('measureBaseline', () => {
    const createMockCtx = (overrides: Record<string, unknown> = {}) => {
        return {
            font: '16px Arial',
            measureText(_text: string) {
                return {
                    width: 30,
                    fontBoundingBoxAscent: 14,
                    fontBoundingBoxDescent: 3,
                    actualBoundingBoxAscent: 14,
                    actualBoundingBoxDescent: 2,
                    ...overrides
                };
            }
        } as unknown as CanvasRenderingContext2D;
    };

    it('should return fontBoundingBoxAscent when available', () => {
        const ctx = createMockCtx({ fontBoundingBoxAscent: 13, actualBoundingBoxAscent: 14 });
        strictEqual(measureBaseline(ctx, 16), 13);
    });

    it('should fallback to actualBoundingBoxAscent when fontBoundingBoxAscent is undefined', () => {
        const ctx = createMockCtx({ fontBoundingBoxAscent: undefined, actualBoundingBoxAscent: 12 });
        strictEqual(measureBaseline(ctx, 16), 12);
    });

    it('should fallback to provided fallback when both metrics are undefined', () => {
        const ctx = createMockCtx({ fontBoundingBoxAscent: undefined, actualBoundingBoxAscent: undefined });
        strictEqual(measureBaseline(ctx, 16), 16);
    });

    it('should fallback to provided fallback when both metrics are NaN', () => {
        const ctx = createMockCtx({ fontBoundingBoxAscent: NaN, actualBoundingBoxAscent: NaN });
        strictEqual(measureBaseline(ctx, 16), 16);
    });

    it('should preserve 0 as a valid ascent value', () => {
        const ctx = createMockCtx({ fontBoundingBoxAscent: 0, actualBoundingBoxAscent: 0 });
        strictEqual(measureBaseline(ctx, 16), 0, '0 is a valid ascent, should not be replaced by fallback');
    });

    it('should use actualBoundingBoxAscent when fontBoundingBoxAscent is NaN', () => {
        const ctx = createMockCtx({ fontBoundingBoxAscent: NaN, actualBoundingBoxAscent: 14 });
        strictEqual(measureBaseline(ctx, 16), 14);
    });

    it('should return undefined when no metrics and fallback is undefined', () => {
        const ctx = createMockCtx({ fontBoundingBoxAscent: undefined, actualBoundingBoxAscent: undefined });
        const result = measureBaseline(ctx, undefined as unknown as number);
        strictEqual(result, undefined);
    });
});

describe('measureFontMetrics', () => {
    const createMockCtx = (overrides: Record<string, unknown> = {}) =>
        ({
            measureText: () => ({
                fontBoundingBoxAscent: 14,
                fontBoundingBoxDescent: 3,
                actualBoundingBoxAscent: 12,
                actualBoundingBoxDescent: 2,
                ...overrides
            })
        }) as unknown as CanvasRenderingContext2D;

    it('uses the font bounding box when both font metrics are available', () => {
        const metrics = measureFontMetrics(createMockCtx(), 16);
        strictEqual(metrics.baseline, 14);
        strictEqual(metrics.height, 17);
    });

    it('keeps an exact WebKit Skia ascent at a half-pixel tie without losing fractional metrics', () => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const skia = vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(true);
        try {
            const font = { fontBoundingBoxAscent: 30, fontBoundingBoxDescent: 7 };
            const metrics = (emHeightAscent: number) =>
                measureFontMetrics(
                    createMockCtx({ ...font, emHeightAscent, emHeightDescent: 33 - emHeightAscent }),
                    33
                );
            const hinted = metrics(Math.fround((33 * 30) / 37));
            strictEqual(hinted.baseline, 30);
            strictEqual(hinted.ascentRatio, undefined);
            strictEqual(metrics(26.5).ascentRatio, 26.5 / 33);
            skia.mockReturnValue(false);
            strictEqual(typeof metrics(Math.fround((33 * 30) / 37)).ascentRatio, 'number');
        } finally {
            skia.mockRestore();
            model.mockRestore();
        }
    });

    it('uses the actual glyph box when font bounding metrics are unavailable', () => {
        const metrics = measureFontMetrics(
            createMockCtx({ fontBoundingBoxAscent: undefined, fontBoundingBoxDescent: undefined }),
            16
        );
        strictEqual(metrics.baseline, 12);
        strictEqual(metrics.height, 14);
    });

    it('uses the fallback height when neither complete metric pair is available', () => {
        const metrics = measureFontMetrics(
            createMockCtx({
                fontBoundingBoxDescent: undefined,
                actualBoundingBoxAscent: undefined,
                actualBoundingBoxDescent: undefined
            }),
            16
        );
        strictEqual(metrics.baseline, 14);
        strictEqual(metrics.height, 16);
    });
});
