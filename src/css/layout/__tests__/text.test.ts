import { afterEach, describe, it, expect, vi } from 'vitest';
import type { Context } from '../../../core/context';
import { FEATURES } from '../../../core/features';
import type { CSSParsedDeclaration } from '../../index';
import { WRITING_MODE } from '../../property-descriptors/writing-mode';
import { TEXT_OVERFLOW } from '../../property-descriptors/text-overflow';
import { TEXT_ALIGN } from '../../property-descriptors/text-align';
import { DIRECTION } from '../../property-descriptors/direction';
import { WHITE_SPACE } from '../../property-descriptors/white-space';
import { parseTextBounds } from '../text';
import { CanvasLanguage } from '../../grouped/font-styles';
import { createMockContext } from '../../../render/__mocks__/canvas';
import { Bounds } from '../bounds';

vi.mock('../../../core/features');

const context = { windowBounds: new Bounds(9, 5, 640, 480) } as Context;
const styles = {
    writingMode: WRITING_MODE.HORIZONTAL_TB,
    letterSpacing: 0,
    textDecorationLine: []
} as unknown as CSSParsedDeclaration;

const measure = (text: string, options = {}, wrap?: string, overlap = 0, measurement = {}) => {
    const node = document.createTextNode(text);
    const ranges: number[][] = [];
    const range = document.createRange();
    const created = vi.spyOn(document, 'createRange').mockReturnValue(range);
    range.getClientRects = () => {
        const { startOffset, endOffset } = range;
        ranges.push([startOffset, endOffset]);
        const advance = overlap ? 8 : 1;
        const rect = new DOMRect(startOffset * advance, 1, (endOffset - startOffset) * advance + overlap, 15);
        return (text.slice(startOffset, endOffset) === wrap ? [rect, rect] : [rect]) as unknown as DOMRectList;
    };
    const bounds = parseTextBounds(context, text, Object.assign({}, styles, options), node, measurement);
    return { ranges, created, bounds };
};

afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(FEATURES, 'CSS_PAINT_MODEL');
});

describe('text layout', () => {
    it.each(['-12', '100%', '$1,250.00', 'ab-cd'])('keeps punctuation in a single measured run for %s', (text) => {
        const { ranges, bounds } = measure(text);
        expect(ranges).toEqual([[0, text.length]]);
        expect(bounds.map((b) => b.text)).toEqual([text]);
    });

    it('falls back to separate runs across a real line break', () => {
        const { bounds, created } = measure('ab-cd', {}, 'ab-cd');
        expect(created).toHaveBeenCalledTimes(1);
        expect(bounds.map((b) => b.text)).toEqual(['ab', '-', 'cd']);
    });

    it('keeps the whole word for paint and uses one live Range for its emphasis positions', () => {
        Object.defineProperty(FEATURES, 'CSS_PAINT_MODEL', { value: 'gecko', configurable: true });
        const { ranges, created, bounds } = measure('To', { textEmphasisStyle: 'H', fontSize: { number: 16 } });
        expect(created).toHaveBeenCalledOnce();
        expect(ranges).toEqual([
            [0, 2],
            [0, 1],
            [1, 2]
        ]);
        expect(bounds.map((b) => b.text)).toEqual(['To']);
        expect(bounds[0]!.emphasis).toEqual([
            { text: 'T', center: 0.5, width: 1 },
            { text: 'o', center: 1.5, width: 1 }
        ]);
    });

    it('reuses a measured full-em Han run and skips extra probes for single clusters', () => {
        Object.defineProperty(FEATURES, 'CSS_PAINT_MODEL', { value: 'gecko', configurable: true });
        const style = { textEmphasisStyle: 'H', fontSize: { number: 1 } };
        const { ranges, bounds } = measure('中文', style);
        expect(ranges).toEqual([[0, 2]]);
        expect(bounds[0]!.emphasis?.map((g) => g.center)).toEqual([0.5, 1.5]);
        expect(measure('e\u0301', style).ranges).toEqual([[0, 2]]);
        expect(measure('To').ranges).toEqual([[0, 2]]);
    });

    const simple = {
        fontFamily: ['serif'],
        fontSize: { number: 16 },
        fontVariant: ['normal'],
        fontStyle: 'normal',
        fontWeight: 400,
        textAlign: TEXT_ALIGN.START,
        direction: DIRECTION.LTR,
        wordSpacing: '0px',
        textShadow: []
    };
    const probe = (width: number) => ({ textContext: { measureText: vi.fn(() => ({ width })) } });

    it('reuses at most four zero-area probes for alternating languages without leaving DOM siblings', () => {
        Object.defineProperty(FEATURES, 'CSS_PAINT_MODEL', { value: 'blink', configurable: true });
        const clone = document.implementation.createHTMLDocument();
        const languages = new CanvasLanguage(clone);
        const measurement = { languages, fontDocument: clone };
        const seen: string[] = [];
        const canvases: HTMLCanvasElement[] = [];
        const proto = clone.createElement('canvas').constructor.prototype as HTMLCanvasElement;
        vi.spyOn(proto, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
            const canvas = this;
            canvases.push(canvas);
            const ctx = Object.assign(createMockContext(), { canvas });
            Object.defineProperty(ctx, 'font', { set: () => seen.push(canvas.lang) });
            vi.mocked(ctx.measureText).mockReturnValue({ width: 7 } as TextMetrics);
            return ctx;
        });
        for (const language of ['ja', 'zh', 'ko', 'en', 'ja', 'zh', 'ko', 'en', 'ar', 'hi', 'fr', 'de', 'ja']) {
            const { bounds } = measure('one two', { ...simple, language }, undefined, 0, measurement);
            expect(bounds.map((r) => r.text)).toEqual(['one two']);
            expect(clone.body.childElementCount).toBe(0);
        }
        expect(seen).toEqual(['ja', 'zh', 'ko', 'en', 'ar', 'hi', 'fr', 'de', 'ja']);
        expect(canvases).toHaveLength(4);
        for (const canvas of canvases) {
            expect([canvas.width, canvas.height, canvas.isConnected, canvas.hasAttribute('lang')]).toEqual([
                0,
                0,
                false,
                false
            ]);
        }
    });

    it('keeps a WebKit stroke on one line only when the measured advance agrees', () => {
        Object.defineProperty(FEATURES, 'CSS_PAINT_MODEL', { value: 'webkit', configurable: true });
        const stroke = { ...simple, webkitTextStrokeWidth: 6 };
        const runs = (width: number, extra = {}) =>
            measure('one two', { ...stroke, ...extra }, undefined, 0, probe(width)).bounds.map((run) => run.text);
        expect(runs(7)).toEqual(['one two']);
        expect(runs(7, { textAlign: TEXT_ALIGN.CENTER })).toEqual(['one two']);
        expect(runs(7.1)).toEqual(['one', 'two']);
        expect(runs(7, { wordSpacing: '4px' })).toEqual(['one', 'two']);
        Object.defineProperty(FEATURES, 'CSS_PAINT_MODEL', { value: 'gecko', configurable: true });
        expect(runs(7)).toEqual(['one', 'two']);
    });

    it.each([TEXT_ALIGN.CENTER, TEXT_ALIGN.RIGHT, TEXT_ALIGN.END])(
        'retains WebKit alignment %s without snapping the words separately',
        (textAlign) => {
            const runs = (width: number, extra = {}) =>
                measure('one two', { ...simple, textAlign, ...extra }, undefined, 0, probe(width)).bounds.map(
                    (run) => run.text
                );
            Object.defineProperty(FEATURES, 'CSS_PAINT_MODEL', { value: 'webkit', configurable: true });
            expect(runs(7)).toEqual(['one two']);
            expect(runs(7.2)).toEqual(['one', 'two']);
            expect(runs(7, { wordSpacing: '4px' })).toEqual(['one', 'two']);
            expect(runs(7, { textOverflow: TEXT_OVERFLOW.ELLIPSIS })).toEqual(['one', ' ', 'two']);
            for (const value of ['blink', 'gecko']) {
                Object.defineProperty(FEATURES, 'CSS_PAINT_MODEL', { value, configurable: true });
                expect(runs(7)).toEqual(['one', 'two']);
            }
        }
    );

    it('uses a single range and paint run when a whole phrase has the same canvas advance', () => {
        const measurement = probe(6.99);
        const { bounds, ranges } = measure('one two', simple, undefined, 0, measurement);
        expect(bounds.map((b) => b.text)).toEqual(['one two']);
        expect(ranges).toEqual([[0, 7]]);
        expect(measurement.textContext.measureText).toHaveBeenCalledWith('one two');
    });

    it('keeps single-box multilingual text shaped and respects the measured direction', () => {
        Object.defineProperty(FEATURES, 'CSS_PAINT_MODEL', { value: 'webkit', configurable: true });
        const rtl = { ...simple, direction: DIRECTION.RTL };
        const value = 'مرحبا بالعالم';
        const measurement = probe(value.length);
        const runs = (options: object, width = value.length) =>
            measure(value, { ...rtl, ...options }, undefined, 0, probe(width)).bounds.map((run) => run.text);
        const { bounds } = measure(value, rtl, undefined, 0, measurement);
        expect(bounds.map((run) => run.text)).toEqual([value]);
        expect(measurement.textContext).toHaveProperty('direction', 'rtl');
        expect(runs({}, value.length + 1)).toEqual(['مرحبا', 'بالعالم']);
        expect(runs({ bidiOverride: true })).toEqual(['مرحبا', 'بالعالم']);
        expect(runs({ wordSpacing: '2px' })).toEqual(['مرحبا', 'بالعالم']);
        expect(measure(value, rtl, value, 0, probe(value.length)).bounds).toHaveLength(2);
    });

    it('retains the separate origins of fallback words in Blink', () => {
        Object.defineProperty(FEATURES, 'CSS_PAINT_MODEL', { value: 'blink', configurable: true });
        const value = 'ทดสอบ วันนี้';
        const { bounds } = measure(value, simple, undefined, 0, probe(value.length));
        expect(bounds.map((run) => run.text)).toEqual(['ทดสอบ', 'วัน', 'นี้']);
    });

    it.each([true, false])('uses complete DOM lines only if every advance matches (%s)', (match) => {
        const value = 'one two three four five six';
        const node = document.createTextNode(value);
        const range = document.createRange();
        vi.spyOn(document, 'createRange').mockReturnValue(range);
        const rects = vi.fn(() => {
            const { startOffset: start, endOffset: end } = range;
            const boxes = [];
            if (start < 13) boxes.push(new DOMRect(12 + start, 1, Math.min(end, 13) - start, 15));
            if (end > 14) boxes.push(new DOMRect(Math.max(start - 14, 0), 21, end - Math.max(start, 14), 15));
            return boxes as unknown as DOMRectList;
        });
        range.getClientRects = rects;
        const measureText = (text: string) => ({ width: text.length + (!match && text.startsWith('four') ? 1 : 0) });
        const textContext = { measureText } as CanvasRenderingContext2D;
        const runs = parseTextBounds(context, value, Object.assign({}, styles, simple), node, { textContext });
        if (match) {
            expect(runs.map(({ text, bounds }) => [text, bounds.left, bounds.top])).toEqual([
                ['one two three', 21, 6],
                ['four five six', 9, 26]
            ]);
            expect(rects.mock.calls.length).toBeLessThan(6);
        } else {
            expect(runs.map((run) => run.text)).toEqual(value.split(' '));
        }
    });

    describe.each(['blink', 'gecko', 'webkit'])('short lines in %s', (model) => {
        it.each([true, false])('checks every advance before using a fractional origin (%s)', (match) => {
            Object.defineProperty(FEATURES, 'CSS_PAINT_MODEL', { value: model, configurable: true });
            const value = 'one two three';
            const node = document.createTextNode(value);
            const range = document.createRange();
            vi.spyOn(document, 'createRange').mockReturnValue(range);
            range.getClientRects = () => {
                const boxes = [];
                if (range.startOffset < 7) boxes.push(new DOMRect(3.5, 1, 7, 15));
                if (range.endOffset > 8) boxes.push(new DOMRect(4.5, 20, match ? 5 : 6, 15));
                return boxes as unknown as DOMRectList;
            };
            const textContext = { measureText: (text: string) => ({ width: text.length }) } as CanvasRenderingContext2D;
            const runs = parseTextBounds(context, value, Object.assign({}, styles, simple), node, { textContext });
            expect(runs.map((run) => run.text)).toEqual(match ? ['one two', 'three'] : ['one', 'two', 'three']);
            if (match) expect(runs.map((run) => run.bounds.left)).toEqual([12.5, 13.5]);
        });
    });

    it('keeps DOM word positions when canvas kerning differs or the line wraps', () => {
        const { bounds, ranges } = measure('A i A', simple, undefined, 0, probe(6.2));
        expect(bounds.map((b) => b.bounds.left)).toEqual([9, 11, 13]);
        expect(ranges).toHaveLength(4);
        const measurement = probe(7);
        expect(measure('one two', simple, 'one two', 0, measurement).bounds).toHaveLength(2);
        expect(measurement.textContext.measureText).not.toHaveBeenCalled();
    });

    it('preserves the decoration phase through a space only when the shaped advance matches', () => {
        const decorated = { ...simple, textDecorationLine: [1], textShadow: [{}] };
        const runs = (width: number) => measure('one two', decorated, undefined, 0, probe(width)).bounds;
        expect(runs(7).map((run) => run.text)).toEqual(['one two']);
        expect(runs(7.1).map((run) => run.text)).toEqual(['one', ' ', 'two']);
    });

    it.each([
        { wordSpacing: '4px' },
        { direction: DIRECTION.RTL },
        { textShadow: [{}] },
        { textShadow: [{}, {}], color: 0x11223388 },
        { textEmphasisStyle: 'dot' }
    ])('avoids shaping across spaces with %o', (options) => {
        Object.defineProperty(FEATURES, 'CSS_PAINT_MODEL', { value: 'gecko', configurable: true });
        const measurement = probe(7);
        expect(measure('one two', { ...simple, ...options }, undefined, 0, measurement).bounds).toHaveLength(2);
        expect(measurement.textContext.measureText).not.toHaveBeenCalled();
    });

    it('keeps adjacent shadow layers together across collapsed spaces but preserves the source offsets', () => {
        Object.defineProperty(FEATURES, 'CSS_PAINT_MODEL', { value: 'webkit', configurable: true });
        const value = '  one  two three \n    four five six  ';
        const node = document.createTextNode(value);
        const range = document.createRange();
        vi.spyOn(document, 'createRange').mockReturnValue(range);
        const start = value.indexOf('four');
        const box = (x: number, y: number, width: number) => new DOMRect(x, y, width, 15);
        range.getClientRects = () => {
            const boxes = [];
            if (range.startOffset < start) {
                boxes.push(box(12, 1, 4));
                if (range.endOffset > value.indexOf('two')) boxes.push(box(16, 1, 9));
            }
            if (range.endOffset > start) boxes.push(box(0, 21, 13));
            return boxes as unknown as DOMRectList;
        };
        const textContext = { measureText: (text: string) => ({ width: text.length }) } as CanvasRenderingContext2D;
        const options = Object.assign({}, styles, simple, { whiteSpace: WHITE_SPACE.NORMAL, textShadow: [{}, {}] });
        const runs = parseTextBounds(context, value, options, node, { textContext });
        expect(runs.map(({ text, bounds }) => [text, bounds.left, bounds.top, bounds.width])).toEqual([
            ['one two three', 21, 6, 13],
            ['four five six', 9, 26, 13]
        ]);
        expect(node.data).toBe(value);
    });

    it.each(['\u00a0', '\u2003'])('retains non-collapsing space %s next to a collapsed edge', (space) => {
        Object.defineProperty(FEATURES, 'CSS_PAINT_MODEL', { value: 'webkit', configurable: true });
        const value = ' ' + space + 'one two' + space + ' ';
        const node = document.createTextNode(value);
        const range = document.createRange();
        vi.spyOn(document, 'createRange').mockReturnValue(range);
        range.getClientRects = () => [new DOMRect(0, 1, 9, 15)] as unknown as DOMRectList;
        const textContext = { measureText: (text: string) => ({ width: text.length }) } as CanvasRenderingContext2D;
        const options = Object.assign({}, styles, simple, { whiteSpace: WHITE_SPACE.NORMAL });
        const runs = parseTextBounds(context, value, options, node, { textContext });
        expect(runs.map((run) => run.text)).toEqual([space + 'one two' + space]);
    });

    it.each([false, true])('measures which edge space survives next to a WebKit sibling (leading=%s)', (leading) => {
        Object.defineProperty(FEATURES, 'CSS_PAINT_MODEL', { value: 'webkit', configurable: true });
        const value = '\n  one  two   ';
        const node = document.createTextNode(value);
        const range = document.createRange();
        vi.spyOn(document, 'createRange').mockReturnValue(range);
        const reads: number[] = [];
        range.getClientRects = () => {
            reads.push(range.endOffset);
            const width = range.endOffset === value.length ? 8 : Number(leading);
            return [new DOMRect(11.5, 1, width, 15)] as unknown as DOMRectList;
        };
        const textContext = { measureText: (text: string) => ({ width: text.length }) } as CanvasRenderingContext2D;
        const options = Object.assign({}, styles, simple, { whiteSpace: WHITE_SPACE.NORMAL });
        const runs = parseTextBounds(context, value, options, node, { textContext });
        expect(runs.map((run) => run.text)).toEqual([leading ? ' one two' : 'one two ']);
        expect(runs[0]!.bounds.left).toBe(20.5);
        expect(reads).toEqual([value.length, value.indexOf('one')]);
    });

    it.each([1 / 65536, -1 / 65536, 6])('checks WebKit fragments at a collapsed gap of %s px', (gap) => {
        Object.defineProperty(FEATURES, 'CSS_PAINT_MODEL', { value: 'webkit', configurable: true });
        const value = '   a  b c  d  e  f  g ';
        const node = document.createTextNode(value);
        const range = document.createRange();
        vi.spyOn(document, 'createRange').mockReturnValue(range);
        const next = value.indexOf('d');
        range.getClientRects = () => {
            const boxes = [];
            if (range.startOffset < next) boxes.push(new DOMRect(0, 1, 6, 15));
            if (range.endOffset > next) boxes.push(new DOMRect(6 + gap, 1, 7, 15));
            return boxes as unknown as DOMRectList;
        };
        const textContext = { measureText: (text: string) => ({ width: text.length }) } as CanvasRenderingContext2D;
        const options = Object.assign({}, styles, simple, { whiteSpace: WHITE_SPACE.NOWRAP });
        const runs = parseTextBounds(context, value, options, node, { textContext });
        expect(runs.map((run) => run.text)).toEqual(gap === 6 ? [...'abcdefg'] : ['a b c d e f g']);
    });

    it.each([WHITE_SPACE.PRE, WHITE_SPACE.PRE_LINE, WHITE_SPACE.PRE_WRAP, WHITE_SPACE.BREAK_SPACES])(
        'retains positions across preserved line breaks in %s even if the total advance matches',
        (whiteSpace) => {
            const measurement = probe(7);
            expect(measure('one\ntwo', { ...simple, whiteSpace }, undefined, 0, measurement).bounds).toHaveLength(2);
            expect(measurement.textContext.measureText).not.toHaveBeenCalled();
        }
    );

    it('reuses one range for disjoint words and skips unpainted spaces', () => {
        const { created, ranges, bounds } = measure('  one  two ');
        expect(created).toHaveBeenCalledTimes(1);
        expect(ranges).toEqual([
            [2, 5],
            [7, 10]
        ]);
        expect(bounds.map((b) => b.bounds.left)).toEqual([11, 16]);
    });

    it('keeps adjacent fallback glyphs shaped together across outward-rounded WebKit ranges', () => {
        Object.defineProperty(FEATURES, 'CSS_PAINT_MODEL', { value: 'webkit', configurable: true });
        const { bounds } = measure('第3节  第4节', {}, undefined, 1);
        expect(bounds.map((b) => b.text)).toEqual(['第3节', '第4节']);
        expect(bounds[0]?.bounds.width).toBe(25);
        expect(measure('第3节', { letterSpacing: 1 }, undefined, 1).bounds).toHaveLength(3);
        expect(measure('第3节', {}, undefined, 0).bounds).toHaveLength(3);
    });

    it('does not create a range for plain whitespace', () => {
        const { created, bounds } = measure('  \n\t');
        expect(created).not.toHaveBeenCalled();
        expect(bounds).toEqual([]);
    });

    it('keeps partial range advances and recovers the exact line heights for WebKit', () => {
        Object.defineProperty(FEATURES, 'CSS_PAINT_MODEL', { value: 'webkit', configurable: true });
        const text = 'AA BB CC';
        const node = document.createTextNode(text);
        const range = document.createRange();
        vi.spyOn(document, 'createRange').mockReturnValue(range);
        const rects = vi.fn(() => {
            const { startOffset, endOffset } = range;
            if (startOffset === 0 && endOffset === text.length) {
                return [new DOMRect(0, 1.01, 32, 20.947), new DOMRect(0, 25.01, 12, 20.947)] as unknown as DOMRectList;
            }
            return [
                new DOMRect(startOffset === 3 ? 20 : 0, startOffset === 6 ? 25 : 1, 12, 20.9375)
            ] as unknown as DOMRectList;
        });
        range.getClientRects = rects;
        expect(parseTextBounds(context, text, styles, node).map((run) => run.bounds)).toEqual([
            new Bounds(9, 6.01, 12, 20.947),
            new Bounds(29, 6.01, 12, 20.947),
            new Bounds(9, 30.01, 12, 20.947)
        ]);
        expect(rects).toHaveBeenCalledTimes(4);
    });

    it('keeps the full WebKit decoration box without shifting the glyphs in either column', () => {
        Object.defineProperty(FEATURES, 'CSS_PAINT_MODEL', { value: 'webkit', configurable: true });
        const node = document.createTextNode('ABCD');
        const range = document.createRange();
        vi.spyOn(document, 'createRange').mockReturnValue(range);
        const rects = vi.fn(() => {
            const i = range.startOffset;
            if (!i && range.endOffset === 4) {
                return [
                    new DOMRect(60.2421875, 1, 33.515625, 40),
                    new DOMRect(20.2421875, 1, 33.515625, 40)
                ] as unknown as DOMRectList;
            }
            return [
                new DOMRect(i < 2 ? 60.265625 : 20.265625, 1 + (i % 2) * 20, 33.515625, 20)
            ] as unknown as DOMRectList;
        });
        range.getClientRects = rects;
        const column = { ...styles, writingMode: WRITING_MODE.VERTICAL_RL } as CSSParsedDeclaration;
        parseTextBounds(context, node.data, column, node);
        expect(rects).toHaveBeenCalledTimes(4);
        rects.mockClear();
        const runs = parseTextBounds(
            context,
            node.data,
            { ...column, textDecorationLine: [1] } as CSSParsedDeclaration,
            node
        );
        expect(rects).toHaveBeenCalledTimes(5);
        expect(runs[0]).toMatchObject({
            bounds: { left: 69.265625 },
            column: new Bounds(69.2421875, 6, 33.515625, 40)
        });
        expect(runs[2]).toMatchObject({
            bounds: { left: 29.265625 },
            column: new Bounds(29.2421875, 6, 33.515625, 40)
        });
    });

    it('retains whitespace when it is decorated', () => {
        const { bounds } = measure('a b', { textDecorationLine: [1] });
        expect(bounds.map((b) => b.text)).toEqual(['a', ' ', 'b']);
    });

    it.each([{ textOverflow: TEXT_OVERFLOW.ELLIPSIS }, { webkitLineClamp: 2 }])(
        'preserves spaces for reconstruction of a truncated line in %o',
        (options) => {
            expect(
                measure('a b c', options)
                    .bounds.map(({ text }) => text)
                    .join('')
            ).toBe('a b c');
        }
    );

    it.each([{ writingMode: WRITING_MODE.VERTICAL_RL }, { letterSpacing: 2 }])(
        'measures whole graphemes with UTF-16 indices in %o',
        (options) => {
            const { ranges, bounds, created } = measure('🚀e\u0301 🧑‍💻', options);
            expect(bounds.map((b) => b.text)).toEqual(['🚀', 'e\u0301', '🧑‍💻']);
            expect(ranges).toEqual([
                [0, 2],
                [2, 4],
                [5, 10]
            ]);
            expect(created).toHaveBeenCalledTimes(1);
        }
    );

    it('retains cursive joining forms while measuring adjacent Latin letters separately', () => {
        const { bounds } = measure('AB مرحبا CD', { letterSpacing: 2 });
        expect(bounds.map(({ text }) => text)).toEqual(['A', 'B', 'مرحبا', 'C', 'D']);
    });

    it('measures a wrapped word one grapheme at a time at its actual offset', () => {
        const { ranges, created, bounds } = measure('a be\u0301 c', {}, 'be\u0301');
        expect(created).toHaveBeenCalledTimes(1);
        expect(ranges).toEqual([
            [0, 1],
            [2, 5],
            [2, 3],
            [3, 5],
            [6, 7]
        ]);
        expect(bounds.map((b) => b.text)).toEqual(['a', 'b', 'e\u0301', 'c']);
    });

    it.each(['a b', 'a   b', 'a\tb', 'a\nb', 'a\r\nb', 'a\u00a0b'])(
        'measures both words without editing the DOM in %j',
        (value) => {
            const parent = document.createElement('div');
            const node = document.createTextNode(value);
            parent.appendChild(node);
            const range = document.createRange();
            const offsets: number[][] = [];
            range.getClientRects = () => {
                offsets.push([range.startOffset, range.endOffset]);
                return [new DOMRect(range.startOffset * 7, 0, 7, 14)] as unknown as DOMRectList;
            };
            const create = vi.spyOn(document, 'createRange').mockReturnValue(range);
            const replace = vi.spyOn(parent, 'replaceChild');
            const elements = vi.spyOn(document, 'createElement');
            const bounds = parseTextBounds(context, node.data, styles, node);
            expect(bounds.map((b) => b.text)).toEqual(['a', 'b']);
            expect(offsets).toEqual([
                [0, 1],
                [value.length - 1, value.length]
            ]);
            expect(bounds[1]!.bounds.left).toBe(9 + (value.length - 1) * 7);
            expect(create).toHaveBeenCalledOnce();
            expect(replace).not.toHaveBeenCalled();
            expect(elements).not.toHaveBeenCalled();
            expect(parent.textContent).toBe(value);
            expect(parent.childNodes).toHaveLength(1);
            expect(parent.firstChild).toBe(node);
            expect(parent.querySelector('html2canvaswrapper')).toBeNull();
        }
    );

    it('keeps the original node and its neighbours if a range read throws', () => {
        const parent = document.createElement('div');
        const node = document.createTextNode('a b');
        parent.append('before', node, 'after');
        const range = document.createRange();
        range.getClientRects = () => {
            throw new Error('measurement failed');
        };
        vi.spyOn(document, 'createRange').mockReturnValue(range);
        const replace = vi.spyOn(parent, 'replaceChild');
        expect(() => parseTextBounds(context, node.data, styles, node)).toThrow('measurement failed');
        expect(replace).not.toHaveBeenCalled();
        expect(parent.textContent).toBe('beforea bafter');
        expect(parent.childNodes[1]).toBe(node);
    });
});

describe('client rect selection', () => {
    const read = (...rects: DOMRect[]) => Bounds.fromDOMRectList(context, rects as unknown as DOMRectList);
    const point = new DOMRect(1, 2, 0, 0);
    const height = new DOMRect(3, 4, 0, 16);
    const width = new DOMRect(5, 6, 18, 9);

    it('prefers nonzero width, then height, then the first position', () => {
        expect(read(point, height, width)).toEqual(new Bounds(14, 11, 18, 9));
        expect(read(point, height, point)).toEqual(new Bounds(12, 9, 0, 16));
        expect(read(point)).toEqual(new Bounds(10, 7, 0, 0));
        expect(read()).toBe(Bounds.EMPTY);
    });
});
