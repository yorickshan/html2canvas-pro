import { isBlink, isWebKit } from '../core/paint-model';

const LIST_ITEM = 'list-item';

const defaults = {
    nestedSiblings: true,
    listSiblings: true,
    incrementFirst: true,
    incrementReset: true,
    cssItems: true,
    reversedUsesSet: true,
    implicitSibling: false,
    contentsScope: false,
    stripsCounterStyle: false
};

// A proportional face can distinguish e.g. 2 and 7 even when the
// author's font uses tabular numbers. Keep these samples in the same
// isolated document as the counters, and cache only numeric advances.
const listProbeFont = {
    fontFamily: 'FreeSans, system-ui',
    fontSize: '192px',
    fontVariantNumeric: 'proportional-nums',
    fontKerning: 'none',
    fontStyle: 'normal',
    fontWeight: '400',
    letterSpacing: '0px',
    whiteSpace: 'nowrap',
    verticalAlign: 'middle',
    lineHeight: '0px'
};

type CounterBehavior = typeof defaults & { digits?: number[] };
const behavior = new WeakMap<Document, CounterBehavior>();

// Counter inheritance and implicit list-item increments vary across engines.
// Measure the number of digits rather than guessing from the user agent.
// Resets at 9 and 99 make each increment visible as an extra digit.
export function counterBehavior(doc: Document, nonce?: string): CounterBehavior {
    const cached = behavior.get(doc);
    if (cached) return cached;
    if (!doc.body) return defaults;
    const host = doc.createElement('div');
    if (!host.attachShadow) return defaults;
    host.style.cssText = 'all:initial;position:fixed;visibility:hidden;contain:strict;width:0;height:0';
    let result: CounterBehavior = defaults;
    let frame: HTMLIFrameElement | undefined;
    try {
        const root = host.attachShadow({ mode: 'closed' });
        const style = doc.createElement('style');
        if (nonce) style.nonce = nonce;
        style.textContent = `*{margin:0;padding:0;font:12px monospace;white-space:nowrap;list-style:none}
            div{counter-reset:section 1}i{counter-reset:section 123456}
            b,span{display:inline-block}b::before{content:counter(section)}
            ol,section{counter-reset:list-item 9}li:nth-child(2){counter-reset:list-item 99}
            em{display:list-item}li b::before,em b::before{content:counter(list-item)}`;
        const row = doc.createElement('div');
        row.appendChild(doc.createElement('i'));
        const number = row.appendChild(doc.createElement('b'));
        const digit = row.appendChild(doc.createElement('span'));
        digit.textContent = '1';
        const list = doc.createElement('ol');
        const item = (parent: HTMLElement, tag = 'li') =>
            parent.appendChild(doc.createElement(tag)).appendChild(doc.createElement('b'));
        const first = item(list);
        const reset = item(list);
        const next = item(list);
        const other = doc.createElement('section');
        const cssItem = item(other, 'em');
        root.append(style, row, list, other);
        // A missing name referenced by ::before can start a counter for its
        // siblings (9, 18) or only display zero (9, 9). A display:contents
        // parent can end a child reset (9, 1) or let it continue (9, 10).
        let implicit: HTMLElement | undefined;
        let following: HTMLElement | undefined;
        if (isBlink()) {
            style.textContent += `
                s::before{content:counter(h2c-missing);font-size:0}
                s b::before{content:counter(h2c-missing);counter-increment:h2c-missing 9}
                u{display:contents}u b{counter-reset:h2c-flow 8}
                p b{counter-increment:h2c-flow}p b::before{content:counter(h2c-flow)}`;
            const siblings = doc.createElement('s');
            siblings.appendChild(doc.createElement('b'));
            implicit = siblings.appendChild(doc.createElement('b'));
            const flow = doc.createElement('p');
            item(flow, 'u');
            following = flow.appendChild(doc.createElement('b'));
            root.append(siblings, flow);
        }
        // On early WebKit the computed value drops the list style.
        // Use the existing isolated span, leaving its text width intact.
        let reversed: HTMLElement | undefined;
        if (isWebKit()) {
            digit.style.content = 'counter(h2c, lower-alpha)';
            // Early WebKit counts boxes. Later versions stop at the set
            // and start at 100 instead of 2.
            const descending = doc.createElement('ol');
            descending.reversed = true;
            descending.style.counterReset = 'none';
            reversed = item(descending);
            const last = doc.createElement('li');
            last.value = 99;
            last.style.counterReset = 'none';
            descending.appendChild(last);
            root.appendChild(descending);
        }
        // In Blink even a closed shadow tree with style containment can
        // renumber existing list-item counters on first layout. Keep the
        // probe in its own document and leave containment off the frame.
        let target = doc.body;
        if (isBlink() && doc.defaultView) {
            frame = doc.createElement('iframe');
            frame.style.cssText =
                'all:initial!important;position:fixed!important;visibility:hidden!important;width:0!important;height:0!important';
            frame.tabIndex = -1;
            frame.setAttribute('aria-hidden', 'true');
            doc.body.appendChild(frame);
            if (!frame.contentDocument?.body) return defaults;
            target = frame.contentDocument.body;
        }
        const digits =
            frame &&
            Array.from('0123456789-', (value) => {
                const span = root.appendChild(doc.createElement('span'));
                Object.assign(span.style, listProbeFont);
                span.textContent = value;
                return span;
            });
        target.appendChild(host);
        const unit = digit.offsetWidth;
        const flowWidth = following?.offsetWidth ?? 0;
        if (unit && number.offsetWidth && first.offsetWidth) {
            const listSiblings = next.offsetWidth > unit * 2.5;
            result = {
                digits: listSiblings ? undefined : digits?.map((span) => span.getBoundingClientRect().width),
                nestedSiblings: number.offsetWidth > unit,
                listSiblings,
                incrementFirst: first.offsetWidth > unit * 1.5,
                incrementReset: reset.offsetWidth > unit * 2.5,
                cssItems: cssItem.offsetWidth > unit * 1.5,
                reversedUsesSet: !reversed || reversed.offsetWidth > unit * 2.5,
                implicitSibling: !!implicit && implicit.offsetWidth > unit * 1.5,
                contentsScope: flowWidth > 0 && flowWidth < unit * 1.5,
                stripsCounterStyle: isWebKit() && doc.defaultView?.getComputedStyle(digit).content === 'counter(h2c)'
            };
        }
    } catch {
        // Follow CSS Lists 3 when the document cannot host a probe.
    } finally {
        host.remove();
        frame?.remove();
    }
    behavior.set(doc, result);
    return result;
}

export const inheritsNestedCounter = (doc: Document, name: string, nonce?: string): boolean => {
    const rules = counterBehavior(doc, nonce);
    return name === LIST_ITEM ? rules.listSiblings : rules.nestedSiblings;
};

// Empty list items have no caret. An idle effect on the existing
// ::before lets its advance appear as scrollable overflow. Merely
// changing display, content or the child list can renumber the page.
function generatedAdvance(source: Element, win: Window & typeof globalThis): number | undefined {
    const offset = source.scrollWidth;
    if (
        !offset ||
        !win.KeyframeEffect ||
        !win.Animation ||
        !source.ownerDocument.fonts?.check(listProbeFont.fontSize + ' ' + listProbeFont.fontFamily, '0123456789-')
    )
        return;
    const probe = { ...listProbeFont, position: 'relative', left: offset + 'px' };
    const effect = new win.KeyframeEffect(source, [probe, probe], { duration: 1, pseudoElement: '::before' });
    if (effect.pseudoElement !== '::before') return;
    const animation = new win.Animation(effect);
    try {
        animation.currentTime = 0;
        return source.scrollWidth - offset;
    } finally {
        animation.cancel();
    }
}

const digitWidth = (digits: number[], value: string): number => {
    let total = 0;
    for (const digit of value) total += digits[digit === '-' ? 10 : Number(digit)]!;
    return total;
};

export function matchesInitialCounter(source: Element, early: string, later: string, nonce?: string): boolean {
    const doc = source.ownerDocument;
    const win = doc.defaultView;
    if (!win || early === later) return false;
    const { digits } = counterBehavior(doc, nonce);
    if (!digits?.[0]) return false;
    const initial = digitWidth(digits, early);
    const updated = digitWidth(digits, later);
    // scrollWidth is integral. Ambiguous fonts or inaccessible geometry
    // are never evidence for overriding the normal HTML numbering.
    if (Math.abs(initial - updated) < 2) return false;
    try {
        const measured = generatedAdvance(source, win);
        if (measured !== undefined) {
            if (Math.abs(measured - initial) < 1) return true;
            if (Math.abs(measured - updated) < 1) return false;
        }
        return matchesTextStart(source, win, early, later);
    } catch {
        return false;
    }
}

function matchesTextStart(source: Element, win: Window, early: string, later: string): boolean {
    const doc = source.ownerDocument;
    const before = win.getComputedStyle(source, '::before');
    const parent = win.getComputedStyle(source);
    // An important rule may prevent the effect. A real text run still
    // exposes the original advance when the two numbers differ in width.
    const text = source.firstChild;
    if (text?.nodeType !== Node.TEXT_NODE || !before.font) return false;
    const canvas = doc.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d');
    if (!ctx) return false;
    ctx.font = before.font;
    ctx.letterSpacing = before.letterSpacing;
    const advance = ctx.measureText(early).width;
    if (Math.abs(advance - ctx.measureText(later).width) < 1) return false;
    const range = doc.createRange();
    range.setStart(text, 0);
    range.collapse(true);
    const caret = range.getBoundingClientRect();
    const left =
        source.getBoundingClientRect().left + parseFloat(parent.paddingLeft) + parseFloat(parent.borderLeftWidth);
    return caret.height > 0 && Math.abs(caret.left - left - advance) < 0.5;
}
