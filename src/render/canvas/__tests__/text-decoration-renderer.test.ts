import { describe, expect, it, vi } from 'vitest';
import { FEATURES } from '../../../core/features';
import { TextDecorationRenderer } from '../text/text-decoration-renderer';
import { Bounds } from '../../../css/layout/bounds';
import { TEXT_DECORATION_LINE } from '../../../css/property-descriptors/text-decoration-line';
import { TEXT_DECORATION_STYLE } from '../../../css/property-descriptors/text-decoration-style';
import { DISPLAY } from '../../../css/property-descriptors/display';
import { WRITING_MODE } from '../../../css/property-descriptors/writing-mode';

const styles = (overrides: Record<string, unknown> = {}): unknown =>
    ({
        color: 0xff0000ff,
        textDecorationColor: 0xff0000ff,
        textDecorationLine: [TEXT_DECORATION_LINE.UNDERLINE],
        textDecorationStyle: TEXT_DECORATION_STYLE.SOLID,
        textDecorationThickness: undefined,
        textUnderlineOffset: undefined,
        fontSize: { number: 16 },
        ...overrides
    }) as never;

describe('TextDecorationRenderer', () => {
    it.each([
        // family, weight, size, ascent, descent, underscore top/bottom, advance, y, width
        ['Arial', 400, 40, 37, 9, 5.41, 7.95, 22.25, 64, 2],
        ['Arial', 700, 40, 37, 9, 4.36, 7.91, 22.25, 64, 4],
        ['Arial', 400, 40, 37, 9, 5, 8, 22.25, 62, 2],
        ['Times New Roman', 400, 19, 17, 5, 1, 2, 9.5, 61, 1],
        ['serif', 400, 64, 48, 16, 4.84375, 8, 32, 65, 3],
        ['serif', 400, 40, 39, 12, 3, 5, 20, 69, 1],
        ['serif', 400, 37.1333, 36, 11, 2, 5, 18.5, 68, 1],
        ['system-ui', 700, 60, 59, 13, 2.93, 10.4, 34.83, 67, 5],
        ['system-ui', 500, 60, 59, 13, 2.93, 8.6, 33, 69, 4],
        ['system-ui', 900, 37.75, 37, 9, 1.85546875, 7.7373, 23, 64, 4],
        ['Cochin', 400, 40, 36, 10, 3, 5, 20, 64, 2],
        ['Snell Roundhand', 400, 40, 38, 13, 3, 5, 20, 64, 2]
    ] as const)(
        'uses the automatic Gecko rule of %s %i at %ipx (ascent %i, descent %i, underscore %f)',
        (family, fontWeight, size, ascent, descent, top, bottom, width, y, thickness) => {
            const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
            try {
                const fillRect = vi.fn();
                const measureText = vi.fn(() => ({
                    width,
                    fontBoundingBoxAscent: ascent,
                    fontBoundingBoxDescent: descent,
                    emHeightDescent: (size * descent) / (ascent + descent),
                    actualBoundingBoxAscent: -top,
                    actualBoundingBoxDescent: bottom
                }));
                const ctx = {
                    font: size + 'px ' + family,
                    measureText,
                    fillRect
                } as unknown as CanvasRenderingContext2D;
                const renderer = new TextDecorationRenderer(ctx);
                const run = styles({
                    fontSize: { number: size },
                    fontFamily: [family],
                    fontWeight,
                    textUnderlineOffset: 'auto',
                    textUnderlinePosition: 'auto',
                    textDecorationThickness: 'auto',
                    textDecorationLine: [TEXT_DECORATION_LINE.UNDERLINE, TEXT_DECORATION_LINE.OVERLINE]
                });
                const bounds = new Bounds(0, 60 - ascent, 100, ascent + descent);
                renderer.render(bounds, run as never, ascent);
                renderer.render(bounds, run as never, ascent);
                expect(fillRect).toHaveBeenCalledWith(0, y, 100, thickness);
                expect(fillRect.mock.calls.map((args) => args[3])).toEqual(Array(4).fill(thickness));
                expect(measureText).toHaveBeenCalledOnce();
            } finally {
                model.mockRestore();
            }
        }
    );

    it.each([
        [16, 15, 4, 57, 74, 63],
        [22, 20, 5, 55, 76, 63],
        [30, 28, 7, 51, 81, 62]
    ] as const)(
        'snaps the physical Gecko baseline and font stroke at %ipx',
        (size, ascent, descent, under, over, strike) => {
            const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
            try {
                const fillRect = vi.fn();
                const ctx = {
                    save: vi.fn(),
                    restore: vi.fn(),
                    transform: vi.fn(),
                    fillRect,
                    measureText: () => ({
                        fontBoundingBoxAscent: ascent,
                        fontBoundingBoxDescent: descent,
                        actualBoundingBoxAscent: 0,
                        actualBoundingBoxDescent: 1
                    })
                } as unknown as CanvasRenderingContext2D;
                const run = styles({
                    writingMode: WRITING_MODE.SIDEWAYS_RL,
                    fontSize: { number: size },
                    fontFamily: ['Arial'],
                    textUnderlinePosition: 'auto',
                    textDecorationThickness: 2,
                    textDecorationLine: [
                        TEXT_DECORATION_LINE.UNDERLINE,
                        TEXT_DECORATION_LINE.OVERLINE,
                        TEXT_DECORATION_LINE.LINE_THROUGH
                    ]
                });
                const width = ascent + descent;
                new TextDecorationRenderer(ctx).render(new Bounds(65 - width / 2, 0, width, 50), run as never, ascent);
                expect(fillRect.mock.calls).toEqual([under, over, strike].map((x) => [0, -x - 2, 50, 2]));
            } finally {
                model.mockRestore();
            }
        }
    );

    it.each([
        [WRITING_MODE.VERTICAL_RL, 25.015625, -47, -82.5, -63.5],
        [WRITING_MODE.SIDEWAYS_RL, 25.015625, -53.5, -81.5, -63.5],
        [WRITING_MODE.SIDEWAYS_LR, 25.0234375, 76.5, 48.5, 66.5]
    ] as const)(
        'snaps fractional WebKit columns in physical coordinates (mode %i)',
        (writingMode, top, under, over, strike) => {
            const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            try {
                const fillRect = vi.fn();
                const ctx = {
                    save: vi.fn(),
                    restore: vi.fn(),
                    transform: vi.fn(),
                    fillRect
                } as unknown as CanvasRenderingContext2D;
                const run = styles({
                    writingMode,
                    fontSize: { number: 30 },
                    textDecorationThickness: 2,
                    textDecorationLine: [
                        TEXT_DECORATION_LINE.UNDERLINE,
                        TEXT_DECORATION_LINE.OVERLINE,
                        TEXT_DECORATION_LINE.LINE_THROUGH
                    ]
                });
                const box = new Bounds(48.2421875, top, 33.515625, 99.9609375);
                new TextDecorationRenderer(ctx, 2).render(box, run as never, 27.158203125);
                expect(fillRect.mock.calls.map((args) => args[1])).toEqual([under, over, strike]);
            } finally {
                model.mockRestore();
            }
        }
    );

    it.each([
        [WRITING_MODE.VERTICAL_RL, 1, 49, 53],
        [WRITING_MODE.VERTICAL_RL, 2, 48.5, 53.5],
        [WRITING_MODE.SIDEWAYS_LR, 1, -102, 53],
        [WRITING_MODE.SIDEWAYS_LR, 2, -102, 53.5]
    ] as const)(
        'snaps WebKit column %i start and advance independently at %ix',
        (writingMode, scale, start, length) => {
            const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            const skia = vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(true);
            try {
                const fillRect = vi.fn();
                const ctx = {
                    save: vi.fn(),
                    restore: vi.fn(),
                    transform: vi.fn(),
                    fillRect
                } as unknown as CanvasRenderingContext2D;
                const run = styles({ writingMode, textDecorationThickness: 2 });
                new TextDecorationRenderer(ctx, scale).render(
                    new Bounds(56.5, 48.34375, 17, 53.3125),
                    run as never,
                    14
                );
                expect(fillRect).toHaveBeenCalledWith(start, expect.any(Number), length, 2);
            } finally {
                skia.mockRestore();
                model.mockRestore();
            }
        }
    );

    it.each([
        [false, 'Arial', 22, 25],
        [true, 'Arial', 22, 23],
        [false, "'Times New Roman'", 21, 24],
        [true, "'Liberation Serif'", 21, 22],
        [false, "'Courier New'", 20, 26],
        [false, 'Monaco', 24, 25],
        [true, "'Liberation Mono'", 20, 25],
        [false, 'system-ui', 23, 27],
        [true, 'Arial', 22, 22, 700],
        [true, "'Liberation Serif'", 21, 21, 700],
        [true, "'Courier New'", 20, 23, 700]
    ] as const)(
        'uses the WebKit from-font offset (Skia=%s, family=%s)',
        (skia, family, ascent, expected, fontWeight: number = 400) => {
            const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            const raster = vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(skia);
            try {
                const fillRect = vi.fn();
                const ctx = {
                    save: vi.fn(),
                    restore: vi.fn(),
                    transform: vi.fn(),
                    fillRect
                } as unknown as CanvasRenderingContext2D;
                const run = styles({
                    writingMode: WRITING_MODE.VERTICAL_RL,
                    fontSize: { number: 24 },
                    fontFamily: [family],
                    fontWeight,
                    textUnderlinePosition: 'from-font',
                    textDecorationThickness: 2
                });
                new TextDecorationRenderer(ctx).render(new Bounds(40, 20, 27, 50), run as never, ascent);
                expect(fillRect).toHaveBeenCalledWith(20, expected - 67, 50, 2);
            } finally {
                raster.mockRestore();
                model.mockRestore();
            }
        }
    );

    it.each([
        ['blink', 'under', undefined, -51],
        ['blink', 'under right', 5, -46],
        ['blink', 'under left', -4, -55],
        ['gecko', 'under', undefined, -50],
        ['gecko', 'under right', 5, -46],
        ['gecko', 'under left', -4, -55]
    ] as const)('keeps sideways %s %s below the run at offset %s', (model, position, offset, expected) => {
        const paint = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
        try {
            const fillRect = vi.fn();
            const ctx = {
                save: vi.fn(),
                restore: vi.fn(),
                transform: vi.fn(),
                fillRect,
                measureText: () => ({
                    actualBoundingBoxAscent: -2.4,
                    actualBoundingBoxDescent: 4.8,
                    fontBoundingBoxAscent: 22,
                    fontBoundingBoxDescent: 6
                })
            } as unknown as CanvasRenderingContext2D;
            const run = styles({
                writingMode: WRITING_MODE.SIDEWAYS_RL,
                fontSize: { number: 24 },
                fontFamily: ['Arial'],
                textUnderlinePosition: position,
                textUnderlineOffset: offset,
                textDecorationThickness: 2
            });
            new TextDecorationRenderer(ctx).render(new Bounds(51, 7, 28, 50), run as never, 22);
            expect(fillRect).toHaveBeenCalledWith(7, expected, 50, 2);
        } finally {
            paint.mockRestore();
        }
    });

    it.each([
        ['blink', false, 'under', 5, 94],
        ['blink', false, 'from-font', 0, 86],
        ['gecko', true, 'under', 5, 94],
        ['gecko', true, 'from-font', -4, 80],
        ['gecko', false, 'from-font', 5, 91],
        ['webkit', false, 'under', 5, 95],
        ['webkit', false, 'from-font', 0, 86]
    ] as const)('uses horizontal %s (hinted=%s) %s with a %ipx offset', (model, hinted, position, offset, y) => {
        const paint = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
        const backend = vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(false);
        try {
            const fillRect = vi.fn();
            const measureText = vi.fn(() => ({
                actualBoundingBoxAscent: hinted ? -3 : -3.25,
                actualBoundingBoxDescent: hinted ? 5 : 4.75,
                fontBoundingBoxAscent: 22,
                fontBoundingBoxDescent: 6
            }));
            const run = styles({
                fontFamily: ['Arial'],
                fontSize: { number: 24 },
                textUnderlinePosition: position,
                textUnderlineOffset: offset,
                textDecorationThickness: 2
            });
            const renderer = new TextDecorationRenderer({
                fillRect,
                measureText
            } as unknown as CanvasRenderingContext2D);
            for (let i = 0; i < 2; i++) renderer.render(new Bounds(0, 61, 100, 28), run as never, 22);
            expect(fillRect).toHaveBeenCalledWith(0, y, 100, 2);
            expect(measureText.mock.calls.length).toBeLessThanOrEqual(1);
        } finally {
            paint.mockRestore();
            backend.mockRestore();
        }
    });

    it('uses the bold thickness for a Gecko underline below the font box', () => {
        const paint = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        try {
            const fillRect = vi.fn();
            const ctx = {
                fillRect,
                measureText: () => ({
                    actualBoundingBoxAscent: -4,
                    actualBoundingBoxDescent: 6,
                    fontBoundingBoxAscent: 29,
                    fontBoundingBoxDescent: 7
                })
            } as unknown as CanvasRenderingContext2D;
            const run = styles({
                fontSize: { number: 32 },
                fontWeight: 700,
                fontFamily: ['Arial'],
                textUnderlinePosition: 'under',
                textDecorationThickness: 'auto'
            });
            new TextDecorationRenderer(ctx).render(new Bounds(0, 0, 100, 36), run as never, 29);
            expect(fillRect).toHaveBeenCalledWith(0, 36, 100, 3);
        } finally {
            paint.mockRestore();
        }
    });

    it.each([
        ['zh', 'auto', -48],
        ['ja-JP', 'auto', -86],
        ['KO', 'left', -48],
        ['en', 'under right', -86]
    ] as const)('sets the vertical underline side for %s with %s', (language, position, edge) => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        try {
            const fillRect = vi.fn();
            const ctx = {
                fillRect,
                save: vi.fn(),
                restore: vi.fn(),
                transform: vi.fn()
            } as unknown as CanvasRenderingContext2D;
            const run = styles({
                fontSize: { number: 24 },
                textDecorationThickness: 2,
                textUnderlineOffset: 5,
                language,
                textUnderlinePosition: position,
                writingMode: WRITING_MODE.VERTICAL_RL
            });
            new TextDecorationRenderer(ctx).render(new Bounds(52, 7, 27, 40), run as never, 22);
            expect(ctx.transform).toHaveBeenCalledWith(0, 1, -1, 0, 0, 0);
            expect(fillRect).toHaveBeenCalledWith(7, edge, 40, 2);
            expect(ctx.restore).toHaveBeenCalledOnce();
        } finally {
            model.mockRestore();
        }
    });

    it.each([
        [true, 147],
        [false, 146.5]
    ] as const)('uses the decorating font for a nested WebKit overline (Skia=%s)', (skia, expected) => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const raster = vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(skia);
        try {
            const fillRect = vi.fn();
            const ctx = { fillRect, save: vi.fn(), restore: vi.fn() } as unknown as CanvasRenderingContext2D;
            const measure = vi.fn(() => 14);
            const renderer = new TextDecorationRenderer(ctx, 2, measure);
            const parent = styles({
                fontFamily: ['Arial'],
                textDecorationLine: [TEXT_DECORATION_LINE.OVERLINE],
                textDecorationThickness: 4
            });
            const child = styles({
                fontFamily: ['Arial'],
                fontSize: { number: 40 },
                display: DISPLAY.INLINE,
                decorationParent: parent,
                textDecorationLine: []
            });
            for (let i = 0; i < 2; i++) renderer.render(new Bounds(0, 128, 80, 44), child as never, 36);
            expect(fillRect).toHaveBeenCalledWith(0, expected, 80, 4);
            expect(measure).toHaveBeenCalledTimes(skia ? 1 : 0);
        } finally {
            raster.mockRestore();
            model.mockRestore();
        }
    });

    it.each([
        [40, true, 'auto', 50, 2],
        [40, false, 'auto', 50, 1],
        [40, true, 'from-font', 50, 1],
        [52, true, 'auto', 46, 3],
        [52, false, 'auto', 47, 2],
        [80, true, 'auto', 39, 4],
        [32, true, 'auto', 53, 2, 'Times New Roman'],
        [64, false, 'auto', 43, 3, 'Arial'],
        [40, false, 'auto', 47, 2, 'Verdana'],
        [40, false, 'auto', 45, 4, 'Verdana', 700],
        [60, false, 'auto', 53, 1, 'Monaco'],
        [60, false, 'auto', 41, 4, 'system-ui', 500]
    ] as const)(
        'positions a %ipx Gecko strike (hinted=%s, thickness=%s, y=%i, width=%i)',
        (size, hinted, value, y, width, family: string = 'sans-serif', fontWeight: number = 400) => {
            const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
            try {
                const fillRect = vi.fn();
                const measureText = vi.fn(() => ({
                    actualBoundingBoxAscent: hinted ? -5 : family === 'system-ui' ? -(size * 100) / 2048 : -5.4,
                    actualBoundingBoxDescent: hinted ? 8 : 7.95
                }));
                const ctx = {
                    font: size + 'px ' + family,
                    measureText,
                    fillRect
                } as unknown as CanvasRenderingContext2D;
                const renderer = new TextDecorationRenderer(ctx);
                const line = styles({
                    textDecorationLine: [TEXT_DECORATION_LINE.LINE_THROUGH],
                    textDecorationThickness: value,
                    fontFamily: [family],
                    fontWeight,
                    fontSize: { number: size }
                });
                const bounds = new Bounds(12, 0, 120, 90);
                renderer.render(bounds, line as never, 60);
                renderer.render(bounds, line as never, 60);
                expect(fillRect).toHaveBeenCalledWith(12, y, 120, width);
                expect(measureText).toHaveBeenCalledTimes(value === 'auto' ? 1 : 0);
            } finally {
                model.mockRestore();
            }
        }
    );

    it('keeps alternating decoration probes separate by language, typeface and renderer', () => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        try {
            let top = 0;
            const fillRect = vi.fn();
            const measureText = vi.fn(() => ({
                actualBoundingBoxAscent: -top,
                actualBoundingBoxDescent: top + 2,
                fontBoundingBoxAscent: 36,
                fontBoundingBoxDescent: 16
            }));
            const ctx = { font: '', measureText, fillRect } as unknown as CanvasRenderingContext2D;
            const box = new Bounds(0, 0, 80, 52);
            const draw = (renderer: TextDecorationRenderer, family: string, language: string, offset: number) => {
                ctx.font = '40px ' + family;
                top = offset;
                const run = styles({
                    language,
                    fontFamily: [family],
                    fontSize: { number: 40 },
                    textDecorationThickness: 'auto',
                    textUnderlinePosition: 'auto'
                });
                renderer.render(box, run as never, 36);
                expect(fillRect).toHaveBeenLastCalledWith(0, 36 + offset, 80, 2);
            };
            const first = new TextDecorationRenderer(ctx);
            for (let i = 0; i < 3; i++) {
                draw(first, 'serif', 'ja', 9);
                draw(first, 'serif', 'zh', 10);
                draw(first, 'sans-serif', 'zh', 11);
            }
            draw(new TextDecorationRenderer(ctx), 'serif', 'ja', 12);
            expect(measureText).toHaveBeenCalledTimes(4);
        } finally {
            model.mockRestore();
        }
    });

    it('bounds decoration probes and reuses a continuous run even after the cap', () => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        try {
            const measureText = vi.fn(() => ({ fontBoundingBoxAscent: 12, fontBoundingBoxDescent: 4 }));
            const ctx = { font: '', measureText, fillRect: vi.fn() } as unknown as CanvasRenderingContext2D;
            const renderer = new TextDecorationRenderer(ctx);
            const box = new Bounds(0, 0, 80, 16);
            const draw = (face: number) => {
                ctx.font = '16px face' + face;
                const run = styles({ fontFamily: ['face' + face], textDecorationThickness: 'auto' });
                renderer.render(box, run as never, 12);
            };
            for (let i = 0; i < 34; i++) draw(i);
            draw(33);
            draw(0);
            expect(measureText).toHaveBeenCalledTimes(34);
            draw(32);
            expect(measureText).toHaveBeenCalledTimes(35);
        } finally {
            model.mockRestore();
        }
    });

    it('reuses one Gecko probe for different rules and keeps the font-specific widths separate', () => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        try {
            const measureText = vi.fn(() => ({
                actualBoundingBoxAscent: -5.41,
                actualBoundingBoxDescent: 7.95,
                fontBoundingBoxAscent: 37,
                fontBoundingBoxDescent: 9
            }));
            const fillRect = vi.fn();
            const ctx = { font: '40px Arial', measureText, fillRect } as unknown as CanvasRenderingContext2D;
            const renderer = new TextDecorationRenderer(ctx);
            const box = new Bounds(0, 23, 80, 46);
            for (const line of [TEXT_DECORATION_LINE.LINE_THROUGH, TEXT_DECORATION_LINE.UNDERLINE]) {
                const run = styles({
                    textDecorationLine: [line],
                    textDecorationThickness: 'auto',
                    textUnderlinePosition: 'auto',
                    fontFamily: ['Arial'],
                    fontWeight: 400,
                    fontSize: { number: 40 }
                });
                renderer.render(box, run as never, 37);
            }
            expect(fillRect.mock.calls).toEqual([
                [0, 50, 80, 1],
                [0, 64, 80, 2]
            ]);
            expect(measureText).toHaveBeenCalledOnce();
        } finally {
            model.mockRestore();
        }
    });

    it('places a half-em underline inside a deep Gecko descent and respects an explicit offset', () => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        try {
            const fillRect = vi.fn();
            const measureText = vi.fn(() => ({
                width: 20,
                fontBoundingBoxDescent: 12,
                emHeightDescent: 9.4,
                actualBoundingBoxAscent: -3,
                actualBoundingBoxDescent: 5
            }));
            const ctx = { font: '40px sans-serif', measureText, fillRect } as unknown as CanvasRenderingContext2D;
            const renderer = new TextDecorationRenderer(ctx);
            const box = new Bounds(0, 0, 100, 80);
            const fontSize = { number: 40 };
            renderer.render(box, styles({ fontSize }) as never, 48);
            expect(fillRect).toHaveBeenLastCalledWith(0, 57, 100, 1);
            renderer.render(box, styles({ fontSize, textUnderlineOffset: 3 }) as never, 48);
            expect(fillRect).toHaveBeenLastCalledWith(0, 51, 100, 1);
            expect(measureText).toHaveBeenCalledOnce();
        } finally {
            model.mockRestore();
        }
    });

    it('uses a low underscore only when the entire rule sits in the lower half of the Gecko descent', () => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        try {
            const fillRect = vi.fn();
            const measureText = vi.fn(() => ({
                fontBoundingBoxDescent: 20,
                actualBoundingBoxAscent: -14,
                actualBoundingBoxDescent: 16.5
            }));
            const ctx = { font: '60px monospace', measureText, fillRect } as unknown as CanvasRenderingContext2D;
            const renderer = new TextDecorationRenderer(ctx);
            const box = new Bounds(12, 0, 120, 80);
            const fontSize = { number: 60 };
            const line = styles({ fontSize });
            renderer.render(box, line as never, 50);
            renderer.render(box, line as never, 50);
            expect(fillRect).toHaveBeenCalledWith(12, 64, 120, 2);
            expect(measureText).toHaveBeenCalledTimes(1);
            renderer.render(box, styles({ fontSize, textUnderlineOffset: 0, textDecorationThickness: 5 }) as never, 50);
            expect(fillRect).toHaveBeenLastCalledWith(12, 50, 120, 5);
            ctx.font = '60px serif';
            measureText.mockReturnValue({
                fontBoundingBoxDescent: 12,
                actualBoundingBoxAscent: -4,
                actualBoundingBoxDescent: 7
            });
            renderer.render(box, line as never, 50);
            expect(fillRect).toHaveBeenLastCalledWith(12, 56, 120, 3);
            expect(measureText).toHaveBeenCalledTimes(2);
        } finally {
            model.mockRestore();
        }
    });

    it.each([0, -3, 4])('measures %spx of underline offset from the glyph baseline', (offset) => {
        const ctx = { fillRect: vi.fn() } as unknown as CanvasRenderingContext2D;
        new TextDecorationRenderer(ctx).render(
            new Bounds(10, 2, 80, 47),
            styles({ textDecorationThickness: 3, textUnderlineOffset: offset }) as never,
            35
        );
        expect(ctx.fillRect).toHaveBeenCalledWith(10, 37 + offset, 80, 3);
    });

    it.each([
        [32, 22, 29, 'auto', 125, 6],
        [18, 24, 16, 2, 104, 6],
        [31, 16.5, 28, 3.5, 103, 11]
    ] as const)(
        'snaps the %ipx WebKit strike at y=%f after mapping the origin to a 3x device',
        (size, top, ascent, value, y, width) => {
            const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            try {
                const fillRect = vi.fn();
                const ctx = { fillRect } as unknown as CanvasRenderingContext2D;
                const run = styles({
                    fontSize: { number: size },
                    textDecorationThickness: value,
                    textDecorationLine: [TEXT_DECORATION_LINE.LINE_THROUGH]
                });
                new TextDecorationRenderer(ctx, 3).render(new Bounds(0, top, 90, 36), run as never, ascent);
                expect(fillRect).toHaveBeenCalledWith(0, y / 3, 90, width / 3);
            } finally {
                model.mockRestore();
            }
        }
    );

    it('keeps the subpixel WebKit strike origin and the period of a full wave', () => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        try {
            const moveTo = vi.fn();
            const bezierCurveTo = vi.fn();
            const ctx = {
                save: vi.fn(),
                restore: vi.fn(),
                beginPath: vi.fn(),
                rect: vi.fn(),
                clip: vi.fn(),
                setLineDash: vi.fn(),
                stroke: vi.fn(),
                moveTo,
                bezierCurveTo
            } as unknown as CanvasRenderingContext2D;
            const run = styles({
                fontSize: { number: 36 },
                textDecorationThickness: 2,
                textDecorationStyle: TEXT_DECORATION_STYLE.WAVY,
                textDecorationLine: [TEXT_DECORATION_LINE.LINE_THROUGH]
            });
            new TextDecorationRenderer(ctx).render(new Bounds(8, 5.25, 32, 40), run as never, 30);
            expect(moveTo).toHaveBeenCalledWith(8, 25.75);
            expect(bezierCurveTo).toHaveBeenCalledTimes(2);
            expect(bezierCurveTo).toHaveBeenNthCalledWith(1, 16, 29.125, 16, 22.375, 24, 25.75);
        } finally {
            model.mockRestore();
        }
    });

    it.each([0, -1, 1e-10])('bounds wave construction at %s px thickness', (thickness) => {
        let curves = 0;
        const ctx = {
            save() {},
            restore() {},
            beginPath() {},
            moveTo() {},
            rect() {},
            clip() {},
            setLineDash() {},
            stroke() {},
            bezierCurveTo() {
                if (++curves > 15) throw new Error('wave did not advance');
            }
        } as unknown as CanvasRenderingContext2D;
        new TextDecorationRenderer(ctx).render(
            new Bounds(0, 0, 100, 20),
            styles({ textDecorationThickness: thickness, textDecorationStyle: TEXT_DECORATION_STYLE.WAVY }) as never,
            15
        );
        // A one-pixel Blink wave has one cubic per seven CSS pixels.
        expect(curves).toBe(thickness > 0 ? 15 : 0);
    });

    it.each([false, true])(
        'limits a cropped wave to the visible periods without resetting phase (shadow %s)',
        (shadow) => {
            const start = vi.fn();
            const end = vi.fn();
            const shift = shadow ? 500000 : 0;
            const ctx = {
                canvas: { width: 150, height: 60 },
                getTransform: () => ({ a: 2, b: 0, c: 0, d: 2, e: -100000 - shift, f: 0 }),
                shadowOffsetX: shift,
                shadowOffsetY: 0,
                shadowBlur: shadow ? 8 : 0,
                save() {},
                restore() {},
                beginPath() {},
                rect() {},
                clip() {},
                setLineDash() {},
                stroke() {},
                moveTo: start,
                bezierCurveTo: end
            } as unknown as CanvasRenderingContext2D;
            new TextDecorationRenderer(ctx, 2).render(
                new Bounds(3, 0, 200000, 20),
                styles({ textDecorationThickness: 1, textDecorationStyle: TEXT_DECORATION_STYLE.WAVY }) as never,
                15,
                shadow ? 'shadow' : 'below'
            );
            const left = start.mock.calls[0]![0];
            const right = end.mock.calls.at(-1)![4];
            expect((left - 3) % 7).toBe(0);
            expect(left).toBeLessThanOrEqual(shadow ? 49988 : 50000);
            expect(right).toBeGreaterThanOrEqual(shadow ? 50087 : 50075);
            expect(end.mock.calls.length).toBeLessThan(30);
        }
    );

    it('keeps a transparent decoration colour instead of falling back to the text colour', () => {
        // Color is a number and transparent is 0x00000000 — the old `||`
        // fallback treated it as missing and painted the underline red.
        const ctx = {
            fillStyle: '',
            fillRect: vi.fn(),
            save: vi.fn(),
            restore: vi.fn()
        } as unknown as CanvasRenderingContext2D;
        new TextDecorationRenderer(ctx).render(
            new Bounds(0, 0, 100, 20),
            styles({ textDecorationColor: 0 }) as never,
            15
        );

        expect(ctx.fillStyle).toBe('rgba(0,0,0,0)');
    });

    it('falls back to the text colour only when the decoration colour is undefined', () => {
        const ctx = {
            fillStyle: '',
            fillRect: vi.fn()
        } as unknown as CanvasRenderingContext2D;
        new TextDecorationRenderer(ctx).render(
            new Bounds(0, 0, 100, 20),
            styles({ textDecorationColor: undefined }) as never,
            15
        );

        expect(ctx.fillStyle).toBe('rgb(255,0,0)');
    });
});
