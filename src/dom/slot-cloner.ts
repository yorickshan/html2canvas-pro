import { isElementNode, isTextNode, isScriptElement, isSlotElement, isStyleElement } from './node-type-guards';
import { Context } from '../core/context';
import { copyInlineLengths } from './copy-css-styles';
import { isWebKit } from '../core/paint-model';
import { createAdoptedStylesElement } from './adopted-styles';

type Target = HTMLElement | SVGElement | ShadowRoot;

/** Options subset needed by SlotCloner */
export interface SlotClonerOptions {
    ignoreElements?: (element: Element) => boolean;
    copyStyles: boolean;
    /** CSP nonce applied to synthesized <style> elements (adopted sheets). */
    cspNonce?: string;
}

/** Exported for reuse in document-cloner.ts */
export const IGNORE_ATTRIBUTE = 'data-html2canvas-ignore';

/** Preserve slot distribution without visiting light children twice. */
export class SlotCloner {
    private manual?: { host: Element; copies: Map<Node, Node> };
    private flattened?: ShadowRoot;

    constructor(
        private readonly cloneNodeFn: (node: Node, copyStyles: boolean) => Node,
        private readonly options: SlotClonerOptions,
        private readonly context: Context
    ) {}

    createHost(node: HTMLElement, tag: string, source: HTMLElement): HTMLElement {
        const clone = node.ownerDocument.createElement(tag);
        // Preserve selector targets, namespaced attributes and slot names.
        const attributes = source.attributes;
        for (let i = 0; i < attributes.length; i++) {
            const attribute = attributes.item(i);
            if (attribute) clone.setAttributeNodeNS(attribute.cloneNode(false) as Attr);
        }
        if (isWebKit()) copyInlineLengths(source, clone);
        const shadow = node.shadowRoot;
        if (shadow) {
            try {
                clone.attachShadow({ mode: 'open', slotAssignment: shadow.slotAssignment });
            } catch (error) {
                this.context.logger.warn('Failed to attach shadow root to clone', error);
            }
        }
        return clone;
    }

    appendChildNode(target: Target, child: Node, copyStyles: boolean): void {
        if (
            isElementNode(child) &&
            (isScriptElement(child) ||
                child.hasAttribute(IGNORE_ATTRIBUTE) ||
                (typeof this.options.ignoreElements === 'function' && this.options.ignoreElements(child)) ||
                (this.options.copyStyles && isStyleElement(child)))
        )
            return;
        const clone = this.cloneNodeFn(child, copyStyles);
        target.appendChild(clone);
        // A slot can be nested, but only direct light children of its
        // host can be assigned. Avoid indexing their entire subtrees.
        const manual = this.manual;
        if (manual && (child.parentNode === manual.host || (isElementNode(child) && isSlotElement(child))))
            manual.copies.set(child, clone);
    }

    private cloneChildren(source: Element | ShadowRoot, target: Target, copyStyles: boolean): void {
        for (let child = source.firstChild; child; child = child.nextSibling)
            this.appendChildNode(target, child, copyStyles);
    }

    cloneChildNodes(node: Element, clone: HTMLElement | SVGElement, copyStyles: boolean): void {
        const shadow = node.shadowRoot;
        if (!shadow) {
            if (this.flattened && isSlotElement(node) && node.getRootNode() === this.flattened) {
                const assigned = node.assignedNodes?.();
                if (assigned?.length) {
                    for (const child of assigned) this.appendChildNode(clone, child, true);
                    return;
                }
            }
            this.cloneChildren(node, clone, copyStyles);
            return;
        }

        const target = clone.shadowRoot;
        if (!target) {
            // If attachment failed, resolve even nested slots into light DOM.
            const outer = this.flattened;
            this.flattened = shadow;
            try {
                this.cloneChildren(shadow, clone, true);
                this.appendAdoptedStyleSheets(shadow, clone, copyStyles);
            } finally {
                this.flattened = outer;
            }
            return;
        }

        // The browser redistributes named slots, including fallback and
        // ::slotted rules. Manual slots need their exact assignment order
        // replayed after both trees are built, omitting ignored nodes.
        const outer = this.manual;
        const manual = shadow.slotAssignment === 'manual' ? new Map<Node, Node>() : undefined;
        this.manual = manual ? { host: node, copies: manual } : undefined;
        try {
            this.cloneChildren(shadow, target, copyStyles);
            this.appendAdoptedStyleSheets(shadow, target, copyStyles);
            this.cloneChildren(node, clone, copyStyles);
            if (manual) {
                for (const slot of shadow.querySelectorAll('slot')) {
                    const copy = manual.get(slot);
                    if (!copy || !isElementNode(copy)) continue;
                    const targetSlot = isSlotElement(copy) ? copy : copy.querySelector('slot');
                    if (!targetSlot) continue;
                    const assigned: (Element | Text)[] = [];
                    for (const child of slot.assignedNodes()) {
                        const mapped = manual.get(child);
                        if (mapped && (isElementNode(mapped) || isTextNode(mapped))) assigned.push(mapped);
                    }
                    targetSlot.assign(...assigned);
                }
            }
        } finally {
            this.manual = outer;
        }
    }

    /**
     * Re-materialise the shadow root's constructable stylesheets (adoptedStyleSheets)
     * as a <style> element in the clone — cloneNode never carries them.
     *
     * Skipped when computed styles are inlined per element (copyStyles), mirroring
     * how <style> elements inside shadow roots are dropped in that mode.
     */
    private appendAdoptedStyleSheets(shadowRoot: ShadowRoot, target: Target, copyStyles: boolean): void {
        if (copyStyles) {
            return;
        }
        const sheets = shadowRoot.adoptedStyleSheets;
        if (!sheets || sheets.length === 0) {
            return;
        }
        // The style element must live in the clone's document; a ShadowRoot has
        // no ownerDocument of its own, so go through its host.
        const styleDocument = 'host' in target ? target.host.ownerDocument : target.ownerDocument;
        if (!styleDocument) {
            return;
        }
        const style = createAdoptedStylesElement(styleDocument, sheets, this.options.cspNonce);
        if (style) {
            target.appendChild(style);
        }
    }
}
