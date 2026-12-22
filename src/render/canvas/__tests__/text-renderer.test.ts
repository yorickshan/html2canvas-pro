import { ok, strictEqual, deepStrictEqual } from 'assert';
import { TextRenderer, TextRendererDependencies, hasCJKCharacters } from '../text-renderer';
import { Bounds } from '../../../css/layout/bounds';
import { TextBounds } from '../../../css/layout/text';
import { WRITING_MODE } from '../../../css/property-descriptors/writing-mode';

describe('TextRenderer', () => {
    it('should be instantiated', () => {
        const ctx = {
            fillStyle: '',
            font: '',
            save: () => {},
            restore: () => {}
        } as unknown as CanvasRenderingContext2D;

        const deps: TextRendererDependencies = {
            ctx,
            options: { scale: 1 }
        };

        const renderer = new TextRenderer(deps);
        ok(renderer);

        // Test public methods exist
        strictEqual(typeof renderer.renderTextNode, 'function');
        strictEqual(typeof renderer.renderTextWithLetterSpacing, 'function');
        strictEqual(typeof renderer.createFontStyle, 'function');
    });
});

describe('hasCJKCharacters', () => {
    it('should return true for Chinese characters', () => {
        strictEqual(hasCJKCharacters('快照'), true);
        strictEqual(hasCJKCharacters('截图'), true);
        strictEqual(hasCJKCharacters('中文'), true);
    });

    it('should return true for Japanese characters', () => {
        strictEqual(hasCJKCharacters('ひらがな'), true); // Hiragana
        strictEqual(hasCJKCharacters('カタカナ'), true); // Katakana
        strictEqual(hasCJKCharacters('漢字'), true); // Kanji
    });

    it('should return true for Korean characters', () => {
        strictEqual(hasCJKCharacters('한글'), true);
    });

    it('should return true for CJK punctuation and symbols', () => {
        strictEqual(hasCJKCharacters('。'), true); // CJK full stop (U+3002)
        strictEqual(hasCJKCharacters('、'), true); // CJK comma (U+3001)
        strictEqual(hasCJKCharacters('「」'), true); // CJK brackets
    });

    it('should return true for fullwidth characters (U+FF01–U+FFEF)', () => {
        strictEqual(hasCJKCharacters('！'), true); // Fullwidth ! (U+FF01, range start)
        strictEqual(hasCJKCharacters('Ａ'), true); // Fullwidth A (U+FF21)
        strictEqual(hasCJKCharacters('１'), true); // Fullwidth 1 (U+FF11)
    });

    it('should return false for Latin characters', () => {
        strictEqual(hasCJKCharacters('Hello'), false);
        strictEqual(hasCJKCharacters('SOS'), false);
        strictEqual(hasCJKCharacters('abc123'), false);
    });

    it('should return false for empty string', () => {
        strictEqual(hasCJKCharacters(''), false);
    });

    it('should return true for mixed text containing CJK', () => {
        strictEqual(hasCJKCharacters('SOS 快照'), true);
    });
});

describe('renderTextWithLetterSpacing', () => {
    it('should apply letterSpacing to each character x position (Issue #73 Bug1)', () => {
        const fillCalls: Array<{ text: string; x: number; y: number }> = [];
        const measureResults: Record<string, number> = { A: 10, B: 12, C: 8 };

        const ctx = {
            fillStyle: '',
            font: '',
            textBaseline: 'alphabetic' as CanvasTextBaseline,
            fillText(text: string, x: number, y: number) {
                fillCalls.push({ text, x, y });
            },
            measureText(text: string) {
                return { width: measureResults[text] ?? 10 };
            }
        } as unknown as CanvasRenderingContext2D;

        const deps: TextRendererDependencies = {
            ctx,
            options: { scale: 1 }
        };

        const renderer = new TextRenderer(deps);
        const bounds = new Bounds(100, 50, 200, 25);
        const text = new TextBounds('ABC', bounds);
        const letterSpacing = 5;
        const baseline = 20;

        renderer.renderTextWithLetterSpacing(text, letterSpacing, baseline);

        // Verify letter spacing is added between characters
        // A: x=100, B: x=100+10+5=115, C: x=115+12+5=132
        strictEqual(fillCalls.length, 3);
        strictEqual(fillCalls[0]?.text, 'A');
        strictEqual(fillCalls[0]?.x, 100);
        strictEqual(fillCalls[1]?.text, 'B');
        strictEqual(fillCalls[1]?.x, 115); // 100 + measureText('A').width(10) + letterSpacing(5)
        strictEqual(fillCalls[2]?.text, 'C');
        strictEqual(fillCalls[2]?.x, 132); // 115 + measureText('B').width(12) + letterSpacing(5)

        // Verify y position uses baseline
        fillCalls.forEach((call) => {
            strictEqual(call.y, bounds.top + baseline); // 50 + 20 = 70
        });
    });

    it('should keep CJK characters on the alphabetic baseline in horizontal text', () => {
        const baselineChanges: string[] = [];
        let currentBaseline: CanvasTextBaseline = 'alphabetic';

        const ctx = {
            fillStyle: '',
            font: '',
            get textBaseline(): CanvasTextBaseline {
                return currentBaseline;
            },
            set textBaseline(value: CanvasTextBaseline) {
                currentBaseline = value;
                baselineChanges.push(value);
            },
            fillText(_text: string, _x: number, _y: number) {},
            measureText(_text: string) {
                return { width: 25 };
            }
        } as unknown as CanvasRenderingContext2D;

        const deps: TextRendererDependencies = {
            ctx,
            options: { scale: 1 }
        };

        const renderer = new TextRenderer(deps);
        const bounds = new Bounds(0, 0, 100, 25);
        const text = new TextBounds('快照', bounds);

        renderer.renderTextWithLetterSpacing(text, 10, 20);

        deepStrictEqual(baselineChanges, [], 'should not switch baseline for CJK in horizontal text');
    });

    it('should not change textBaseline for non-CJK characters', () => {
        const baselineChanges: string[] = [];
        let currentBaseline: CanvasTextBaseline = 'alphabetic';

        const ctx = {
            fillStyle: '',
            font: '',
            get textBaseline(): CanvasTextBaseline {
                return currentBaseline;
            },
            set textBaseline(value: CanvasTextBaseline) {
                currentBaseline = value;
                baselineChanges.push(value);
            },
            fillText(_text: string, _x: number, _y: number) {},
            measureText(_text: string) {
                return { width: 10 };
            }
        } as unknown as CanvasRenderingContext2D;

        const deps: TextRendererDependencies = {
            ctx,
            options: { scale: 1 }
        };

        const renderer = new TextRenderer(deps);
        const bounds = new Bounds(0, 0, 100, 25);
        const text = new TextBounds('ABC', bounds);

        renderer.renderTextWithLetterSpacing(text, 5, 20);

        // Should not switch to ideographic for Latin characters
        ok(!baselineChanges.includes('ideographic'), 'should not switch to ideographic for Latin text');
    });

    it('should render whole string in one call when letterSpacing is 0', () => {
        const fillCalls: Array<{ text: string; x: number; y: number }> = [];

        const ctx = {
            fillStyle: '',
            font: '',
            textBaseline: 'alphabetic' as CanvasTextBaseline,
            fillText(text: string, x: number, y: number) {
                fillCalls.push({ text, x, y });
            },
            measureText(_text: string) {
                return { width: 30 };
            }
        } as unknown as CanvasRenderingContext2D;

        const deps: TextRendererDependencies = {
            ctx,
            options: { scale: 1 }
        };

        const renderer = new TextRenderer(deps);
        const bounds = new Bounds(10, 20, 100, 25);
        const text = new TextBounds('Hello', bounds);

        renderer.renderTextWithLetterSpacing(text, 0, 22);

        deepStrictEqual(fillCalls, [{ text: 'Hello', x: 10, y: 42 }]);
    });

    // Arabic with `letter-spacing` (e.g. spaced headings) was drawn one grapheme at a time in
    // logical order: the word came out reversed with every letter in its isolated form.
    it('should draw Arabic text as one string when letterSpacing is non-zero', () => {
        const fillCalls: Array<{ text: string; x: number; y: number }> = [];

        const ctx = {
            fillStyle: '',
            font: '',
            textBaseline: 'alphabetic' as CanvasTextBaseline,
            fillText(text: string, x: number, y: number) {
                fillCalls.push({ text, x, y });
            },
            measureText(_text: string) {
                return { width: 10 };
            }
        } as unknown as CanvasRenderingContext2D;

        const renderer = new TextRenderer({ ctx, options: { scale: 1 } });
        const text = new TextBounds('\u0645\u0631\u062d\u0628\u0627', new Bounds(10, 20, 100, 25));

        renderer.renderTextWithLetterSpacing(text, 2, 22);

        deepStrictEqual(fillCalls, [{ text: '\u0645\u0631\u062d\u0628\u0627', x: 10, y: 42 }]);
    });

    it.each([
        [50, '0px', 10],
        [60, '2px', 10],
        [60.5, '2px', 10.5]
    ] as const)('matches the DOM advance of a %spx joined word', (width, spacing, x) => {
        const painted: unknown[] = [];
        const ctx = {
            direction: 'rtl',
            letterSpacing: '1px',
            measureText() {
                return { width: this.letterSpacing === '2px' ? 60 : 50 };
            },
            fillText(text: string, left: number, top: number) {
                painted.push([text, left, top, this.letterSpacing]);
            }
        };
        const renderer = new TextRenderer({ ctx: ctx as unknown as CanvasRenderingContext2D, options: { scale: 1 } });
        const text = new TextBounds('مرحبا', new Bounds(10, 20, width, 30));
        renderer.renderTextWithLetterSpacing(text, 2, 22);
        deepStrictEqual(painted, [[text.text, x, 42, spacing]]);
        strictEqual(ctx.letterSpacing, '1px');
    });

    it('skips glyph metrics for a single letter with spacing', () => {
        const painted: string[] = [];
        const ctx = {
            fillText: (text: string) => painted.push(text),
            measureText: () => {
                throw new Error('no advance needed');
            }
        };
        const renderer = new TextRenderer({ ctx: ctx as unknown as CanvasRenderingContext2D, options: { scale: 1 } });
        renderer.renderTextWithLetterSpacing(new TextBounds('中', new Bounds(1, 2, 20, 20)), 2, 12);
        deepStrictEqual(painted, ['中']);
    });

    it('should handle negative letterSpacing correctly', () => {
        const fillCalls: Array<{ text: string; x: number }> = [];

        const ctx = {
            fillStyle: '',
            font: '',
            textBaseline: 'alphabetic' as CanvasTextBaseline,
            fillText(text: string, x: number, _y: number) {
                fillCalls.push({ text, x });
            },
            measureText(_text: string) {
                return { width: 10 };
            }
        } as unknown as CanvasRenderingContext2D;

        const deps: TextRendererDependencies = {
            ctx,
            options: { scale: 1 }
        };

        const renderer = new TextRenderer(deps);
        const bounds = new Bounds(100, 0, 50, 20);
        const text = new TextBounds('AB', bounds);

        renderer.renderTextWithLetterSpacing(text, -3, 15);

        // A: x=100, B: x=100 + 10 + (-3) = 107
        strictEqual(fillCalls[0]?.x, 100);
        strictEqual(fillCalls[1]?.x, 107);
    });

    it('should draw mixed CJK and Latin text on the same baseline as the whole-string path', () => {
        const calls: Array<{ text: string; y: number; baseline: CanvasTextBaseline }> = [];
        let currentBaseline: CanvasTextBaseline = 'alphabetic';

        const ctx = {
            fillStyle: '',
            font: '',
            get textBaseline(): CanvasTextBaseline {
                return currentBaseline;
            },
            set textBaseline(value: CanvasTextBaseline) {
                currentBaseline = value;
            },
            fillText(text: string, _x: number, y: number) {
                calls.push({ text, y, baseline: currentBaseline });
            },
            measureText(_text: string) {
                return { width: 12 };
            }
        } as unknown as CanvasRenderingContext2D;

        const deps: TextRendererDependencies = {
            ctx,
            options: { scale: 1 }
        };

        const renderer = new TextRenderer(deps);
        const bounds = new Bounds(0, 0, 200, 25);
        // Mixed: Latin 'A', CJK '快', Latin 'B'
        const text = new TextBounds('A快B', bounds);

        renderer.renderTextWithLetterSpacing(text, 0, 20);
        const [wholeString] = calls.splice(0);

        renderer.renderTextWithLetterSpacing(text, 5, 20);

        deepStrictEqual(
            calls,
            ['A', '快', 'B'].map((letter) => ({ text: letter, y: wholeString!.y, baseline: wholeString!.baseline }))
        );
    });

    it('should handle empty string without errors', () => {
        const ctx = {
            fillStyle: '',
            font: '',
            textBaseline: 'alphabetic' as CanvasTextBaseline,
            fillText(_text: string, _x: number, _y: number) {},
            measureText(_text: string) {
                return { width: 0 };
            }
        } as unknown as CanvasRenderingContext2D;

        const deps: TextRendererDependencies = {
            ctx,
            options: { scale: 1 }
        };

        const renderer = new TextRenderer(deps);
        const bounds = new Bounds(0, 0, 100, 25);
        const text = new TextBounds('', bounds);

        // Should not throw
        renderer.renderTextWithLetterSpacing(text, 5, 20);
        renderer.renderTextWithLetterSpacing(text, 0, 20);
    });

    it('should render CJK glyphs upright in vertical writing mode', () => {
        const fillCalls: Array<{ text: string; x: number; y: number }> = [];
        const baselineAtRender: Record<string, string> = {};
        let currentBaseline: CanvasTextBaseline = 'alphabetic';

        const ctx = {
            fillStyle: '',
            font: '',
            get textBaseline(): CanvasTextBaseline {
                return currentBaseline;
            },
            set textBaseline(value: CanvasTextBaseline) {
                currentBaseline = value;
            },
            fillText(text: string, x: number, y: number) {
                baselineAtRender[text] = currentBaseline;
                fillCalls.push({ text, x, y });
            },
            measureText(_text: string) {
                return { width: 20 };
            },
            save() {},
            restore() {},
            translate(_x: number, _y: number) {},
            rotate(_angle: number) {}
        } as unknown as CanvasRenderingContext2D;

        const deps: TextRendererDependencies = {
            ctx,
            options: { scale: 1 }
        };

        const renderer = new TextRenderer(deps);
        const bounds = new Bounds(100, 50, 24, 80);
        const text = new TextBounds('縦書', bounds);

        renderer.renderTextWithLetterSpacing(text, 4, 18, WRITING_MODE.VERTICAL_RL);

        deepStrictEqual(fillCalls, [
            { text: '縦', x: 100, y: 68 },
            { text: '書', x: 100, y: 92 }
        ]);
        strictEqual(baselineAtRender['縦'], 'ideographic');
        strictEqual(baselineAtRender['書'], 'ideographic');
        strictEqual(currentBaseline, 'alphabetic');
    });

    it('should rotate Latin glyphs in vertical writing mode', () => {
        const operations: string[] = [];
        const fillCalls: Array<{ text: string; x: number; y: number }> = [];

        const ctx = {
            fillStyle: '',
            font: '',
            textBaseline: 'alphabetic' as CanvasTextBaseline,
            fillText(text: string, x: number, y: number) {
                fillCalls.push({ text, x, y });
            },
            measureText(_text: string) {
                return { width: 12 };
            },
            save() {
                operations.push('save');
            },
            restore() {
                operations.push('restore');
            },
            translate(x: number, y: number) {
                operations.push(`translate:${x},${y}`);
            },
            rotate(angle: number) {
                operations.push(`rotate:${angle}`);
            }
        } as unknown as CanvasRenderingContext2D;

        const deps: TextRendererDependencies = {
            ctx,
            options: { scale: 1 }
        };

        const renderer = new TextRenderer(deps);
        const bounds = new Bounds(40, 10, 24, 60);
        const text = new TextBounds('AB', bounds);

        renderer.renderTextWithLetterSpacing(text, 2, 16, WRITING_MODE.VERTICAL_RL);

        // Consecutive Latin glyphs are now batched into one save/restore pair.
        // 'A' renders at offset 0, 'B' at offset 14 (width 12 + letterSpacing 2).
        deepStrictEqual(fillCalls, [
            { text: 'A', x: 0, y: 0 },
            { text: 'B', x: 0, y: 14 }
        ]);
        deepStrictEqual(operations, ['save', 'translate:56,10', `rotate:${Math.PI / 2}`, 'restore']);
    });
});

describe('renderTextNode', () => {
    it('should use Canvas measureText actualBoundingBoxAscent for baseline', async () => {
        const fillCalls: Array<{ text: string; x: number; y: number }> = [];
        const measureTextCalls: string[] = [];
        const ctx = {
            fillStyle: '',
            font: '',
            textBaseline: 'alphabetic' as CanvasTextBaseline,
            direction: 'ltr' as CanvasDirection,
            textAlign: 'left' as CanvasTextAlign,
            fillText(text: string, x: number, y: number) {
                fillCalls.push({ text, x, y });
            },
            measureText(text: string) {
                measureTextCalls.push(text);
                // Return actualBoundingBoxAscent similar to real canvas metrics
                // Use a value distinctly different from fontSize (16) to verify it's used
                return { width: 30, actualBoundingBoxAscent: 14 };
            },
            strokeStyle: '',
            lineWidth: 0,
            lineJoin: 'miter' as CanvasLineJoin,
            strokeText() {},
            shadowColor: '',
            shadowOffsetX: 0,
            shadowOffsetY: 0,
            shadowBlur: 0,
            save() {},
            restore() {}
        } as unknown as CanvasRenderingContext2D;

        const deps: TextRendererDependencies = {
            ctx,
            options: { scale: 1 }
        };

        const renderer = new TextRenderer(deps);

        const bounds = new Bounds(10, 50, 100, 25);
        const textContainer = {
            textBounds: [new TextBounds('gjqy', bounds)],
            parse: () => {}
        } as unknown as Parameters<typeof renderer.renderTextNode>[0];

        // Mock createFontStyle
        renderer.createFontStyle = () => ['16px Arial', 'Arial', '16px'];

        const mockStyles = {
            fontFamily: ['Arial'],
            fontSize: { number: 16, unit: 'px' },
            fontStyle: 'normal',
            fontVariant: [],
            fontWeight: 'normal',
            color: { r: 0, g: 0, b: 0, a: 1 },
            letterSpacing: 0,
            webkitTextStrokeWidth: 0,
            textShadow: [],
            textDecorationLine: [],
            paintOrder: [0], // FILL only
            direction: 0,
            writingMode: WRITING_MODE.HORIZONTAL_TB,
            display: 0,
            webkitLineClamp: 0,
            textOverflow: 0,
            overflowX: 0,
            overflowY: 0
        } as unknown as Parameters<typeof renderer.renderTextNode>[1];

        await renderer.renderTextNode(textContainer, mockStyles);

        // Verify measureText was called with 'Mg' (characters with ascender and descender)
        strictEqual(measureTextCalls.length, 1, 'should call measureText once');
        strictEqual(measureTextCalls[0], 'Mg', 'should measure text with ascender and descender');

        // Verify text was positioned using actualBoundingBoxAscent (14),
        // NOT fontSize.number (16)
        strictEqual(fillCalls.length, 1);
        // Y should be: bounds.top(50) + actualBoundingBoxAscent(14) = 64
        // NOT: bounds.top(50) + fontSize.number(16) = 66
        strictEqual(fillCalls[0]?.y, 64, 'should use actualBoundingBoxAscent (64), not fontSize.number (66)');
    });

    it('should fallback to fontSize.number when actualBoundingBoxAscent is not available', async () => {
        const fillCalls: Array<{ text: string; x: number; y: number }> = [];
        const ctx = {
            fillStyle: '',
            font: '',
            textBaseline: 'alphabetic' as CanvasTextBaseline,
            direction: 'ltr' as CanvasDirection,
            textAlign: 'left' as CanvasTextAlign,
            fillText(text: string, x: number, y: number) {
                fillCalls.push({ text, x, y });
            },
            measureText() {
                // Return metrics without actualBoundingBoxAscent (older browsers)
                return { width: 30 };
            },
            strokeStyle: '',
            lineWidth: 0,
            lineJoin: 'miter' as CanvasLineJoin,
            strokeText() {},
            shadowColor: '',
            shadowOffsetX: 0,
            shadowOffsetY: 0,
            shadowBlur: 0,
            save() {},
            restore() {}
        } as unknown as CanvasRenderingContext2D;

        const deps: TextRendererDependencies = {
            ctx,
            options: { scale: 1 }
        };

        const renderer = new TextRenderer(deps);

        const bounds = new Bounds(10, 50, 100, 25);
        const textContainer = {
            textBounds: [new TextBounds('test', bounds)],
            parse: () => {}
        } as unknown as Parameters<typeof renderer.renderTextNode>[0];

        renderer.createFontStyle = () => ['16px Arial', 'Arial', '16px'];

        const mockStyles = {
            fontFamily: ['Arial'],
            fontSize: { number: 16, unit: 'px' },
            fontStyle: 'normal',
            fontVariant: [],
            fontWeight: 'normal',
            color: { r: 0, g: 0, b: 0, a: 1 },
            letterSpacing: 0,
            webkitTextStrokeWidth: 0,
            textShadow: [],
            textDecorationLine: [],
            paintOrder: [0],
            direction: 0,
            writingMode: WRITING_MODE.HORIZONTAL_TB,
            display: 0,
            webkitLineClamp: 0,
            textOverflow: 0,
            overflowX: 0,
            overflowY: 0
        } as unknown as Parameters<typeof renderer.renderTextNode>[1];

        await renderer.renderTextNode(textContainer, mockStyles);

        // Verify fallback to fontSize.number (16)
        strictEqual(fillCalls.length, 1);
        // Y should be: bounds.top(50) + fontSize.number(16) = 66
        strictEqual(fillCalls[0]?.y, 66, 'should fallback to fontSize.number (66)');
    });
});

describe('TextRenderer text-shadow scaling', () => {
    type ShadowProp = 'blur' | 'offsetX' | 'offsetY';
    interface ShadowSet {
        prop: ShadowProp;
        value: number;
    }

    const buildBaseCtx = () =>
        ({
            fillStyle: '',
            font: '',
            textBaseline: 'alphabetic' as CanvasTextBaseline,
            direction: 'ltr' as CanvasDirection,
            textAlign: 'left' as CanvasTextAlign,
            fillText() {},
            measureText() {
                return { width: 30, actualBoundingBoxAscent: 14 };
            },
            strokeStyle: '',
            lineWidth: 0,
            lineJoin: 'miter' as CanvasLineJoin,
            strokeText() {},
            shadowColor: '',
            shadowOffsetX: 0,
            shadowOffsetY: 0,
            shadowBlur: 0,
            save() {},
            restore() {}
        }) as unknown as CanvasRenderingContext2D;

    const buildShadowStyles = () =>
        ({
            fontFamily: ['Arial'],
            fontSize: { number: 16, unit: 'px' },
            fontStyle: 'normal',
            fontVariant: [],
            fontWeight: 'normal',
            color: { r: 0, g: 0, b: 0, a: 1 },
            letterSpacing: 0,
            webkitTextStrokeWidth: 0,
            textShadow: [
                {
                    color: { r: 0, g: 0, b: 0, a: 1 },
                    offsetX: { number: 2 },
                    offsetY: { number: 3 },
                    blur: { number: 4 }
                }
            ],
            textDecorationLine: [],
            paintOrder: [0],
            direction: 0,
            writingMode: WRITING_MODE.HORIZONTAL_TB,
            display: 0,
            webkitLineClamp: 0,
            textOverflow: 0,
            overflowX: 0,
            overflowY: 0
        }) as unknown as Parameters<TextRenderer['renderTextNode']>[1];

    const buildTextContainer = () =>
        ({
            textBounds: [new TextBounds('gj', new Bounds(10, 50, 100, 25))],
            parse: () => {}
        }) as unknown as Parameters<TextRenderer['renderTextNode']>[0];

    /** renderTextFillWithShadows resets the metrics after drawing, so the
     *  assertions inspect the recorded assignment sequence. */
    const recordShadowSets = (ctx: CanvasRenderingContext2D): ShadowSet[] => {
        const sets: ShadowSet[] = [];
        const record = (prop: ShadowProp) => ({
            set: (v: number) => {
                sets.push({ prop, value: v });
            },
            get: () => 0
        });
        Object.defineProperty(ctx, 'shadowBlur', record('blur'));
        Object.defineProperty(ctx, 'shadowOffsetX', record('offsetX'));
        Object.defineProperty(ctx, 'shadowOffsetY', record('offsetY'));
        return sets;
    };

    // The trailing reset writes 0; keep only real shadow assignments.
    const valuesOf = (sets: ShadowSet[], prop: ShadowProp): number[] =>
        sets.filter((s) => s.prop === prop && s.value !== 0).map((s) => s.value);

    it('scales text-shadow blur and offsets by the device scale', async () => {
        const ctx = buildBaseCtx();
        const sets = recordShadowSets(ctx);
        const renderer = new TextRenderer({ ctx, options: { scale: 2 } });
        renderer.createFontStyle = () => ['16px Arial', 'Arial', '16px'];

        await renderer.renderTextNode(buildTextContainer(), buildShadowStyles());

        // Canvas shadow metrics live in device space, so both the offsets
        // and the blur must be multiplied by the context scale.
        deepStrictEqual(valuesOf(sets, 'offsetX'), [4]);
        deepStrictEqual(valuesOf(sets, 'offsetY'), [6]);
        deepStrictEqual(valuesOf(sets, 'blur'), [8]);
    });

    it('keeps shadow metrics unscaled at scale 1', async () => {
        const ctx = buildBaseCtx();
        const sets = recordShadowSets(ctx);
        const renderer = new TextRenderer({ ctx, options: { scale: 1 } });
        renderer.createFontStyle = () => ['16px Arial', 'Arial', '16px'];

        await renderer.renderTextNode(buildTextContainer(), buildShadowStyles());

        deepStrictEqual(valuesOf(sets, 'offsetX'), [2]);
        deepStrictEqual(valuesOf(sets, 'offsetY'), [3]);
        deepStrictEqual(valuesOf(sets, 'blur'), [4]);
    });
});
