import { DEFAULT_IMAGE_TIMEOUT_MS, STYLESHEET_READY_POLL_MS, STYLESHEET_READY_TIMEOUT_MS } from '../core/constants';
import { Parser } from '../css/syntax/parser';
import { TokenType } from '../css/syntax/token-types';

type Stylesheet = HTMLLinkElement | HTMLStyleElement;
type Logger = { warn: (message: string) => void };

const MAX_IMPORT_DEPTH = 32;
// Preserve the previous grace period for embedded documents that may never
// finish loading (lazy iframes, blocked remote content, object fallbacks).
const EMBED_READY_TIMEOUT_MS = 50;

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

// One deadline and abort listener per group, even on image-heavy pages.
// Preserve the page's own onload/onerror handlers and detach ours on every exit.
const waitForLoads = <T extends Element>(
    pending: Set<T>,
    timeoutMs: number,
    signal?: AbortSignal,
    ready?: (element: T) => boolean,
    timedOut?: (element: T) => void
): Promise<void> => {
    if (!pending.size || signal?.aborted) return Promise.resolve();
    return new Promise<void>((resolve) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        let poll: ReturnType<typeof setInterval> | undefined;
        const remove = (element: T): void => {
            element.removeEventListener('load', loaded);
            element.removeEventListener('error', loaded);
            pending.delete(element);
        };
        const finish = (): void => {
            clearTimeout(timer);
            clearInterval(poll);
            signal?.removeEventListener('abort', finish);
            pending.forEach(remove);
            resolve();
        };
        const loaded = (event: Event): void => {
            remove(event.currentTarget as T);
            if (!pending.size) finish();
        };
        for (const element of pending) {
            element.addEventListener('load', loaded);
            element.addEventListener('error', loaded);
        }
        signal?.addEventListener('abort', finish, { once: true });
        if (timeoutMs > 0) {
            timer = setTimeout(() => {
                if (timedOut) pending.forEach(timedOut);
                finish();
            }, timeoutMs);
        }
        if (ready) {
            // An @import can finish without a load event on its parent.
            poll = setInterval(() => {
                for (const element of pending) {
                    if (ready(element)) remove(element);
                }
                if (!pending.size) finish();
            }, STYLESHEET_READY_POLL_MS);
        }
    });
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

/**
 * The clone is adopted after document.close(). Resources inserted then do
 * not block the outer iframe load event (issues #245 and #259). Register
 * listeners in the same task as adoption, including inside open shadow roots.
 */
export const cloneResourcesReady = (
    doc: Document,
    {
        logger,
        signal,
        stylesheetTimeout = STYLESHEET_READY_TIMEOUT_MS,
        imageTimeout = DEFAULT_IMAGE_TIMEOUT_MS
    }: {
        logger?: Logger;
        signal?: AbortSignal;
        stylesheetTimeout?: number;
        imageTimeout?: number;
    } = {}
): Promise<void> => {
    if (signal?.aborted) return Promise.resolve();
    const sheets = new Set<Stylesheet>();
    const images = new Set<HTMLImageElement>();
    const embeds = new Set<Element>();
    const listItems: Element[] = [];
    const collect = (root: Document | ShadowRoot): void => {
        const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
            const element = node as Element;
            if (element.shadowRoot) collect(element.shadowRoot);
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
                    if (!image.complete && (image.src || image.srcset || image.currentSrc)) images.add(image);
                    break;
                }
                case 'LI':
                    listItems.push(element);
                    break;
                case 'IFRAME':
                case 'EMBED':
                    if (element.hasAttribute('srcdoc') || element.getAttribute('src')) embeds.add(element);
                    break;
                case 'OBJECT':
                    if (element.getAttribute('data')) embeds.add(element);
                    break;
            }
        }
    };
    collect(doc);

    const stylesReady = waitForLoads(sheets, stylesheetTimeout, signal, sheetReady, (element) => {
        const source = element.tagName === 'LINK' ? (element as HTMLLinkElement).href : '@import';
        logger?.warn(`Stylesheet ${source} did not finish loading within ${stylesheetTimeout}ms`);
    });
    return Promise.all([
        stylesReady.then(() => waitForListMarkers(doc, listItems, imageTimeout, signal)),
        waitForLoads(images, imageTimeout, signal),
        waitForLoads(embeds, EMBED_READY_TIMEOUT_MS, signal)
    ]).then(() => undefined);
};
