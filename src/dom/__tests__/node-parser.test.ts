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
import { describe, it, expect, vi } from 'vitest';
import { parseTree } from '../node-parser';
import { cloneResourcesReady } from '../clone-resources';
import { DocumentCloner } from '../document-cloner';
import { ImageElementContainer } from '../replaced-elements/image-element-container';
import { Context } from '../../core/context';
import { FEATURES } from '../../core/features';
import { Html2CanvasConfig } from '../../config';
import { Bounds } from '../../css/layout/bounds';
import { TextBounds } from '../../css/layout/text';
import { measureLineBoxes } from '../line-measurement';
import { ElementContainer } from '../element-container';
import { InputElementContainer } from '../replaced-elements/input-element-container';
import { TextareaElementContainer } from '../elements/textarea-element-container';
import { mockRangeLayout } from '../../css/layout/__mocks__/range';

mockRangeLayout();

const context = new Context(
    { logging: false, imageTimeout: 15000, useCORS: false, allowTaint: false },
    new Bounds(0, 0, 800, 600),
    new Html2CanvasConfig({ window: window })
);

it('reads a shared table border model once per row and forgets it between captures', () => {
    const table = document.createElement('table');
    table.style.borderCollapse = 'collapse';
    const row = table.insertRow();
    // Keep zoom detection independent of the table border lookup.
    Object.defineProperty(row, 'currentCSSZoom', { value: 1 });
    for (let i = 0; i < 8; i++) {
        const cell = row.insertCell();
        cell.style.cssText = 'display:table-cell;border:4px ridge #345';
        cell.getBoundingClientRect = () => new DOMRect(2 + i * 40, 2, 40, 20);
        Object.defineProperties(cell, {
            clientLeft: { value: 2 },
            clientTop: { value: 2 },
            clientWidth: { value: 36 },
            clientHeight: { value: 16 },
            offsetWidth: { value: 40 },
            offsetHeight: { value: 20 }
        });
    }
    document.body.appendChild(table);
    const spy = vi.spyOn(window, 'getComputedStyle');
    try {
        for (const [border, width] of [
            ['none', 44],
            ['4px solid red', 40],
            ['none', 44]
        ] as const) {
            table.style.border = border;
            spy.mockClear();
            const tree = parseTree(context, row, { normalizeDom: false });
            expect(tree.elements.map((e) => e.bounds.width)).toEqual(Array(8).fill(width));
            expect(spy.mock.calls.filter(([element]) => element === table)).toHaveLength(1);
        }
    } finally {
        spy.mockRestore();
        table.remove();
    }
});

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

describe('inside disclosure marker alignment', () => {
    it('uses a single, in-flow, taller inline as the anchor for an aligned marker', () => {
        const item = document.createElement('li');
        const child = item.appendChild(document.createElement('span'));
        child.textContent = '\u00a0';
        const style = {
            display: 'list-item',
            listStyleType: 'disclosure-open',
            listStylePosition: 'inside',
            writingMode: 'horizontal-tb',
            direction: 'rtl',
            fontSize: '20px',
            textAlign: 'left'
        } as CSSStyleDeclaration;
        const inline = {
            display: 'inline',
            position: 'static',
            fontSize: '28px',
            marginLeft: '0px',
            marginRight: '0px'
        } as CSSStyleDeclaration;
        const computed = vi
            .spyOn(window, 'getComputedStyle')
            .mockImplementation((node) => (node === child ? inline : ({ content: 'normal' } as CSSStyleDeclaration)));
        const rect = new DOMRect(12, 4, 9, 30);
        const rects = vi.spyOn(child, 'getClientRects').mockReturnValue([rect] as unknown as DOMRectList);
        const parse = () => new ElementContainer(context, item, { normalizeDom: false }, style).markerRun;
        try {
            expect(parse()).toEqual(new Bounds(12, 4, 9, 30));
            rects.mockReturnValueOnce([rect, rect] as unknown as DOMRectList);
            expect(parse()).toBeUndefined();
            inline.position = 'relative';
            expect(parse()).toBeUndefined();
            inline.position = 'static';
            inline.marginRight = '12px';
            expect(parse()).toBeUndefined();
            inline.marginRight = '0px';
            child.append(document.createElement('b'));
            expect(parse()).toBeUndefined();
            expect(rects).toHaveBeenCalledTimes(2);
        } finally {
            rects.mockRestore();
            computed.mockRestore();
        }
    });

    it('uses local units and separate probes for zoomed disclosure glyphs', () => {
        const doc = document.implementation.createHTMLDocument();
        const item = doc.createElement('li');
        item.style.cssText = 'display:list-item;list-style:inside disclosure-open;font:20px Arial';
        const paint = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const rectScale = vi.spyOn(FEATURES, 'UNSCALED_ZOOM_RECTS', 'get').mockReturnValue(false);
        const pseudo = vi
            .spyOn(window, 'getComputedStyle')
            .mockReturnValue({ content: 'normal' } as CSSStyleDeclaration);
        const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            if (this instanceof HTMLSpanElement)
                return this.textContent ? new DOMRect(20, 2, 16, 24) : new DOMRect(36, 22, 0, 0);
            return new DOMRect(0, 0, 500, 25);
        });
        try {
            const create = (scale: number) =>
                Object.assign(new ElementContainer(context, item, { normalizeDom: false }, item.style), {
                    layoutZoom: { scale, x: 0, y: 0 },
                    markerRun: new Bounds(40, 2, 10, 20)
                });
            const first = create(1.25);
            const same = create(1.25);
            const other = create(2);
            measureLineBoxes(doc, [first, same, other]);
            expect(first.lineMetrics).toEqual({ baseline: 17.6, lineHeight: 20, ascent: 16, markerAdvance: 16 });
            expect(same.lineMetrics).toBe(first.lineMetrics);
            expect(other.lineMetrics?.baseline).toBe(11);
            rectScale.mockReturnValue(true);
            measureLineBoxes(doc, [other]);
            expect(other.lineMetrics?.baseline).toBe(22);
            expect(doc.body.childNodes).toHaveLength(0);
        } finally {
            rect.mockRestore();
            pseudo.mockRestore();
            rectScale.mockRestore();
            paint.mockRestore();
        }
    });

    it.each([
        { line: 'normal', initial: 0.5, wrapped: 27.5 },
        { line: '14px', initial: -11, wrapped: 3 }
    ])('only includes a tall inline that shares the marker line ($line)', ({ line, initial, wrapped }) => {
        const doc = document.implementation.createHTMLDocument();
        const item = doc.createElement('li');
        item.style.cssText =
            'display:list-item;list-style-type:disclosure-open;list-style-position:inside;padding-top:7px';
        item.style.font = '20px/' + line + ' Arial';
        const span = doc.createElement('span');
        span.style.cssText = 'display:inline;font:32px/' + line + ' Arial';
        const makeItem = (offset: number) => {
            const box = new ElementContainer(context, item, { normalizeDom: false }, item.style);
            const child = new ElementContainer(context, span, { normalizeDom: false }, span.style);
            box.bounds = new Bounds(8, 10, 64, 80);
            child.bounds = new Bounds(8, 17 + offset, 9, 36);
            child.textNodes.push({ text: '\u00a0', textBounds: [new TextBounds('\u00a0', child.bounds)] });
            box.elements.push(child);
            return box;
        };
        const pseudo = vi
            .spyOn(window, 'getComputedStyle')
            .mockReturnValue({ content: 'normal' } as CSSStyleDeclaration);
        const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            if (this instanceof HTMLSpanElement && !this.textContent) {
                return new DOMRect(0, this.parentElement?.childElementCount === 3 ? 30 : 20, 0, 0);
            }
            return new DOMRect(0, 0, 64, 36);
        });
        try {
            const first = makeItem(initial);
            const next = makeItem(wrapped);
            const same = makeItem(initial);
            measureLineBoxes(doc, [first, next, same]);
            expect(first.lineMetrics?.baseline).toBe(30);
            expect(next.lineMetrics?.baseline).toBe(20);
            expect(first.lineMetrics).toBe(same.lineMetrics);
            expect(doc.body.childNodes).toHaveLength(0);
        } finally {
            rect.mockRestore();
            pseudo.mockRestore();
        }
    });

    it('locates the leading fragment on the first offset line, including a space with no ink', () => {
        const item = document.createElement('li');
        item.textContent = '\u00a0';
        const style = {
            display: 'list-item',
            listStyleType: 'disclosure-closed',
            listStylePosition: 'inside',
            fontSize: '20px',
            textAlign: 'start',
            writingMode: 'horizontal-tb',
            direction: 'ltr'
        } as CSSStyleDeclaration;
        const parse = () => new ElementContainer(context, item, { normalizeDom: false }, style).markerRun;
        const marker = vi
            .spyOn(window, 'getComputedStyle')
            .mockReturnValue({ content: 'normal' } as CSSStyleDeclaration);
        const rect = new DOMRect(80, 12, 5, 20);
        const runs = vi.spyOn(Range.prototype, 'getClientRects').mockReturnValue([rect] as unknown as DOMRectList);
        try {
            expect(parse()).toBeUndefined();
            style.textAlign = 'center';
            style.textAlignLast = 'start';
            expect(parse()).toBeUndefined();
            style.textAlignLast = 'auto';
            style.writingMode = 'vertical-rl';
            expect(parse()).toBeUndefined();
            expect(runs).not.toHaveBeenCalled();
            style.writingMode = 'horizontal-tb';
            expect(parse()).toEqual(new Bounds(80, 12, 5, 20));
            style.direction = 'rtl';
            style.textAlign = 'left';
            expect(parse()).toEqual(new Bounds(80, 12, 5, 20));
            const right = new DOMRect(91, 12, 12, 20);
            const next = new DOMRect(10, 36, 150, 20);
            runs.mockReturnValueOnce([rect, right, next] as unknown as DOMRectList);
            expect(parse()).toEqual(new Bounds(91, 12, 12, 20));
            style.direction = 'ltr';
            style.textAlign = 'center';
            runs.mockReturnValueOnce([right, rect, next] as unknown as DOMRectList);
            expect(parse()).toEqual(new Bounds(80, 12, 5, 20));
            style.textAlign = 'start';
            style.textAlignLast = 'center';
            runs.mockReturnValueOnce([rect, next] as unknown as DOMRectList);
            expect(parse()).toBeUndefined();
            expect(parse()).toEqual(new Bounds(80, 12, 5, 20));
            runs.mockReturnValueOnce([] as unknown as DOMRectList);
            expect(parse()).toBeUndefined();
            runs.mockImplementationOnce(() => {
                throw new Error('Range geometry unavailable');
            });
            expect(parse()).toBeUndefined();
            item.append(document.createElement('span'));
            expect(parse()).toBeUndefined();
            expect(runs).toHaveBeenCalledTimes(8);
        } finally {
            runs.mockRestore();
            marker.mockRestore();
        }
    });
});

describe('details content', () => {
    // jsdom recognises the selector but has no user-agent style to hide
    // its contents. Exercise both the legacy and pseudo-element paths.
    it('keeps only the first direct summary, without measuring or loading the collapsed subtree', () => {
        const node = document.createElement('details');
        node.innerHTML =
            'before<div><summary>nested</summary><img src="secret.png"></div>' +
            '<summary><b>shown</b></summary>after<summary>second</summary>';
        document.body.append(node);
        const supports = vi.spyOn(window.CSS, 'supports').mockReturnValue(false);
        const measure = vi.spyOn(node.firstElementChild!, 'getBoundingClientRect');
        const add = vi.spyOn(context.cache, 'addImage').mockResolvedValue();
        try {
            expect(collectTexts(parseTree(context, node))).toEqual(['shown']);
            expect(measure).not.toHaveBeenCalled();
            expect(add).not.toHaveBeenCalled();
            node.open = true;
            expect(collectTexts(parseTree(context, node))).toEqual(['before', 'after', 'nested', 'shown', 'second']);
            expect(add).toHaveBeenCalled();
        } finally {
            supports.mockRestore();
            measure.mockRestore();
            add.mockRestore();
            node.remove();
        }
    });

    it('skips open descendants until their enclosing details is opened', () => {
        const parent = document.body.appendChild(document.createElement('div'));
        parent.innerHTML =
            '<details><summary>outer</summary><details open><summary>inner</summary>content</details></details>';
        const supports = vi.spyOn(window.CSS, 'supports').mockReturnValue(false);
        try {
            expect(collectTexts(parseTree(context, parent))).toEqual(['outer']);
            parent.querySelector('details')!.open = true;
            expect(collectTexts(parseTree(context, parent))).toEqual(['outer', 'content', 'inner']);
        } finally {
            supports.mockRestore();
            parent.remove();
        }
    });

    it('does not substitute a second summary or a nested summary for a hidden heading', () => {
        const parent = document.createElement('section');
        parent.innerHTML =
            '<details><summary hidden>first</summary><summary>second</summary></details>' +
            '<details><div><summary>nested</summary></div></details>';
        document.body.append(parent);
        const css = document.createElement('div').style;
        css.display = 'block';
        css.contentVisibility = 'hidden';
        const read = window.getComputedStyle.bind(window);
        const computed = vi
            .spyOn(window, 'getComputedStyle')
            .mockImplementation((element, pseudo) => (pseudo === '::details-content' ? css : read(element, pseudo)));
        try {
            expect(collectTexts(parseTree(context, parent))).toEqual([]);
            css.contentVisibility = 'visible';
            expect(collectTexts(parseTree(context, parent))).toEqual(['second', 'nested']);
            css.display = 'none';
            expect(collectTexts(parseTree(context, parent))).toEqual([]);
        } finally {
            computed.mockRestore();
            parent.remove();
        }
    });
});

describe('inline object and embed images', () => {
    const src = 'data:image/png;base64,iVBORw0KGgo=';
    const setup = (tag: string, url: string, visible = true) => {
        const root = document.createElement('div');
        const key = tag === 'object' ? 'data' : 'src';
        root.innerHTML = `<${tag} ${key}="${url}">${tag === 'object' ? '<b>fallback</b></object>' : ''}`;
        const original = root.firstElementChild!;
        vi.spyOn(original, 'getClientRects').mockReturnValue({ length: visible ? 1 : 0 } as DOMRectList);
        document.body.append(root);
        try {
            const cloner = new DocumentCloner(context, root, { inlineImages: false, copyStyles: false });
            const doc = document.implementation.createHTMLDocument('clone');
            const clone = cloner.clonedReferenceElement!;
            doc.body.append(clone);
            return { doc, clone, child: clone.firstElementChild! };
        } finally {
            root.remove();
        }
    };

    it.each(['object', 'embed'])(
        'awaits a visible %s and registers the raster without fallback children',
        async (tag) => {
            const { doc, clone, child } = setup(tag, src);
            const add = vi.spyOn(context.cache, 'addImage').mockResolvedValue(undefined);
            vi.useFakeTimers();
            try {
                const settled = vi.fn();
                const wait = cloneResourcesReady(doc, { target: clone }).then(settled);
                await vi.advanceTimersByTimeAsync(250);
                expect(settled).not.toHaveBeenCalled();
                child.dispatchEvent(new Event('load'));
                await wait;
                expect(vi.getTimerCount()).toBe(0);
                document.body.append(clone);
                const tree = parseTree(context, clone);
                expect(tree.elements[0]).toBeInstanceOf(ImageElementContainer);
                expect(tree.elements[0]!.elements).toHaveLength(0);
                expect(add).toHaveBeenCalledExactlyOnceWith(src);
            } finally {
                clone.remove();
                add.mockRestore();
                vi.useRealTimers();
            }
        }
    );

    it.each(['object', 'embed'])('accepts an %s activated during the short fallback wait', async (tag) => {
        const { doc, clone, child } = setup(tag, src, false);
        const suppressed = setup('object', src, false).child;
        clone.append(suppressed);
        const remove = vi.spyOn(suppressed, 'removeEventListener');
        const add = vi.spyOn(context.cache, 'addImage').mockResolvedValue(undefined);
        vi.useFakeTimers();
        try {
            const settled = vi.fn();
            const wait = cloneResourcesReady(doc, { target: clone }).then(settled);
            await vi.advanceTimersByTimeAsync(20);
            child.dispatchEvent(new Event('load'));
            await vi.advanceTimersByTimeAsync(30);
            expect(settled).toHaveBeenCalledOnce();
            await wait;
            expect(remove).toHaveBeenCalledTimes(2);
            expect(vi.getTimerCount()).toBe(0);
            suppressed.dispatchEvent(new Event('load'));
            document.body.append(clone);
            const tree = parseTree(context, clone);
            expect(tree.elements.map((item) => item instanceof ImageElementContainer)).toEqual([true, false]);
            expect(add).toHaveBeenCalledExactlyOnceWith(src);
        } finally {
            clone.remove();
            add.mockRestore();
            vi.useRealTimers();
        }
    });

    it.each(['object', 'embed'])('keeps waiting for a newly visible %s until its delayed load', async (tag) => {
        const { doc, clone, child } = setup(tag, src, false);
        const rects = vi.spyOn(child, 'getClientRects').mockReturnValue({ length: 0 } as DOMRectList);
        const remove = vi.spyOn(child, 'removeEventListener');
        vi.useFakeTimers();
        try {
            const settled = vi.fn();
            const wait = cloneResourcesReady(doc, { target: clone }).then(settled);
            await vi.advanceTimersByTimeAsync(20);
            rects.mockReturnValue({ length: 1 } as DOMRectList);
            await vi.advanceTimersByTimeAsync(180);
            expect(settled).not.toHaveBeenCalled();
            expect(rects).toHaveBeenCalledOnce();
            child.dispatchEvent(new Event('load'));
            await wait;
            expect(remove).toHaveBeenCalledTimes(2);
            expect(vi.getTimerCount()).toBe(0);
            document.body.append(clone);
            expect(parseTree(context, clone).elements[0]).toBeInstanceOf(ImageElementContainer);
        } finally {
            clone.remove();
            vi.useRealTimers();
        }
    });

    it('releases a newly visible object on abort and ignores late load events', async () => {
        const { doc, clone, child } = setup('object', src, false);
        vi.spyOn(child, 'getClientRects').mockReturnValue({ length: 1 } as DOMRectList);
        const remove = vi.spyOn(child, 'removeEventListener');
        const controller = new AbortController();
        vi.useFakeTimers();
        try {
            const wait = cloneResourcesReady(doc, { target: clone, signal: controller.signal });
            await vi.advanceTimersByTimeAsync(90);
            expect(remove).not.toHaveBeenCalled();
            controller.abort();
            await wait;
            expect(remove).toHaveBeenCalledTimes(2);
            expect(vi.getTimerCount()).toBe(0);
            child.dispatchEvent(new Event('load'));
            document.body.append(clone);
            expect(parseTree(context, clone).elements[0]).not.toBeInstanceOf(ImageElementContainer);
        } finally {
            clone.remove();
            vi.useRealTimers();
        }
    });

    it('finishes failed Gecko embeds without an error event and checks each inline source once', async () => {
        const { doc, clone, child } = setup('object', src);
        const second = setup('embed', src);
        clone.append(second.child);
        const model = Object.getOwnPropertyDescriptor(FEATURES, 'CSS_PAINT_MODEL')!;
        Object.defineProperty(FEATURES, 'CSS_PAINT_MODEL', { value: 'gecko', configurable: true });
        const img = doc.createElement('img');
        Object.defineProperty(img, 'complete', { value: true });
        const create = vi.spyOn(doc, 'createElement').mockReturnValue(img);
        const remove = vi.spyOn(child, 'removeEventListener');
        vi.useFakeTimers();
        try {
            const settled = vi.fn();
            const wait = cloneResourcesReady(doc, { target: clone }).then(settled);
            expect(create).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(150);
            expect(settled).toHaveBeenCalledOnce();
            await wait;
            expect(create).toHaveBeenCalledExactlyOnceWith('img');
            expect(img.src).toEqual(src);
            expect(remove).toHaveBeenCalledTimes(2);
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
            Object.defineProperty(FEATURES, 'CSS_PAINT_MODEL', model);
            create.mockRestore();
        }
    });

    it.each([
        ['error', src],
        ['changed', src],
        ['unsupported', 'data:text/html,hello'],
        ['external', 'https://assets.invalid/content.png']
    ])('retains %s fallback and avoids a speculative image request', async (mode, url) => {
        const { doc, clone, child } = setup('object', url);
        const wait = cloneResourcesReady(doc, { target: clone });
        child.dispatchEvent(new Event(mode === 'error' ? 'error' : 'load'));
        await wait;
        if (mode === 'changed') child.setAttribute('data', 'data:text/html,hello');
        const add = vi.spyOn(context.cache, 'addImage').mockResolvedValue(undefined);
        document.body.append(clone);
        try {
            const tree = parseTree(context, child as HTMLElement);
            expect(tree).not.toBeInstanceOf(ImageElementContainer);
            expect(collectTexts(tree)).toEqual(['fallback']);
            expect(add).not.toHaveBeenCalled();
        } finally {
            clone.remove();
            add.mockRestore();
        }
    });
});

describe('capture root isolation', () => {
    it.each([
        ['block', '', false],
        ['block', 'position:relative', false],
        ['block', 'z-index:1', false],
        ['flex', 'z-index:1', true],
        ['inline-grid', 'z-index:0', true],
        ['flex', 'z-index:auto', false],
        ['block', 'isolation:isolate', true],
        ['block', 'position:relative;z-index:0', true]
    ] as const)('resolves %s with %s through display:contents', (display, style, isolated) => {
        const parent = document.createElement('div');
        parent.style.display = display;
        parent.innerHTML = '<div style="display:contents"><section style="' + style + '"></section></div>';
        document.body.appendChild(parent);
        try {
            const root = parseTree(context, parent.querySelector('section')!);
            expect(root.createsRealStackingContext).toBe(isolated);
        } finally {
            parent.remove();
        }
    });
});

describe('ruby text decorations', () => {
    it('distinguishes legacy block annotations from ordinary in-flow text', () => {
        const ruby = document.createElement('ruby');
        ruby.style.cssText = 'display:inline;text-decoration-line:underline';
        ruby.innerHTML =
            '<span style="display:block">base</span>' +
            '<rt style="display:block">annotation</rt>' +
            '<rt style="display:inline">ordinary</rt>';
        document.body.appendChild(ruby);
        try {
            const tree = parseTree(context, ruby);
            const [base, annotation, inline] = tree.elements;
            expect(base!.styles.decorationParent).toBe(tree.styles);
            expect(annotation!.styles.decorationParent).toBeUndefined();
            expect(inline!.styles.decorationParent).toBe(tree.styles);

            ruby.style.display = 'flex';
            const flex = parseTree(context, ruby);
            expect(flex.elements[1]!.styles.decorationParent).toBe(flex.styles);
        } finally {
            ruby.remove();
        }
    });

    it.each(['ruby-text', 'ruby-text-container'])('stops ancestor lines at %s but keeps local lines', (display) => {
        const ruby = document.createElement('ruby');
        ruby.style.textDecorationLine = 'underline';
        ruby.innerHTML =
            '<span>base</span>' +
            `<span style="display:${display}"><b>plain</b></span>` +
            `<span style="display:${display};text-decoration-line:overline"><b>marked</b></span>`;
        document.body.appendChild(ruby);
        try {
            const tree = parseTree(context, ruby);
            const [base, plain, marked] = tree.elements;
            expect(base!.styles.decorationParent).toBe(tree.styles);
            expect(plain!.styles.decorationParent).toBeUndefined();
            expect(plain!.elements[0]!.styles.decorationParent).toBeUndefined();
            expect(marked!.styles.decorationParent).toBeUndefined();
            expect(marked!.elements[0]!.styles.decorationParent).toBe(marked!.styles);
        } finally {
            ruby.remove();
        }
    });
});

describe('subtree visibility', () => {
    it('sorts items through nested display:contents while retaining the text language and inherited colour', () => {
        const root = document.createElement('div');
        root.style.display = 'grid';
        root.innerHTML =
            '<div lang="ar" style="display:contents;order:4;color:red"><div style="display:contents"><section style="z-index:3"></section></div>text</div>';
        document.body.appendChild(root);
        try {
            const tree = parseTree(context, root);
            const item = tree.elements.find((element) => !element.styles.zIndex.auto);
            expect(item?.createsRealStackingContext).toBe(true);
            expect(item?.styles.language).toBe('ar');
            const text = tree.elements.find((element) => element.textNodes.length);
            expect(text?.styles.color).toBe(0xff0000ff);
            expect(text?.styles.order).toBe(0);
            expect(collectTexts(tree)).toEqual(['text']);
        } finally {
            root.remove();
        }
    });

    it('skips resource registration and nested documents on hidden capture roots', () => {
        const parent = document.createElement('div');
        parent.innerHTML = `<img src="unused.png" style="display:none">
        <img src="opacity.png" style="opacity:0"><img src="invisible.png" style="visibility:hidden">
        <div style="opacity:0;background-image:url(hidden.png)"></div>
        <iframe style="opacity:0"></iframe><iframe style="visibility:hidden"></iframe>`;
        document.body.appendChild(parent);
        const frames = parent.querySelectorAll('iframe');
        const frame = vi.fn(() => null);
        for (const el of frames) Object.defineProperty(el, 'contentWindow', { get: frame, configurable: true });
        const register = vi.spyOn(context.cache, 'addImage').mockResolvedValue();
        try {
            for (const el of parent.querySelectorAll<HTMLElement>('*')) {
                expect(parseTree(context, el).styles.isVisible()).toBe(false);
            }
            expect(frame).not.toHaveBeenCalled();
            expect(register).not.toHaveBeenCalled();
        } finally {
            register.mockRestore();
            for (const el of frames) Reflect.deleteProperty(el, 'contentWindow');
            parent.remove();
        }
    });

    it('keeps the box but skips hidden contents, generated markers and legend measurements', () => {
        const root = document.createElement('div');
        root.innerHTML =
            '<fieldset style="display:block;content-visibility:hidden;border:4px solid blue;background-image:url(box.png)">' +
            '<legend>Secret</legend><span style="visibility:visible"><img src="inside.png"></span></fieldset>' +
            '<ol><li style="display:list-item;content-visibility:hidden;list-style-image:url(marker.png)">first</li><li>second</li></ol>';
        document.body.appendChild(root);
        const legend = root.querySelector('legend')!;
        const measure = vi.spyOn(legend, 'getBoundingClientRect');
        const register = vi.spyOn(context.cache, 'addImage').mockResolvedValue();
        try {
            const tree = parseTree(context, root, { normalizeDom: false });
            const field = tree.elements[0]!;
            expect(field.styles.borderTopWidth).toBe(4);
            expect(field.elements).toHaveLength(0);
            expect(measure).not.toHaveBeenCalled();
            expect(collectTexts(tree)).toEqual(['second']);
            expect(tree.elements[1]!.elements[1]!.listOrdinal).toBe(2);
            expect(tree.elements[1]!.elements[0]!.styles.listStyleImage).toBeNull();
            expect(register.mock.calls.map(([url]) => url)).toEqual([new URL('box.png', document.baseURI).href]);
        } finally {
            register.mockRestore();
            measure.mockRestore();
            root.remove();
        }
    });

    it('omits replaced paint on a skipped root without accessing its frame', () => {
        const parent = document.createElement('div');
        parent.innerHTML = '<img src="blocked.png"><canvas></canvas><textarea>secret</textarea><iframe></iframe>';
        document.body.appendChild(parent);
        const frame = vi.fn(() => null);
        const child = parent.querySelector('iframe')!;
        Object.defineProperty(child, 'contentWindow', { get: frame, configurable: true });
        const register = vi.spyOn(context.cache, 'addImage').mockResolvedValue();
        try {
            for (const target of parent.querySelectorAll<HTMLElement>(':scope > *')) {
                target.style.contentVisibility = 'hidden';
                const tree = parseTree(context, target, { normalizeDom: false });
                expect(tree.constructor).toBe(ElementContainer);
                expect(tree.elements).toHaveLength(0);
            }
            expect(register).not.toHaveBeenCalled();
            expect(frame).not.toHaveBeenCalled();
        } finally {
            register.mockRestore();
            Reflect.deleteProperty(child, 'contentWindow');
            parent.remove();
        }
    });

    it.each(['inline', 'contents', 'table', 'table-row'])(
        'keeps content in a %s box without containment',
        (display) => {
            const node = document.createElement('div');
            node.style.cssText = 'display:' + display + ';content-visibility:hidden';
            node.innerHTML = '<b>visible</b>';
            document.body.appendChild(node);
            try {
                expect(collectTexts(parseTree(context, node))).toEqual(['visible']);
            } finally {
                node.remove();
            }
        }
    );

    it('prunes hidden children before measuring, registering images or entering frames', () => {
        const root = document.createElement('div');
        root.innerHTML = `<img src="unused.png" style="display:none"><div style="opacity:0;background-image:url(bg.png)"></div>
            <svg style="display:none"><rect width="10" height="10"/></svg>
            <iframe style="display:none"></iframe><textarea style="opacity:0">hidden</textarea>`;
        document.body.appendChild(root);
        const measure = vi.fn(() => new DOMRect());
        for (const child of root.children) child.getBoundingClientRect = measure;
        const frame = vi.fn(() => null);
        Object.defineProperty(root.querySelector('iframe')!, 'contentWindow', { get: frame, configurable: true });
        const register = vi.spyOn(context.cache, 'addImage').mockResolvedValue();
        try {
            const tree = parseTree(context, root, { normalizeDom: false });
            expect(tree.elements).toHaveLength(0);
            expect(measure).not.toHaveBeenCalled();
            expect(frame).not.toHaveBeenCalled();
            expect(register).not.toHaveBeenCalled();
        } finally {
            register.mockRestore();
            Reflect.deleteProperty(root.querySelector('iframe')!, 'contentWindow');
            root.remove();
        }
    });

    it('keeps visibility overrides and reads each visible child style only once', () => {
        const root = document.createElement('div');
        root.innerHTML =
            '<section style="visibility:hidden"><img style="visibility:visible" src="used.png"><input><select></select><textarea></textarea></section>';
        document.body.appendChild(root);
        const computed = vi.spyOn(window, 'getComputedStyle');
        const register = vi.spyOn(context.cache, 'addImage').mockResolvedValue();
        try {
            const tree = parseTree(context, root, { normalizeDom: false });
            expect(tree.elements[0]?.elements).toHaveLength(4);
            expect(tree.elements[0]?.elements[0]?.styles.isVisible()).toBe(true);
            expect(register).toHaveBeenCalledOnce();
            for (const child of root.querySelectorAll('*')) {
                expect(computed.mock.calls.filter(([node, pseudo]) => node === child && !pseudo)).toHaveLength(1);
            }
        } finally {
            computed.mockRestore();
            register.mockRestore();
            root.remove();
        }
    });
});

describe('local background scroll origin', () => {
    it.each([
        ['hidden', 'local', -24, 24],
        ['hidden', 'local', 0, 0],
        ['auto', 'local', -24, -60],
        ['auto', 'scroll, local', -24, 24]
    ] as const)('places %s with %s at signed offset %s on Blink 120', (overflow, attachment, x, left) => {
        const el = document.body.appendChild(document.createElement('div'));
        const layer = 'linear-gradient(blue,blue)';
        el.style.cssText = `direction: rtl;overflow:${overflow};background-image:${attachment.includes(',') ? layer + ',' : ''}${layer};background-attachment:${attachment}`;
        el.scrollLeft = x;
        Object.defineProperties(el, { scrollWidth: { value: 176 }, clientWidth: { value: 92 } });
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const signed = vi.spyOn(FEATURES, 'SIGNED_LOCAL_SCROLL', 'get').mockReturnValue(true);
        try {
            const scrolled = parseTree(context, el).backgroundScroll;
            expect(scrolled?.width).toBe(84);
            expect(scrolled?.left).toBe(left);
        } finally {
            model.mockRestore();
            signed.mockRestore();
            el.remove();
        }
    });
});

describe('fixed background viewport', () => {
    it('shares a viewport within one parse and checks transforms above the next capture root again', () => {
        const parent = document.createElement('div');
        const target = parent.appendChild(document.createElement('div'));
        const layer = '<div style="background-image:linear-gradient(red,blue);background-attachment:fixed"></div>';
        target.innerHTML = layer.repeat(12);
        document.body.append(parent);
        const width = vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(490);
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        try {
            const tree = parseTree(context, target);
            const viewport = tree.elements[0]!.backgroundViewport;
            expect(viewport?.width).toBe(490);
            for (const child of tree.elements) expect(child.backgroundViewport).toBe(viewport);
            expect(width).toHaveBeenCalledOnce();
            parent.style.transform = 'matrix(1,0,0,1,0,0)';
            expect(parseTree(context, target).elements[0]!.backgroundViewport).toBeUndefined();
        } finally {
            width.mockRestore();
            model.mockRestore();
            parent.remove();
        }
    });
});

describe('native form baselines', () => {
    it.each([
        ['webkit', 1.25, 1, 0.8],
        ['webkit', 1.5, 1, 1 / 1.5],
        ['webkit', 1.5, 2, 1],
        ['webkit', 0.8, 2, 0.625],
        ['blink', 1.25, 1, 1],
        ['gecko', 1.25, 1, 1]
    ] as const)('uses the editor border grid in %s at zoom %s and density %s', (engine, zoom, density, edge) => {
        const field = document.body.appendChild(document.createElement('textarea'));
        field.style.cssText = 'border:1px solid;border-right:none;appearance:none;font:14px serif';
        field.style.zoom = String(zoom);
        field.value = '文字';
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(engine);
        const ratio = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio');
        try {
            Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: density });
            const root = parseTree(context, field);
            expect(root.layoutZoom?.scale).toBe(zoom);
            expect(root.styles.borderLeftWidth).toBeCloseTo(edge, 8);
            expect(root.styles.borderTopWidth).toBeCloseTo(edge, 8);
            expect(root.styles.borderBottomWidth).toBeCloseTo(edge, 8);
            expect(root.styles.borderRightWidth).toBe(0);
            expect(field.style.borderLeftWidth).toBe('1px');
        } finally {
            if (ratio) Object.defineProperty(window, 'devicePixelRatio', ratio);
            else Reflect.deleteProperty(window, 'devicePixelRatio');
            model.mockRestore();
            field.remove();
        }
    });

    it.each([
        ['1', 3],
        ['50%', 1.5]
    ] as const)('accumulates zoom across a slot without currentCSSZoom (local %s)', (local, total) => {
        const host = document.createElement('div');
        host.style.zoom = '2';
        const shadow = host.attachShadow({ mode: 'open' });
        shadow.innerHTML = '<section style="zoom:150%"><slot></slot></section>';
        const target = host.appendChild(document.createElement('span'));
        target.style.zoom = local;
        Object.defineProperty(target, 'currentCSSZoom', { value: undefined });
        document.body.appendChild(host);
        try {
            expect(parseTree(context, target).styles.zoom).toBe(total);
        } finally {
            host.remove();
        }
    });

    it.each(['standard', 'blink', 'webkit'])('normalizes zoom and window scroll across nested boxes (%s)', (model) => {
        const local = model !== 'standard';
        const ctx = new Context(
            { logging: false, imageTimeout: 15000, useCORS: false, allowTaint: false },
            new Bounds(13, 37, 800, 600),
            new Html2CanvasConfig({ window })
        );
        const root = document.body.appendChild(document.createElement('div'));
        root.style.zoom = '2';
        root.innerHTML = '<div style="zoom:0.75"><div>abc</div></div>';
        const child = root.firstElementChild!;
        const inner = child.firstElementChild!;
        const rect = (x: number, y: number, w: number, h: number, zoom: number) => {
            const k = local ? 1 : zoom;
            // WebKit subtracts the entire scroll in local coordinates.
            const shift = model === 'webkit' ? 1 / zoom - 1 : 0;
            return new DOMRect(x * k + 13 * shift, y * k + 37 * shift, w * k, h * k);
        };
        root.getBoundingClientRect = () => rect(15, 10, 80, 42, 2);
        child.getBoundingClientRect = () => rect(40, 24, 60, 30, 1.5);
        inner.getBoundingClientRect = () => rect(56, 32, 20, 8, 1.5);
        const range = document.createRange();
        range.getClientRects = () => [rect(58, 34, 15, 6, 1.5)] as unknown as DOMRectList;
        const mock = vi.spyOn(document, 'createRange').mockReturnValue(range);
        const engine = Object.getOwnPropertyDescriptor(FEATURES, 'CSS_PAINT_MODEL')!;
        Object.defineProperty(FEATURES, 'CSS_PAINT_MODEL', { value: model, configurable: true });
        const key = 'UNSCALED_ZOOM_RECTS';
        const original = Object.getOwnPropertyDescriptor(FEATURES, key);
        Object.defineProperty(FEATURES, key, { value: local, configurable: true });
        try {
            const tree = parseTree(ctx, root);
            expect(tree.bounds).toEqual(new Bounds(43, 57, 80, 42));
            expect(tree.elements[0]!.bounds).toEqual(new Bounds(58, 65, 60, 30));
            const nested = tree.elements[0]!.elements[0]!;
            expect(nested.bounds).toEqual(new Bounds(74, 73, 20, 8));
            expect(nested.textNodes[0]!.textBounds).toEqual([new TextBounds('abc', new Bounds(100, 88, 22.5, 9))]);
        } finally {
            mock.mockRestore();
            Object.defineProperty(FEATURES, 'CSS_PAINT_MODEL', engine);
            if (original) Object.defineProperty(FEATURES, key, original);
            else Reflect.deleteProperty(FEATURES, key);
            root.remove();
        }
    });

    it('keeps the language of a subtree captured inside nested shadow roots', () => {
        const outer = document.createElement('div');
        outer.lang = 'en';
        const host = outer.attachShadow({ mode: 'open' }).appendChild(document.createElement('div'));
        const target = host.attachShadow({ mode: 'open' }).appendChild(document.createElement('div'));
        target.innerHTML = '<b></b><i lang=""></i><b lang="ko"></b>';
        const tree = parseTree(context, target);
        expect(tree.styles.language).toBe('en');
        expect(tree.elements.map((item) => item.styles.language)).toEqual(['en', '', 'ko']);
        host.lang = 'zh';
        expect(parseTree(context, target).styles.language).toBe('zh');
    });

    it('probes identical fallback text separately at each effective zoom, including body zoom', () => {
        const doc = document.implementation.createHTMLDocument();
        Object.defineProperty(doc.body, 'currentCSSZoom', { value: 2 });
        const { styles } = new InputElementContainer(context, document.createElement('input'));
        const targets = [1, 2, 2].map((zoom) => ({
            styles,
            zoom,
            runs: [new TextBounds('字', new Bounds(0, 0, 16 * zoom, 22 * zoom))]
        }));
        let z = 0;
        const zooms: number[] = [];
        vi.spyOn(doc, 'createRange').mockImplementation(
            () =>
                ({
                    selectNodeContents: (node: HTMLElement) => {
                        z = Number(node.parentElement?.style.zoom || 1);
                        const host = (node.getRootNode() as ShadowRoot).host as HTMLElement;
                        zooms.push(z * 2 * Number(host.style.zoom || 1));
                    },
                    getBoundingClientRect: () => new DOMRect(0, 0, 16 * z, 22 * z)
                }) as unknown as Range
        );
        const rect = vi
            .spyOn(Element.prototype, 'getBoundingClientRect')
            .mockImplementation(() => new DOMRect(0, 2 * z, 16 * z, 18 * z));
        try {
            measureLineBoxes(doc, targets);
            expect(zooms).toEqual([1, 2]);
            expect(targets.map(({ runs }) => runs[0]!.bounds.top)).toEqual([2, 4, 4]);
            expect(doc.body.childNodes).toHaveLength(0);
        } finally {
            rect.mockRestore();
        }
    });

    it('does not reuse the default probe for an explicit language reset', () => {
        const doc = document.implementation.createHTMLDocument();
        doc.body.lang = 'ja';
        const targets = [undefined, '', 'ko', ''].map((language) => {
            const { styles } = new InputElementContainer(context, document.createElement('input'));
            if (language !== undefined) styles.language = language;
            return { styles, runs: [new TextBounds('字', new Bounds(0, 0, 16, 22))] };
        });
        const languages: (string | null | undefined)[] = [];
        vi.spyOn(doc, 'createRange').mockImplementation(
            () =>
                ({
                    selectNodeContents: (node: HTMLElement) => languages.push(node.parentElement?.getAttribute('lang')),
                    getBoundingClientRect: () => new DOMRect(0, 0, 16, 22)
                }) as unknown as Range
        );
        measureLineBoxes(doc, targets);
        expect(languages).toEqual([null, '', 'ko']);
    });

    it.each(['placed', 'blocked'])('discards the isolated textarea after reading its soft breaks (%s)', (mode) => {
        const field = document.createElement('textarea');
        field.style.cssText = 'display:block;border:none;padding:0;font:16px Arial;white-space:pre-wrap';
        field.value = '中文，测试';
        field.scrollTop = 8;
        document.body.appendChild(field);
        const initial = document.body.innerHTML;
        const box = new TextareaElementContainer(context, field);
        box.bounds = new Bounds(20, 40, 48, 40);
        let read = 0;
        const lines = [new DOMRect(0, 2, 48, 16), new DOMRect(0, 23, 32, 16)];
        const rect = vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
            if (this.textContent === field.value && this.getRootNode() instanceof ShadowRoot) {
                read++;
                return lines as unknown as DOMRectList;
            }
            return [] as unknown as DOMRectList;
        });
        const range = vi.spyOn(document, 'createRange').mockImplementation(() => {
            if (mode === 'blocked') throw new Error('Range unavailable');
            let from = 0;
            return {
                setStart: (_node: Node, offset: number) => (from = offset),
                setEnd: vi.fn(),
                // A zero-width caret can sit at the previous line's end.
                getClientRects: () => (from < 3 ? [lines[0]] : [new DOMRect(48, 2, 0, 16), lines[1]])
            } as unknown as Range;
        });
        try {
            measureLineBoxes(document, [box]);
            if (mode === 'placed') {
                expect(read).toBe(1);
                expect(box.textBounds).toEqual([
                    new TextBounds('中文，', new Bounds(20, 34, 48, 16)),
                    new TextBounds('测试', new Bounds(20, 55, 32, 16))
                ]);
            } else {
                expect(range).toHaveBeenCalledOnce();
                expect(box.textBounds).toBeUndefined();
            }
            expect(field.value).toBe('中文，测试');
            expect(document.body.innerHTML).toBe(initial);
        } finally {
            rect.mockRestore();
            range.mockRestore();
            field.remove();
        }
    });

    it.each([
        ['8', 'a\tb', 31, 31.125],
        ['15.75px', 'a\tb', 31, 31.5],
        ['8', 'a\tb', 32, 32],
        ['8', 'a\t字', 31, 31],
        ['0', 'a\tb', 31, 31]
    ] as const)('checks a WebKit tab stop against the measured column (%s, %s, %i)', (size, value, left, expected) => {
        const model = Object.getOwnPropertyDescriptor(FEATURES, 'CSS_PAINT_MODEL')!;
        Object.defineProperty(FEATURES, 'CSS_PAINT_MODEL', { value: 'webkit', configurable: true });
        const field = document.createElement('textarea');
        field.style.cssText =
            'display:block;border:0;padding:0;font:14px Arial;white-space:pre-wrap;direction:ltr;text-align:start';
        field.style.tabSize = size;
        field.value = value;
        document.body.appendChild(field);
        let from = 0;
        const range = vi.spyOn(document, 'createRange').mockReturnValue({
            setStart: (_: Node, offset: number) => (from = offset),
            setEnd: vi.fn(),
            getClientRects: () => [new DOMRect(from ? left : 0, 0, 8, 14)]
        } as unknown as Range);
        const rects = vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
            return [new DOMRect(0, 0, this.textContent === ' ' ? 3.890625 : 60, 14)] as unknown as DOMRectList;
        });
        try {
            const box = new TextareaElementContainer(context, field);
            box.bounds = new Bounds(0, 0, 100, 20);
            measureLineBoxes(document, [box]);
            expect(box.textBounds?.[1]?.bounds.left).toBe(expected);
        } finally {
            field.remove();
            rects.mockRestore();
            range.mockRestore();
            Object.defineProperty(FEATURES, 'CSS_PAINT_MODEL', model);
        }
    });

    it('measures equal textareas once per batch while preserving individual scroll and placement', () => {
        const field = document.createElement('textarea');
        field.style.cssText = 'display:block;border:none;padding:0;font:16px Arial;white-space:pre-wrap';
        const make = (value: string, left: number, width: number, scroll: number) => {
            field.value = value;
            field.scrollTop = scroll;
            const area = new TextareaElementContainer(context, field);
            area.bounds = new Bounds(left, 40, width, 32);
            return area;
        };
        const a = make('第1章', 10, 64, 0);
        const b = make('第1章', 80, 64, 8);
        const c = make('第2章', 150, 64, 0);
        const d = make('第1章', 220, 80, 0);
        const e = make('第1章', 310, 64, 0);
        e.styles.language = 'zh';
        const f = make('第1章', 380, 64, 0);
        f.styles.letterSpacing = 1;
        const samples: string[] = [];
        const rect = vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
            samples.push(this.textContent ?? '');
            return [new DOMRect(1, 2, 46, 16)] as unknown as DOMRectList;
        });
        try {
            measureLineBoxes(document, [a, b, c, d, e, f]);
            expect(samples).toEqual(['第1章', '第2章', '第1章', '第1章', '第1章']);
            expect(a.textBounds).toEqual([new TextBounds('第1章', new Bounds(11, 42, 46, 16))]);
            expect(b.textBounds).toEqual([new TextBounds('第1章', new Bounds(81, 34, 46, 16))]);
            expect(c.textBounds?.[0]?.text).toBe('第2章');
            measureLineBoxes(document, [a, b]);
            expect(samples).toHaveLength(6);
        } finally {
            rect.mockRestore();
        }
    });

    it('isolates textarea styles once per batch and releases both batches after a failed read', () => {
        const field = document.createElement('textarea');
        field.style.cssText = 'display:block;border:none;padding:0;font:16px Arial;white-space:pre-wrap';
        const fields = Array.from({ length: 131 }, (_, index) => {
            field.value = '段落 ' + index;
            const area = new TextareaElementContainer(context, field);
            area.bounds = new Bounds(10, 40, 128, 32);
            return area;
        });
        const initial = document.body.innerHTML;
        const roots = new Set<HTMLElement>();
        const styles = vi.spyOn(CSSStyleDeclaration.prototype, 'cssText', 'set');
        const rect = vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(function (this: Element) {
            const row = this.parentElement!;
            if (row.parentElement) roots.add(row.parentElement);
            if (this.textContent === '段落 2') throw new Error('blocked');
            return [new DOMRect(0, 2, 48, 16)] as unknown as DOMRectList;
        });
        try {
            measureLineBoxes(document, fields);
            expect(rect).toHaveBeenCalledTimes(fields.length);
            expect(fields[2]!.textBounds).toBeUndefined();
            for (const index of [0, 1, 3, 126, 127, 130]) {
                expect(fields[index]!.textBounds?.[0]).toEqual(
                    new TextBounds('段落 ' + index, new Bounds(10, 42, 48, 16))
                );
            }
            expect(document.body.innerHTML).toBe(initial);
            expect(styles.mock.calls.filter(([css]) => css.includes('all:initial'))).toHaveLength(2);
            expect(roots.size).toBe(2);
            for (const root of roots) {
                expect(root.style.visibility).toBe('hidden');
                expect(root.parentNode).toBeNull();
            }
        } finally {
            styles.mockRestore();
            rect.mockRestore();
        }
    });

    it('verifies predicted line ends against the current control and discards hints between batches', () => {
        const field = document.createElement('textarea');
        field.style.cssText = 'display:block;border:0;padding:0;font:16px Arial;white-space:pre-wrap;direction:ltr';
        document.body.appendChild(field);
        const make = (value: string) => {
            field.value = value;
            const box = new TextareaElementContainer(context, field);
            box.bounds = new Bounds(0, 0, 120, 50);
            return box;
        };
        const a = make('一二三四五六七八九十甲乙丙丁戊己');
        const b = make('一二三四五六七八九十甲乙丙丁戊庚');
        const c = make('宽度相同字符数不同甲乙丙丁戊己庚辛');
        const lines = [new DOMRect(0, 2, 110, 16), new DOMRect(0, 24, 70, 16)];
        const rects = vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue(lines as unknown as DOMRectList);
        const reads: number[][] = [[], [], []];
        let index = 0;
        let from = 0;
        const range = vi.spyOn(document, 'createRange').mockImplementation(
            () =>
                ({
                    setStart: (node: Text, offset: number) => {
                        index = [a, b, c].findIndex((area) => area.value === node.data);
                        reads[index]!.push(offset);
                        from = offset;
                    },
                    setEnd: vi.fn(),
                    getClientRects: () => [lines[from < (index === 2 ? 6 : 10) ? 0 : 1]]
                }) as unknown as Range
        );
        try {
            measureLineBoxes(document, [a, b, c]);
            expect(a.textBounds?.[0]?.text).toBe(a.value.slice(0, 10));
            expect(b.textBounds?.[0]?.text).toBe(b.value.slice(0, 10));
            expect(c.textBounds?.[0]?.text).toBe(c.value.slice(0, 6));
            expect(reads[1]).toEqual([10, 9]);
            reads[1] = [];
            measureLineBoxes(document, [b]);
            expect(reads[1]).toEqual(reads[0]);
        } finally {
            range.mockRestore();
            rects.mockRestore();
            field.remove();
        }
    });

    it('centres marks on the primary font when a fallback extends only below the baseline', () => {
        const field = new InputElementContainer(context, document.createElement('input'));
        const marked = [new TextBounds('한', new Bounds(3, 11, 19, 26))];
        const ordinary = [new TextBounds('한', new Bounds(3, 11, 19, 26))];
        const range = vi.spyOn(document, 'createRange').mockReturnValue({
            selectNodeContents: vi.fn(),
            getBoundingClientRect: () => new DOMRect(0, 0, 19, 26)
        } as unknown as Range);
        const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 19, 23));
        try {
            const styles = Object.assign(Object.create(field.styles) as typeof field.styles, {
                textEmphasisStyle: 'H'
            });
            measureLineBoxes(document, [
                { styles, runs: marked },
                { styles: field.styles, runs: ordinary }
            ]);
            expect(marked[0]!.bounds).toEqual(new Bounds(3, 11, 19, 23));
            expect(ordinary[0]!.bounds).toEqual(new Bounds(3, 11, 19, 26));
            expect(rect).toHaveBeenCalledOnce();
        } finally {
            range.mockRestore();
            rect.mockRestore();
        }
    });

    it('shares automatic emphasis probes by language without changing cached position objects', () => {
        const field = new InputElementContainer(context, document.createElement('input'));
        const initial = document.body.innerHTML;
        const position = Object.freeze({ over: true, right: true, auto: true });
        const items = [undefined, '', 'zh', 'zh', 'en'].map((language) => ({
            styles: Object.assign(Object.create(field.styles) as typeof field.styles, {
                language,
                textEmphasisStyle: 'H',
                textEmphasisPosition: position
            }),
            runs: [new TextBounds('T', new Bounds(1, 0, 14, 30))]
        }));
        const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            if (this.tagName === 'DIV') return new DOMRect(0, 0, 40, 50);
            const lang = this.parentElement?.getAttribute('lang');
            return new DOMRect(0, lang === null || lang === 'zh' ? 0 : 14, 17, 36);
        });
        try {
            measureLineBoxes(document, items);
            expect(items.map(({ styles }) => styles.textEmphasisPosition.over)).toEqual([
                false,
                true,
                false,
                false,
                true
            ]);
            expect(position.over).toBe(true);
            expect(rect).toHaveBeenCalledTimes(8);
            expect(document.body.innerHTML).toBe(initial);
        } finally {
            rect.mockRestore();
        }
    });

    it.each(['available', 'blocked'])('isolates fallback ranges from control probes (%s)', (mode) => {
        const field = new InputElementContainer(context, document.createElement('input'));
        const initial = document.body.innerHTML;
        const { styles } = field;
        const lines = [0, 60].map((top) => [
            new TextBounds('第', new Bounds(10, top, 12, 23)),
            new TextBounds('3', new Bounds(22, top, 8, 23)),
            new TextBounds('节', new Bounds(30, top, 12, 23)),
            new TextBounds('短', new Bounds(10, top + 30, 12, 17))
        ]);
        const selectNodeContents = vi.fn();
        const range = vi.spyOn(document, 'createRange').mockImplementation(() => {
            if (mode === 'blocked') throw new Error('Range blocked');
            return { selectNodeContents, getBoundingClientRect: () => new DOMRect(0, 2, 32, 23) } as unknown as Range;
        });
        const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            if (this instanceof HTMLInputElement) return new DOMRect(0, 0, 100, 30);
            if (this.textContent) return new DOMRect(0, 5, 32, 17);
            return new DOMRect(0, 20, 0, 0);
        });
        try {
            measureLineBoxes(document, [...lines.map((runs) => ({ styles, runs })), field]);
            expect(field.lineMetrics?.lineHeight).toBe(30);
            expect(range).toHaveBeenCalledOnce();
            expect(selectNodeContents).toHaveBeenCalledTimes(mode === 'blocked' ? 0 : 2);
            for (const [index, runs] of lines.entries()) {
                const top = index * 60;
                expect(runs.map(({ bounds }) => bounds.top)).toEqual([
                    ...Array(3).fill(mode === 'blocked' ? top : top + 3),
                    top + 30
                ]);
                expect(runs[1]!.bounds.width).toBe(8);
                expect(runs[1]!.bounds.height).toBe(mode === 'blocked' ? 23 : 17);
            }
            expect(document.body.innerHTML).toBe(initial);
        } finally {
            rect.mockRestore();
            range.mockRestore();
        }
    });

    it('measures each list font once and excludes markerless items', () => {
        const list = document.createElement('ol');
        list.innerHTML =
            '<li style="list-style-type:decimal">one</li><li style="list-style-type:disc">two</li><li style="list-style-type:none">three</li>';
        document.body.appendChild(list);
        let samples = 0;
        const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            if (this.getRootNode() instanceof ShadowRoot) {
                if (this.textContent === 'Mg' && this.tagName === 'SPAN') {
                    samples++;
                    return new DOMRect(0, 5, 30, 22);
                }
                if (this.tagName === 'SPAN') return new DOMRect(0, 22, 0, 0);
            }
            return new DOMRect(0, 0, 100, 32);
        });
        try {
            const items = parseTree(context, list).elements;
            expect(samples).toBe(1);
            expect(items[0]?.lineMetrics?.ascent).toBe(17);
            expect(items[1]?.lineMetrics).toBe(items[0]?.lineMetrics);
            expect(items[2]?.lineMetrics).toBeUndefined();
        } finally {
            rect.mockRestore();
            list.remove();
        }
    });

    it.each(['blink', 'webkit', 'gecko'] as const)('measures native number controls in one batch (%s)', (model) => {
        const which = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
        const host = document.createElement('div');
        host.innerHTML = '<input type="number" value="123"><input type="number" value="456"><input value="other">';
        document.body.append(host);
        const head = document.head.innerHTML;
        const widths = [18, 0];
        const read = vi.fn();
        for (const [i, input] of host.querySelectorAll('input').entries()) {
            input.style.border = '0';
            input.getBoundingClientRect = () => new DOMRect(0, 0, 160, 24);
            Object.defineProperties(input, {
                offsetWidth: { value: 160 },
                clientWidth: { value: 160 - (model === 'gecko' ? (widths[i] ?? 0) : 0) },
                scrollWidth: {
                    get: () => {
                        const sheet = document.querySelector<HTMLStyleElement>('style[nonce=probe]');
                        if (!sheet) return 160;
                        read(i);
                        return 9000 + (sheet.textContent?.includes('inner-spin-button') ? 0 : (widths[i] ?? 0));
                    }
                }
            });
        }
        try {
            const fields = parseTree(context, host, { cspNonce: 'probe' }).elements as InputElementContainer[];
            expect(fields.map((x) => x.endInset ?? 0)).toEqual([18, 0, 0]);
            expect(read.mock.calls.flat()).toEqual(model === 'gecko' ? [] : [0, 1, 0, 1]);
            expect(document.head.innerHTML).toBe(head);
            expect(parseTree(context, host, { normalizeDom: false }).elements[0]).not.toHaveProperty('endInset');
            expect(document.head.innerHTML).toBe(head);
        } finally {
            host.remove();
            which.mockRestore();
        }
    });

    it('excludes padding from the width reserved for a Gecko stepper', () => {
        const which = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const field = document.createElement('input');
        field.type = 'number';
        field.value = '23';
        field.style.cssText = 'padding:1px 9px 2px 3px;border:0';
        field.getBoundingClientRect = () => new DOMRect(0, 0, 172, 24);
        Object.defineProperties(field, { offsetWidth: { value: 172 }, clientWidth: { value: 142 } });
        document.body.append(field);
        try {
            expect((parseTree(context, field) as InputElementContainer).endInset).toBe(18);
        } finally {
            field.remove();
            which.mockRestore();
        }
    });

    it('keeps an author-sized search decoration separate from the clear button', () => {
        const which = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const field = document.createElement('input');
        field.type = 'search';
        field.value = 'term';
        field.getBoundingClientRect = () => new DOMRect(0, 0, 160, 24);
        Object.defineProperties(field, {
            clientWidth: { value: 160 },
            scrollWidth: {
                get() {
                    const rules = document.querySelector('style[nonce=probe]')?.textContent || '';
                    if (!rules) return 160;
                    return (
                        9000 +
                        (rules.includes('search-decoration') ? 0 : 7) +
                        (rules.includes('search-cancel-button') ? 0 : 21)
                    );
                }
            }
        });
        document.body.append(field);
        try {
            const input = parseTree(context, field, { cspNonce: 'probe' }) as InputElementContainer;
            expect(input.startInset).toBe(7);
            expect(input.endInset).toBe(21);
        } finally {
            field.remove();
            which.mockRestore();
        }
    });

    it('removes temporary control styles even when a host blocks a geometry read', () => {
        const which = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const field = document.createElement('input');
        field.type = 'search';
        field.value = 'test';
        const read = vi.fn(() => {
            throw new Error('blocked');
        });
        Object.defineProperty(field, 'scrollWidth', { get: read });
        document.body.append(field);
        const initial = document.head.innerHTML;
        try {
            expect(parseTree(context, field)).not.toHaveProperty('endInset');
            expect(read).toHaveBeenCalledOnce();
            expect(document.head.innerHTML).toBe(initial);
        } finally {
            field.remove();
            which.mockRestore();
        }
    });

    it('shares the natural WebKit line across field sizes and isolates fallback fonts and passwords', () => {
        const initial = document.body.innerHTML;
        const fields = ['abc', '123', 'سلام', '中文', 'سلام', '<秘密>', '私'.repeat(4097)].map((value, index) => {
            const input = document.createElement('input');
            if (index === 5) input.type = 'password';
            input.value = value;
            input.style.cssText = 'font:14px/24px Arial;border:0;padding:0';
            const field = new InputElementContainer(context, input);
            field.bounds = new Bounds(12, 13, 80, index + 20);
            return field;
        });
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const snaps = vi.spyOn(FEATURES, 'SNAPS_LINE_BOXES', 'get').mockReturnValue(true);
        const samples: string[] = [];
        const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            if (this instanceof HTMLSpanElement) return new DOMRect(0, 14, 0, 0);
            samples.push(this instanceof HTMLInputElement ? this.value : (this.textContent ?? ''));
            return new DOMRect(0, 0, 80, 17);
        });
        try {
            measureLineBoxes(document, fields);
            expect(fields[0]?.lineMetrics).toEqual({ baseline: 14, lineHeight: 17, centered: true });
            expect(fields[1]?.lineMetrics).toBe(fields[0]?.lineMetrics);
            expect(fields[2]?.lineMetrics).toBe(fields[4]?.lineMetrics);
            expect(fields[2]?.lineMetrics).not.toBe(fields[3]?.lineMetrics);
            expect(fields[5]?.lineMetrics).not.toHaveProperty('centered');
            expect(fields[6]?.lineMetrics).not.toHaveProperty('centered');
            expect(samples).toEqual(['Mg', 'سلام', '中文', 'Mg', 'Mg']);
            expect(document.body.innerHTML).toBe(initial);
        } finally {
            rect.mockRestore();
            snaps.mockRestore();
            model.mockRestore();
        }
    });

    it('measures identical inputs once, using a fixed sample and discarding the probe', () => {
        const host = document.createElement('div');
        host.innerHTML = '<input value="first"><input type="password" value="secret"><input type="checkbox">';
        document.body.appendChild(host);
        const initial = document.body.innerHTML;
        const values: string[] = [];
        const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            if (this.getRootNode() instanceof ShadowRoot) {
                if (this instanceof HTMLInputElement) values.push(this.value);
                if (this.tagName === 'SPAN') return new DOMRect(0, 16, 0, 0);
            }
            return new DOMRect(0, 0, 100, 24);
        });
        try {
            const fields = parseTree(context, host).elements as InputElementContainer[];
            expect(values).toEqual(['Mg']);
            expect(fields[0]?.lineMetrics?.baseline).toBeGreaterThan(0);
            expect(fields[0]?.lineMetrics).toBe(fields[1]?.lineMetrics);
            expect(fields[2]?.lineMetrics).toBeUndefined();
            expect(document.body.innerHTML).toBe(initial);
        } finally {
            rect.mockRestore();
            host.remove();
        }
    });

    it('cleans up the entire batch and falls back if native measurement fails', () => {
        const field = document.createElement('input');
        field.value = 'sample';
        document.body.appendChild(field);
        const initial = document.body.innerHTML;
        const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            if (this.getRootNode() instanceof ShadowRoot) throw new Error('no geometry');
            return new DOMRect(0, 0, 100, 24);
        });
        try {
            expect((parseTree(context, field) as InputElementContainer).lineMetrics).toBeUndefined();
            expect(document.body.innerHTML).toBe(initial);
        } finally {
            rect.mockRestore();
            field.remove();
        }
    });
});

describe('replaced content', () => {
    it('encodes identical small icons once per tree while registering every instance', () => {
        const host = document.createElement('div');
        const icon = '<svg><path d="M0 0 h1"/></svg>';
        host.innerHTML = icon + icon + '<svg><circle r="2"/></svg>';
        const add = vi.spyOn(context.cache, 'addImage').mockResolvedValue();
        const encode = vi.spyOn(globalThis, 'encodeURIComponent');
        const options = Object.freeze({ normalizeDom: true });
        try {
            parseTree(context, host, options);
            parseTree(context, host, options);
            expect(add).toHaveBeenCalledTimes(6);
            expect(add.mock.calls[0]).toEqual(add.mock.calls[1]);
            expect(add.mock.calls[0]).not.toEqual(add.mock.calls[2]);
            expect(encode.mock.calls.filter(([text]) => String(text).startsWith('<svg'))).toHaveLength(4);
        } finally {
            add.mockRestore();
            encode.mockRestore();
        }
    });

    it.each(['textarea', 'select', 'canvas'])('does not paint the child DOM of a %s twice', (tag) => {
        const parent = document.createElement('div');
        parent.innerHTML = `<${tag}>${tag === 'select' ? '<option>fallback</option>' : 'fallback'}</${tag}>`;
        const field = parent.firstElementChild as HTMLElement;
        document.body.appendChild(parent);
        try {
            expect(collectTexts(parseTree(context, field))).toEqual([]);
            expect(collectTexts(parseTree(context, parent))).toEqual([]);
        } finally {
            parent.remove();
        }
    });
});

describe('parseTree with slotted shadow DOM content (issue #226)', () => {
    it('preserves the slot box and styles for assigned text when capturing the host or the slot', () => {
        const host = document.createElement('div');
        host.textContent = 'assigned';
        const root = host.attachShadow({ mode: 'open' });
        root.innerHTML = '<slot style="color:red;display:block;opacity:.5">fallback</slot>';
        const slot = root.querySelector('slot')!;
        document.body.appendChild(host);
        try {
            const parsed = parseTree(context, host);
            expect(collectTexts(parsed)).toEqual(['assigned']);
            expect(parsed.elements[0]?.styles.opacity).toBe(0.5);
            expect(parsed.elements[0]?.styles.color).toBe(0xff0000ff);
            expect(collectTexts(parseTree(context, slot))).toEqual(['assigned']);
            slot.style.display = 'none';
            expect(collectTexts(parseTree(context, host))).toEqual([]);
        } finally {
            host.remove();
        }
    });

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

    it.each(['root', 'child'])('restores inline transforms if measuring the %s throws', (where) => {
        const root = makeTransformed();
        const child = makeTransformed();
        root.appendChild(child);
        const original = root.outerHTML;
        const failed = where === 'root' ? root : child;
        failed.getBoundingClientRect = () => {
            throw new Error('measurement failed');
        };
        try {
            expect(() => parseTree(context, root)).toThrow('measurement failed');
            expect(root.outerHTML).toBe(original);
        } finally {
            root.remove();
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

    it('restores normalized SVG styles if serialization fails after measurement', () => {
        const root = makeTransformed();
        root.innerHTML = '<svg style="transform:matrix(2, 0, 0, 2, 0, 0) !important"></svg>';
        const original = root.outerHTML;
        const serialize = vi.spyOn(XMLSerializer.prototype, 'serializeToString').mockImplementation(() => {
            throw new Error('serialization failed');
        });
        try {
            expect(() => parseTree(context, root)).toThrow('serialization failed');
            expect(root.outerHTML).toBe(original);
        } finally {
            serialize.mockRestore();
            root.remove();
        }
    });
});

describe('embedded document viewport', () => {
    it.each(['blink', 'gecko', 'webkit'] as const)('preserves independent clips in %s', (engine) => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(engine);
        const frame = document.body.appendChild(document.createElement('iframe'));
        try {
            const child = frame.contentDocument!;
            child.body.innerHTML = '<div style="overflow:hidden;width:20px;height:12px"><span></span></div>';
            const flags = (html: string, body: string) => {
                child.documentElement.style.cssText = html;
                child.body.style.cssText = body;
                const tree = parseTree(context, child.documentElement, { embedded: true });
                const inner = tree.elements[0]!;
                return [tree, inner, inner.elements[0]!].map((v) => !!v.viewportOverflow);
            };
            const open = 'overflow-x:visible;overflow-y:visible';
            const closed = 'overflow:hidden';
            expect(flags(closed, closed)).toEqual([true, false, false]);
            expect(flags(open, closed)).toEqual([true, true, false]);
            expect(flags(open, closed + ';contain:layout')).toEqual([true, false, false]);
            expect(flags(open + ';contain:paint', closed)).toEqual([engine === 'webkit', false, false]);
            expect(flags('overflow-x:visible;overflow-y:clip', closed)).toEqual([true, engine === 'webkit', false]);
            const outer = parseTree(context, child.body);
            expect(outer.viewportOverflow).toBeUndefined();
        } finally {
            frame.remove();
            model.mockRestore();
        }
    });
});
