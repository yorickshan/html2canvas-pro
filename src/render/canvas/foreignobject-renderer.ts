import type { FrameStyles } from '../../dom/frame-styles';
import { createFrameImage } from './foreignobject-frame';
import { RenderConfigurations } from './canvas-renderer';
import { releaseSurface, reserveSurface } from './surface-budget';
import { createRenderTarget } from './render-target';
import { createForeignObjectSVG, loadSerializedSVG, serializedSvgUrl, FEATURES } from '../../core/features';
import { asString } from '../../css/types/color-utilities';
import { Context } from '../../core/context';
import { throwIfAborted } from '../../core/abort-helper';
import { createPseudoHideStyles } from '../../dom/pseudo-content';
import { displayedImage } from '../../dom/responsive-images';
import { isSVG } from '../../core/image-loader';
import { isGecko, isWebKit } from '../../core/paint-model';
import { DocumentCloner, type CloneConfigurations } from '../../dom/document-cloner';
import type { DocumentLayer } from '../../core/background-parser';
import { showAutoContent } from '../../dom/content-visibility';
import { restoreInlineStyle } from '../../dom/copy-css-styles';
import {
    containingShadowRoot,
    isElementNode,
    isImageElement,
    isIFrameElement,
    isInputElement,
    isSelectElement,
    isHTMLElementNode,
    isSVGElementNode,
    composedChildren,
    isTextareaElement
} from '../../dom/node-type-guards';
import { elementLanguage, maskText } from '../../dom/text-container';
import { effectiveZoom } from '../../dom/layout-zoom';
import { textSecurity } from '../../css/property-descriptors/text-transform';
import { ScrollSnapshot } from './foreignobject-scroll';
import { snapshotWidget } from './input-widget';

interface Snapshot {
    context: Context;
    scale: number;
    pixels: number;
    inert?: Document;
    options?: CloneConfigurations;
    preload?: Set<string>;
    plain?: HTMLCanvasElement;
    scaled?: HTMLCanvasElement;
}

// cloneNode can start a second request even on a detached image.
const imageWithSource = (image: HTMLImageElement, url: string, density: number): HTMLImageElement => {
    const copy = image.ownerDocument.createElement('img');
    for (const attr of image.attributes) {
        const name = attr.name;
        if (name !== 'src' && name !== 'srcset' && name !== 'sizes' && !/^on/i.test(name)) {
            copy.setAttributeNode(attr.cloneNode() as Attr);
        }
    }
    if (density > 1) copy.srcset = `${url} ${density}x`;
    else if (url) copy.src = url;
    return copy;
};

// A serialized SVG image cannot fetch its HTML images. Read only an
// already decoded, same-origin raster. Keep the intrinsic CSS size
// when sampling a responsive image for a higher-resolution capture.
const snapshotImage = (image: HTMLImageElement, state: Snapshot, standalone = false): HTMLImageElement | undefined => {
    if (!image.complete || image.style.display === 'none') return;
    const bitmap = displayedImage(state.context, image);
    const src = bitmap.currentSrc || image.src;
    const picture = image.parentElement?.tagName === 'PICTURE';
    if (standalone && picture && /^data:image\//i.test(src)) return imageWithSource(image, src, 1);
    if (!/^https?:/i.test(src) || isSVG(src) || !state.context.originChecker.isSameOrigin(src)) return;
    const responsive = image.srcset || picture;
    const density = responsive ? Math.max(1, Math.ceil(state.scale)) : 1;
    const width = bitmap.naturalWidth * density;
    const height = bitmap.naturalHeight * density;
    // The backing store can be freed now, but the encoded pixels stay
    // in the serialized document until it is decoded. Charge the sum.
    const reserved = reserveSurface({ pixels: state.pixels }, width, height);
    if (!reserved) return;
    // The context hint is fixed by the first getContext call. Reuse
    // canvases only within the current capture, retaining one bitmap.
    const slot = responsive ? 'scaled' : 'plain';
    const other = responsive ? state.plain : state.scaled;
    if (other?.width) releaseSurface(other);
    const canvas = (state[slot] ??= image.ownerDocument.createElement('canvas'));
    let complete = false;
    try {
        const reuse = canvas.width === width && canvas.height === height;
        if (!reuse) {
            // Do not allocate the new width at the previous height.
            canvas.height = 0;
            canvas.width = width;
            canvas.height = height;
        }
        // Avoid a GPU readback for a 1:1 copy. WebKit uses a different
        // sampling kernel with this hint when rescaling srcset candidates.
        const ctx = canvas.getContext('2d', responsive ? undefined : { willReadFrequently: true });
        if (!ctx) return;
        if (reuse) ctx.clearRect(0, 0, width, height);
        ctx.drawImage(bitmap, 0, 0, width, height);
        const data = canvas.toDataURL();
        if (data === 'data:,') return;
        const copy = imageWithSource(image, data, density);
        state.pixels += reserved;
        complete = true;
        return copy;
    } catch {
        // A same-origin request can redirect to a tainted image.
        return;
    } finally {
        if (!complete) {
            releaseSurface(canvas);
            state[slot] = undefined;
        }
    }
};

// XML serialization reads attributes and text nodes. Reflect live form
// state on temporary copies after onclone, without changing default values
// or event listeners on a retained clone.
const snapshotControl = (field: Element, context: Context): Element | undefined => {
    if (isSelectElement(field)) {
        if (!field.multiple && field.size <= 1 && field.selectedIndex < 0) return field.cloneNode(false) as Element;
        let copy: HTMLSelectElement | undefined;
        const options = field.options;
        for (let i = 0; i < options.length; i++) {
            const option = options[i]!;
            if (option.selected !== option.defaultSelected) {
                copy ??= field.cloneNode(true) as HTMLSelectElement;
                copy.options[i]!.defaultSelected = option.selected;
            }
        }
        return copy;
    }
    if (!isInputElement(field) && !isTextareaElement(field)) return;
    if (isInputElement(field)) {
        if (field.type === 'file' || field.type === 'hidden') return;
        if (field.type === 'checkbox' || field.type === 'radio') {
            const snapshot = snapshotWidget(field, context);
            if (snapshot) return snapshot;
            if (field.checked === field.defaultChecked) return;
            const copy = field.cloneNode(false) as HTMLInputElement;
            copy.defaultChecked = field.checked;
            return copy;
        }
    }
    // Computed styles are inlined on the foreignObject clone. Never
    // materialise a password or masked value in the SVG data URL.
    const mask =
        field.type === 'password'
            ? '•'
            : textSecurity.parse(context, field.style.getPropertyValue('-webkit-text-security'));
    if (!mask && isInputElement(field) && (field.type === 'range' || field.type === 'color')) {
        const snapshot = snapshotWidget(field, context);
        if (snapshot) return snapshot;
    }
    const value = mask ? maskText(field.value, mask) : field.value;
    if (value === field.defaultValue) return;
    const copy = field.cloneNode(false) as HTMLInputElement | HTMLTextAreaElement;
    copy.defaultValue = value;
    if (mask) copy.value = value;
    return copy;
};

// Read the mounted child while its browsing context is still alive.
// The SVG image cannot load iframe documents, and moving the live frame
// to a detached SVG would discard its state even if the clone is retained.
const snapshotFrame = (frame: HTMLIFrameElement, state: Snapshot): HTMLImageElement | SVGSVGElement => {
    const image = (state.inert ??= frame.ownerDocument.implementation.createHTMLDocument('')).createElement('img');
    image.style.cssText = frame.style.cssText;
    image.alt = '';
    if (frame.style.display === 'none' || frame.style.visibility === 'hidden' || frame.style.opacity === '0')
        return image;
    const doc = frame.contentDocument;
    const view = doc?.defaultView;
    if (!doc?.body || !view) return image;
    const { innerWidth: width, innerHeight: height } = view;
    const { context, scale, options } = state;
    if (!reserveSurface(state, Math.ceil(width * scale), Math.ceil(height * scale))) return image;
    throwIfAborted(options?.signal);
    const temporaryCanvases: HTMLCanvasElement[] = [];
    try {
        const ignore = context.filteredFrameRoots?.has(doc.documentElement) ? undefined : options?.ignoreElements;
        const snapshotScroll = new Map<Element, HTMLElement>();
        const cloner = new DocumentCloner(context, doc.documentElement, {
            snapshotScroll,
            copyStyles: true,
            inlineImages: true,
            temporaryCanvases,
            cspNonce: options?.cspNonce,
            ignoreElements: (node) => node.tagName === 'SOURCE' || !!ignore?.(node),
            snapshotMedia: (node) => {
                if (isIFrameElement(node)) return snapshotFrame(node, state);
                const current = node.currentSrc || node.src;
                if (/^data:image\//i.test(current)) return imageWithSource(node, current, 1);
                return snapshotImage(node, state, true) ?? imageWithSource(node, '', 1);
            }
        });
        const copy = cloner.clonedReferenceElement;
        if (!copy) return image;
        const scroll = cloner.hasScrolledElements ? new ScrollSnapshot() : undefined;
        scroll?.apply(copy, snapshotScroll, cloner.frameStyles?.layout);
        return createFrameImage(context, view, copy, image, scale, (svg) => {
            scroll?.addRules(svg);
            const url = withSnapshot(svg, state, serializedSvgUrl);
            if (isGecko()) (state.preload ??= new Set()).add(url);
            return url;
        });
    } finally {
        for (const canvas of temporaryCanvases) releaseSurface(canvas);
    }
};

const snapshotElement = (element: Element, state: Snapshot): Element | undefined => {
    if (isIFrameElement(element)) return snapshotFrame(element, state);
    if (isImageElement(element)) {
        // A picture already tried its own image. Don't re-encode a
        // rejected candidate when visiting its remaining descendants.
        if (element.parentElement?.tagName === 'PICTURE') return;
        return snapshotImage(element, state);
    }
    if (element.tagName === 'PICTURE') {
        const selected = element.querySelector('img');
        if (!selected || selected.parentElement !== element) return;
        const image = snapshotImage(selected, state);
        if (!image) return;
        // Leaving the original sources in this copy would reselect an
        // external URL instead of using the serialized candidate.
        const picture = element.cloneNode(false) as Element;
        for (const node of element.childNodes) {
            if (node === selected) picture.appendChild(image);
            else if (!isElementNode(node)) picture.appendChild(node.cloneNode(false));
            else if (node.tagName !== 'SOURCE') picture.appendChild(snapshotShadow(node, state));
        }
        return picture;
    }
    return snapshotControl(element, state.context);
};

// XMLSerializer omits shadow roots. Materialize the composed children
// on a temporary copy only, after onclone and while slot assignment is live.
const snapshotShadow = (element: Element, state: Snapshot): Element => {
    const field = snapshotElement(element, state);
    if (field) return field;
    const copy = state.inert ? state.inert.importNode(element, false) : (element.cloneNode(false) as Element);
    for (const node of composedChildren(element)) {
        copy.appendChild(isElementNode(node) ? snapshotShadow(node, state) : node.cloneNode(false));
    }
    return copy;
};

const withSnapshot = <T>(svg: SVGSVGElement, state: Snapshot | undefined, serialize: (svg: SVGSVGElement) => T): T => {
    const replacements: [Element, Element][] = [];
    const decoding: [HTMLImageElement, string | null][] = [];
    const automatic: [Element, string][] = [];
    const visit = (parent: Element, state: Snapshot) => {
        for (let child = parent.firstElementChild, next; child; child = next) {
            next = child.nextElementSibling;
            const copy = child.shadowRoot ? snapshotShadow(child, state) : snapshotElement(child, state);
            if (copy) {
                parent.replaceChild(copy, child);
                replacements.push([child, copy]);
            } else if (child.firstElementChild) visit(child, state);
        }
    };
    try {
        if (state) visit(svg, state);
        // A subtree or a flattened shadow root loses the clone's head
        // stylesheet. Otherwise the UA paints its own q::before and
        // q::after in addition to the generated text already in the SVG.
        if (svg.querySelector('q')) createPseudoHideStyles(svg);
        const webkit = isWebKit();
        if (webkit || isGecko()) {
            for (const element of svg.getElementsByTagName('*')) {
                // load and decode() of the outer SVG can both finish
                // before a large embedded image paints for the first time.
                if (webkit && isImageElement(element)) {
                    decoding.push([element, element.getAttribute('decoding')]);
                    element.setAttribute('decoding', 'sync');
                }
                // Gecko and WebKit can skip auto content in the visible area
                // of an SVG image. Keep its containing block and paint clip
                // as well as any additional size containment.
                if (!isHTMLElementNode(element) && !isSVGElementNode(element)) continue;
                const style = element.style;
                if (style.contentVisibility !== 'auto') continue;
                automatic.push([element, element.getAttribute('style')!]);
                showAutoContent(style, style.contain);
            }
        }
        return serialize(svg);
    } finally {
        for (const [element, inline] of automatic) element.setAttribute('style', inline);
        for (const [image, value] of decoding) {
            if (value === null) image.removeAttribute('decoding');
            else image.setAttribute('decoding', value);
        }
        for (const [field, copy] of replacements) copy.parentNode?.replaceChild(field, copy);
    }
};

type ForeignObjectOptions = RenderConfigurations & {
    cloneOptions?: CloneConfigurations;
    frameStyles?: FrameStyles;
    hasFrames?: boolean;
};

export class ForeignObjectRenderer {
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
    options: ForeignObjectOptions;
    private readonly context: Context;

    constructor(context: Context, options: ForeignObjectOptions) {
        this.context = context;
        this.options = options;
        const target = createRenderTarget(context.resourceDocument, options, 'foreignObject');
        this.canvas = target.canvas;
        this.ctx = target.ctx;
        this.context.logger.debug(
            `EXPERIMENTAL ForeignObject renderer initialized (${options.width}x${options.height} at ${options.x},${options.y}) with scale ${options.scale}`
        );
    }

    async render(
        element: HTMLElement,
        checkScroll = false,
        backgroundSource?: HTMLElement,
        layer?: DocumentLayer
    ): Promise<HTMLCanvasElement> {
        const { x, y, width, height, scale, signal, backgroundColor, cloneOptions: options, hasFrames } = this.options;
        try {
            throwIfAborted(signal);
            // Inside the SVG, the element is its own root. Apply only the
            // crop relative to that root and keep enough layout space for it.
            const parent = element.parentNode;
            const next = element.nextSibling;
            const inline = element.getAttribute('style');
            // Remove only the propagated colour. Other backgrounds
            // (including images) still belong to the original element.
            const body = backgroundSource !== element ? backgroundSource : undefined;
            const { opacity: alpha = 1, bodyBackdrop, grouped, mix } = layer ?? {};
            const direct = !mix && (grouped || (alpha < 1 && (!isWebKit() || FEATURES.WEBKIT_SKIA)));
            const bodyStyle = body?.getAttribute('style') ?? null;
            const scroll = checkScroll ? new ScrollSnapshot() : undefined;
            const state: Snapshot = { context: this.context, scale, pixels: 0, options };
            let image: Promise<HTMLImageElement>;
            try {
                // Moving the subtree under <foreignObject> loses its
                // ancestors. Both zoom and font selection can depend on them.
                const language = elementLanguage(element);
                const zoom = effectiveZoom(element);
                scroll?.apply(element, undefined, this.options.frameStyles?.layout);
                backgroundSource?.style.setProperty('background-color', 'transparent', 'important');
                if (direct) element.style.setProperty('opacity', '1', 'important');
                // WebKit snapshots honour the HTML element's blend and
                // opacity here, but can ignore opacity on foreignObject.
                if (mix) element.style.setProperty('mix-blend-mode', 'plus-lighter', 'important');
                if (zoom > 0) element.style.setProperty('zoom', String(zoom), 'important');
                element.style.setProperty('margin', '0px', 'important');
                element.style.setProperty('inset', 'auto', 'important');
                // Snapshot before detaching an image from its picture or
                // a slot from the host that provides its assigned nodes.
                const frames = hasFrames ?? (isIFrameElement(element) || !!element.querySelector('iframe'));
                if (frames) state.inert = element.ownerDocument.implementation.createHTMLDocument('');
                const target = isImageElement(element)
                    ? (snapshotImage(element, state, true) ?? element)
                    : frames || containingShadowRoot(element)
                      ? snapshotShadow(element, state)
                      : element;
                const svg = createForeignObjectSVG(width, height, -x, -y, target);
                const foreignObject = svg.firstElementChild!;
                if (language !== undefined) foreignObject.setAttribute('lang', language);
                foreignObject.setAttribute('width', String(Math.max(width, width + x)));
                foreignObject.setAttribute('height', String(Math.max(height, height + y)));
                if (grouped && backgroundColor) {
                    const fill = svg.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'rect');
                    fill.setAttribute('width', '100%');
                    fill.setAttribute('height', '100%');
                    fill.setAttribute('fill', asString(mix && bodyBackdrop ? bodyBackdrop : backgroundColor));
                    if (mix) {
                        fill.setAttribute('opacity', String(1 - alpha));
                    }
                    svg.insertBefore(fill, foreignObject);
                }
                // A subtree capture leaves the cloned document head behind.
                if (element.tagName !== 'HTML') this.options.frameStyles?.addRules(svg);
                scroll?.addRules(svg);
                image = withSnapshot(svg, target === element && !isImageElement(element) ? state : undefined, (node) =>
                    loadSerializedSVG(node, signal, state.preload && Array.from(state.preload))
                );
            } finally {
                // Serialization is synchronous. Leave a retained clone in
                // its original place, including style priorities and order.
                if (state.plain) releaseSurface(state.plain);
                if (state.scaled) releaseSurface(state.scaled);
                if (body) restoreInlineStyle(body, bodyStyle);
                restoreInlineStyle(element, inline);
                if (!parent) element.remove();
                else if (element.parentNode !== parent) parent.insertBefore(element, next);
                scroll?.restore();
            }
            const img = await image;
            this.ctx.save();
            try {
                throwIfAborted(signal);
                this.ctx.scale(scale, scale);
                if ((!grouped || bodyBackdrop) && backgroundColor) {
                    this.ctx.fillStyle = asString(backgroundColor);
                    this.ctx.fillRect(0, 0, width, height);
                }
                if (bodyBackdrop && !mix) {
                    this.ctx.fillStyle = asString(bodyBackdrop);
                    this.ctx.fillRect(0, 0, width, height);
                }
                if (direct) this.ctx.globalAlpha *= alpha;
                this.ctx.drawImage(img, 0, 0, width, height);
            } finally {
                this.ctx.restore();
                img.removeAttribute('src');
            }
            return this.canvas;
        } catch (error) {
            if (!this.options.canvas) releaseSurface(this.canvas);
            throw error;
        }
    }
}
