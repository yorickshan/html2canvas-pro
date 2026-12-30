import type { FrameStyles } from './frame-styles';
/**
 * Mounts the cloned document into a hidden iframe and waits for it to become
 * paintable.
 *
 * Extracted from DocumentCloner so the cloner only owns node-cloning strategy;
 * this module owns the iframe lifecycle: container creation, document.write,
 * Trusted Types, load polling, webfont/image readiness, the onclone hook and
 * WebKit scroll-anchoring compensation.
 */

import { Bounds } from '../css/layout/bounds';
import { Context } from '../core/context';
import { isBlink, isWebKit } from '../core/paint-model';
import { CLONE_READY_TIMEOUT_MS, IFRAME_LOAD_WATCHDOG_MS, IFRAME_READY_POLL_MS } from '../core/constants';
import { cloneResourcesReady, updatedImagesReady } from './clone-resources';
import type { ExpiredImages } from './responsive-images';
import { abortError, throwIfAborted, waitForResult, waitWithAbort } from '../core/abort-helper';
import { replayFrameScroll, type FrameScroll } from './frame-scroll';
import { IGNORE_ATTRIBUTE } from './slot-cloner';
import { effectiveZoom } from './layout-zoom';
import { isElementNode, isSelectElement } from './node-type-guards';

interface FrameCopy {
    frame: HTMLIFrameElement;
    copy: CloneMountOptions;
    baseURI: string;
    doctype: string;
    x: number;
    y: number;
}

export interface CloneMountOptions {
    /** Cloned <html> root to adopt into the iframe document. */
    documentElement: HTMLElement;
    /** Clone of the render target; must exist before mounting. */
    clonedReferenceElement: HTMLElement | undefined;
    /** nodeName of the original render target, for error messages. */
    referenceElementName: string;
    /** [clonedNode, scrollLeft, scrollTop] pairs captured during cloning. */
    scrolledElements: [Element, number, number][];
    /** Child documents created by script have no navigation to replay. */
    frames?: FrameCopy[];
    frameScroll?: [HTMLIFrameElement, FrameScroll][];
    frameStyles?: FrameStyles;
    /** Consumer hook, invoked with the cloned document before measuring. */
    onclone?: (document: Document, element: HTMLElement) => void;
    /** Mount the iframe inside a shadow root instead of <body>. */
    container?: HTMLElement | ShadowRoot;
    /**
     * Aborting rejects the mount (iframe poll, font/image waits) with an
     * AbortError instead of waiting out the readiness windows.
     */
    signal?: AbortSignal;
    imageTimeout?: number;
}

/**
 * Trusted Types factory (trustedTypes object) for document.write in strict CSP environments.
 */
type TrustedTypesFactoryLike = {
    getPolicy?: (name: string) => unknown;
    createPolicy: (name: string, config: object) => unknown;
};

type TrustedTypePolicyLike = { createHTML: (s: string) => string };

// Named policies cannot be created twice and lookups are realm-scoped, so
// cache one policy per trustedTypes factory instead of attempting
// createPolicy on every render (a second attempt throws TypeError).
const trustedTypePolicies = new WeakMap<TrustedTypesFactoryLike, TrustedTypePolicyLike | null>();

/**
 * Resolve the Trusted Types policy used for writing the clone document.
 * Returns null when Trusted Types are unavailable or the policy could not be
 * created. A strict document may reject writes without a policy.
 * @internal – exported for testing only.
 */
export const resolveTrustedTypesPolicy = (ownerWindow: Window | null): TrustedTypePolicyLike | null => {
    const factory = ownerWindow && (ownerWindow as Window & { trustedTypes?: TrustedTypesFactoryLike }).trustedTypes;
    if (!factory) {
        return null;
    }
    if (trustedTypePolicies.has(factory)) {
        return trustedTypePolicies.get(factory) ?? null;
    }
    let policy: TrustedTypePolicyLike | null = null;
    try {
        const existing = factory.getPolicy?.('html2canvas-pro') as TrustedTypePolicyLike | undefined;
        policy =
            existing ??
            (factory.createPolicy('html2canvas-pro', { createHTML: (s: string) => s }) as TrustedTypePolicyLike);
    } catch (e) {
        // Duplicate policy name or refused creation: cache the failure so
        // subsequent renders skip the attempt instead of throwing again.
        policy = null;
    }
    trustedTypePolicies.set(factory, policy);
    return policy;
};

export const createIFrameContainer = (
    ownerDocument: Document,
    bounds: Bounds,
    customContainer?: HTMLElement | ShadowRoot
): HTMLIFrameElement => {
    const cloneIframeContainer = ownerDocument.createElement('iframe');

    cloneIframeContainer.className = 'html2canvas-container';
    cloneIframeContainer.style.visibility = 'hidden';
    cloneIframeContainer.style.position = 'fixed';
    cloneIframeContainer.style.left = '-10000px';
    cloneIframeContainer.style.top = '0px';
    cloneIframeContainer.width = bounds.width.toString();
    cloneIframeContainer.height = bounds.height.toString();
    // The clone is laid out at the iframe's content box. Page CSS that styles
    // every iframe (`iframe { width: 100% }` for responsive embeds, a
    // `max-width: 100%` reset) wins over the width/height attributes and would
    // lay the clone out at another size, so the content box is pinned with
    // !important inline declarations, which no page rule overrides.
    const contentBox: [string, string][] = [
        ['display', 'block'],
        ['width', `${bounds.width}px`],
        ['height', `${bounds.height}px`],
        ['min-width', '0px'],
        ['max-width', 'none'],
        ['min-height', '0px'],
        ['max-height', 'none'],
        ['box-sizing', 'content-box'],
        ['padding', '0px'],
        ['border', '0']
    ];
    for (const [property, value] of contentBox) {
        cloneIframeContainer.style.setProperty(property, value, 'important');
    }
    // A hairline outline exposes Blink's layout grid without affecting
    // the content box, introducing a probe node or depending on page CSS.
    if (isBlink()) cloneIframeContainer.style.setProperty('outline', '0.1px solid transparent', 'important');
    cloneIframeContainer.scrolling = 'no'; // ios won't scroll without it
    cloneIframeContainer.setAttribute(IGNORE_ATTRIBUTE, 'true');

    // The clone reproduces the page's own zoom. Inheriting it a second
    // time from the mount can change DPR, source selection and borders.
    // A frame under display:none can have no layout or computed styles.
    // Honour an explicit mount even when the caller keeps it detached.
    const body = ownerDocument.body;
    const container =
        customContainer ??
        (body && ownerDocument.defaultView?.getComputedStyle(body).display !== 'none'
            ? body
            : ownerDocument.documentElement);
    const neutralizeZoom = (parent: Element) =>
        cloneIframeContainer.style.setProperty('zoom', String(1 / effectiveZoom(parent)), 'important');
    neutralizeZoom(isElementNode(container) ? container : container.host);
    try {
        container.appendChild(cloneIframeContainer);
        // A custom host can assign the frame to a zoomed slot on insertion.
        const slot = cloneIframeContainer.assignedSlot;
        if (slot) neutralizeZoom(slot);
        return cloneIframeContainer;
    } catch (error) {
        cloneIframeContainer.remove();
        throw error;
    }
};

/**
 * Check readiness as soon as load fires. Poll only if the document is still
 * being populated. The caller separately waits for styles, fonts and images.
 * @internal – exported for testing only.
 */
export const iframeLoader = (
    iframe: HTMLIFrameElement,
    logger?: { warn: (msg: string) => void },
    signal?: AbortSignal
): Promise<HTMLIFrameElement> => {
    return new Promise((resolve, reject) => {
        const cloneWindow = iframe.contentWindow;

        if (!cloneWindow) {
            return reject(`No window assigned for iframe`);
        }

        const documentClone = cloneWindow.document;
        let interval: ReturnType<typeof setInterval> | undefined;

        const cleanup = (): void => {
            clearInterval(interval);
            clearTimeout(watchdog);
            cloneWindow.onload = iframe.onload = null;
            signal?.removeEventListener('abort', onAbort);
        };

        const watchdog = setTimeout(() => {
            cleanup();
            reject(new Error(`Cloned iframe did not fire its load event within ${IFRAME_LOAD_WATCHDOG_MS}ms`));
        }, IFRAME_LOAD_WATCHDOG_MS);

        const onAbort = (): void => {
            cleanup();
            reject(abortError());
        };

        const ready = (): boolean =>
            documentClone.readyState === 'complete' && !!documentClone.documentElement?.childNodes.length;

        cloneWindow.onload = iframe.onload = () => {
            cloneWindow.onload = iframe.onload = null;
            // An empty body is valid (issue #252). The head alone is enough.
            if (ready()) {
                cleanup();
                resolve(iframe);
                return;
            }
            const maxAttempts = Math.ceil(CLONE_READY_TIMEOUT_MS / IFRAME_READY_POLL_MS);
            let attempts = 0;
            interval = setInterval(() => {
                attempts++;
                if (ready()) {
                    cleanup();
                    resolve(iframe);
                } else if (attempts >= maxAttempts) {
                    cleanup();
                    // Resolve anyway to avoid hanging, but say so: a timeout
                    // here means the clone may be an empty document and the
                    // capture will come out blank.
                    logger?.warn(
                        `Cloned iframe did not become ready within ${CLONE_READY_TIMEOUT_MS / 1000} seconds; continuing with a possibly incomplete document`
                    );
                    resolve(iframe);
                }
            }, IFRAME_READY_POLL_MS);
        };

        if (signal) {
            if (signal.aborted) {
                onAbort();
            } else {
                signal.addEventListener('abort', onAbort, { once: true });
            }
        }
    });
};

/**
 * Reduce a doctype component to characters that are inert inside a
 * <!DOCTYPE ...> declaration. Doctype content is parsed as a declaration
 * token, never as HTML markup, but the fields originate from the captured
 * document — stripping markup delimiters and control characters here makes
 * that property locally verifiable (and keeps the sanitizer guarantee even
 * if a future serializer ever embeds the result elsewhere).
 */
const sanitizeDoctypePart = (value: string): string => value.replace(/[<>&"'`\\]|[\u0000-\u001f\u007f]/g, '');

/**
 * Serialise a document type declaration to an HTML string.
 * @internal – exported for testing only, not part of the public API.
 */
export const serializeDoctype = (doctype?: DocumentType | null): string => {
    let str = '';
    if (doctype) {
        str += '<!DOCTYPE ';
        if (doctype.name) {
            str += sanitizeDoctypePart(doctype.name);
        }
        if (doctype.internalSubset) {
            str += ' ' + sanitizeDoctypePart(doctype.internalSubset);
        }
        if (doctype.publicId) {
            str += ' PUBLIC "' + sanitizeDoctypePart(doctype.publicId) + '"';
            if (doctype.systemId) {
                str += ' "' + sanitizeDoctypePart(doctype.systemId) + '"';
            }
        } else if (doctype.systemId) {
            str += ' SYSTEM "' + sanitizeDoctypePart(doctype.systemId) + '"';
        }
        str += '>';
    }
    return str;
};

// Numerical scrollTo and direct property writes honor scroll-behavior.
// A smooth scroll would still be in flight when the hook reads layout.
const scrollImmediately = (target: Element | Window, left: number, top: number): boolean => {
    if (typeof target.scrollTo !== 'function') return false;
    try {
        target.scrollTo({ left, top, behavior: 'instant' });
        return true;
    } catch {
        // An overridden method can reject the options. Keep the numeric
        // fallback for windows and direct writes for elements.
        return false;
    }
};

const scrollWindow = (view: Window, x: number, y: number) => {
    if (!scrollImmediately(view, x, y)) view.scrollTo(x, y);
};

const restoreOwnerScroll = (ownerDocument: Document | null, x: number, y: number) => {
    const view = ownerDocument?.defaultView;
    if (view && (x !== view.pageXOffset || y !== view.pageYOffset)) scrollWindow(view, x, y);
};

const restoreNodeScroll = ([element, x, y]: [Element, number, number]) => {
    // WebKit listboxes accept scrollTo without moving the native list.
    if ((isSelectElement(element) && isWebKit()) || !scrollImmediately(element, x, y)) {
        element.scrollLeft = x;
        element.scrollTop = y;
    }
};

const scrollCorrection = (wanted: number, actual: number): number =>
    Number.isInteger(wanted) && Math.abs(actual) < Math.abs(wanted) ? Math.sign(wanted) : 0;

export const restoreScrollPositions = (positions: CloneMountOptions['scrolledElements']) => {
    if (!positions.length) return;
    positions.forEach(restoreNodeScroll);
    if (!isWebKit()) return;
    // At zoom < 1 WebKit can truncate both the scaled offset and its
    // CSS pixel readback. An offset set to 17 at .8 reads as 16, but
    // writing 16 back gives 15. Retry one input unit further from zero,
    // only on the affected axes. Batch reads before any corrections.
    let retries: typeof positions | undefined;
    for (const [element, x, y] of positions) {
        const dx = x && scrollCorrection(x, element.scrollLeft);
        const dy = y && scrollCorrection(y, element.scrollTop);
        // Scroll rounding includes any zoom of the embedding frame.
        // Older WebKit builds expose only the readback, not the scale.
        if ((dx || dy) && (element.currentCSSZoom ?? 0) < 1) (retries ??= []).push([element, x + dx, y + dy]);
    }
    retries?.forEach(restoreNodeScroll);
};

/**
 * Point the clone's relative URLs at the source document.
 * @internal – exported for testing only, not part of the public API.
 */
export const addBase = (targetELement: HTMLElement, baseUri: string) => {
    const baseNode = targetELement.ownerDocument.createElement('base');
    baseNode.href = baseUri;
    const headEle = targetELement.getElementsByTagName('head').item(0);
    headEle?.insertBefore(baseNode, headEle?.firstChild ?? null);
};

// Run synchronously through adoption. The async boundary turns any write or
// adoption failure into a rejection observed alongside the iframe load.
const populateClone = async (
    context: Context,
    ownerDocument: Document,
    documentClone: Document,
    mount: CloneMountOptions,
    signal: AbortSignal,
    child?: FrameCopy
): Promise<ExpiredImages | undefined> => {
    const ownerWindow = ownerDocument.defaultView!;
    const scrollX = ownerWindow.pageXOffset;
    const scrollY = ownerWindow.pageYOffset;
    const baseUri = child?.baseURI ?? ownerDocument.baseURI;
    documentClone.open();
    const rawHTML = (child?.doctype ?? serializeDoctype(ownerDocument.doctype)) + '<html></html>';
    try {
        const policy = resolveTrustedTypesPolicy(ownerWindow);
        documentClone.write(policy ? policy.createHTML(rawHTML) : rawHTML);
    } catch {
        documentClone.write(rawHTML);
    } finally {
        restoreOwnerScroll(ownerDocument, scrollX, scrollY);
    }
    // Close before adopting the real root. Adopting into an open document
    // breaks matching of uppercase class names in Chrome.
    documentClone.close();
    // Adoption can resolve images and inline CSS before the incoming
    // <base> is connected. A child frame may inherit the caller's URL.
    if (documentClone.baseURI !== baseUri) addBase(documentClone.documentElement, baseUri);
    const adoptedNode = documentClone.adoptNode(mount.documentElement);
    addBase(adoptedNode, baseUri);
    documentClone.replaceChild(adoptedNode, documentClone.documentElement);
    mount.frameStyles?.restoreIfBlocked(adoptedNode);
    const expired: ExpiredImages | undefined = mount.onclone ? new WeakMap() : undefined;
    await cloneResourcesReady(documentClone, {
        expired,
        target: mount.clonedReferenceElement,
        logger: context.logger,
        signal,
        imageTimeout: mount.imageTimeout
    });
    return expired;
};

const restoreLayout = (view: Window, positions: CloneMountOptions['scrolledElements'], x: number, y: number): void => {
    restoreScrollPositions(positions);
    scrollWindow(view, x, y);
};

const finishLayout = async (
    context: Context,
    cloneWindow: Window,
    mount: CloneMountOptions,
    x: number,
    y: number,
    signal: AbortSignal
): Promise<void> => {
    const documentClone = cloneWindow.document;
    if (mount.frames) {
        await Promise.all(
            mount.frames.map(async (child) => {
                throwIfAborted(signal);
                const doc = child.frame.contentDocument;
                const view = doc?.defaultView;
                if (!doc || !view || doc.URL !== 'about:blank') return;
                // Only the clone owns the mounted frame. Its source may have
                // been removed or navigated since synchronous cloning.
                await populateClone(context, documentClone, doc, child.copy, signal, child);
                throwIfAborted(signal);
                if (child.frame.contentDocument === doc)
                    await finishLayout(context, view, child.copy, child.x, child.y, signal);
            })
        );
        throwIfAborted(signal);
    }
    const fonts = documentClone.fonts;
    // WebKit may still expose the resolved promise of the initial
    // document. Lay out the adopted root so the fonts actually used
    // by this clone enter the loading set before we read ready.
    if (fonts?.size && isWebKit()) documentClone.documentElement.getBoundingClientRect();
    const fontsReady = fonts?.ready;
    if (fontsReady) {
        await waitWithAbort(fontsReady, signal);
        throwIfAborted(signal);
    }

    // Restore scroll positions after styles, fonts and images have
    // settled. Before that a scroller can still be
    // unstyled (no overflow, no height), and the browser clamps its
    // scrollTop to 0 (issue #259). The window offset comes after, so the
    // requested scrollX/scrollY wins over a restored <html> scroll.
    if (mount.frameScroll) {
        for (const [frame, state] of mount.frameScroll) replayFrameScroll(frame, state, restoreLayout);
    }
    restoreLayout(cloneWindow, mount.scrolledElements, x, y);
};

export const mountCloneInIFrame = async (
    context: Context,
    ownerDocument: Document,
    windowSize: Bounds,
    mount: CloneMountOptions
): Promise<HTMLIFrameElement> => {
    const { signal, onclone, clonedReferenceElement: referenceElement } = mount;
    throwIfAborted(signal);
    if (!referenceElement) {
        throw new Error(`Error finding the ${mount.referenceElementName} in the cloned document`);
    }
    // Read before inserting the frame, which can itself change :has() selectors.
    // An explicitly different viewport must still resolve its own media queries.
    const view = ownerDocument.defaultView;
    const rootFontSize =
        view && windowSize.width === view.innerWidth && windowSize.height === view.innerHeight
            ? view.getComputedStyle(ownerDocument.documentElement).fontSize
            : undefined;
    const iframe = createIFrameContainer(ownerDocument, windowSize, mount.container);
    // A failed write, watchdog or cancellation must stop the other waits
    // as well. The caller only owns the iframe after a successful mount.
    const controller = new AbortController();
    const abort = (): void => controller.abort();
    try {
        const cloneWindow = iframe.contentWindow;
        if (!cloneWindow) throw new Error('Unable to find iframe window');
        const documentClone = cloneWindow.document;
        signal?.addEventListener('abort', abort, { once: true });
        throwIfAborted(signal);
        // WebKit may select <picture> sources at a provisional width of
        // zero. Size the empty frame before adoption so the resource wait
        // and onclone observe the same candidate, even after a base change.
        if (isWebKit()) iframe.getBoundingClientRect();
        const [, expired] = await Promise.all([
            iframeLoader(iframe, context.logger, controller.signal),
            populateClone(context, ownerDocument, documentClone, mount, controller.signal)
        ]);
        throwIfAborted(signal);
        // The iframe can have a different default or lose a source-only rule.
        // Restore the rem basis before fonts, scroll offsets and the user's hook.
        const root = documentClone.documentElement;
        if (rootFontSize && cloneWindow.getComputedStyle(root).fontSize !== rootFontSize) {
            root.style.setProperty('font-size', rootFontSize, 'important');
        }
        await finishLayout(context, cloneWindow, mount, windowSize.left, windowSize.top, controller.signal);
        throwIfAborted(signal);

        if (view && isBlink()) {
            // Device emulation changes devicePixelRatio independently
            // of CSS snapping. A hairline occupies one layout pixel.
            const step = parseFloat(view.getComputedStyle(iframe).outlineWidth);
            // CSSOM serializes recurring fractions to six significant digits.
            if (step > 0.1 && Number.isFinite(step)) context.blinkGrid = Math.round(10000 / step) / 10000;
        }

        if (typeof onclone === 'function') {
            // Keep the deferred call, but subscribe to its actual result.
            await Promise.resolve();
            // Scroll restoration may have queued a cancellation before the hook.
            throwIfAborted(signal);
            let result: unknown;
            try {
                result = onclone(documentClone, referenceElement);
            } catch (error) {
                throwIfAborted(signal);
                throw error;
            }
            await waitForResult(result, signal);
            throwIfAborted(signal);
            const updated = updatedImagesReady(referenceElement, expired, signal, mount.imageTimeout);
            if (updated) {
                await updated;
                throwIfAborted(signal);
            }
            // A newly selected face starts loading at layout. This can
            // replace the ready promise we awaited before the callback.
            const fonts = documentClone.fonts;
            if (fonts?.size) {
                documentClone.documentElement.getBoundingClientRect();
                if (fonts.status === 'loading') {
                    await waitWithAbort(fonts.ready, signal);
                    throwIfAborted(signal);
                }
            }
        }

        // onclone can change layout above the viewport and trigger browser scroll
        // anchoring. Reapply the requested offset after the callback so element
        // bounds stay aligned with the window bounds used by the renderer.
        scrollWindow(cloneWindow, windowSize.left, windowSize.top);
        // Layout can clamp either axis or round a fractional request on
        // any engine. Convert client rectangles with the settled origin.
        const { scrollX, scrollY } = cloneWindow;
        if (scrollX !== windowSize.left || scrollY !== windowSize.top) {
            context.logger.warn('Unable to restore scroll position for cloned document');
            context.adjustWindowBounds(scrollX - windowSize.left, scrollY - windowSize.top);
        }

        return iframe;
    } catch (error) {
        abort();
        iframe.remove();
        throw error;
    } finally {
        signal?.removeEventListener('abort', abort);
    }
};
