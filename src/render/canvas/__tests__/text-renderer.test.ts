import { ok, strictEqual, deepStrictEqual } from 'assert';
import { TextRenderer, TextRendererDependencies, hasCJKCharacters } from '../text-renderer';
import { Bounds } from '../../../css/layout/bounds';
import { TextBounds } from '../../../css/layout/text';
import { WRITING_MODE } from '../../../css/property-descriptors/writing-mode';
import { DISPLAY } from '../../../css/property-descriptors/display';
import { OVERFLOW } from '../../../css/property-descriptors/overflow';
import { TEXT_DECORATION_LINE } from '../../../css/property-descriptors/text-decoration-line';
import { PAINT_ORDER_LAYER } from '../../../css/property-descriptors/paint-order';
import { TokenType } from '../../../css/syntax/tokenizer';
import { CSSParsedDeclaration } from '../../../css';
import type { ElementContainer } from '../../../dom/element-container';
import type { Context } from '../../../core/context';
import { CanvasLanguage, setCanvasFont } from '../../../css/grouped/font-styles';
import { FEATURES } from '../../../core/features';
import { vi } from 'vitest';

describe('TextRenderer', () => {
    it.each([false, true])('isolates the WebKit text stroke even when drawing throws (%s)', (fail) => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        try {
            const previous = { lineJoin: 'bevel', miterLimit: 7, lineWidth: 1, strokeStyle: '#228800' };
            const paint = vi.fn();
            const ctx = {
                ...previous,
                strokeText() {
                    paint(ctx.lineJoin, ctx.miterLimit, ctx.lineWidth);
                    if (fail) throw new Error('stroke failed');
                }
            } as unknown as CanvasRenderingContext2D;
            const renderer = new TextRenderer({ ctx, options: { scale: 1 } });
            const styles = {
                fontSize: { number: 32 },
                writingMode: WRITING_MODE.HORIZONTAL_TB,
                letterSpacing: 0,
                paintOrder: [PAINT_ORDER_LAYER.STROKE],
                textShadow: [],
                textDecorationLine: [],
                webkitTextStrokeWidth: 8,
                webkitTextStrokeColor: 0xff
            } as unknown as CSSParsedDeclaration;
            const text = { text: 'W', textBounds: [new TextBounds('W', new Bounds(0, 0, 34, 40))] };
            const draw = () => renderer.renderTextNode(text, styles, undefined, { height: 40, baseline: 32 });
            if (fail) expect(draw).toThrow('stroke failed');
            else draw();
            expect(paint).toHaveBeenCalledWith('miter', 4, 8);
            expect(ctx).toMatchObject(previous);
        } finally {
            model.mockRestore();
        }
    });

    it('rounds the transformed glyph origin without changing the next run or the measured metrics', () => {
        const fillText = vi.fn();
        const ctx = { fillText } as unknown as CanvasRenderingContext2D;
        const renderer = new TextRenderer({ ctx, options: { scale: 2 } });
        const styles = {
            writingMode: WRITING_MODE.HORIZONTAL_TB,
            paintOrder: [PAINT_ORDER_LAYER.FILL],
            textShadow: [],
            textDecorationLine: [],
            color: 0xff
        } as unknown as CSSParsedDeclaration;
        const text = { text: 'g', textBounds: [new TextBounds('g', new Bounds(13, 7.75, 10, 19))] };
        const metrics = Object.freeze({ height: 19, baseline: 15 });
        renderer.renderTextNode(text, styles, undefined, metrics, true);
        renderer.renderTextNode(text, styles, undefined, metrics);
        renderer.renderTextNode(text, styles, undefined, { ...metrics, height: 20 }, true);
        expect(fillText.mock.calls).toEqual([
            ['g', 13, 23],
            ['g', 13, 22.75],
            ['g', 13, 22.75]
        ]);
    });

    it('fits a quantized Gecko glyph to the DOM baseline and keeps its stroke in CSS pixels', () => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        try {
            const transform = vi.fn();
            const fillText = vi.fn();
            const widths: number[] = [];
            const ctx = {
                font: '19.6333px system-ui',
                save: vi.fn(),
                restore: vi.fn(),
                measureText: () => ({ fontBoundingBoxAscent: 990, fontBoundingBoxDescent: 216 }),
                transform,
                fillText,
                strokeText() {
                    widths.push(ctx.lineWidth);
                }
            } as unknown as CanvasRenderingContext2D;
            const renderer = new TextRenderer({ ctx, options: { scale: 2 } });
            const styles = {
                fontSize: { number: 19.6333 },
                writingMode: WRITING_MODE.HORIZONTAL_TB,
                letterSpacing: 0,
                paintOrder: [PAINT_ORDER_LAYER.STROKE, PAINT_ORDER_LAYER.FILL],
                textShadow: [],
                textDecorationLine: [],
                color: 0xff,
                webkitTextStrokeWidth: 2,
                webkitTextStrokeColor: 0xff
            } as unknown as CSSParsedDeclaration;
            const text = { text: 'g', textBounds: [new TextBounds('g', new Bounds(13, 7, 10, 24))] };
            renderer.renderTextNode(text, styles, undefined, { height: 25, baseline: 20 });
            const scale = 1178 / 1185;
            expect(transform.mock.calls).toEqual(Array(2).fill([scale, 0, 0, scale, 13, 26]));
            expect(widths).toEqual([2 / scale]);
            expect(fillText.mock.calls).toEqual([['g', 0, 0]]);
            expect(ctx.restore).toHaveBeenCalledTimes(3);
        } finally {
            model.mockRestore();
        }
    });

    it('reuses the scaled Gecko font box across sizes but isolates languages and renderers', () => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        try {
            const measureText = vi.fn(() => ({ fontBoundingBoxAscent: 990, fontBoundingBoxDescent: 216 }));
            const ctx = {
                font: '',
                save: vi.fn(),
                restore: vi.fn(),
                measureText
            } as unknown as CanvasRenderingContext2D;
            const draw = (renderer: TextRenderer, size: number, language: string, height: number) => {
                ctx.font = size + 'px serif';
                const styles = {
                    language,
                    fontSize: { number: size },
                    writingMode: WRITING_MODE.HORIZONTAL_TB,
                    letterSpacing: 0,
                    paintOrder: [],
                    textShadow: [],
                    textDecorationLine: []
                } as unknown as CSSParsedDeclaration;
                const text = { text: 'g', textBounds: [new TextBounds('g', new Bounds(0, 0, 10, height))] };
                renderer.renderTextNode(text, styles, undefined, { height: height + 1, baseline: 20 });
            };
            const deps = { ctx, options: { scale: 1 } };
            const renderer = new TextRenderer(deps);
            draw(renderer, 19.6333, 'zh', 24);
            draw(renderer, 32.25, 'en', 39);
            draw(renderer, 32.25, 'zh', 39);
            draw(new TextRenderer(deps), 32.25, 'zh', 39);
            expect(measureText.mock.calls).toEqual([[' '], [' '], [' ']]);
            expect(ctx.save).toHaveBeenCalledTimes(3);
            expect(ctx.restore).toHaveBeenCalledTimes(3);
        } finally {
            model.mockRestore();
        }
    });

    it('uses the primary sideways baseline only for a single explicit column', () => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        try {
            const translate = vi.fn();
            const ctx = {
                save: vi.fn(),
                restore: vi.fn(),
                rotate: vi.fn(),
                translate,
                fillText: vi.fn()
            } as unknown as CanvasRenderingContext2D;
            const renderer = new TextRenderer({ ctx, options: { scale: 1 } });
            const style = {
                display: DISPLAY.BLOCK,
                writingMode: WRITING_MODE.SIDEWAYS_RL,
                lineHeight: { type: TokenType.DIMENSION_TOKEN, number: 64, unit: 'px' },
                fontSize: { number: 24 },
                letterSpacing: 0,
                paintOrder: [PAINT_ORDER_LAYER.FILL],
                textShadow: [],
                textDecorationLine: [],
                color: 0xff
            } as unknown as CSSParsedDeclaration;
            const bounds = new Bounds(48, 24, 35, 24);
            const text = { text: '中', textBounds: [new TextBounds('中', bounds)] };
            const metrics = { height: 28, baseline: 22 };
            renderer.renderTextNode(text, style, new Bounds(33, 0, 64, 100), metrics);
            renderer.renderTextNode(text, style, new Bounds(33, 0, 128, 100), metrics);
            const normal = {
                ...style,
                lineHeight: { type: TokenType.IDENT_TOKEN, value: 'normal' }
            } as unknown as CSSParsedDeclaration;
            renderer.renderTextNode(text, normal, new Bounds(33, 0, 64, 100), metrics);
            expect(translate.mock.calls).toEqual([
                [57, 24],
                [61, 24],
                [61, 24]
            ]);
            expect(text.textBounds[0]!.bounds).toBe(bounds);
        } finally {
            model.mockRestore();
        }
    });

    it('paints continuous rules around the original glyphs without joining gaps or wrapped columns', () => {
        const calls: (string | number)[] = [];
        const origins: number[] = [];
        const ctx = {
            save() {},
            restore() {},
            rotate() {},
            transform() {},
            translate(_x: number, y: number) {
                origins.push(y);
            },
            fillText(value: string) {
                calls.push(value);
            },
            fillRect(_x: number, _y: number, width: number) {
                calls.push(width);
            },
            measureText() {
                return { width: 8 };
            }
        } as unknown as CanvasRenderingContext2D;
        const renderer = new TextRenderer({ ctx, options: { scale: 1 } });
        const textBounds = [
            [80, 40],
            [80, 30 + 1 / 32768],
            [80, 20],
            [80, 0],
            [50, 0],
            [50, 10],
            [50, 20 + 1 / 64]
        ].map(([x, y], i) => new TextBounds(String(i), new Bounds(x!, y!, 15, 10)));
        const styles = {
            fontFamily: ['Arial'],
            fontSize: { number: 13 },
            letterSpacing: 0,
            writingMode: WRITING_MODE.VERTICAL_RL,
            textDecorationLine: [TEXT_DECORATION_LINE.UNDERLINE, TEXT_DECORATION_LINE.LINE_THROUGH],
            textDecorationThickness: 1,
            paintOrder: [PAINT_ORDER_LAYER.FILL],
            textShadow: [],
            color: 0x000000ff
        } as unknown as CSSParsedDeclaration;
        renderer.renderTextNode({ textBounds } as never, styles, undefined, { baseline: 11, height: 15 });
        expect(calls).toEqual([30, '0', '1', '2', 30, 10, '3', 10, 20, '4', '5', 20, 10, '6', 10]);
        expect(origins).toEqual([40, 30 + 1 / 32768, 20, 0, 0, 10, 20 + 1 / 64]);
    });

    it.each([
        'detached',
        'local',
        'reset',
        'throw',
        'parented',
        'webkit',
        'native',
        'gecko',
        'external',
        'unspecified'
    ])('resolves fonts inside the clone only for owned canvases on Blink and WebKit without ctx.lang (%s)', (mode) => {
        const model = vi
            .spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get')
            .mockReturnValue(mode === 'gecko' || mode === 'webkit' ? mode : 'blink');
        try {
            const clone = document.implementation.createHTMLDocument();
            const owner = mode === 'local' ? clone : document;
            const canvas = owner.createElement('canvas');
            const parent = mode === 'parented' ? owner.createElement('section') : null;
            parent?.append(canvas);
            if (mode === 'throw') canvas.lang = 'ko';
            const original = canvas.getAttribute('lang');
            const language = mode === 'reset' ? '' : mode === 'unspecified' ? undefined : 'ja';
            const seen: unknown[] = [];
            const ctx = {
                canvas,
                set font(font: string) {
                    seen.push([font, canvas.ownerDocument === clone, canvas.isConnected, canvas.getAttribute('lang')]);
                    if (mode === 'throw') throw new Error('font failed');
                }
            } as CanvasRenderingContext2D & { lang?: string };
            if (mode === 'native') ctx.lang = 'en';
            const languages = mode === 'external' ? undefined : new CanvasLanguage(clone);
            const apply = () => {
                try {
                    setCanvasFont(ctx, '16px serif', { fontKerning: 'normal', language }, languages);
                } finally {
                    languages?.release();
                }
            };
            if (mode === 'throw') expect(apply).toThrow('font failed');
            else apply();
            const active = ['detached', 'webkit', 'local', 'throw', 'reset'].includes(mode);
            expect(seen).toEqual([['16px serif', active, active, active ? language : original]]);
            expect(ctx.lang).toBe(mode === 'native' ? 'ja' : undefined);
            expect(canvas.ownerDocument).toBe(owner);
            expect(canvas.parentNode).toBe(parent);
            expect(canvas.getAttribute('lang')).toBe(original);
            expect(clone.body.childElementCount).toBe(0);
        } finally {
            model.mockRestore();
        }
    });

    it('keeps generic family metrics separate by language and reuses the earlier language', () => {
        const measured: string[] = [];
        const ctx = {
            lang: 'inherit',
            measureText() {
                measured.push(this.lang);
                return { fontBoundingBoxAscent: this.lang === 'en' ? 12 : 15, fontBoundingBoxDescent: 4 };
            }
        };
        const renderer = new TextRenderer({ ctx: ctx as unknown as CanvasRenderingContext2D, options: { scale: 1 } });
        const apply = (language: string) =>
            renderer.applyFont({
                language,
                fontFamily: ['serif'],
                fontStyle: 'normal',
                fontWeight: 400,
                fontVariant: [],
                fontSize: { number: 16 },
                direction: 0,
                fontKerning: 'auto'
            } as unknown as CSSParsedDeclaration).baseline;
        expect(['en', 'zh', 'en'].map(apply)).toEqual([12, 15, 12]);
        expect(measured).toEqual(['en', 'zh']);
    });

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

    it.each(['縦書', 'AB'])('restores the baseline and rotation after a failed vertical run of %s', (value) => {
        let depth = 0;
        const ctx = {
            textBaseline: 'alphabetic',
            save() {
                depth++;
            },
            restore() {
                depth--;
            },
            rotate() {},
            translate() {},
            fillText() {
                throw new Error('glyph failed');
            }
        } as unknown as CanvasRenderingContext2D;
        const renderer = new TextRenderer({ ctx, options: { scale: 1 } });
        const text = new TextBounds(value, new Bounds(40, 10, 24, 60));
        expect(() => renderer.renderTextWithLetterSpacing(text, 2, 16, WRITING_MODE.VERTICAL_RL)).toThrow(
            'glyph failed'
        );
        strictEqual(depth, 0);
        strictEqual(ctx.textBaseline, 'alphabetic');
    });

    it.each([
        ['blink', 'Arial', '▶', 16, 35, 'alphabetic', false],
        ['webkit', 'Arial', '◀', 16, 35, 'alphabetic', false],
        ['webkit', 'Arial', '▼', 17, 40, 'ideographic', false],
        ['webkit', 'system-ui', '▶', 17, 44, 'ideographic', false],
        ['gecko', 'Arial', '▲', 17, 32, 'middle', false],
        ['webkit', 'system-ui', '◀', 18, 40, 'alphabetic', true],
        ['webkit', 'sans-serif', '▾', 18, 40, 'alphabetic', true]
    ] as const)(
        'uses the %s vertical metrics of %s for %s at %i, %i (%s, WebKit Skia %s)',
        (engine, font, symbol, x, y, base, skia) => {
            const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(engine);
            const backend = vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(skia);
            try {
                const ctx = {
                    font: '16px ' + font,
                    save() {},
                    restore() {},
                    measureText: () => ({
                        width: 10,
                        fontBoundingBoxAscent: 14,
                        fontBoundingBoxDescent: 6,
                        actualBoundingBoxLeft: 0,
                        actualBoundingBoxRight: 12,
                        actualBoundingBoxAscent: 8,
                        actualBoundingBoxDescent: 2
                    }),
                    fillText: vi.fn()
                } as unknown as CanvasRenderingContext2D;
                const renderer = new TextRenderer({ ctx, options: { scale: 1 } });
                const glyph = new TextBounds(symbol, new Bounds(12, 24, 20, 18));
                renderer.renderTextWithLetterSpacing(glyph, 2, 14, WRITING_MODE.VERTICAL_LR);
                expect(ctx.fillText).toHaveBeenCalledWith(symbol, x, y);
                expect(ctx.textBaseline).toBe(base);
            } finally {
                backend.mockRestore();
                model.mockRestore();
            }
        }
    );

    it.each(['▾', '▴', '▸', '◂', '▼', '▲', '▶', '◀'])(
        'centres upright %s by glyph width and rotates it only in sideways text',
        (symbol) => {
            const ctx = {
                save() {},
                restore() {},
                translate() {},
                rotate: vi.fn(),
                measureText: () => ({
                    width: 10,
                    actualBoundingBoxLeft: 0,
                    actualBoundingBoxRight: 10,
                    actualBoundingBoxAscent: 16,
                    actualBoundingBoxDescent: 0
                }),
                fillText: vi.fn()
            } as unknown as CanvasRenderingContext2D;
            const renderer = new TextRenderer({ ctx, options: { scale: 1 } });
            const glyph = new TextBounds(symbol, new Bounds(12, 24, 20, 18));
            renderer.renderTextWithLetterSpacing(glyph, 2, 14, WRITING_MODE.VERTICAL_RL);
            expect(ctx.rotate).not.toHaveBeenCalled();
            expect(ctx.fillText).toHaveBeenCalledWith(symbol, 17, 40);
            renderer.renderTextWithLetterSpacing(glyph, 2, 14, WRITING_MODE.SIDEWAYS_LR);
            expect(ctx.rotate).toHaveBeenCalledWith(-Math.PI / 2);
        }
    );

    it('places a measured sideways glyph against the rotating edge of its DOM range', () => {
        const origins: number[][] = [];
        const ctx = {
            save() {},
            restore() {},
            fillText() {},
            rotate() {},
            translate(x: number, y: number) {
                origins.push([x, y]);
            }
        } as unknown as CanvasRenderingContext2D;
        const renderer = new TextRenderer({ ctx, options: { scale: 1 } });
        const glyph = new TextBounds('A', new Bounds(12, 24, 16, 9));
        renderer.renderTextWithLetterSpacing(glyph, 0, 13, WRITING_MODE.VERTICAL_RL);
        renderer.renderTextWithLetterSpacing(glyph, 0, 13, WRITING_MODE.SIDEWAYS_LR);
        deepStrictEqual(origins, [
            [15, 24],
            [25, 33]
        ]);
    });

    it('centres an upright measured grapheme, excluding trailing letter spacing', () => {
        const calls: Array<[string, number, number]> = [];
        const ctx = {
            save() {},
            restore() {},
            rotate() {},
            translate() {},
            measureText: () => ({ fontBoundingBoxAscent: 13, fontBoundingBoxDescent: 3 }),
            fillText(text: string, x: number, y: number) {
                calls.push([text, x, y]);
            }
        } as unknown as CanvasRenderingContext2D;
        const renderer = new TextRenderer({ ctx, options: { scale: 1 } });
        for (const glyph of ['中', '👩‍🚀']) {
            renderer.renderTextWithLetterSpacing(
                new TextBounds(glyph, new Bounds(4, 5, 16, 17)),
                3,
                13,
                WRITING_MODE.VERTICAL_RL
            );
        }
        deepStrictEqual(calls, [
            ['中', 5, 20],
            ['👩‍🚀', 5, 20]
        ]);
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

    const buildBaseCtx = (scale = 1) =>
        ({
            getTransform: () => ({ a: scale, b: 0, c: 0, d: scale, e: 0, f: 0 }),
            setTransform: vi.fn(),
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

    /** renderShadows restores the metrics after drawing, so the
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

    it.each([true, false])('paints zoomed text in page coordinates and restores the matrix (throw=%s)', (fail) => {
        const ctx = buildBaseCtx();
        const sets = recordShadowSets(ctx);
        const styles = new CSSParsedDeclaration(
            {} as Context,
            {
                fontSize: '16px',
                fontFamily: 'Arial',
                lineHeight: '20px',
                textShadow: '2px 3px 4px black',
                textDecorationLine: 'underline',
                textDecorationThickness: '2px',
                textUnderlineOffset: '1px'
            } as CSSStyleDeclaration
        );
        const text = { text: 'gj', textBounds: [new TextBounds('gj', new Bounds(100, 50, 30, 35))] };
        const element = {
            styles,
            bounds: new Bounds(30, 20, 50, 25),
            textNodes: [text],
            layoutZoom: { scale: 2, x: 40, y: 10 }
        } as ElementContainer;
        const calls: number[][] = [];
        let depth = 0;
        ctx.save = () => {
            depth++;
        };
        ctx.restore = () => {
            depth--;
        };
        ctx.transform = (...args) => {
            calls.push(args);
        };
        ctx.fillText = (_, x, y) => {
            expect(ctx.font).toContain('32px');
            calls.push([x, y]);
            if (fail) throw new Error('glyph unavailable');
        };
        ctx.fillRect = (...args) => {
            calls.push(args);
        };
        const paint = () => new TextRenderer({ ctx, options: { scale: 1 } }).renderTextNodes(element);
        if (fail) expect(paint).toThrow('glyph unavailable');
        else {
            paint();
            expect(calls).toEqual([
                [0.5, 0, 0, 0.5, -20, -5],
                [100, 66, 30, 4], // shadow of underline
                [100, 64], // shadow glyph
                [100, 66, 30, 4], // underline below the glyph
                [100, 64]
            ]);
            expect(ctx.setTransform).toHaveBeenCalledWith(1, 0, 0, 1, -194, 0);
            expect(valuesOf(sets, 'offsetX')).toEqual([194 + 4]);
            expect(valuesOf(sets, 'offsetY')).toEqual([6]);
            expect(valuesOf(sets, 'blur')).toEqual([8]);
        }
        expect(depth).toBe(0);
        expect(styles.fontSize.number).toBe(16);
        expect(styles.textShadow[0]!.blur.number).toBe(4);
        expect(styles.textUnderlineOffset).toBe(1);
        expect(text.textBounds[0]!.bounds).toEqual(new Bounds(100, 50, 30, 35));
    });

    it('casts the shadow of the truncated last line including its ellipsis', () => {
        const ctx = buildBaseCtx();
        const sets = recordShadowSets(ctx);
        const calls: string[] = [];
        ctx.fillText = (text) => {
            calls.push(text);
        };
        const styles = Object.assign(buildShadowStyles(), {
            display: DISPLAY.BLOCK,
            webkitLineClamp: 1,
            overflowY: OVERFLOW.HIDDEN,
            lineHeight: { type: TokenType.NUMBER_TOKEN, number: 1.5 }
        });
        const text = buildTextContainer();
        text.textBounds.push(new TextBounds('hidden', new Bounds(10, 75, 100, 25)));
        new TextRenderer({ ctx, options: { scale: 1 } }).renderTextNode(text, styles, new Bounds(10, 50, 100, 25));
        expect(calls).toEqual(['gj…', 'gj…']);
        expect(valuesOf(sets, 'offsetY')).toEqual([3]);
    });

    it('scales text-shadow blur and offsets by the device scale', async () => {
        const ctx = buildBaseCtx(2);
        const sets = recordShadowSets(ctx);
        const renderer = new TextRenderer({ ctx, options: { scale: 2 } });
        renderer.createFontStyle = () => ['16px Arial', 'Arial', '16px'];

        await renderer.renderTextNode(buildTextContainer(), buildShadowStyles());

        // Canvas shadow metrics live in device space, so both the offsets
        // and the blur must be multiplied by the context scale.
        // Cancel the offscreen source displacement to get the real shadow offset.
        expect(ctx.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, -284, 0);
        deepStrictEqual(valuesOf(sets, 'offsetX'), [284 + 4]);
        deepStrictEqual(valuesOf(sets, 'offsetY'), [6]);
        deepStrictEqual(valuesOf(sets, 'blur'), [8]);
    });

    it('keeps shadow metrics unscaled at scale 1', async () => {
        const ctx = buildBaseCtx();
        const sets = recordShadowSets(ctx);
        const renderer = new TextRenderer({ ctx, options: { scale: 1 } });
        renderer.createFontStyle = () => ['16px Arial', 'Arial', '16px'];

        await renderer.renderTextNode(buildTextContainer(), buildShadowStyles());

        expect(ctx.setTransform).toHaveBeenCalledWith(1, 0, 0, 1, -142, 0);
        deepStrictEqual(valuesOf(sets, 'offsetX'), [142 + 2]);
        deepStrictEqual(valuesOf(sets, 'offsetY'), [3]);
        deepStrictEqual(valuesOf(sets, 'blur'), [4]);
    });

    it('paints decoration shadows first and only draws a strike above the glyphs', () => {
        const ctx = buildBaseCtx();
        const layers: string[] = [];
        let shadow = false;
        Object.assign(ctx, {
            getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
            setTransform: () => {
                shadow = true;
            },
            restore: () => {
                shadow = false;
            },
            fillRect: () => layers.push(shadow ? 'line shadow' : 'line'),
            fillText: () => layers.push(shadow ? 'text shadow' : 'text')
        });
        const styles = buildShadowStyles();
        styles.textDecorationLine = [TEXT_DECORATION_LINE.UNDERLINE, TEXT_DECORATION_LINE.LINE_THROUGH];
        new TextRenderer({ ctx, options: { scale: 1 } }).renderTextNode(buildTextContainer(), styles);
        expect(layers).toEqual(['line shadow', 'line shadow', 'text shadow', 'line', 'text', 'line']);
    });

    it('keeps the stroke first in Blink when SVG markers precede the text layers', () => {
        const ctx = buildBaseCtx();
        const layers: string[] = [];
        Object.assign(ctx, {
            getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
            setTransform: () => layers.push('shift'),
            strokeText: () => layers.push('stroke'),
            fillText: () => layers.push('fill')
        });
        const styles = buildShadowStyles();
        styles.webkitTextStrokeWidth = 3;
        styles.webkitTextStrokeColor = styles.color;
        styles.paintOrder = [PAINT_ORDER_LAYER.MARKERS, PAINT_ORDER_LAYER.STROKE, PAINT_ORDER_LAYER.FILL];
        new TextRenderer({ ctx, options: { scale: 1 } }).renderTextNode(buildTextContainer(), styles);
        expect(layers).toEqual(['stroke', 'shift', 'fill', 'fill']);
    });

    it('casts a shadow from an opaque glyph and paints the actual translucent fill only once', () => {
        const ctx = buildBaseCtx();
        const matrix = { a: 0, b: 2, c: -2, d: 0, e: 200, f: 0 };
        let tx = matrix.e;
        const fills: [string, number, number, number, number][] = [];
        Object.assign(ctx, {
            getTransform: () => matrix,
            setTransform: (_a: number, _b: number, _c: number, _d: number, x: number) => {
                tx = x;
            },
            restore: () => {
                tx = matrix.e;
            },
            fillText: () =>
                fills.push([String(ctx.fillStyle), tx, ctx.shadowOffsetX, ctx.shadowOffsetY, ctx.shadowBlur])
        });
        const styles = buildShadowStyles();
        styles.color = 0xff000080;
        const renderer = new TextRenderer({ ctx, options: { scale: 1 } });
        renderer.renderTextNode(buildTextContainer(), styles);
        expect(fills).toHaveLength(2);
        const [mask, fill] = fills;
        expect(mask![0]).not.toEqual(fill![0]);
        expect(mask![1] + mask![2]).toBe(194);
        expect(mask!.slice(3)).toEqual([4, 8]);
        expect(fill![1]).toBe(200);
    });
});
