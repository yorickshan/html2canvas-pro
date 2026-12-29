import { describe, expect, it, vi } from 'vitest';
import { TextRenderer, type TextRendererDependencies } from '../text-renderer';
import { TextBounds } from '../../../css/layout/text';
import { TextContainer } from '../../../dom/text-container';
import { CSSParsedDeclaration } from '../../../css';
import { resolveBorderImageOutset, resolveBorderImageWidths } from '../border-image-renderer';
import { Bounds } from '../../../css/layout/bounds';
import { FEATURES } from '../../../core/features';
import { FONT_VARIANT_LIGATURES } from '../../../css/property-descriptors/font-variant-ligatures';

const createMockCtx = () => {
    return {
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        font: '16px Arial',
        textAlign: 'left',
        textBaseline: 'alphabetic',
        direction: 'ltr',
        canvas: { ownerDocument: null },
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        closePath: vi.fn(),
        arc: vi.fn(),
        ellipse: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        fillText: vi.fn(),
        measureText: vi.fn(() => ({ width: 10 }))
    } as unknown as CanvasRenderingContext2D & Record<string, ReturnType<typeof vi.fn>>;
};

const createDeps = (ctx: CanvasRenderingContext2D): TextRendererDependencies => ({
    ctx,
    options: { scale: 1 }
});

const createStyles = (overrides: Record<string, unknown>): CSSParsedDeclaration =>
    ({
        fontSize: { number: 16 },
        fontVariant: [],
        fontFamily: ['Arial'],
        fontWeight: 'normal',
        fontStyle: 'normal',
        webkitTextStrokeWidth: 0,
        color: 0x000000ff,
        letterSpacing: 0,
        writingMode: 0,
        direction: 'ltr',
        textEmphasisStyle: null,
        textEmphasisColor: null,
        textEmphasisPosition: { over: true, right: true },
        textShadow: [],
        textDecorationLine: [],
        paintOrder: [0],
        ...overrides
    }) as unknown as CSSParsedDeclaration;

const createText = (value: string): TextContainer =>
    ({
        text: value,
        textBounds: [new TextBounds(value, new Bounds(0, 0, value.length * 10, 20))]
    }) as unknown as TextContainer;

describe('text-emphasis rendering', () => {
    it('draws a filled mark per grapheme cluster', async () => {
        const ctx = createMockCtx();
        const renderer = new TextRenderer(createDeps(ctx));
        await renderer.renderTextNode(
            createText('ab'),
            createStyles({ textEmphasisStyle: { fill: true, shape: 'circle' } })
        );
        // one fill per grapheme cluster plus one for the text itself
        expect((ctx.fill as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThanOrEqual(2);
        expect(ctx.arc).toHaveBeenCalled();
    });

    it('draws open marks with strokes', async () => {
        const ctx = createMockCtx();
        const renderer = new TextRenderer(createDeps(ctx));
        await renderer.renderTextNode(
            createText('ab'),
            createStyles({ textEmphasisStyle: { fill: false, shape: 'dot' } })
        );
        expect((ctx.stroke as ReturnType<typeof vi.fn>).mock.calls.length).toBeGreaterThanOrEqual(2);
    });

    it('draws the custom string instead of a shape', async () => {
        const ctx = createMockCtx();
        const renderer = new TextRenderer(createDeps(ctx));
        await renderer.renderTextNode(createText('ab'), createStyles({ textEmphasisStyle: '★' }));
        const stringCalls = (ctx.fillText as ReturnType<typeof vi.fn>).mock.calls.filter(
            (call: unknown[]) => call[0] === '★'
        );
        expect(stringCalls.length).toBe(2); // one mark per grapheme cluster
    });

    it('halves only the font size for custom marks and preserves weight, style and family', () => {
        const ctx = createMockCtx();
        const fonts: string[] = [];
        vi.mocked(ctx.fillText).mockImplementation((text) => {
            if (text === 'H') fonts.push(ctx.font);
        });
        const renderer = new TextRenderer(createDeps(ctx));
        renderer.renderTextNode(
            createText('ab'),
            createStyles({
                textEmphasisStyle: 'H',
                fontStyle: 'italic',
                fontWeight: 700,
                fontFamily: ['"A 123px font"']
            })
        );
        expect(fonts).toHaveLength(2);
        for (const font of fonts) expect(font).toMatch(/^italic\s+700 8px "A 123px font"$/);
    });

    it('omits separators and punctuation without losing their advances or splitting clusters', () => {
        const ctx = createMockCtx();
        const renderer = new TextRenderer(createDeps(ctx));
        renderer.renderTextNode(createText('中，e\u0301。　👩‍🔬!\u200d@'), createStyles({ textEmphasisStyle: 'H' }));
        const marks = vi.mocked(ctx.fillText).mock.calls.filter(([text]) => text === 'H');
        expect(marks.map(([, x]) => x)).toEqual([5, 25, 55, 75]);
    });

    it('keeps the punctuation exceptions and their compatibility forms', () => {
        const ctx = createMockCtx();
        const renderer = new TextRenderer(createDeps(ctx));
        const exceptions = '#%&@§¶؉؊٪‰‱⁊⁋⁓〽﹟﹠﹪﹫＃％＆＠';
        renderer.renderTextNode(
            createText(exceptions + '、。！？…・＊'),
            createStyles({ textEmphasisStyle: { fill: true, shape: 'dot' } })
        );
        expect(ctx.fill).toHaveBeenCalledTimes(exceptions.length);
    });

    it.each([
        ['over', -0.5],
        ['under', 23.5]
    ] as const)('centres a Gecko mark %s the measured run and trims both font boxes', (side, y) => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        try {
            const ctx = createMockCtx();
            vi.mocked(ctx.measureText).mockImplementation(
                (value) =>
                    (value === '◎'
                        ? { width: 7, fontBoundingBoxAscent: 6, fontBoundingBoxDescent: 3 }
                        : { width: 10, fontBoundingBoxAscent: 13, fontBoundingBoxDescent: 4 }) as TextMetrics
            );
            const text = createText('中');
            text.textBounds[0] = new TextBounds('中', new Bounds(7, 0, 22, 20));
            new TextRenderer(createDeps(ctx)).renderTextNode(
                text,
                createStyles({
                    textEmphasisStyle: { fill: false, shape: 'double-circle' },
                    textEmphasisPosition: { over: side === 'over', right: true }
                })
            );
            expect(ctx.fillText).toHaveBeenCalledWith('◎', 14.5, y);
            expect(ctx.measureText).not.toHaveBeenCalledWith('中');
        } finally {
            model.mockRestore();
        }
    });

    it('uses the full tab stop when Gecko attaches a combining mark to a tab', () => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        try {
            const ctx = createMockCtx();
            vi.mocked(ctx.measureText).mockReturnValue({
                width: 8,
                fontBoundingBoxAscent: 7,
                fontBoundingBoxDescent: 2
            } as TextMetrics);
            const text = createText('\t\ufe0f');
            text.textBounds[0] = new TextBounds(text.text, new Bounds(12, 0, 64, 20));
            new TextRenderer(createDeps(ctx)).renderTextNode(text, createStyles({ textEmphasisStyle: 'H' }));
            expect(ctx.fillText).toHaveBeenCalledWith('H', 40, 0.5);
        } finally {
            model.mockRestore();
        }
    });

    it.each([
        ['fi', 5, [6, 14]],
        ['fi', 8, [2, 10]],
        ['لا', 8, [6, -2]]
    ] as const)('uses the shaped advance in %s when the second isolated letter is %ipx', (value, second, origins) => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        try {
            const ctx = createMockCtx();
            vi.mocked(ctx.measureText).mockImplementation(
                (text) =>
                    ({
                        width: text === 'H' ? 4 : text === value[1] ? second : 8,
                        fontBoundingBoxAscent: 12,
                        fontBoundingBoxDescent: 4
                    }) as TextMetrics
            );
            const text = createText(value);
            text.textBounds[0]!.emphasis = Array.from(value, (letter, i) => ({
                text: letter,
                center: value === 'لا' ? 12 - i * 8 : 4 + i * 8,
                width: 8
            }));
            new TextRenderer(createDeps(ctx)).renderTextNode(text, createStyles({ textEmphasisStyle: 'H' }));
            expect(
                vi
                    .mocked(ctx.fillText)
                    .mock.calls.filter(([s]) => s === 'H')
                    .map(([, x]) => x)
            ).toEqual(origins);
        } finally {
            model.mockRestore();
        }
    });

    it.each([
        ['ff', 16, FONT_VARIANT_LIGATURES.NORMAL, [6, 14]],
        ['ff', 18, FONT_VARIANT_LIGATURES.NORMAL, [2, 10]],
        ['ff', 16, FONT_VARIANT_LIGATURES.NONE, [2, 10]],
        ['ffi', 16, FONT_VARIANT_LIGATURES.NO_COMMON_LIGATURES, [2, 10, 18]],
        ['ffi', 16, FONT_VARIANT_LIGATURES.NORMAL, [10, 22, 22]],
        ['ffl', 16, FONT_VARIANT_LIGATURES.NORMAL, [10, 22, 22]]
    ] as const)('uses the unkerned ff advance in %s (%ipx, ligatures %i)', (value, pair, ligatures, origins) => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        try {
            const ctx = createMockCtx();
            ctx.fontKerning = 'normal';
            vi.mocked(ctx.measureText).mockImplementation(
                (text) =>
                    ({
                        width: text === 'H' ? 4 : text === 'ff' ? (ctx.fontKerning === 'none' ? pair : 16) : 9,
                        fontBoundingBoxAscent: 12,
                        fontBoundingBoxDescent: 4
                    }) as TextMetrics
            );
            const text = createText(value);
            text.textBounds[0]!.emphasis = Array.from(value, (letter, i) => ({
                text: letter,
                center: 4 + i * 8,
                width: 8
            }));
            new TextRenderer(createDeps(ctx)).renderTextNode(
                text,
                createStyles({ textEmphasisStyle: 'H', fontKerning: 'normal', fontVariantLigatures: ligatures })
            );
            const marks = vi.mocked(ctx.fillText).mock.calls.filter(([t]) => t === 'H');
            expect(marks.map(([, x]) => x)).toEqual(origins);
            expect(ctx.fontKerning).toBe('normal');
        } finally {
            model.mockRestore();
        }
    });

    it('retains an exact half layout unit across the float positions of a Gecko ligature', () => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        try {
            const ctx = createMockCtx();
            vi.mocked(ctx.measureText).mockReturnValue({
                width: 6.95,
                fontBoundingBoxAscent: 12,
                fontBoundingBoxDescent: 4
            } as TextMetrics);
            const text = createText('لا');
            const run = new TextBounds(text.text, new Bounds(512.0999755859375, 0, 13.666656494140625, 20));
            run.emphasis = [
                { text: 'ل', center: 10.250038146972656, width: 6.8333282470703125 },
                { text: 'ا', center: 3.4166641235351562, width: 6.8333282470703125 }
            ];
            text.textBounds[0] = run;
            new TextRenderer(createDeps(ctx)).renderTextNode(text, createStyles({ textEmphasisStyle: 'H' }));
            const marks = vi.mocked(ctx.fillText).mock.calls.filter(([t]) => t === 'H');
            expect(marks[1]![1]).toBe(508.625);
        } finally {
            model.mockRestore();
        }
    });

    it('keeps the smaller font after unmarked punctuation and restores the canvas if painting fails', () => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        try {
            const ctx = createMockCtx();
            const fonts: string[] = [];
            vi.mocked(ctx.measureText).mockReturnValue({
                width: 8,
                fontBoundingBoxAscent: 7,
                fontBoundingBoxDescent: 2
            } as TextMetrics);
            vi.mocked(ctx.fillText).mockImplementation((text) => {
                if (text !== 'H') return;
                fonts.push(ctx.font);
                if (fonts.length === 2) throw new Error('mark');
            });
            const text = createText('a!');
            text.textBounds.push(new TextBounds('中', new Bounds(20, 0, 16, 20)));
            expect(() =>
                new TextRenderer(createDeps(ctx)).renderTextNode(text, createStyles({ textEmphasisStyle: 'H' }))
            ).toThrow('mark');
            expect(fonts).toHaveLength(2);
            expect(fonts[1]).toMatch(/\b8px\b/);
            expect(ctx.save).toHaveBeenCalled();
            expect(vi.mocked(ctx.restore).mock.calls).toHaveLength(vi.mocked(ctx.save).mock.calls.length);
        } finally {
            model.mockRestore();
        }
    });

    it.each([
        ['blink', 1],
        ['gecko', 2],
        ['webkit', 0]
    ] as const)('handles private use and combining marks on separators in %s', (engine, count) => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(engine);
        try {
            const ctx = createMockCtx();
            new TextRenderer(createDeps(ctx)).renderTextNode(
                createText('\ue000　\u0301!\u0301\u200b'),
                createStyles({ textEmphasisStyle: { fill: true, shape: 'dot' } })
            );
            expect(ctx.fill).toHaveBeenCalledTimes(count);
        } finally {
            model.mockRestore();
        }
    });

    it.each([
        ['blink', 0, 0],
        ['blink', 10, 1],
        ['gecko', 0, 1],
        ['webkit', 0, 0],
        ['webkit', 10, 0]
    ] as const)('handles an isolated combining mark in %s with a %ipx advance', (engine, width, count) => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(engine);
        try {
            const ctx = createMockCtx();
            vi.mocked(ctx.measureText).mockReturnValue({ width } as TextMetrics);
            new TextRenderer(createDeps(ctx)).renderTextNode(
                createText('\u0301'),
                createStyles({ textEmphasisStyle: { fill: true, shape: 'dot' } })
            );
            expect(ctx.fill).toHaveBeenCalledTimes(count);
        } finally {
            model.mockRestore();
        }
    });

    it('distinguishes fixed-width WebKit icons from missing glyphs and empty variant sequences', () => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        try {
            const ctx = createMockCtx();
            vi.mocked(ctx.measureText).mockImplementation(
                (s) =>
                    ({
                        width: 16,
                        actualBoundingBoxAscent:
                            s === '\ue001' || s === '\ue002\u0301' ? 16 : s === 'あ\ufe0f' ? 0 : 22,
                        actualBoundingBoxDescent: s === '\ue001' ? 4 : 0
                    }) as TextMetrics
            );
            new TextRenderer(createDeps(ctx)).renderTextNode(
                createText('\ue001\ue002あ\ufe0f\ue001\ue002\u0301'),
                createStyles({ textEmphasisStyle: 'H' })
            );
            const marks = vi.mocked(ctx.fillText).mock.calls.filter(([text]) => text === 'H');
            expect(marks.map(([, x]) => x)).toEqual([8, 56]);
            expect(vi.mocked(ctx.measureText).mock.calls.filter(([s]) => s === '\u{10fffd}')).toHaveLength(1);
        } finally {
            model.mockRestore();
        }
    });

    it('uses the emphasis colour and falls back to the text colour', async () => {
        const ctx = createMockCtx();
        const renderer = new TextRenderer(createDeps(ctx));
        await renderer.renderTextNode(
            createText('ab'),
            createStyles({ textEmphasisStyle: { fill: true, shape: 'dot' }, textEmphasisColor: 0xff0000ff })
        );
        expect(String(ctx.fillStyle)).toContain('255');
    });

    it('skips marks when style is none', async () => {
        const ctx = createMockCtx();
        const renderer = new TextRenderer(createDeps(ctx));
        await renderer.renderTextNode(createText('ab'), createStyles({ textEmphasisStyle: null }));
        expect(ctx.arc).not.toHaveBeenCalled();
    });

    it.each([
        ['gecko', {}, 0],
        ['gecko', { webkitTextStrokeColor: 0xff }, 1],
        ['gecko', { webkitTextFillColor: 0xff }, 1],
        ['blink', {}, 1],
        ['webkit', {}, 1]
    ] as const)('handles invisible text with a visible mark in %s, %j', (engine, overrides, count) => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(engine);
        try {
            const ctx = createMockCtx();
            new TextRenderer(createDeps(ctx)).renderTextNode(
                createText('T'),
                createStyles({
                    color: 0,
                    webkitTextStrokeColor: 0,
                    textEmphasisStyle: 'H',
                    textEmphasisColor: 0x00ff00ff,
                    ...overrides
                })
            );
            expect(vi.mocked(ctx.fillText).mock.calls.filter(([t]) => t === 'H')).toHaveLength(count);
        } finally {
            model.mockRestore();
        }
    });
});

describe('resolveBorderImageWidths', () => {
    const borders: [number, number, number, number] = [10, 10, 10, 10];
    const area = new Bounds(0, 0, 200, 100);

    it('resolves auto to the border widths', () => {
        const widths = resolveBorderImageWidths(
            { top: { kind: 'auto' }, right: { kind: 'auto' }, bottom: { kind: 'auto' }, left: { kind: 'auto' } },
            borders,
            area
        );
        expect(widths).toEqual([10, 10, 10, 10]);
    });

    it('multiplies numbers by the border widths', () => {
        const widths = resolveBorderImageWidths(
            {
                top: { kind: 'number', value: 2 },
                right: { kind: 'auto' },
                bottom: { kind: 'auto' },
                left: { kind: 'auto' }
            },
            borders,
            area
        );
        expect(widths[0]).toBe(20);
    });

    it('resolves percentages against the area axes', () => {
        const widths = resolveBorderImageWidths(
            {
                top: { kind: 'percentage', value: 50 },
                right: { kind: 'percentage', value: 10 },
                bottom: { kind: 'auto' },
                left: { kind: 'auto' }
            },
            borders,
            area
        );
        expect(widths[0]).toBe(50); // 50% of height 100
        expect(widths[1]).toBe(20); // 10% of width 200
    });

    it('resolves absolute lengths directly', () => {
        const widths = resolveBorderImageWidths(
            {
                top: { kind: 'length', value: 12 },
                right: { kind: 'auto' },
                bottom: { kind: 'auto' },
                left: { kind: 'auto' }
            },
            borders,
            area
        );
        expect(widths[0]).toBe(12);
    });
});

describe('resolveBorderImageOutset', () => {
    const borders: [number, number, number, number] = [10, 10, 10, 10];

    it('resolves lengths and numbers per side', () => {
        const outset = resolveBorderImageOutset(
            {
                top: { kind: 'length', value: 6 },
                right: { kind: 'number', value: 2 },
                bottom: { kind: 'length', value: 0 },
                left: { kind: 'length', value: 0 }
            },
            borders
        );
        expect(outset).toEqual({ top: 6, right: 20, bottom: 0, left: 0 });
    });

    it('defaults to zero outset', () => {
        expect(resolveBorderImageOutset(null, borders)).toEqual({ top: 0, right: 0, bottom: 0, left: 0 });
    });
});
