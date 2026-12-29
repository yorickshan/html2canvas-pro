import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { createRealContext } from '../../core/__mocks__/render-context';
import { FEATURES } from '../../core/features';
import { Bounds } from '../../css/layout/bounds';
import { TextBounds } from '../../css/layout/text';
import { TextareaElementContainer } from '../elements/textarea-element-container';
import { createTextareaProbe, resolveTabSizes, textareaKey } from '../textarea-layout';
import { measureLineBoxes } from '../line-measurement';

const context = createRealContext();
let field: HTMLTextAreaElement;

beforeEach(() => {
    field = document.body.appendChild(document.createElement('textarea'));
});
afterEach(() => {
    field.remove();
    vi.restoreAllMocks();
});

const editor = (value: string, width: number, style = 'text-align-last:justify', left = 10) => {
    field.value = value;
    field.style.cssText = 'display:block;border:none;padding:0;font:16px Arial;white-space:pre-wrap;' + style;
    const area = new TextareaElementContainer(context, field);
    area.bounds = new Bounds(left, 20, width, 32);
    return area;
};

const paintModel = (engine: 'gecko' | 'webkit') => vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(engine);

const line = (width: number, read: (node: Text, offset: number) => DOMRect[]) => {
    const row = new DOMRect(0, 0, width, 16);
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([row] as unknown as DOMRectList);
    // JSDOM has real Range endpoints but no layout.
    const range = document.createRange();
    Object.assign(range, {
        getClientRects: () => read(range.startContainer as Text, range.startOffset),
        getBoundingClientRect: () => row
    });
    vi.spyOn(document, 'createRange').mockReturnValue(range);
};

describe('textarea paragraph alignment', () => {
    it('shares measured rows only for matching last-line alignment', () => {
        const make = (last: string) => editor('same', 160, 'text-align:left;text-align-last:' + last, 1);
        const fields = [make('right'), make('center'), make('right')];
        const samples: string[] = [];
        vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
            const last = this.parentElement?.style.textAlignLast ?? '';
            samples.push(last);
            return [new DOMRect(last === 'right' ? 120 : 60, 0, 40, 16)] as unknown as DOMRectList;
        });
        measureLineBoxes(document, fields);
        expect(samples).toEqual(['right', 'center']);
        expect(fields.map((field) => field.textBounds?.[0]?.bounds.left)).toEqual([121, 61, 121]);
        expect(make('auto').layout).toBeUndefined();
    });

    it.each([
        ['ab cd', ['ab', 'cd'], [0, 100]],
        ['  ab', ['ab'], [100]],
        ['章\uFE00مرحبا👨‍👩‍👧‍👦𠀀', ['章\uFE00', 'مرحبا', '👨‍👩‍👧‍👦', '𠀀'], [0, 20, 40, 60]]
    ] as const)('keeps complete graphemes and shaped words in %s', (value, words, positions) => {
        const box = editor(value, 120, 'text-align:center;text-align-last:justify');
        line(120, (_node, offset) => {
            const i = words.findIndex((word) => value.indexOf(word) === offset);
            return [new DOMRect(positions[i], 0, 20, 16)];
        });
        measureLineBoxes(document, [box]);
        expect(box.textBounds?.map(({ text, bounds }) => [text, bounds.left])).toEqual(
            words.map((word, i) => [word, 10 + positions[i]!])
        );
    });

    it.each([
        ['小河小溪', 140, [0, 1, 2, 3], [0, 30, 70, 110], [30, 40, 40, 30], [10, 50, 90, 130]],
        ['书写مرحبا中文', 210, [0, 1, 2, 7, 8], [0, 30, 80, 130, 180], [30, 50, 50, 50, 30], [10, 50, 90, 160, 200]]
    ] as const)(
        'uses the visible start of a Gecko justification box (%s)',
        (value, width, offsets, starts, widths, expected) => {
            paintModel('gecko');
            const box = editor(value, width);
            line(width, (node, offset) => {
                const i = offsets.findIndex((x) => x === offset);
                const natural = node.parentElement?.style.whiteSpace === 'pre';
                return [new DOMRect(starts[i], 0, natural ? 20 : widths[i], 16)];
            });
            measureLineBoxes(document, [box]);
            expect(box.textBounds?.map((run) => run.bounds.left)).toEqual(expected);
        }
    );

    it('uses the whole visual width of a word spanning a bidirectional boundary', () => {
        paintModel('gecko');
        const box = editor('בית汉字', 150, 'direction:rtl');
        line(80, () => [new DOMRect(50, 0, 30, 16), new DOMRect(0, 0, 50, 16)]);
        measureLineBoxes(document, [box]);
        expect(box.textBounds).toEqual([new TextBounds(field.value, new Bounds(10, 20, 80, 16))]);
    });

    it.each([
        [100, 90.25, 90.25],
        [100, 91, 90],
        [80, 90.25, 10],
        [100, null, 90]
    ] as const)('keeps a WebKit word in its original range (%i, %s)', (width, word, left) => {
        paintModel('webkit');
        const first = editor('ef gh', 100);
        const other = editor('ef gh', 100, undefined, 35);
        line(width, (node, start) => {
            if (node.data === 'gh' && word === null) throw new Error('unavailable');
            const x = node.data === 'gh' ? Number(word) - 10 : start ? 80 : 0;
            return [new DOMRect(x, 0, 18, 16)];
        });
        const markup = document.body.innerHTML;
        measureLineBoxes(document, [first, other]);
        expect(first.textBounds?.at(-1)?.bounds.left).toBe(left);
        expect(other.textBounds?.at(-1)?.bounds.left).toBe(left + 25);
        expect(document.body.innerHTML).toBe(markup);
    });

    it('compares a justified word with its partial range in the same viewport units', () => {
        paintModel('webkit');
        vi.spyOn(FEATURES, 'UNSCALED_ZOOM_RECTS', 'get').mockReturnValue(true);
        const area = editor('ef gh', 100);
        area.layoutZoom = { scale: 1.5, x: 0, y: 0 };
        line(100, (node, offset) => [new DOMRect(node.data === 'gh' ? 80.25 : offset ? 80 : 0, 0, 18, 16)]);
        measureLineBoxes(document, [area]);
        expect(area.textBounds?.at(-1)?.bounds).toEqual(new Bounds(135.375, 30, 27, 24));
    });

    it('maps measured numeric tabs and partial ranges to the same zoomed grid', () => {
        paintModel('webkit');
        vi.spyOn(FEATURES, 'UNSCALED_ZOOM_RECTS', 'get').mockReturnValue(true);
        const area = editor('a\tb', 100, 'text-align:start;tab-size:4;word-spacing:normal');
        area.layoutZoom = { scale: 1.5, x: 0, y: 0 };
        line(100, (_node, offset) => [new DOMRect(offset ? 26 / 1.5 : 0, 0, 9, 16)]);
        vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
            return [new DOMRect(0, 0, this.textContent === ' ' ? 26.75 / 6 : 100, 16)] as unknown as DOMRectList;
        });
        measureLineBoxes(document, [area]);
        expect(area.textBounds?.at(-1)?.bounds).toEqual(new Bounds(41.75, 30, 13.5, 24));
    });

    it('keeps an emoji at its measured position before an RTL tab', () => {
        const group = '👨‍👩‍👧‍👦';
        const box = editor('a' + group + '\tbd', 168, 'direction:rtl;text-align:start');
        line(60, (_node, offset) => [new DOMRect(offset > group.length ? 115 : offset ? 148 : 139, 0, 18, 16)]);
        measureLineBoxes(document, [box]);
        expect(box.textBounds?.map((run) => [run.text, run.bounds.left])).toEqual([
            ['a', 149],
            [group, 158],
            ['bd', 125]
        ]);
    });

    it('recovers a fractional WebKit tab on a non-justified last line', () => {
        paintModel('webkit');
        const box = editor('ab\tcd', 168, 'text-align:justify;text-align-last:right;tab-size:26px;word-spacing:normal');
        line(60, (_node, offset) => [new DOMRect(offset ? 26 : 0, 0, 17, 16)]);
        vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([
            new DOMRect(0.5, 0, 60, 16)
        ] as unknown as DOMRectList);
        measureLineBoxes(document, [box]);
        expect(box.textBounds?.map((run) => run.bounds.left)).toEqual([10.5, 36.5]);
    });

    it.each([
        ['文𠀀\t新行。', 26.75],
        ['Café\tété', 26.75],
        ['हिंदी\tअगला', 26.75],
        ['カナ\t漢字', 26.75],
        ['한글\t다음', 26.75],
        ['אבג\t中文', 26],
        ['abc\t👨‍👩‍👧‍👦', 26]
    ] as const)('keeps an unambiguous WebKit tab grid for %s', (value, expected) => {
        paintModel('webkit');
        const box = editor(value, 168, 'direction:ltr;text-align:start;tab-size:26.75px;word-spacing:normal');
        line(60, (_node, offset) => [new DOMRect(offset ? 26 : 0, 0, 17, 16)]);
        measureLineBoxes(document, [box]);
        expect(box.textBounds?.map((run) => [run.text, run.bounds.left])).toEqual([
            [value.split('\t')[0], 10],
            [value.split('\t')[1], 10 + expected]
        ]);
    });

    it.each([
        ['a\tb', 26.25],
        ['漢字\t漢字', 26]
    ] as const)('limits small tab adjustments with fallback glyphs in %s', (value, left) => {
        paintModel('webkit');
        const box = editor(value, 168, 'text-align:start;tab-size:26.25px;word-spacing:normal');
        line(60, (_node, offset) => [new DOMRect(offset ? 26 : 0, 0, 17, 16)]);
        measureLineBoxes(document, [box]);
        expect(box.textBounds?.[1]?.bounds.left).toBe(10 + left);
    });

    it('resolves a zoomed pixel tab inside the measured interval without a space probe', () => {
        paintModel('webkit');
        const area = editor('\t😀\tA', 160, 'text-align:start;tab-size:35.3px;word-spacing:normal');
        area.layoutZoom = { scale: 1.5, x: 0, y: 0 };
        line(140, (_node, offset) => [new DOMRect(offset === 1 ? 52 : 105, 0, 16, 20)]);
        measureLineBoxes(document, [area]);
        expect(area.textBounds?.[0]?.bounds.left).toBeCloseTo(67.95);
        expect(area.textBounds?.[1]?.bounds.left).toBeCloseTo(120.9);
    });

    it('keeps the measured tab on an implicitly right aligned last line', () => {
        paintModel('webkit');
        const area = editor('\t😀\tA', 160, 'text-align:right;tab-size:35.3px;word-spacing:normal');
        area.layoutZoom = { scale: 1.5, x: 0, y: 0 };
        line(140, (_node, offset) => [new DOMRect(offset === 1 ? 52 : 105, 0, 16, 20)]);
        measureLineBoxes(document, [area]);
        expect(area.textBounds?.map((run) => run.bounds.left)).toEqual([67, 120]);
    });

    it('leaves a rejected tab-size read local to its row', () => {
        const rows = [document.createElement('div'), document.createElement('div')];
        for (const row of rows) row.style.tabSize = '60px';
        vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => {
            if (element === rows[0]) throw new Error('detached');
            return { tabSize: '90px' } as CSSStyleDeclaration;
        });
        resolveTabSizes(document, rows);
        expect(rows.map((row) => row.style.tabSize)).toEqual(['60px', '40px']);
    });

    it('keeps the measured range for a zoomed multilingual tab', () => {
        paintModel('webkit');
        const box = editor('中文\tTab', 168, 'text-align:start;tab-size:26.75px;word-spacing:normal');
        box.layoutZoom = { scale: 1.25, x: 0, y: 0 };
        expect(createTextareaProbe(document, box, '16px Arial', '22px').space).toBeUndefined();
    });

    it('falls back to the measured tab when the tab property is unavailable', () => {
        paintModel('webkit');
        const box = editor('中文\tTab', 168, 'text-align:start;word-spacing:normal');
        box.layoutZoom = { scale: 1.25, x: 0, y: 0 };
        Object.assign(box.layout!, { tabSize: undefined });
        expect(createTextareaProbe(document, box, '16px Arial', '22px').space).toBeUndefined();
    });

    it('stops after a bounded number of hard lines near the top of a tall editor', () => {
        const sample = editor('a\tb\n'.repeat(2000), 168, 'text-align:start;line-height:24px').sample!.text;
        expect(sample.split('\n').length).toBeLessThan(30);
    });

    it('preserves spaces at soft breaks independently of a normal editor', () => {
        const value = 'TA!               TB';
        const field = editor(value, 120, 'white-space:break-spaces');
        const normal = editor(value, 120, 'white-space:normal');
        const probe = createTextareaProbe(document, field, '16px monospace', '24px');
        expect(probe.row.style.whiteSpace).toBe('break-spaces');
        expect(probe.text.data).toBe(value);
        expect(textareaKey(field, '16px monospace', '24px')).not.toBe(textareaKey(normal, '16px monospace', '24px'));
    });

    it('separates probe languages and keeps a shared origin-independent key', () => {
        const area = editor('言語', 160);
        const key = () => textareaKey(area, '14px serif', '22px');
        area.styles.language = 'ja';
        const japanese = key();
        const probe = createTextareaProbe(document, area, '14px serif', '22px');
        expect(probe.row.lang).toBe('ja');
        expect(probe.row.style.getPropertyValue('-webkit-locale')).toBe('');
        area.styles.language = 'zh';
        const chinese = key();
        expect(chinese).not.toBe(japanese);
        area.layoutZoom = { scale: 1.25, x: 0, y: 0 };
        const zoomed = key();
        expect(zoomed).not.toBe(chinese);
        area.layoutZoom = { scale: 1.25, x: 50, y: 200 };
        expect(key()).toBe(zoomed);
    });

    it('measures different zoom factors separately and reuses positions in page coordinates', () => {
        const make = (scale: number, x: number, y: number, start: number, scroll: number) => {
            field.scrollLeft = 1;
            field.scrollTop = scroll;
            const area = editor('a.b', 160, 'text-align:left', start);
            area.styles.language = 'ja';
            area.layoutZoom = { scale, x, y };
            return area;
        };
        const controls = [make(2, 12, 10, 10, 4), make(1.5, 0, 4, 30, 2), make(2, 40, 30, 50, 8)];
        const samples: number[] = [];
        vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
            const zoom = Number(this.parentElement?.style.zoom || '1');
            samples.push(zoom);
            return [new DOMRect(0, 0, 24 * zoom, 16 * zoom)] as unknown as DOMRectList;
        });
        measureLineBoxes(document, controls);
        expect(samples).toEqual([2, 1.5]);
        expect(controls.map((area) => area.textBounds?.[0]?.bounds)).toEqual([
            new Bounds(30, 42, 48, 32),
            new Bounds(43.5, 31, 36, 24),
            new Bounds(138, 54, 48, 32)
        ]);
    });

    it('scales unzoomed client rectangles exactly once across tabs, shared fields and scroll positions', () => {
        vi.spyOn(FEATURES, 'UNSCALED_ZOOM_RECTS', 'get').mockReturnValue(true);
        const make = (x: number, scroll: number) => {
            field.scrollTop = scroll;
            const area = editor('a\tb', 120, 'text-align:left;tab-size:4');
            area.layoutZoom = { scale: 1.5, x, y: 3 };
            return area;
        };
        const boxes = [make(2, 1), make(10, 3)];
        line(80, (_n, i) => [new DOMRect(i === 0 ? 2 : 18, 0, 6, 16)]);
        measureLineBoxes(document, boxes);
        expect(boxes.map((b) => b.textBounds?.map((r) => r.bounds))).toEqual([
            [new Bounds(20, 31.5, 9, 24), new Bounds(44, 31.5, 9, 24)],
            [new Bounds(28, 28.5, 9, 24), new Bounds(52, 28.5, 9, 24)]
        ]);
    });

    it('measures the ascent once per zoom using the unscaled inline box', () => {
        vi.spyOn(FEATURES, 'UNSCALED_ZOOM_RECTS', 'get').mockReturnValue(true);
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const areas = [2, 1.5, 2].map((scale) => {
            const area = editor('a.b', 120, 'text-align:left');
            area.layoutZoom = { scale, x: 0, y: 0 };
            return area;
        });
        const measured: number[] = [];
        vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([
            new DOMRect(4, 2, 20, 15)
        ] as unknown as DOMRectList);
        vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
            if (this.style.verticalAlign === 'baseline') {
                const scale = Number(this.parentElement?.style.zoom);
                measured.push(scale);
                return new DOMRect(0, scale === 2 ? 16 : 16.5, 0, 0);
            }
            return this.tagName === 'SPAN' ? new DOMRect(0, 1.25, 80, 18) : new DOMRect(0, 0, 120, 22);
        });
        measureLineBoxes(document, areas);
        expect(measured).toEqual([2, 1.5]);
        expect(areas.map((a) => a.lineMetrics?.ascent)).toEqual([14.75, 15.25, 14.75]);
        expect(areas[1]?.textBounds?.[0]?.bounds).toEqual(new Bounds(21, 33, 30, 22.5));
    });

    it('lets the zoomed probe resolve the generic face using the field language', () => {
        const field = editor('漢字', 120);
        field.styles.language = 'zh';
        field.layoutZoom = { scale: 1.25, x: 12, y: 18 };
        const { row } = createTextareaProbe(document, field, '14px serif', '22px');
        expect([row.lang, row.style.zoom, row.style.getPropertyValue('-webkit-locale')]).toEqual(['zh', '1.25', '']);
    });

    it.each([
        ['105.9px', 3, 35.3],
        ['52.95px', 1.5, 35.3],
        ['35.3px', 1, 35.3],
        ['0px', 0, 0],
        ['3.5', 0, 3.5]
    ] as const)('resolves the computed tab size %s at the actual editor zoom', (tabSize, factor, expected) => {
        const area = editor('a\tb', 120, 'text-align:left;tab-size:' + tabSize);
        area.layoutZoom = { scale: 1.5, x: 0, y: 0 };
        const read = window.getComputedStyle.bind(window);
        const measured: string[] = [];
        vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
            if (element instanceof HTMLElement && element.style.tabSize) {
                measured.push(element.style.tabSize);
                return { tabSize: parseFloat(element.style.tabSize) * factor + 'px' } as CSSStyleDeclaration;
            }
            return read(element, pseudo);
        });
        const assigned: number[] = [];
        line(60, (_n, i) => [new DOMRect(i ? 32 : 0, 0, 12, 16)]);
        vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
            assigned.push(parseFloat(this.parentElement!.style.tabSize));
            return [new DOMRect(0, 0, 60, 16)] as unknown as DOMRectList;
        });
        measureLineBoxes(document, [area]);
        expect(measured).toEqual(factor ? [tabSize] : []);
        expect(assigned).toHaveLength(1);
        expect(assigned[0]).toBeCloseTo(expected, 5);
        expect(area.layout?.tabSize).toBe(tabSize);
    });

    it('keeps a scaled space advance for a zoomed mixed-script numeric tab', () => {
        paintModel('webkit');
        const area = editor('中文\tTab', 168, 'text-align:start;tab-size:4;word-spacing:normal');
        area.layoutZoom = { scale: 1.25, x: 0, y: 0 };
        expect(createTextareaProbe(document, area, '16px Arial', '22px').space?.textContent).toBe(' ');
    });

    it('bounds the measured text and cache key at complete tabbed paragraphs', () => {
        const text = 'ab\tcd\n'.repeat(1200);
        const field = editor(text + 'never-measured', 168, 'text-align:start');
        const key = (area: TextareaElementContainer) => textareaKey(area, '16px Arial', '24px');
        const sample = field.sample?.text;
        expect(sample).toBeTruthy();
        expect(sample!.length).toBeLessThanOrEqual(4096);
        expect(sample!.endsWith('\n')).toBe(true);
        expect(key(field)).not.toContain('never-measured');
        expect(key(field)).toBe(key(editor(text + 'full-tail', 168, 'text-align:start')));
        expect(key(field)).not.toBe(key(editor(sample!, 168, 'text-align:start')));
        expect(field.value).toBe(text + 'never-measured');
    });

    it.each(['ab\t' + 'x'.repeat(6000), 'x'.repeat(5000) + '\na\tb\n'])(
        'avoids probing a partial first paragraph %#',
        (value) => {
            const box = editor(value, 168);
            expect(box.sample?.text).toBeUndefined();
            expect(box.layout).toBeUndefined();
        }
    );

    it('uses the full streaming value when the visible window extends beyond a tab sample', () => {
        const box = editor('a\tb\n'.repeat(1500), 168, 'white-space:pre');
        expect(box.sample?.text).toBeDefined();
        line(168, () => [new DOMRect(0, 0, 168, 16)]);
        measureLineBoxes(document, [box]);
        expect(box.textBounds).toBeUndefined();
        expect(box.value.length).toBe(6000);
    });

    const scrolledText = (extraHeight: number, lineHeight = '24px', at = 1200) => {
        const text = Array.from({ length: 1800 }, (_, i) => 'k' + i + '\tcell\n').join('');
        Object.defineProperty(field, 'scrollHeight', { value: 1801 * 24 + extraHeight, configurable: true });
        field.scrollTop = at * 24 + 4;
        const area = editor(text, 168, 'text-align:start;line-height:' + lineHeight);
        const probe = createTextareaProbe(document, area, '16px Arial', lineHeight);
        expect(area.scrollTop).toBe(field.scrollTop);
        expect(area.value).toBe(text);
        return { area, measured: probe.text.data };
    };

    it.each([1200, 1795])('uses complete tabbed paragraphs around a verified scroll position %i', (at) => {
        const { area, measured } = scrolledText(0, '24px', at);
        expect(measured).toContain('k' + at + '\tcell\n');
        expect(measured.length).toBeLessThan(512);
        expect(measured).toMatch(/^(?:k\d+\tcell\n)+$/);
        expect(textareaKey(area, '16px Arial', '24px')).not.toContain('k0\\tcell');
    });

    it.each([
        [24, '24px'],
        [-24, '24px'],
        [0, 'normal'],
        [0, '23.75px']
    ] as const)('does not assume hard lines at height delta %i with line height %s', (extra, lineHeight) => {
        const { measured } = scrolledText(extra, lineHeight);
        expect(measured.startsWith('k0\tcell\n')).toBe(true);
        expect(measured.length).toBeLessThanOrEqual(4096);
    });

    it('keeps unmeasured WebKit lines in a single text node per field', () => {
        paintModel('webkit');
        const fields = ['A', 'B', 'C'].map((ch) => editor(ch + '山'.repeat(2047), 168, 'text-align:justify'));
        const created = vi.spyOn(document, 'createTextNode');
        vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([] as unknown as DOMRectList);
        const initial = document.body.innerHTML;
        measureLineBoxes(document, fields);
        const samples = created.mock.calls.map(([value]) => value);
        expect(samples.filter((s) => s.length === 2048)).toEqual(fields.map((field) => field.value));
        expect(samples).not.toContain('山');
        expect(samples.length).toBeLessThan(10);
        expect(document.body.innerHTML).toBe(initial);
    });
});
