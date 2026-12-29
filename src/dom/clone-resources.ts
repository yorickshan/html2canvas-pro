import { DEFAULT_IMAGE_TIMEOUT_MS, STYLESHEET_READY_TIMEOUT_MS } from '../core/constants';
import { isGecko } from '../core/paint-model';
import { Parser } from '../css/syntax/parser';
import { TokenType } from '../css/syntax/token-types';
import { inCapture, isElementNode, isImageElement } from './node-type-guards';
import { imageInputs, sameRequest, type ExpiredImages } from './responsive-images';
import { waitForLoads } from './resource-wait';

type Stylesheet = HTMLLinkElement | HTMLStyleElement;
type Logger = { warn: (message: string) => void };

const MAX_IMPORT_DEPTH = 32;
// Preserve the previous grace period for embedded documents that may never
// finish loading (lazy iframes, blocked remote content, object fallbacks).
const EMBED_READY_TIMEOUT_MS = 50;
// Bound eager document loads like other layout resources, independently
// of an imageTimeout of zero or a stylesheet-specific timeout override.
const EMBED_LOAD_TIMEOUT_MS = 10_000;

// A child of an <object> may never load if the parent suppresses it.
// Record the original box before adoption can change its display.
type RasterEmbed = HTMLObjectElement | HTMLEmbedElement;
const rasterEmbeds = new WeakMap<Element, { src: string; inLayout: boolean; loaded: boolean }>();
const embedURL = (element: Element): string | undefined =>
    element.getAttribute(element.tagName === 'OBJECT' ? 'data' : 'src')?.trim();

export const trackRasterEmbed = (source: Element, clone: Element): void => {
    const src = embedURL(source);
    if (src && /^data:image\/(?:png|apng|gif|jpe?g|webp|avif|bmp)[;,]/i.test(src)) {
        rasterEmbeds.set(clone, { src, inLayout: source.getClientRects().length > 0, loaded: false });
    }
};

const markEmbedLoaded = (element: Element): void => {
    const item = rasterEmbeds.get(element);
    if (item) item.loaded = true;
};

// Re-check the source because onclone can replace a loaded image with a
// document or a different URL. Never speculatively fetch an object URL.
export const isLoadedRasterEmbed = (element: Element): element is RasterEmbed => {
    if (element.tagName !== 'OBJECT' && element.tagName !== 'EMBED') return false;
    const item = rasterEmbeds.get(element);
    return !!item?.loaded && item.src === embedURL(element);
};

// Only unresolved embeds reach this check, after the initial 50 ms.
const rasterSettled = (doc: Document) => {
    const checks = isGecko() ? new Map<string, HTMLImageElement>() : undefined;
    return (element: Element): boolean => {
        const item = rasterEmbeds.get(element);
        if (!item) return false;
        if (!item.inLayout) {
            // A clone-only style change can expose a bitmap before its load
            // event arrives. Check the box once and keep its listener live.
            if (!element.getClientRects().length) return true;
            item.inLayout = true;
        }
        // Gecko can display fallback children without firing error for a
        // corrupt bitmap. A decode can only confirm failure, never success.
        if (!checks) return false;
        const { src } = item;
        let img = checks.get(src);
        if (!img) {
            img = doc.createElement('img');
            img.src = src;
            checks.set(src, img);
        }
        return img.complete && !img.naturalWidth;
    };
};

export const opaqueFrame = (frame: HTMLIFrameElement): boolean => {
    const sandbox = frame.getAttribute('sandbox');
    return sandbox !== null && !sandbox.toLowerCase().split(/\s+/).includes('allow-same-origin');
};

// An adopted iframe can still expose the initial, complete about:blank.
// Only give a real navigation the longer layout budget when its document
// can contribute pixels. The browser still enforces access after redirects.
const needsFrameLoad = (frame: HTMLIFrameElement, target?: Element): boolean => {
    if (frame.getAttribute('loading')?.toLowerCase() === 'lazy') return false;
    if (opaqueFrame(frame)) return false;
    if (!inCapture(frame, target)) return false;
    if (frame.hasAttribute('srcdoc')) return true;
    const origin = frame.ownerDocument.defaultView?.origin;
    if (!origin || origin === 'null') return false;
    try {
        const url = new URL(frame.src);
        // Non-network URLs such as revoked blobs can share the origin
        // without ever dispatching a load or error event.
        return (url.protocol === 'https:' || url.protocol === 'http:') && url.origin === origin;
    } catch {
        return false;
    }
};

// Cross-origin rules may be unreadable even after load. Only inspectable
// @import chains can delay readiness. Avoid instanceof across iframe realms.
const importsReady = (sheet: CSSStyleSheet, depth = 0): boolean => {
    if (depth > MAX_IMPORT_DEPTH) return true;
    try {
        const rules = sheet.cssRules;
        for (let i = 0; rules && i < rules.length; i++) {
            const rule = rules[i];
            if (rule && 'styleSheet' in rule) {
                const child = (rule as CSSImportRule).styleSheet;
                if (!child || !importsReady(child, depth + 1)) return false;
            }
        }
    } catch {
        // The browser enforces access to cross-origin stylesheets.
    }
    return true;
};

const sheetReady = (element: Stylesheet): boolean => !!element.sheet && importsReady(element.sheet);

const needsStylesheet = (link: HTMLLinkElement): boolean => {
    if (link.disabled || !link.getAttribute('href')) return false;
    const rel = link.rel.toLowerCase().split(/\s+/);
    return rel.includes('stylesheet') && !rel.includes('alternate') && !sheetReady(link);
};

const waitForListMarkers = (
    doc: Document,
    listItems: Element[],
    imageTimeout: number,
    signal?: AbortSignal
): Promise<void> | void => {
    // List marker images affect line height but do not appear in
    // document.images. WebKit may still be resolving their intrinsic
    // sizes when the rest of the document is ready.
    if (!listItems.length || !doc.defaultView || signal?.aborted) return;
    const markers = new Set<HTMLImageElement>();
    const seen = new Set<string>();
    for (const item of listItems) {
        const value = doc.defaultView.getComputedStyle(item).listStyleImage;
        if (!value.startsWith('url(') || seen.has(value)) continue;
        seen.add(value);
        const token = Parser.parseValue(value);
        if (token.type !== TokenType.URL_TOKEN) continue;
        const image = doc.createElement('img');
        image.src = token.value;
        if (!image.complete) markers.add(image);
    }
    return waitForLoads(markers, imageTimeout, signal);
};

// Document.images excludes open shadow trees. A hook can also add a
// new shadow host or change the root image itself.
const visitElements = (root: Document | Element, visit: (element: Element) => void): void => {
    const doc = isElementNode(root) ? root.ownerDocument : root;
    const scan = (tree: Node): void => {
        const walker = doc.createTreeWalker(tree, NodeFilter.SHOW_ELEMENT);
        for (let node: Node | null = isElementNode(tree) ? tree : walker.nextNode(); node; node = walker.nextNode()) {
            const element = node as Element;
            if (element.shadowRoot) scan(element.shadowRoot);
            visit(element);
        }
    };
    scan(root);
};

const needsImage = (image: HTMLImageElement): boolean =>
    !image.complete && !!(image.src || image.srcset || image.currentSrc || image.parentElement?.tagName === 'PICTURE');

// A new candidate can still be loading when onclone resolves, even
// after decode() has resolved for the previous currentSrc in Gecko.
export const updatedImagesReady = (
    target: Element,
    expired: ExpiredImages | undefined,
    signal?: AbortSignal,
    timeout = DEFAULT_IMAGE_TIMEOUT_MS
): Promise<void> | undefined => {
    let pending: Set<HTMLImageElement> | undefined;
    visitElements(target, (image) => {
        if (!isImageElement(image) || !needsImage(image) || image.loading === 'lazy') return;
        const previous = expired?.get(image);
        if (!previous || !sameRequest(image, previous)) (pending ??= new Set()).add(image);
    });
    return pending && waitForLoads(pending, timeout, signal);
};

/**
 * The clone is adopted after document.close(). Resources inserted then do
 * not block the outer iframe load event (issues #245 and #259). Register
 * listeners in the same task as adoption, including inside open shadow roots.
 */
export const cloneResourcesReady = (
    doc: Document,
    {
        target,
        logger,
        signal,
        expired,
        stylesheetTimeout = STYLESHEET_READY_TIMEOUT_MS,
        imageTimeout = DEFAULT_IMAGE_TIMEOUT_MS
    }: {
        target?: Element;
        logger?: Logger;
        signal?: AbortSignal;
        expired?: ExpiredImages;
        stylesheetTimeout?: number;
        imageTimeout?: number;
    } = {}
): Promise<void> => {
    if (signal?.aborted) return Promise.resolve();
    const sheets = new Set<Stylesheet>();
    const images = new Set<HTMLImageElement>();
    const embeds = new Set<Element>();
    let capturedEmbeds: Set<Element> | undefined;
    let settled: ((element: Element) => boolean) | undefined;
    const listItems: Element[] = [];
    visitElements(doc, (element) => {
        switch (element.tagName) {
            case 'LINK': {
                const link = element as HTMLLinkElement;
                if (needsStylesheet(link)) sheets.add(link);
                break;
            }
            case 'STYLE': {
                const style = element as HTMLStyleElement;
                if (style.sheet && /@import/i.test(style.textContent ?? '') && !sheetReady(style)) {
                    sheets.add(style);
                }
                break;
            }
            case 'IMG': {
                const image = element as HTMLImageElement;
                if (needsImage(image)) images.add(image);
                break;
            }
            case 'LI':
                listItems.push(element);
                break;
            case 'IFRAME': {
                const frame = element as HTMLIFrameElement;
                if (!frame.hasAttribute('srcdoc') && !frame.getAttribute('src')?.trim()) break;
                if (needsFrameLoad(frame, target)) (capturedEmbeds ??= new Set()).add(frame);
                else embeds.add(frame);
                break;
            }
            case 'EMBED':
            case 'OBJECT': {
                const raster = rasterEmbeds.get(element);
                if (raster && inCapture(element, target)) {
                    (capturedEmbeds ??= new Set()).add(element);
                    if (!raster.inLayout || isGecko()) settled ??= rasterSettled(doc);
                } else if (embedURL(element)) embeds.add(element);
                break;
            }
        }
    });

    const stylesReady = waitForLoads(sheets, stylesheetTimeout, signal, {
        ready: sheetReady,
        timedOut: (element) => {
            const source = element.tagName === 'LINK' ? (element as HTMLLinkElement).href : '@import';
            logger?.warn(`Stylesheet ${source} did not finish loading within ${stylesheetTimeout}ms`);
        }
    });
    const waits = [
        stylesReady.then(() => waitForListMarkers(doc, listItems, imageTimeout, signal)),
        waitForLoads(
            images,
            imageTimeout,
            signal,
            expired ? { timedOut: (image) => expired.set(image, imageInputs(image)) } : undefined
        ),
        waitForLoads(embeds, EMBED_READY_TIMEOUT_MS, signal, { onLoad: markEmbedLoaded })
    ];
    if (capturedEmbeds) {
        waits.push(
            waitForLoads(capturedEmbeds, EMBED_LOAD_TIMEOUT_MS, signal, {
                ready: settled,
                onLoad: markEmbedLoaded,
                timedOut: (element) =>
                    logger?.warn(`${element.tagName} did not finish loading within ${EMBED_LOAD_TIMEOUT_MS}ms`)
            })
        );
    }
    return Promise.all(waits).then(() => undefined);
};
