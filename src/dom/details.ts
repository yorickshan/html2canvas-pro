import { isWebKit } from '../core/paint-model';
import { LIST_STYLE_TYPE } from '../css/property-descriptors/list-style-type';
import { ComputedStyleSerializer, restoreInlineStyle } from './copy-css-styles';
import { containingShadowRoot, isDetailsElement } from './node-type-guards';
import { visitStyleRules } from './stylesheet-rules';

// The retired marker's computed declaration is the host's own style.
// Only supply its default triangle if the author has left it alone.
// The parser operates on a fresh clone, so selectors live for one capture.
const summaryOverrides = new WeakMap<Document | ShadowRoot, string[]>();
const usesDefaultMarker = (node: Element): boolean => {
    const root = containingShadowRoot(node) ?? node.ownerDocument;
    let selectors = summaryOverrides.get(root);
    if (!selectors) {
        const found: string[] = [];
        const complete = visitStyleRules(root, (rule) => {
            const selector = rule.selectorText;
            if (!selector.includes('::-webkit-details-marker')) return true;
            if (selector.length > 512 || /:has\(|[,&\\]/i.test(selector) || found.length >= 64) return false;
            found.push(selector.split('::-webkit-details-marker')[0] || '*');
            return true;
        });
        selectors = complete ? found : ['*'];
        summaryOverrides.set(root, selectors);
    }
    try {
        return !selectors.some((selector) => node.matches(selector));
    } catch {
        return false;
    }
};

type SummaryMarker = LIST_STYLE_TYPE.DISCLOSURE_OPEN | LIST_STYLE_TYPE.DISCLOSURE_CLOSED;
const moved = new WeakMap<Element, SummaryMarker>();

// The legacy control uses a private inline box even for a block with
// list-style:none. Modern WebKit returns an empty declaration instead.
const legacySummary = (element: Element, view: Window): boolean =>
    isWebKit() && view.getComputedStyle(element, '::-webkit-details-marker').display === 'block';

const disclosure = (host: HTMLDetailsElement): SummaryMarker =>
    host.open ? LIST_STYLE_TYPE.DISCLOSURE_OPEN : LIST_STYLE_TYPE.DISCLOSURE_CLOSED;

export const summaryMarker = (node: Element, style: CSSStyleDeclaration): SummaryMarker | undefined => {
    if (style.display !== 'block' || style.writingMode !== 'horizontal-tb') return;
    const host = node.parentElement;
    if (!host || !isDetailsElement(host)) return moved.get(node);
    const view = node.ownerDocument.defaultView;
    if (view && legacySummary(node, view) && host.querySelector(':scope > summary') === node && usesDefaultMarker(node))
        return disclosure(host);
};

// A closed disclosure can still give its descendants non-empty client
// rectangles. The user agent hides an intervening box, and author styles
// can also show that box when closed or hide it when open.
export const skipsDetailsContent = (element: HTMLDetailsElement): boolean => {
    const view = element.ownerDocument.defaultView;
    if (!view?.CSS?.supports('selector(::details-content)')) return !element.open;
    const style = view.getComputedStyle(element, '::details-content');
    return style.display === 'none' || (style.display !== 'contents' && style.contentVisibility === 'hidden');
};

export interface GeneratedDetails {
    host: HTMLDetailsElement;
    before?: HTMLElement;
    after?: HTMLElement;
}

// The first summary occupies its own UA slot. Surrogates inserted as
// ordinary children would both follow it, and vanish when collapsed.
// Group the generated boxes with the heading after onclone, then restore
// the exact nodes and inline declarations when the capture finishes.
export const prepareDetailsLayout = (boxes: GeneratedDetails[], stylesInlined = false): (() => void) | undefined => {
    const serializer = stylesInlined ? undefined : new ComputedStyleSerializer();
    const plans = boxes.flatMap(({ host, before, after }) => {
        const view = host.ownerDocument.defaultView;
        if (!view || !host.isConnected) return [];
        const summary = host.querySelector<HTMLElement>(':scope > summary');
        if (!summary) return [];
        // A hook may remove, replace or reorder generated nodes.
        if (host.firstChild !== before) before = undefined;
        if (host.lastChild !== after || !skipsDetailsContent(host)) after = undefined;
        const generated = before ?? after;
        if (!generated) return [];
        // Descendant and child selectors can change when we move the
        // summary. Finish all style reads before touching the live clone.
        const css = serializer?.text(view.getComputedStyle(summary));
        const inline = css ? summary.getAttribute('style') : undefined;
        const slot = host.ownerDocument.createElement('summary');
        slot.className = generated.className;
        const legacy = legacySummary(summary, view);
        const marker = legacy && usesDefaultMarker(summary) ? disclosure(host) : undefined;
        slot.style.cssText =
            'all:initial!important;list-style:none!important;' +
            (legacy ? 'display:block!important;font:0/0 sans-serif!important' : 'display:contents!important');
        return [{ host, summary, css, inline, slot, before, after, marker }];
    });
    if (!plans.length) return;
    const restore = () => {
        for (const { host, summary, inline, slot, before, after } of plans) {
            moved.delete(summary);
            if (slot.parentNode !== host) continue;
            if (before) host.prepend(before);
            slot.replaceWith(summary);
            if (after) host.appendChild(after);
            if (inline !== undefined) restoreInlineStyle(summary, inline);
        }
    };
    try {
        for (const { host, summary, css, inline, slot, before, after, marker } of plans) {
            if (marker !== undefined) moved.set(summary, marker);
            host.insertBefore(slot, summary);
            if (before) slot.appendChild(before);
            slot.appendChild(summary);
            if (css) summary.style.cssText = (inline ? inline + ';' : '') + css;
            if (after) slot.appendChild(after);
        }
    } catch (error) {
        restore();
        throw error;
    }
    return restore;
};
