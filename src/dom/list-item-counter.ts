/**
 * The implicit `list-item` counter (CSS Lists 3, "The Implied list-item Counter").
 *
 * Browsers number every list with it, but leave it out of the computed style:
 * Firefox reports the reset of the list, no browser reports the increment of
 * the items. A `value` attribute shows up as `counter-set`.
 */

import { CSSParsedCounterDeclaration } from '../css/index';
import { Context } from '../core/context';
import { isLIElement, isOLElement } from './node-type-guards';

const LIST_ITEM = 'list-item';
const LISTS = 'ol,ul,menu';

const isListItemCounter = ({ counter }: { counter: string }): boolean => counter === LIST_ITEM;

const isReversed = (list: Element | null | undefined): boolean => !!list && isOLElement(list) && list.reversed;

/** The value before the first item, which adds its own step. */
const getInitialValue = (list: Element): number => {
    if (!isOLElement(list)) {
        return 0;
    }
    if (!isReversed(list)) {
        return list.start - 1;
    }
    // `start` is 1 when the attribute is missing, a reversed list then ends at 1.
    return (list.hasAttribute('start') ? list.start : Array.from(list.children).filter(isLIElement).length) + 1;
};

export const parseCounterDeclaration = (
    context: Context,
    node: Element,
    style: CSSStyleDeclaration
): CSSParsedCounterDeclaration => {
    const declaration = new CSSParsedCounterDeclaration(context, style);
    const { counterReset, counterIncrement } = declaration;

    // A value given by the author replaces the implicit one.
    if (node.matches(LISTS) && !counterReset.some(isListItemCounter)) {
        declaration.counterReset = [...counterReset, { counter: LIST_ITEM, reset: getInitialValue(node) }];
    }

    if (style.display.includes('list-item') && !counterIncrement?.some(isListItemCounter)) {
        const increment = isReversed(node.parentElement?.closest(LISTS)) ? -1 : 1;
        declaration.counterIncrement = [...(counterIncrement ?? []), { counter: LIST_ITEM, increment }];
    }

    return declaration;
};
