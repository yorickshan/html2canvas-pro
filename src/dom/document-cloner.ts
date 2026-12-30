import { FrameStyles } from './frame-styles';
import { Bounds } from '../css/layout/bounds';
import {
    containingShadowRoot,
    inCapture,
    isCanvasElement,
    isCustomElement,
    isDetailsElement,
    isElementNode,
    isHTMLElementNode,
    isIFrameElement,
    isImageElement,
    isOptionElement,
    isSelectElement,
    isSlotElement,
    isStyleElement,
    isSVGElementNode,
    isTextareaElement,
    isTextNode,
    isVideoElement,
    canHavePseudoElements
} from './node-type-guards';
import { CounterState } from '../css/types/functions/counter';
import { counterBehavior, inheritsNestedCounter } from './counter-styles';
import { ListCounters } from './list-item-counter';
import { CSSParsedCounterDeclaration } from '../css/index';
import { Context } from '../core/context';
import { DebuggerType, isDebugging } from '../core/debugger';
import { copyBitmap, inlineBitmap, initialPoster, needsBitmap } from './bitmap-clone';
import { SlotCloner } from './slot-cloner';
import { ComputedStyleSerializer, copyInlineLengths, copySVGStyles } from './copy-css-styles';
import { isBlink, isWebKit } from '../core/paint-model';
import { type AutoContents, skippedOverflow, skipsContents } from './content-visibility';
import type { GeneratedDetails } from './details';
import { createAdoptedStylesElement } from './adopted-styles';
import { PseudoContentResolver, PseudoElementType, createPseudoHideStyles } from './pseudo-content';

import { mountCloneInIFrame, serializeDoctype, type CloneMountOptions } from './iframe-mount';
import { captureFrameScroll } from './frame-scroll';
import { opaqueFrame, trackRasterEmbed } from './clone-resources';
import { trackResponsiveImage } from './responsive-images';

// Re-exported for backwards compatibility: existing consumers import these
// from the cloner module.
export { copyCSSStyles } from './copy-css-styles';
export { serializeDoctype } from './iframe-mount';

export interface CloneOptions {
    ignoreElements?: (element: Element) => boolean;
    onclone?: (document: Document, element: HTMLElement) => void;
    allowTaint?: boolean;
    iframeContainer?: HTMLElement | ShadowRoot;
}

export interface WindowOptions {
    scrollX: number;
    scrollY: number;
    windowWidth: number;
    windowHeight: number;
}

export type CloneConfigurations = CloneOptions & {
    inlineImages: boolean;
    /** Keep active markup out of script-populated child copies. */
    initialFrame?: boolean;
    /** Live layout for scrollers and out-of-flow descendants of an inert snapshot. */
    snapshotScroll?: Map<Element, HTMLElement>;
    /** A detached SVG snapshot has no load phase. Use only decoded media. */
    snapshotMedia?: (node: HTMLImageElement | HTMLIFrameElement) => HTMLImageElement | SVGSVGElement;
    imageTimeout?: number;
    copyStyles: boolean;
    cspNonce?: string;
    /** Aborting rejects the iframe mount instead of waiting out readiness windows. */
    signal?: AbortSignal;
    /** Only set when this capture owns the clone for its entire lifetime. */
    temporaryCanvases?: HTMLCanvasElement[];
};

export class DocumentCloner {
    private readonly scrolledElements: [Element, number, number][];
    private readonly referenceElement: HTMLElement;
    clonedReferenceElement?: HTMLElement;
    private readonly documentElement: HTMLElement;
    private readonly lists: ListCounters;
    private structureOnly = false;
    declare hasFrames?: boolean;
    private frames?: CloneMountOptions['frames'];
    private frameScroll?: CloneMountOptions['frameScroll'];
    declare autoContents?: AutoContents;
    declare generatedDetails?: GeneratedDetails[];
    declare readonly frameStyles?: FrameStyles;
    private readonly styles: ComputedStyleSerializer;
    private readonly pseudoContents: PseudoContentResolver;
    private readonly slotCloner: SlotCloner;
    private readonly svgUseTargets = new WeakSet<Element>();
    private selectedOptions?: WeakSet<HTMLOptionElement>;

    constructor(
        private readonly context: Context,
        element: HTMLElement,
        private readonly options: CloneConfigurations
    ) {
        this.scrolledElements = [];
        // Only disposable copies may replace computed inline declarations.
        // Hooks and retained clones need to see the complete original styles.
        if (options.copyStyles && options.temporaryCanvases && !options.onclone) this.frameStyles = new FrameStyles();
        this.styles = this.frameStyles ?? new ComputedStyleSerializer();
        this.referenceElement = element;
        const counters = new CounterState(
            (name) => inheritsNestedCounter(element.ownerDocument, name, options.cspNonce),
            isBlink() ? () => counterBehavior(element.ownerDocument, options.cspNonce) : undefined
        );
        this.lists = new ListCounters(context, options.cspNonce, counters);
        this.pseudoContents = new PseudoContentResolver(
            context,
            counters,
            this.styles,
            options.copyStyles,
            options.cspNonce
        );
        this.slotCloner = new SlotCloner(
            (node, copyStyles) => this.cloneNode(node, copyStyles),
            {
                ignoreElements: options.initialFrame
                    ? (node) =>
                          node.localName === 'script' ||
                          (node.tagName === 'META' && node.getAttribute('http-equiv')?.toLowerCase() === 'refresh') ||
                          !!options.ignoreElements?.(node)
                    : options.ignoreElements,
                copyStyles: options.copyStyles ?? true,
                cspNonce: options.cspNonce
            },
            context
        );
        if (!element.ownerDocument) {
            throw new Error('Cloned element does not have an owner document');
        }

        // Auto-detect Shadow Root if not explicitly provided
        if (!this.options.iframeContainer) {
            const shadowRoot = containingShadowRoot(element);
            if (shadowRoot) {
                this.options = { ...options, iframeContainer: shadowRoot };
            }
        }

        // A symbol can precede its first <use> or live in a separate SVG
        // sprite. Identify references before walking the source tree.
        this.collectSVGUses(element.ownerDocument);
        this.documentElement = this.cloneNode(element.ownerDocument.documentElement, false) as HTMLElement;
        this.appendDocumentAdoptedStyles(element.ownerDocument);
        this.appendPseudoHideStyles();
    }

    private collectSVGUses(root: Document | ShadowRoot): void {
        for (const use of root.querySelectorAll('use')) {
            const href = use.getAttribute('href') ?? use.getAttribute('xlink:href');
            if (href?.startsWith('#')) {
                const target = root.getElementById(href.slice(1));
                if (target) this.svgUseTargets.add(target);
            }
        }
    }

    /**
     * Re-materialise the source document's constructable stylesheets
     * (document.adoptedStyleSheets) as a <style> at the end of the clone's
     * <head>: cloneNode never carries them, and they cascade after all author
     * sheets, which appending last approximates.
     *
     * Skipped when computed styles are inlined per element (copyStyles), like
     * the other stylesheet-cloning paths.
     */
    private appendDocumentAdoptedStyles(ownerDocument: Document): void {
        if (this.options.copyStyles) {
            return;
        }
        const sheets = ownerDocument.adoptedStyleSheets;
        if (!sheets || sheets.length === 0) {
            return;
        }
        const head = this.documentElement.getElementsByTagName('head').item(0);
        if (!head) {
            return;
        }
        // The clone subtree is still owned by the source document until
        // adoptNode() runs in the iframe mount, so create the element there.
        const style = createAdoptedStylesElement(
            this.documentElement.ownerDocument ?? ownerDocument,
            sheets,
            this.options.cspNonce
        );
        if (style) {
            head.appendChild(style);
        }
    }

    /**
     * Add the rules that hide the source ::before / ::after (the clone draws
     * them as surrogate elements) to the clone's <head>. Inside <body> the
     * <style> would be one of its children, and `body > :first-child`,
     * `:nth-child()` and sibling selectors would match the wrong elements.
     */
    private appendPseudoHideStyles(): void {
        const head = this.documentElement.getElementsByTagName('head').item(0);
        const style = createPseudoHideStyles(head ?? this.documentElement, this.options.cspNonce);
        if (this.frameStyles) {
            this.frameStyles.prepare(this.documentElement, this.hasScrolledElements);
            this.frameStyles.attach(style);
        }
    }

    get hasScrolledElements(): boolean {
        return this.scrolledElements.some(([node]) => inCapture(node, this.clonedReferenceElement));
    }

    private mountOptions(): CloneMountOptions {
        return {
            documentElement: this.documentElement,
            clonedReferenceElement: this.clonedReferenceElement,
            referenceElementName: this.referenceElement.nodeName,
            scrolledElements: this.scrolledElements,
            frames: this.frames,
            frameScroll: this.frameScroll,
            frameStyles: this.frameStyles,
            onclone: this.options.onclone,
            container: this.options.iframeContainer,
            imageTimeout: this.options.imageTimeout,
            signal: this.options.signal
        };
    }

    toIFrame(ownerDocument: Document, windowSize: Bounds): Promise<HTMLIFrameElement> {
        return mountCloneInIFrame(this.context, ownerDocument, windowSize, this.mountOptions());
    }

    private copyFrame(source: HTMLIFrameElement, frame: HTMLIFrameElement, style: CSSStyleDeclaration): void {
        if (opaqueFrame(source) || style.display === 'none' || style.opacity === '0' || style.visibility === 'hidden')
            return;
        if (source.hasAttribute('srcdoc')) {
            const scroll = captureFrameScroll(source);
            if (scroll) (this.frameScroll ??= []).push([frame, scroll]);
            return;
        }
        if (!/^(?:about:blank)?$/i.test(source.getAttribute('src')?.trim() ?? '')) return;
        const doc = source.contentDocument;
        const view = doc?.defaultView;
        if (!doc?.body || !view || view.frameElement !== source) return;
        // document.open() can give an initially blank document the URL
        // of the writer. Leave independently navigated documents alone.
        if (doc.URL !== 'about:blank' && doc.URL.split('#')[0] !== source.ownerDocument.URL.split('#')[0]) return;
        if (
            !doc.body.hasChildNodes() &&
            !doc.body.attributes.length &&
            !doc.head?.hasChildNodes() &&
            !doc.documentElement.attributes.length &&
            !doc.adoptedStyleSheets?.length
        )
            return;
        const child = new DocumentCloner(this.context, doc.documentElement, {
            ...this.options,
            initialFrame: true,
            onclone: undefined,
            iframeContainer: undefined,
            copyStyles: false,
            inlineImages: false
        });
        if (this.options.ignoreElements) (this.context.filteredFrameRoots ??= new WeakSet()).add(child.documentElement);
        (this.frames ??= []).push({
            frame,
            doctype: serializeDoctype(doc.doctype),
            baseURI: doc.baseURI,
            copy: child.mountOptions(),
            x: view.scrollX,
            y: view.scrollY
        });
    }

    createElementClone<T extends HTMLElement | SVGElement>(node: T): HTMLElement | SVGElement {
        if (isDebugging(node, DebuggerType.CLONE)) {
            debugger;
        }
        if (this.options.snapshotMedia && (isImageElement(node) || isIFrameElement(node))) {
            return this.options.snapshotMedia(node);
        }
        if (isCanvasElement(node)) {
            return this.structureOnly ? (node.cloneNode(false) as HTMLCanvasElement) : this.createCanvasClone(node);
        }
        if (isVideoElement(node)) {
            if (this.structureOnly) return node.ownerDocument.createElement('canvas');
            const poster = initialPoster(node);
            if (poster) return poster;
            const frame = this.createVideoClone(node);
            if (this.options.inlineImages && needsBitmap(this.referenceElement, node, this.options)) {
                const img = inlineBitmap(frame, this.context);
                if (img) {
                    frame.width = 0;
                    return img;
                }
            }
            return frame;
        }
        if (isStyleElement(node)) {
            return this.createStyleClone(node);
        }

        // Disabling a loaded sheet in CSSOM need not set the link's attribute.
        const disabledSheet = node.tagName === 'LINK' && (node as HTMLLinkElement).sheet?.disabled;
        // Native cloneNode(false) can run a custom constructor and even
        // deep-clone a clonable shadow tree, bypassing child filters.
        if (isCustomElement(node)) return this.createCustomElementClone(node, node);
        if (node.shadowRoot && isHTMLElementNode(node)) return this.slotCloner.createHost(node, node.localName, node);

        const clone = node.cloneNode(false) as T;
        if (disabledSheet) (clone as HTMLLinkElement).disabled = true;
        if (!this.structureOnly && (node.tagName === 'OBJECT' || node.tagName === 'EMBED'))
            trackRasterEmbed(node, clone);
        if (isWebKit()) copyInlineLengths(node, clone);
        // Keep srcset and sizes. Replacing a selected 2x candidate with a
        // plain src doubles its natural CSS dimensions and changes layout.
        if (!this.structureOnly && isImageElement(clone)) {
            if (clone.loading === 'lazy') clone.loading = 'eager';
            if (isImageElement(node)) trackResponsiveImage(this.context, node, clone);
        }

        return clone;
    }

    createCustomElementClone(originalNode: HTMLElement, clonedNode: HTMLElement): HTMLElement {
        return this.slotCloner.createHost(originalNode, 'div', clonedNode);
    }

    createStyleClone(node: HTMLStyleElement): HTMLStyleElement {
        const style = node.cloneNode(false) as HTMLStyleElement;
        if (this.options.cspNonce) style.nonce = this.options.cspNonce;
        try {
            const sheet = node.sheet;
            if (sheet?.disabled) return style;
            const rules = sheet?.cssRules;
            if (rules) {
                style.textContent = Array.from(rules, (rule) => rule.cssText).join('\n');
                return style;
            }
        } catch (e) {
            // accessing node.sheet.cssRules throws a DOMException
            this.context.logger.error('Unable to access cssRules property', e);
            if ((e as { name?: string }).name !== 'SecurityError') {
                throw e;
            }
        }
        style.textContent = node.textContent;
        return style;
    }

    createCanvasClone(canvas: HTMLCanvasElement): HTMLImageElement | HTMLCanvasElement {
        const copy = needsBitmap(this.referenceElement, canvas, this.options);
        if (copy && this.options.inlineImages) {
            const img = inlineBitmap(canvas, this.context);
            if (img) return img;
        }
        const clone = canvas.cloneNode(false) as HTMLCanvasElement;
        // cloneNode preserves the width/height attributes but not the bitmap.
        // Transferred canvases can have a different placeholder bitmap size.
        if (clone.width !== canvas.width) clone.width = canvas.width;
        if (clone.height !== canvas.height) clone.height = canvas.height;
        return copy ? copyBitmap(canvas, clone, this.context, this.options) : clone;
    }

    createVideoClone(video: HTMLVideoElement): HTMLCanvasElement {
        const canvas = video.ownerDocument.createElement('canvas');
        if (video.readyState < video.HAVE_CURRENT_DATA || !video.videoWidth || !video.videoHeight) {
            canvas.width = video.offsetWidth;
            canvas.height = video.offsetHeight;
            return canvas;
        }
        // Preserve the frame's aspect ratio and detail. The content box,
        // object-fit and object-position are resolved at paint time.
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        return needsBitmap(this.referenceElement, video, this.options)
            ? copyBitmap(video, canvas, this.context, this.options)
            : canvas;
    }

    appendChildNode(clone: HTMLElement | SVGElement, child: Node, copyStyles: boolean): void {
        this.slotCloner.appendChildNode(clone, child, copyStyles);
    }

    /**
     * Clone child nodes from source element to clone element.
     * Delegates to SlotCloner which handles shadow DOM, slots, and light DOM.
     */
    cloneChildNodes(node: Element, clone: HTMLElement | SVGElement, copyStyles: boolean): void {
        this.slotCloner.cloneChildNodes(node, clone, copyStyles);
    }

    cloneNode(node: Node, copyStyles: boolean): Node {
        if (isTextNode(node)) {
            return (node.ownerDocument ?? document).createTextNode(node.data);
        }

        if (!node.ownerDocument) {
            return node.cloneNode(false);
        }

        const window = node.ownerDocument.defaultView;

        if (window && isElementNode(node) && (isHTMLElementNode(node) || isSVGElementNode(node))) {
            if (node.shadowRoot) this.collectSVGUses(node.shadowRoot);
            if (node.parentElement && this.svgUseTargets.has(node.parentElement)) this.svgUseTargets.add(node);
            const frame = isIFrameElement(node) && inCapture(node, this.referenceElement) ? node : undefined;
            if (frame && this.options.copyStyles) this.hasFrames = true;
            const clone = this.createElementClone(node);
            if (this.options.initialFrame) {
                for (let i = clone.attributes.length - 1; i >= 0; i--) {
                    const name = clone.attributes[i]!.name;
                    if (/^on/i.test(name)) clone.removeAttribute(name);
                }
            }
            // Keep selector targets, ignored-node filtering and slot assignments.
            // Reading computed styles or scroll offsets below a display lock can
            // change visible counters or the legend gap in the source page.
            if (this.structureOnly && !this.svgUseTargets.has(node)) {
                if (!isStyleElement(node) && !isVideoElement(node)) this.cloneChildNodes(node, clone, copyStyles);
                return clone;
            }
            const style = window.getComputedStyle(node);

            if (this.referenceElement === node && isHTMLElementNode(clone)) {
                this.clonedReferenceElement = clone;
            }

            const display = style.display;
            if (frame && isIFrameElement(clone)) this.copyFrame(frame, clone, style);
            if (!this.options.copyStyles && style.contentVisibility === 'auto')
                (this.autoContents ??= new Map()).set(clone, skippedOverflow(node, style));
            // A retained clone, a hook or a capture inside the lock can
            // still need the fully styled subtree and its generated content.
            const locked =
                !!this.options.temporaryCanvases &&
                skipsContents(node, style, display) &&
                // A different clone viewport can activate a media query.
                this.context.windowBounds.width === window.innerWidth &&
                this.context.windowBounds.height === window.innerHeight &&
                (node === this.referenceElement || !inCapture(this.referenceElement, node));
            const checkPseudoElements = !locked && canHavePseudoElements(node);
            const outerStep = this.lists.step;
            // Blink skips declarations on the locked owner too.
            const counters =
                locked && isBlink()
                    ? undefined
                    : this.lists.resolve(node, display, CSSParsedCounterDeclaration.from(this.context, style));
            const quotes = this.pseudoContents.enterElement(counters, display, style);

            // Host pseudo-elements surround the composed children. In
            // light DOM they would be distributed into the default slot.
            const contents = clone.shadowRoot ?? clone;
            const before =
                checkPseudoElements &&
                this.pseudoContents.resolvePseudoContent(
                    node,
                    clone,
                    window.getComputedStyle(node, ':before'),
                    PseudoElementType.BEFORE
                );
            if (before) contents.insertBefore(before, contents.firstChild);

            if (isVideoElement(node) || (isCanvasElement(node) && isImageElement(clone))) {
                // A different tag loses the source's UA and author styles.
                // Preserve selector targets and named slot assignment too.
                for (const name of ['id', 'class', 'slot']) {
                    const value = node.getAttribute(name);
                    if (value !== null) clone.setAttribute(name, value);
                }
                copyStyles = true;
            } else if (isCustomElement(node)) {
                copyStyles = true;
            }

            // createStyleClone already serialized the live CSSOM. Appending the
            // original text again duplicates rules and revives deleted styles.
            if (!isVideoElement(node) && !isStyleElement(node)) {
                if (locked) {
                    const outer = this.structureOnly;
                    this.structureOnly = true;
                    try {
                        this.cloneChildNodes(node, clone, copyStyles);
                    } finally {
                        this.structureOnly = outer;
                    }
                } else {
                    this.cloneChildNodes(node, clone, copyStyles);
                }
            }

            // ::after content must follow the element's children (CSS
            // generated-content order). Resolving it before the children were
            // cloned put it between ::before and the content, which also
            // desynchronised the shared open-quote/close-quote depth.
            const after =
                checkPseudoElements &&
                this.pseudoContents.resolvePseudoContent(
                    node,
                    clone,
                    window.getComputedStyle(node, ':after'),
                    PseudoElementType.AFTER,
                    style
                );
            if (after) contents.appendChild(after);
            if ((before || after) && isDetailsElement(clone)) {
                (this.generatedDetails ??= []).push({
                    host: clone,
                    before: before || undefined,
                    after: after || undefined
                });
            }
            if (
                clone.shadowRoot &&
                !this.options.copyStyles &&
                clone.shadowRoot.querySelector('html2canvaspseudoelement')
            ) {
                // Document-level selectors do not cross shadow boundaries.
                createPseudoHideStyles(clone.shadowRoot, this.options.cspNonce);
            }

            this.pseudoContents.leaveElement(quotes, display, style);
            this.lists.step = outerStep;

            if (this.options.copyStyles || copyStyles) {
                this.styles.copy(style, clone);
            } else if (style && isSVGElementNode(node) && isSVGElementNode(clone)) {
                // SVGs are rasterised from their serialized markup, which no
                // longer sees the page's stylesheets, so the properties SVG
                // rendering reads are inlined. The outer <svg>'s own box
                // (layout, background, border) is laid out and painted from
                // the clone document like any HTML element.
                const parent =
                    node.parentElement && this.svgUseTargets.has(node)
                        ? window.getComputedStyle(node.parentElement)
                        : undefined;
                copySVGStyles(style, clone, parent, node.localName === 'svg' && !node.ownerSVGElement);
            }

            const scrolled = node.scrollTop !== 0 || node.scrollLeft !== 0;
            if (scrolled) this.scrolledElements.push([clone, node.scrollLeft, node.scrollTop]);
            const sources = this.options.snapshotScroll;
            if (
                sources &&
                isHTMLElementNode(node) &&
                (scrolled || style.position === 'absolute' || style.position === 'fixed')
            ) {
                sources.set(clone, node);
            }

            if (isTextareaElement(node) && isTextareaElement(clone)) {
                clone.value = node.value;
            } else if (isOptionElement(node) && isOptionElement(clone)) {
                // Preserve live state independently of the selected attribute.
                // Inserting an option can still cause automatic selection.
                clone.selected = node.selected;
                if (node.selected) (this.selectedOptions ??= new WeakSet()).add(clone);
            } else if (isSelectElement(clone) && !clone.multiple) {
                // A value can name several options and ignoring a child can
                // change their indices. Clear any implicit first selection.
                const selected = clone.options[clone.selectedIndex];
                if (selected && !this.selectedOptions?.has(selected)) clone.selectedIndex = -1;
            }

            if ((before || after) && isSlotElement(clone)) {
                // The browser hides fallback children when a slot is filled.
                // Keep generated content outside that fallback, in the same
                // styled box. The inner slot still distributes the real nodes.
                const box = this.styles.copy(style, clone.ownerDocument.createElement('div'));
                clone.style.setProperty('display', 'contents', 'important');
                clone.style.setProperty('zoom', '1', 'important');
                if (before) box.appendChild(before);
                box.appendChild(clone);
                if (after) box.appendChild(after);
                return box;
            }
            return clone;
        }

        return node.cloneNode(false);
    }

    static destroy(container: HTMLIFrameElement): boolean {
        if (container.parentNode) {
            container.parentNode.removeChild(container);
            return true;
        }
        return false;
    }
}
