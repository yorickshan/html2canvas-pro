import { afterEach, describe, expect, it } from 'vitest';
import { CounterState } from '../../css/types/functions/counter';
import { Context } from '../../core/context';
import { Html2CanvasConfig } from '../../config';
import { Bounds } from '../../css/layout/bounds';
import { parseCounterDeclaration } from '../list-item-counter';

const context = new Context(
    { logging: false, imageTimeout: 15000, useCORS: false, allowTaint: false },
    new Bounds(0, 0, 800, 600),
    new Html2CanvasConfig({ window: window as unknown as Window })
);

/** `counters(list-item, ".")` at every element with an id, in tree order. */
const getNumbers = (html: string, styles: Record<string, Partial<CSSStyleDeclaration>> = {}): string[] => {
    document.body.innerHTML = html;
    const state = new CounterState();
    const numbers: string[] = [];
    const walk = (element: Element) => {
        const display = element.tagName === 'LI' ? 'list-item' : 'block';
        const style = { display, ...styles[element.id] } as CSSStyleDeclaration;
        state.parse(parseCounterDeclaration(context, element, style));
        state.pushScope();
        if (element.id) numbers.push(state.getCounterValues('list-item').join('.'));
        Array.from(element.children).forEach(walk);
        state.popScope();
    };
    walk(document.body);
    return numbers;
};

describe('list-item counter', () => {
    afterEach(() => {
        document.body.innerHTML = '';
    });

    it('numbers the items of each list', () => {
        expect(getNumbers('<ol><li id="a"><li id="b"></ol><ol><li id="c"></ol>')).toEqual(['1', '2', '1']);
        expect(getNumbers('<ul><li id="a"><li id="b"></ul>')).toEqual(['1', '2']);
        expect(getNumbers('<menu><li id="a"><li id="b"></menu>')).toEqual(['1', '2']);
    });

    it('nests the counters of nested lists', () => {
        const html = '<ol><li id="a"><ol><li id="b"></li><li id="c"></li></ol></li><li id="d"></li></ol>';
        expect(getNumbers(html)).toEqual(['1', '1.1', '1.2', '2']);
    });

    it('uses the start and reversed attributes', () => {
        expect(getNumbers('<ol start="5"><li id="a"><li id="b"></ol>')).toEqual(['5', '6']);
        expect(getNumbers('<ol start="0"><li id="a"><li id="b"></ol>')).toEqual(['0', '1']);
        expect(getNumbers('<ol reversed><li id="a"><li id="b"><li id="c"></ol>')).toEqual(['3', '2', '1']);
        expect(getNumbers('<ol reversed start="10"><li id="a"><li id="b"></ol>')).toEqual(['10', '9']);
        expect(getNumbers('<ol reversed><li id="a"><ul><li id="b"><li id="c"></ul></ol>')).toEqual(['1', '1.1', '1.2']);
    });

    it('does not count an element that is not a list item', () => {
        const html = '<ol><li id="a"><li id="b"><li id="c"></ol>';
        expect(getNumbers(html, { b: { display: 'none' } })).toEqual(['1', '1', '2']);
        expect(getNumbers(html, { b: { display: 'flex' } })).toEqual(['1', '1', '2']);
    });

    it('lets the computed style replace the implicit values', () => {
        const html = '<ol id="list" start="5"><li id="a"><li id="b"></ol>';
        expect(getNumbers(html, { list: { counterReset: 'list-item 4' } })).toEqual(['4', '5', '6']);
        expect(getNumbers(html, { list: { counterReset: 'list-item 10' } })).toEqual(['10', '11', '12']);
        expect(getNumbers(html, { list: { counterReset: 'other 1' } })).toEqual(['4', '5', '6']);
        expect(getNumbers(html, { b: { counterIncrement: 'list-item 3' } })).toEqual(['4', '5', '8']);
        expect(getNumbers(html, { b: { counterIncrement: 'other' } })).toEqual(['4', '5', '6']);
        expect(getNumbers(html, { b: { counterIncrement: 'list-item 0' } })).toEqual(['4', '5', '5']);
        expect(getNumbers(html, { b: { counterSet: 'list-item 20' } })).toEqual(['4', '5', '20']);
    });
});
