/**
 * Regression tests for issue #226.
 *
 * Web component labels that live in the shadow DOM (either as bare text
 * assigned to a `<slot>` or as an element assigned to a slot) were silently
 * dropped by the parser: the slot branch recursed with `parseNodeTree(node)`,
 * which only iterates `node.firstChild` — and text nodes have no children, so
 * slotted text never became a TextContainer. Slotted elements (e.g. the
 * `dwc-field` inside `dwc-combobox`) were skipped entirely, so their shadow
 * subtrees were never rendered.
 *
 * The host element is nested inside a plain parent so the parser only reaches
 * the slotted content through the `<slot>` branch (the root element's light
 * DOM children are always iterated directly and would mask the bug).
 */
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { parseTree } from '../node-parser';
import { Context } from '../../core/context';
import { Html2CanvasConfig } from '../../config';
import { Bounds } from '../../css/layout/bounds';
import { ElementContainer } from '../element-container';

const context = new Context(
    { logging: false, imageTimeout: 15000, useCORS: false, allowTaint: false },
    new Bounds(0, 0, 800, 600),
    new Html2CanvasConfig({ window: window })
);

/** Collect all text nodes across a parsed container tree. */
const collectTexts = (container: ElementContainer, acc: string[] = []): string[] => {
    for (const textNode of container.textNodes) {
        acc.push(textNode.text);
    }
    for (const child of container.elements) {
        collectTexts(child, acc);
    }
    return acc;
};

describe('parseTree with slotted shadow DOM content (issue #226)', () => {
    it('parses bare text assigned to a slot into the slot parent', () => {
        const parent = document.createElement('div');
        const host = document.createElement('div');
        host.textContent = 'slotted label';
        const root = host.attachShadow({ mode: 'open' });
        const slotParent = document.createElement('div');
        const slot = document.createElement('slot');
        slotParent.appendChild(slot);
        root.appendChild(slotParent);
        parent.appendChild(host);

        const parsed = parseTree(context, parent);
        expect(collectTexts(parsed)).toContain('slotted label');
    });

    it('parses an element assigned to a slot as a container with its children', () => {
        const parent = document.createElement('div');
        const host = document.createElement('div');
        const slottedSpan = document.createElement('span');
        slottedSpan.textContent = 'inner text';
        host.appendChild(slottedSpan);
        const root = host.attachShadow({ mode: 'open' });
        const slotParent = document.createElement('div');
        const slot = document.createElement('slot');
        slotParent.appendChild(slot);
        root.appendChild(slotParent);
        parent.appendChild(host);

        const parsed = parseTree(context, parent);
        expect(collectTexts(parsed)).toContain('inner text');
    });

    it('parses the shadow root of a slotted custom element', () => {
        const parent = document.createElement('div');
        const host = document.createElement('div');
        const slottedCustom = document.createElement('div');
        host.appendChild(slottedCustom);
        const innerRoot = slottedCustom.attachShadow({ mode: 'open' });
        const label = document.createElement('label');
        label.textContent = 'field label';
        innerRoot.appendChild(label);
        const root = host.attachShadow({ mode: 'open' });
        const slotParent = document.createElement('div');
        const slot = document.createElement('slot');
        slotParent.appendChild(slot);
        root.appendChild(slotParent);
        parent.appendChild(host);

        const parsed = parseTree(context, parent);
        expect(collectTexts(parsed)).toContain('field label');
    });

    it('keeps parsing regular light DOM text', () => {
        const div = document.createElement('div');
        div.textContent = 'plain text';
        const parsed = parseTree(context, div);
        expect(collectTexts(parsed)).toContain('plain text');
    });
});

describe('parseTree normalizeDom option', () => {
    const makeTransformed = (): HTMLElement => {
        const el = document.createElement('div');
        el.style.transform = 'matrix(2, 0, 0, 2, 0, 0)';
        document.body.appendChild(el);
        return el;
    };

    it('neutralizes transforms by default and restores them on restoreTree', () => {
        const el = makeTransformed();
        try {
            const container = parseTree(context, el);
            // jsdom 31 serializes the identity translate the same way Chrome
            // does (single-value form); jsdom 30 kept 'translate(0, 0)'.
            expect(el.style.transform).toBe('translate(0px)');
            container.restoreTree();
            expect(el.style.transform).toBe('matrix(2, 0, 0, 2, 0, 0)');
        } finally {
            el.remove();
        }
    });

    it('keeps the transform state when normalizeDom is false', () => {
        const el = makeTransformed();
        try {
            parseTree(context, el, { normalizeDom: false });
            expect(el.style.transform).toBe('matrix(2, 0, 0, 2, 0, 0)');
        } finally {
            el.remove();
        }
    });

    it('threads the option into replaced-element containers (img)', () => {
        const el = document.createElement('img');
        el.style.transform = 'matrix(2, 0, 0, 2, 0, 0)';
        document.body.appendChild(el);
        try {
            parseTree(context, el, { normalizeDom: false });
            expect(el.style.transform).toBe('matrix(2, 0, 0, 2, 0, 0)');
        } finally {
            el.remove();
        }
    });
});

describe('parseTree with <details>', () => {
    // jsdom knows ::details-content but lacks the browsers' default rule for it.
    const style = document.createElement('style');
    beforeAll(() => {
        style.textContent = 'details:not([open])::details-content { content-visibility: hidden }';
        document.head.appendChild(style);
    });
    afterAll(() => style.remove());

    const parseDetails = (markup: string): string => {
        const parent = document.createElement('div');
        parent.innerHTML = markup;
        document.body.appendChild(parent);
        try {
            return collectTexts(parseTree(context, parent)).join('|');
        } finally {
            parent.remove();
        }
    };

    it('keeps only the first summary of a closed element', () => {
        expect(
            parseDetails(
                '<details>loose<p>before</p><summary>title</summary><summary>second</summary><p>body</p></details>after'
            )
        ).toBe('after|title');
    });

    it('skips an open element nested in a closed one', () => {
        expect(
            parseDetails(
                '<details><summary>outer</summary><details open><summary>inner</summary>body</details></details>'
            )
        ).toBe('outer');
    });

    it('keeps the contents of an open element', () => {
        expect(parseDetails('<details open><summary>title</summary><p>body</p>loose</details>')).toBe(
            'loose|title|body'
        );
    });

    it('applies when the closed element is the capture target', () => {
        const details = document.createElement('details');
        details.innerHTML = '<summary>title</summary><p>body</p>';
        document.body.appendChild(details);
        try {
            expect(collectTexts(parseTree(context, details))).toEqual(['title']);
        } finally {
            details.remove();
        }
    });

    it('keeps closed contents that the page makes visible', () => {
        expect(
            parseDetails(
                '<style>details:not([open])::details-content { content-visibility: visible }</style>' +
                    '<details><summary>title</summary><p>body</p></details>'
            )
        ).toContain('title|body');
    });
});
