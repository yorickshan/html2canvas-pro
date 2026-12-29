import { afterEach, describe, expect, it, vi } from 'vitest';
import { prepareDetailsLayout, summaryMarker } from '../details';
import { FEATURES } from '../../core/features';
import { LIST_STYLE_TYPE } from '../../css/property-descriptors/list-style-type';

const fixture = () => {
    const host = document.body.appendChild(document.createElement('details'));
    host.innerHTML = '<p>body</p><summary style="color: red !important">title</summary>text<summary>other</summary>';
    const summary = host.querySelector('summary')!;
    const before = document.createElement('html2canvaspseudoelement');
    const after = document.createElement('html2canvaspseudoelement');
    before.textContent = 'a';
    after.textContent = 'b';
    host.prepend(before);
    host.append(after);
    return { host, summary, before, after };
};

describe('generated details boxes', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        document.body.replaceChildren();
    });

    it.each([false, true])('groups visible boxes and restores all nodes (open=%s)', (open) => {
        vi.spyOn(window.CSS, 'supports').mockReturnValue(false);
        const boxes = fixture();
        const { host, summary, before, after } = boxes;
        host.open = open;
        if (open) summary.removeAttribute('style');
        const original = host.outerHTML;
        const nodes = [...host.childNodes];
        const restore = prepareDetailsLayout([boxes]);
        expect(restore).toBeDefined();
        const slot = host.querySelector('summary')!;
        expect(slot).not.toBe(summary);
        expect(slot.firstChild).toBe(before);
        expect(slot.children[1]).toBe(summary);
        expect(after.parentNode).toBe(open ? host : slot);
        restore!();
        restore!();
        expect(host.outerHTML).toBe(original);
        for (const [index, node] of nodes.entries()) expect(host.childNodes[index]).toBe(node);
    });

    it('leaves the computed styles already copied for a foreign object untouched', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const boxes = fixture();
        const { host, summary } = boxes;
        const original = host.outerHTML;
        const reads = vi.spyOn(window, 'getComputedStyle');
        const writes = new MutationObserver(() => {});
        writes.observe(summary, { attributes: true, attributeFilter: ['style'] });
        const restore = prepareDetailsLayout([boxes], true);
        expect(summary.parentElement).not.toBe(host);
        expect(reads.mock.calls.some(([node]) => node === summary)).toBe(false);
        restore!();
        expect(writes.takeRecords()).toEqual([]);
        writes.disconnect();
        expect(host.outerHTML).toBe(original);
    });

    it('does not substitute similarly named nodes supplied in onclone', () => {
        const boxes = fixture();
        boxes.before.replaceWith(boxes.before.cloneNode(true));
        boxes.after.remove();
        const original = boxes.host.outerHTML;
        expect(prepareDetailsLayout([boxes])).toBeUndefined();
        expect(boxes.host.outerHTML).toBe(original);
        boxes.host.remove();
        expect(prepareDetailsLayout([boxes])).toBeUndefined();
    });

    it('restores earlier hosts when preparing a later host fails', () => {
        const first = fixture();
        const second = fixture();
        const original = document.body.innerHTML;
        vi.spyOn(second.host, 'insertBefore').mockImplementation(() => {
            throw new Error('interrupted');
        });
        expect(() => prepareDetailsLayout([first, second])).toThrow('interrupted');
        expect(document.body.innerHTML).toBe(original);
        expect(first.summary.parentNode).toBe(first.host);
    });

    it.each([
        ['summary', false],
        ['summary.other', true],
        ['.outer,summary', false],
        ['details:has(*) > summary', false]
    ] as const)('only supplies a default legacy marker if the rule for %s can be excluded', (selector, visible) => {
        const doc = document.body.appendChild(document.createElement('iframe')).contentDocument!;
        const style = doc.head.appendChild(doc.createElement('style'));
        style.textContent = selector + '::-webkit-details-marker {display:none}';
        doc.body.innerHTML = '<details><summary>first</summary><summary>second</summary></details>';
        const [first, second] = doc.querySelectorAll('summary');
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const block = { display: 'block', writingMode: 'horizontal-tb' } as CSSStyleDeclaration;
        vi.spyOn(doc.defaultView!, 'getComputedStyle').mockReturnValue(block);
        expect(summaryMarker(first!, block)).toBe(visible ? LIST_STYLE_TYPE.DISCLOSURE_CLOSED : undefined);
        expect(summaryMarker(second!, block)).toBeUndefined();
    });

    it('uses the remaining summary when a hook removes the first one', () => {
        const boxes = fixture();
        boxes.summary.remove();
        const heading = boxes.host.querySelector('summary')!;
        const original = boxes.host.outerHTML;
        const restore = prepareDetailsLayout([boxes])!;
        expect(heading.previousSibling).toBe(boxes.before);
        restore();
        expect(boxes.host.outerHTML).toBe(original);
    });

    it('leaves the clone untouched when a hook removes every heading', () => {
        const boxes = fixture();
        boxes.host.querySelectorAll('summary').forEach((heading) => heading.remove());
        const original = boxes.host.outerHTML;
        expect(prepareDetailsLayout([boxes])).toBeUndefined();
        expect(boxes.host.outerHTML).toBe(original);
    });

    it.each([false, true])('preserves the legacy marker chosen before moving a summary (open=%s)', (open) => {
        const boxes = fixture();
        const { host, summary } = boxes;
        host.open = open;
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        vi.spyOn(window.CSS, 'supports').mockReturnValue(false);
        const computed = window.getComputedStyle.bind(window);
        vi.spyOn(window, 'getComputedStyle').mockImplementation((node, pseudo) =>
            pseudo === '::-webkit-details-marker'
                ? ({ display: 'block' } as CSSStyleDeclaration)
                : computed(node, pseudo)
        );
        const style = { display: 'block', writingMode: 'horizontal-tb' } as CSSStyleDeclaration;
        const expected = open ? LIST_STYLE_TYPE.DISCLOSURE_OPEN : LIST_STYLE_TYPE.DISCLOSURE_CLOSED;
        expect(summaryMarker(summary, style)).toBe(expected);
        const restore = prepareDetailsLayout([boxes]);
        expect(summaryMarker(summary, style)).toBe(expected);
        restore!();
        summary.remove();
        expect(summaryMarker(summary, style)).toBeUndefined();
    });
});
