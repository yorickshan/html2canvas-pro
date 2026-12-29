import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { counterBehavior, inheritsNestedCounter, matchesInitialCounter } from '../counter-styles';
import { hasListValue, ListCounters, numberMarkers, type ListItem } from '../list-item-counter';
import { FEATURES } from '../../core/features';
import { CounterState } from '../../css/types/functions/counter';
import type { ElementContainer } from '../element-container';
import { createRealContext } from '../../core/__mocks__/render-context';

const context = createRealContext();

const name = 'list-item';
const reset = (value: number) => ({ counter: name, reset: value });
const increment = (value: number) => ({ counter: name, increment: value });

function ordinals(list: HTMLOListElement, entries: ListItem[], counterReset = 'none') {
    const items = entries.map((entry) => ({ ...entry, container: {} as ElementContainer }));
    const computed = { counterReset, counterIncrement: 'none', counterSet: 'none' } as CSSStyleDeclaration;
    numberMarkers(context, list, computed, items);
    return items.map((item) => item.container.listOrdinal);
}

describe('implicit list counters', () => {
    let lists: ListCounters;
    beforeEach(() => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        lists = new ListCounters(context);
    });
    afterEach(() => vi.restoreAllMocks());

    it.each([
        ['', false],
        ['invalid', false],
        ['0', true],
        ['-0', true],
        ['-5', true],
        ['12', true]
    ] as const)('distinguishes reflected zero from a missing or invalid value (%s)', (value, explicit) => {
        const item = document.createElement('li');
        expect(hasListValue(item)).toBe(false);
        item.setAttribute('value', value);
        expect(hasListValue(item)).toBe(explicit);
        expect(lists.resolve(item, name)).toMatchObject(
            explicit
                ? { counterReset: [reset(item.value)], counterIncrement: null }
                : { counterReset: [], counterIncrement: [increment(1)] }
        );
    });

    it('counts visible list items in a reversed list, including CSS list items, and honours an explicit start', () => {
        const list = document.createElement('ol');
        list.reversed = true;
        list.innerHTML = '<li></li><li style="display:none"></li><div></div><div style="display:list-item"></div>';
        document.body.appendChild(list);
        try {
            expect(lists.resolve(list, 'block')?.counterReset).toEqual([reset(3)]);
            expect(lists.resolve(list.firstElementChild!, name)?.counterIncrement).toEqual([increment(-1)]);
            list.start = -2;
            expect(lists.resolve(list, 'block')?.counterReset).toEqual([reset(-1)]);
            list.reversed = false;
            expect(lists.resolve(list, 'block')?.counterReset).toEqual([reset(-3)]);
            expect(lists.resolve(document.createElement('menu'), 'block')?.counterReset).toEqual([reset(0)]);
        } finally {
            list.remove();
        }
    });

    it('respects explicit increments and sets without changing shared declaration arrays', () => {
        const item = document.createElement('li');
        item.value = 3;
        const other = { counter: 'chapter', increment: 4 };
        const author = { counterIncrement: [other], counterReset: [], counterSet: [reset(7)] };
        Object.freeze(author.counterIncrement);
        expect(lists.resolve(item, name, author)?.counterIncrement).toEqual([other, increment(1)]);
        expect(lists.resolve(item, name, author)?.counterReset).toEqual([]);
        expect(lists.resolve(item, 'inline', author)).toBe(author);
        const custom = { ...author, counterIncrement: [increment(2)] };
        expect(lists.resolve(item, name, custom)).toBe(custom);
        expect(author.counterIncrement).toEqual([other]);
    });

    it('inherits the Gecko counter direction when an author removes the nested list reset', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const state = new CounterState();
        state.enter({
            counterReset: [{ ...reset(7), reversed: 'explicit' }],
            counterSet: [],
            counterIncrement: null
        });
        const counters = new ListCounters(context, undefined, state);
        const list = document.createElement('ol');
        const item = list.appendChild(document.createElement('li'));
        const noReset = { counterReset: [], counterSet: [], counterIncrement: null };
        const owner = counters.resolve(list, 'block', noReset);
        expect(owner).toBe(noReset);
        state.enter(owner);
        state.enter(counters.resolve(item, name));
        expect(state.getCounterValues(name)).toEqual([6]);
    });

    it.each(['increment', 'prefix', 'rtl'])('avoids probing ambiguous initial list geometry (%s)', (reason) => {
        const frame = document.body.appendChild(document.createElement('iframe'));
        try {
            const doc = frame.contentDocument!;
            const view = doc.defaultView!;
            doc.body.innerHTML = '<ol reversed><li>one</li><li>two</li></ol>';
            const list = doc.querySelector('ol')!;
            const create = vi.spyOn(doc, 'createElement');
            vi.spyOn(view, 'getComputedStyle').mockImplementation(
                (node, pseudo) =>
                    ({
                        display: pseudo ? 'inline' : node === list ? 'block' : name,
                        counterReset: 'none',
                        counterSet: 'none',
                        counterIncrement: !pseudo && reason === 'increment' ? 'chapter' : 'none',
                        content: reason === 'prefix' ? '"#" counter(list-item)' : 'counter(list-item)',
                        direction: reason === 'rtl' ? 'rtl' : 'ltr',
                        writingMode: 'horizontal-tb',
                        textIndent: '0px'
                    }) as CSSStyleDeclaration
            );
            expect(lists.resolve(list, 'block')?.counterReset).toEqual([reset(3)]);
            expect(create).not.toHaveBeenCalled();
        } finally {
            frame.remove();
        }
    });

    it('uses the last nonzero step and stops at a set when computing a reversed CSS counter', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const list = document.createElement('ol');
        expect(ordinals(list, [{}, { increment: 0 }, { set: 8 }], 'reversed(list-item)')).toEqual([9, 9, 8]);
        expect(ordinals(list, [{}, { reset: 4 }, {}], 'reversed(list-item)')).toEqual([2, 5, 1]);
        expect(ordinals(list, [{}, { increment: -2 }, {}], 'reversed(list-item) 8')).toEqual([7, 5, 4]);
        list.reversed = true;
        expect(ordinals(list, [{}, {}, {}], 'list-item 8')).toEqual([9, 10, 11]);
        const explicit = { counterSet: [], counterIncrement: null, counterReset: [reset(8)] };
        expect(lists.resolve(list, 'block', explicit)).toBe(explicit);
        expect(lists.resolve(document.createElement('li'), name)?.counterIncrement).toEqual([increment(1)]);
        lists.step = -1;
        expect(lists.resolve(document.createElement('li'), name, explicit)?.counterIncrement).toEqual([increment(1)]);
    });

    it.each(['gecko', 'webkit', 'blink'] as const)('computes %s auto starts without changing the DOM', (model) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
        const list = document.createElement('ol');
        list.reversed = true;
        list.innerHTML = '<li style="counter-increment:list-item -2"></li><li value="8"></li><li></li>';
        document.body.appendChild(list);
        try {
            const first = { gecko: 9, webkit: 8, blink: 2 }[model];
            expect(ordinals(list, [{ increment: -2 }, { set: 8 }, {}])).toEqual([first, 8, 7]);
            expect(lists.resolve(list, 'block')?.counterReset).toEqual([reset(first + 2)]);
            expect(list.hasAttribute('start')).toBe(false);
        } finally {
            list.remove();
        }
    });

    it('detects document-specific inheritance and implicit increments once, and removes the probe', () => {
        const first = document.implementation.createHTMLDocument();
        const second = document.implementation.createHTMLDocument();
        const attach = vi.spyOn(HTMLElement.prototype, 'attachShadow');
        vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
            if (this.tagName === 'SPAN') return 10;
            return this.ownerDocument === first ? 10 : 30;
        });
        const chapter = { counter: 'chapter', reset: 4 };
        const author = { counterReset: [chapter, reset(9)], counterIncrement: null, counterSet: [] };
        expect(inheritsNestedCounter(first, 'chapter', 'nonce1')).toBe(false);
        expect(inheritsNestedCounter(first, name)).toBe(false);
        expect(inheritsNestedCounter(second, name)).toBe(true);
        expect(inheritsNestedCounter(second, 'chapter')).toBe(true);
        for (const doc of [first, second]) {
            const modern = doc === second;
            const owner = lists.resolve(doc.createElement('ol'), 'block', author);
            expect(owner?.counterReset).toEqual([chapter, reset(modern ? 9 : 8)]);
            const expected = modern ? [increment(1)] : null;
            expect(lists.resolve(doc.createElement('li'), name, author)?.counterIncrement).toEqual(expected);
            expect(lists.resolve(doc.createElement('em'), name)?.counterIncrement).toEqual(expected ?? undefined);
            expect(doc.body.childElementCount).toBe(0);
        }
        expect(attach).toHaveBeenCalledTimes(2);
        const root = attach.mock.results[0]?.value as ShadowRoot;
        expect(root.querySelector('style')?.nonce).toBe('nonce1');
        expect(author.counterReset).toEqual([chapter, reset(9)]);
    });

    it.each(['success', 'blocked', 'throw'])('isolates the Blink probe and always removes its frame (%s)', (mode) => {
        const outer = document.body.appendChild(document.createElement('iframe'));
        const doc = outer.contentDocument!;
        const view = doc.defaultView!;
        try {
            const append = vi.spyOn(doc.body, 'appendChild');
            if (mode === 'blocked')
                vi.spyOn(view.HTMLIFrameElement.prototype, 'contentDocument', 'get').mockReturnValue(null);
            let target: Document | undefined;
            vi.spyOn(view.HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
                target = this.ownerDocument;
                if (mode === 'throw') throw new Error('layout unavailable');
                return 10;
            });
            const observed = counterBehavior(doc, 'test-nonce');
            expect(observed.listSiblings).toBe(mode !== 'success');
            expect(append).toHaveBeenCalledOnce();
            const nested = append.mock.calls[0]![0] as HTMLIFrameElement;
            expect(nested.tagName).toBe('IFRAME');
            expect(nested.style.contain).toBe('initial');
            if (mode !== 'blocked') {
                expect(target).toBeDefined();
                expect(target).not.toBe(doc);
                expect(counterBehavior(doc)).toBe(observed);
                expect(append).toHaveBeenCalledOnce();
            }
            expect(doc.body.childElementCount).toBe(0);
        } finally {
            outer.remove();
        }
    });

    it.each(['initial', 'updated', 'ambiguous', 'throw', 'font-unavailable'])(
        'requires positive evidence for first-paint numbering and releases the effect (%s)',
        (mode) => {
            const outer = document.body.appendChild(document.createElement('iframe'));
            try {
                const doc = outer.contentDocument!;
                const view = doc.defaultView!;
                const li = doc.body.appendChild(doc.createElement('li'));
                vi.spyOn(view.HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(10);
                vi.spyOn(view.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
                    new DOMRect(0, 0, 10, 10)
                );
                const cancel = vi.fn();
                const probe = vi.fn();
                Object.defineProperties(view, {
                    KeyframeEffect: {
                        value: class {
                            pseudoElement = '::before';
                            constructor() {
                                probe();
                            }
                        }
                    },
                    Animation: {
                        value: class {
                            cancel = cancel;
                        }
                    }
                });
                Object.defineProperty(doc, 'fonts', { value: { check: () => mode !== 'font-unavailable' } });
                const scroll = vi
                    .spyOn(li, 'scrollWidth', 'get')
                    .mockReturnValueOnce(100)
                    .mockImplementation(() => {
                        if (mode === 'throw') throw new Error('measurement blocked');
                        return mode === 'initial' ? 120 : 110;
                    });
                vi.spyOn(view, 'getComputedStyle').mockReturnValue({} as CSSStyleDeclaration);
                expect(matchesInitialCounter(li, mode === 'ambiguous' ? '2' : '-1', '8')).toBe(mode === 'initial');
                const attempts = mode === 'ambiguous' || mode === 'font-unavailable' ? 0 : 1;
                expect(probe).toHaveBeenCalledTimes(attempts);
                expect(cancel).toHaveBeenCalledTimes(attempts);
                if (mode === 'ambiguous') expect(scroll).not.toHaveBeenCalled();
                expect(doc.body.innerHTML).toBe('<li></li>');
            } finally {
                outer.remove();
            }
        }
    );

    it.each([0, 12, 24])('reads an existing caret when a pseudo-element effect is unavailable, at %ipx', (position) => {
        const outer = document.body.appendChild(document.createElement('iframe'));
        try {
            const doc = outer.contentDocument!;
            const view = doc.defaultView!;
            doc.body.innerHTML = '<ol reversed><li></li><li><b>text</b></li><li></li></ol>';
            const list = doc.querySelector('ol')!;
            const content = doc.querySelector('b')!;
            const original = list.outerHTML;
            vi.spyOn(view.HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(12);
            vi.spyOn(view.HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 12, 12));
            vi.spyOn(view, 'getComputedStyle').mockImplementation(
                (node, pseudo) =>
                    ({
                        display: pseudo ? 'inline' : node.tagName === 'LI' ? 'list-item' : 'block',
                        counterReset: 'none',
                        counterIncrement: 'none',
                        counterSet: 'none',
                        content: node === content && pseudo ? 'counter(list-item)' : 'none',
                        font: '16px serif',
                        writingMode: 'horizontal-tb',
                        direction: 'ltr',
                        textIndent: '0px',
                        paddingLeft: '0px',
                        borderLeftWidth: '0px'
                    }) as CSSStyleDeclaration
            );
            const range = doc.createRange();
            Object.defineProperty(range, 'getBoundingClientRect', { value: () => new DOMRect(position, 0, 0, 12) });
            vi.spyOn(doc, 'createRange').mockReturnValue(range);
            const measureText = vi.fn((value: string) => ({ width: value.length * 12 }));
            vi.spyOn(view.HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
                measureText
            } as unknown as CanvasRenderingContext2D);
            const expected = position === 24 ? 1 : 4;
            expect(lists.resolve(list, 'block')?.counterReset).toEqual([reset(expected)]);
            expect(measureText).toHaveBeenCalledWith('-1');
            expect(measureText).toHaveBeenCalledWith('2');
            expect(range.startContainer).toBe(content.firstChild);
            expect(list.outerHTML).toBe(original);
        } finally {
            outer.remove();
        }
    });

    it.each([true, false])(
        'uses the observed WebKit rule for a value in an automatic reversed list (%s)',
        (usesSet) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            const doc = document.implementation.createHTMLDocument();
            vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
                return usesSet && this.closest('ol[reversed]') ? 30 : 10;
            });
            const list = doc.createElement('ol');
            list.reversed = true;
            expect(counterBehavior(doc).reversedUsesSet).toBe(usesSet);
            expect(ordinals(list, [{}, { set: 7 }, {}])).toEqual([usesSet ? 8 : 3, 7, 6]);
            expect(doc.body.childElementCount).toBe(0);
        }
    );

    it.each([
        [20, 10, true, true],
        [10, 10, false, true],
        [10, 20, false, false],
        [0, 0, false, false]
    ] as const)(
        'measures missing names and boxless resets separately (%i, %i)',
        (missing, following, implicitSibling, contentsScope) => {
            const doc = document.implementation.createHTMLDocument();
            const attach = vi.spyOn(HTMLElement.prototype, 'attachShadow');
            vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
                if (this.parentElement?.tagName === 'S') return missing;
                if (this.parentElement?.tagName === 'P') return following;
                return 10;
            });
            const rules = counterBehavior(doc, 'scope');
            expect(rules).toMatchObject({ implicitSibling, contentsScope });
            expect(counterBehavior(doc)).toBe(rules);
            expect(attach).toHaveBeenCalledTimes(1);
            expect(doc.body.childElementCount).toBe(0);
        }
    );

    it.each(['counter(h2c)', 'counter(h2c, lower-alpha)'])('detects dropped counter arguments from %s', (content) => {
        const doc = document.implementation.createHTMLDocument();
        const read = vi.fn((element: HTMLElement) => {
            expect(element.style.content).toBe('counter(h2c, lower-alpha)');
            return { content };
        });
        Object.defineProperty(doc, 'defaultView', { value: { getComputedStyle: read } });
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(10);
        const probe = counterBehavior(doc, 'style-nonce');
        expect(probe.stripsCounterStyle).toBe(content === 'counter(h2c)');
        expect(counterBehavior(doc)).toBe(probe);
        expect(read).toHaveBeenCalledTimes(1);
        expect(doc.body.childElementCount).toBe(0);
    });

    it('falls back to the usual list rules when measurement is unavailable', () => {
        const doc = document.implementation.createHTMLDocument();
        doc.body.remove();
        expect(counterBehavior(doc)).toMatchObject({ implicitSibling: false, contentsScope: false });
        expect(inheritsNestedCounter(doc, name)).toBe(true);
        doc.documentElement.appendChild(doc.createElement('body'));
        vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(() => {
            throw new Error('no layout');
        });
        expect(inheritsNestedCounter(doc, name)).toBe(true);
        expect(doc.body.childElementCount).toBe(0);
    });
});
