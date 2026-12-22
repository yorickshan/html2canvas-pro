import { afterEach, describe, it, expect, vi } from 'vitest';
import type { Context } from '../../../core/context';
import { FEATURES } from '../../../core/features';
import type { CSSParsedDeclaration } from '../../index';
import { WRITING_MODE } from '../../property-descriptors/writing-mode';
import { parseTextBounds } from '../text';
import { Bounds } from '../bounds';

vi.mock('../../../core/features');

const context = { windowBounds: new Bounds(9, 5, 640, 480) } as Context;
const styles = {
    writingMode: WRITING_MODE.HORIZONTAL_TB,
    letterSpacing: 0,
    textDecorationLine: []
} as unknown as CSSParsedDeclaration;

const measure = (text: string, options = {}, wrap?: string) => {
    const node = document.createTextNode(text);
    const ranges: number[][] = [];
    const range = document.createRange();
    const created = vi.spyOn(document, 'createRange').mockReturnValue(range);
    range.getClientRects = () => {
        const { startOffset, endOffset } = range;
        ranges.push([startOffset, endOffset]);
        const rect = new DOMRect(startOffset, 1, endOffset - startOffset, 15);
        return (text.slice(startOffset, endOffset) === wrap ? [rect, rect] : [rect]) as unknown as DOMRectList;
    };
    const bounds = parseTextBounds(context, text, Object.assign({}, styles, options), node);
    return { ranges, created, bounds };
};

afterEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(FEATURES, 'SUPPORT_RANGE_BOUNDS', { value: true, configurable: true });
});

describe('text layout', () => {
    it('reuses one range for disjoint words and skips unpainted spaces', () => {
        const { created, ranges, bounds } = measure('  one  two ');
        expect(created).toHaveBeenCalledTimes(1);
        expect(ranges).toEqual([
            [2, 5],
            [7, 10]
        ]);
        expect(bounds.map((b) => b.bounds.left)).toEqual([11, 16]);
    });

    it('does not create a range for plain whitespace', () => {
        const { created, bounds } = measure('  \n\t');
        expect(created).not.toHaveBeenCalled();
        expect(bounds).toEqual([]);
    });

    it('retains whitespace when it is decorated', () => {
        const { bounds } = measure('a b', { textDecorationLine: [1] });
        expect(bounds.map((b) => b.text)).toEqual(['a', ' ', 'b']);
    });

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

    it('advances over skipped spaces in the wrapper fallback', () => {
        Object.defineProperty(FEATURES, 'SUPPORT_RANGE_BOUNDS', { value: false, configurable: true });
        const parent = document.createElement('div');
        const node = document.createTextNode('a b');
        parent.appendChild(node);
        const bounds = parseTextBounds(context, node.data, styles, node);
        expect(bounds.map((b) => b.text)).toEqual(['a', 'b']);
        expect(parent.textContent).toBe('a b');
        expect(parent.childNodes).toHaveLength(1);
        expect(parent.firstChild).toBe(node);
        expect(parent.querySelector('html2canvaswrapper')).toBeNull();
    });
    it('keeps the original node and its neighbours if fallback measurement throws', () => {
        Object.defineProperty(FEATURES, 'SUPPORT_RANGE_BOUNDS', { value: false, configurable: true });
        const parent = document.createElement('div');
        const node = document.createTextNode('a b');
        parent.append('before', node, 'after');
        vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementationOnce(() => {
            throw new Error('measurement failed');
        });
        expect(() => parseTextBounds(context, node.data, styles, node)).toThrow('measurement failed');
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
