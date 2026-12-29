import { isBlink, isGecko, paintModel } from '../core/paint-model';
import type { COUNTER_RESET } from '../css/property-descriptors/counter-reset';
import type { CounterState } from '../css/types/functions/counter';
import { CSSParsedCounterDeclaration } from '../css';
import type { Context } from '../core/context';
import type { ElementContainer } from './element-container';
import { containingShadowRoot, isLIElement, isOLElement } from './node-type-guards';
import { counterBehavior, matchesInitialCounter } from './counter-styles';

const LIST_ITEM = 'list-item';

// The reflected value is also 0 for absent and invalid attributes.
export const hasListValue = (item: HTMLLIElement): boolean =>
    item.value !== 0 || Number.parseInt(item.getAttribute('value') ?? '', 10) === 0;

export const hasListStart = (list: HTMLOListElement): boolean =>
    /^[\t\n\f\r ]*[+-]?\d/.test(list.getAttribute('start') ?? '');

export const isListOwner = (node: Element): boolean =>
    isOLElement(node) || node.tagName === 'UL' || node.tagName === 'MENU';

const listReset = (style?: CSSParsedCounterDeclaration) => style?.counterReset.find((op) => op.counter === LIST_ITEM);

function listStep(owner: Element, reset?: COUNTER_RESET): number {
    // Gecko exposes the HTML direction as a presentational hint which an
    // author's counter-reset can replace, even on an <ol reversed>.
    if (reset && isGecko()) return reset.reversed ? -1 : 1;
    return isOLElement(owner) && owner.reversed ? -1 : 1;
}

// Return the value *before* the first increment. Gecko implements the
// CSS Lists 3 reversed-counter algorithm. WebKit counts boxes up to a set,
// while Blink uses the HTML count independently of CSS increments.
function reversedStart(items: Iterable<ListItem>, doc: Document, nonce?: string): number {
    const model = paintModel();
    let value = 0;
    let last = model === 'gecko' ? 0 : 1;
    for (const item of items) {
        if (model === 'gecko' && item.reset !== undefined) continue;
        const delta = model === 'gecko' ? -(item.increment ?? -1) : 1;
        if (delta) last = delta;
        if (
            item.set !== undefined &&
            (model === 'gecko' || (model === 'webkit' && counterBehavior(doc, nonce).reversedUsesSet))
        ) {
            value += item.set;
            break;
        }
        value += delta;
    }
    return value + last;
}

// Cloning needs the initial counter before resolving ::before. Only
// automatic reversed lists require looking ahead at computed displays.
function* childItems(context: Context, owner: Element): Iterable<ListItem> {
    const win = owner.ownerDocument.defaultView;
    if (!win) return;
    const box = {};
    for (let item = owner.firstElementChild; item; item = item.nextElementSibling) {
        const style = win.getComputedStyle(item);
        if (style.display.includes(LIST_ITEM)) yield isBlink() ? box : listItem(context, item, style);
    }
}

function initial(owner: Element, step: number, reset?: COUNTER_RESET): number | undefined {
    if (reset) return reset.reversed === 'auto' ? undefined : reset.reset;
    if (!isOLElement(owner)) return 0;
    return step < 0 && !hasListStart(owner) ? undefined : owner.start - step;
}

// Blink can paint parser-created lists before it applies value hints
// and counts reversed boxes. CSSOM reports the same counter declarations
// in both states. Use only the width of a simple counter already on the
// page. The answer is valid for this clone, never for a later capture.
function hasInitialListLayout(node: Element, nonce?: string): boolean {
    const doc = node.ownerDocument;
    const win = doc.defaultView;
    if (!win) return false;
    const root = containingShadowRoot(node) ?? doc;
    const auto = root.querySelector('ol[reversed]:not([start]) > li:nth-child(2)');
    const item = auto ?? (isOLElement(node) ? node.firstElementChild : node);
    if (!item || !isLIElement(item)) return false;
    const list = item.parentElement;
    if (!list || !isOLElement(list) || win.getComputedStyle(list).counterReset !== 'none') return false;
    const style = win.getComputedStyle(item);
    if (
        !style.display.includes(LIST_ITEM) ||
        style.counterReset !== 'none' ||
        style.counterIncrement !== 'none' ||
        style.counterSet !== 'none'
    )
        return false;
    let source: Element = item;
    let before = win.getComputedStyle(source, '::before');
    if (before.content === 'none' && item.firstElementChild) {
        source = item.firstElementChild;
        before = win.getComputedStyle(source, '::before');
    }
    if (
        before.content !== 'counter(list-item)' ||
        before.display !== 'inline' ||
        before.counterIncrement !== 'none' ||
        before.counterReset !== 'none' ||
        before.counterSet !== 'none'
    )
        return false;
    const parent = win.getComputedStyle(source);
    if (parent.direction !== 'ltr' || parent.writingMode !== 'horizontal-tb' || parent.textIndent !== '0px')
        return false;

    // The second run in an automatic reversed list is -1 on the first
    // layout. Otherwise compare the implicit ordinal with the value hint.
    const index = auto ? 1 : Array.prototype.indexOf.call(list.children, item);
    const reversed = list.reversed && !hasListStart(list);
    const early = reversed ? -index : list.start + (list.reversed ? -index : index);
    const later = hasListValue(item) ? item.value : list.childElementCount - index;
    return matchesInitialCounter(source, String(early), String(later), nonce);
}

// CSSOM can omit implicit HTML resets, increments and values. Keep the
// active list direction per clone and never mutate shared CSS declarations.
export class ListCounters {
    step = 1;
    private initialLayout?: boolean;

    constructor(
        private readonly context: Context,
        private readonly nonce?: string,
        private readonly counters?: CounterState
    ) {}

    private usesInitialLayout(node: Element): boolean {
        return (this.initialLayout ??= isBlink() && hasInitialListLayout(node, this.nonce));
    }

    resolve(
        node: Element,
        display: string,
        style?: CSSParsedCounterDeclaration
    ): CSSParsedCounterDeclaration | undefined {
        const owner = isListOwner(node);
        if (!owner && !display.includes(LIST_ITEM)) return style;
        const { counterReset = [], counterSet = [], counterIncrement = null } = style ?? {};
        const reset = listReset(style);
        if (owner) {
            // Gecko exposes the HTML hint in computed style. If an author
            // removes it, keep the counter inherited from other boxes.
            if (!reset && isGecko() && this.counters) {
                this.step = this.counters.listStep;
                return style;
            }
            this.step = listStep(node, reset);
            let value = initial(node, this.step, reset);
            if (value === undefined) {
                value =
                    !reset && this.usesInitialLayout(node)
                        ? 1
                        : reversedStart(childItems(this.context, node), node.ownerDocument, this.nonce);
            } else if (reset) {
                if (counterBehavior(node.ownerDocument, this.nonce).incrementFirst) return style;
                value -= this.step;
            }
            const entry = reset?.reversed ? { ...reset, reset: value } : { counter: LIST_ITEM, reset: value };
            return {
                counterSet,
                counterIncrement,
                counterReset: reset ? counterReset.map((op) => (op === reset ? entry : op)) : [...counterReset, entry]
            };
        }
        if (counterIncrement?.some((entry) => entry.counter === LIST_ITEM)) return style;
        if (
            isLIElement(node) &&
            hasListValue(node) &&
            !counterSet.some((entry) => entry.counter === LIST_ITEM) &&
            !this.usesInitialLayout(node)
        ) {
            return {
                counterReset: [...counterReset, { counter: LIST_ITEM, reset: node.value }],
                counterIncrement,
                counterSet
            };
        }
        if (!isLIElement(node) && !counterBehavior(node.ownerDocument, this.nonce).cssItems) return style;
        if (reset && !counterBehavior(node.ownerDocument, this.nonce).incrementReset) return style;
        const increment = reset && isGecko() ? listStep(node, reset) : this.step;
        return {
            counterReset,
            counterIncrement: [...(counterIncrement ?? []), { counter: LIST_ITEM, increment }],
            counterSet
        };
    }
}

export interface ListItem {
    container?: ElementContainer;
    increment?: number;
    set?: number;
    reset?: number;
}

export const listItem = (
    context: Context,
    element: Element,
    style: CSSStyleDeclaration,
    container?: ElementContainer
): ListItem => {
    const css = CSSParsedCounterDeclaration.from(context, style);
    const value = css?.counterSet.find((op) => op.counter === LIST_ITEM)?.reset;
    return {
        container,
        set: value ?? (isLIElement(element) && hasListValue(element) ? element.value : undefined),
        increment: css?.counterIncrement?.find((op) => op.counter === LIST_ITEM)?.increment,
        reset: listReset(css)?.reset
    };
};

// Resolve ordinals in document order before flex/grid paint sorting. A
// transparent item still creates a box and advances the list counter.
export const numberMarkers = (
    context: Context,
    owner: Element,
    style: CSSStyleDeclaration,
    items?: ListItem[]
): void => {
    if (!items?.length) return;
    const model = paintModel();
    const css = model !== 'blink' && isListOwner(owner) ? CSSParsedCounterDeclaration.from(context, style) : undefined;
    const reset = listReset(css);
    const replaced = model === 'gecko' && !reset && !!css?.counterReset.length;
    const step = replaced ? 1 : listStep(owner, reset);
    let number = replaced ? 0 : (initial(owner, step, reset) ?? reversedStart(items, owner.ownerDocument));
    for (const item of items) {
        const local = model !== 'blink' && item.reset !== undefined;
        const base = local ? item.reset! : number;
        const increment = item.increment ?? (local && model === 'gecko' ? 1 : step);
        const ordinal = item.set ?? base + increment;
        if (item.container) item.container.listOrdinal = ordinal;
        // Gecko pops a reset on a list item before visiting its sibling.
        if (!local || model !== 'gecko') number = ordinal;
    }
};
