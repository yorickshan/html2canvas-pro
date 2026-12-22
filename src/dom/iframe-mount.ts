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
import { CLONE_READY_TIMEOUT_MS, IFRAME_LOAD_WATCHDOG_MS, IFRAME_READY_POLL_MS } from '../core/constants';
import { cloneResourcesReady } from './clone-resources';
import { throwIfAborted, waitWithAbort } from '../core/abort-helper';
import { IGNORE_ATTRIBUTE } from './slot-cloner';

export interface CloneMountOptions {
    /** Cloned <html> root to adopt into the iframe document. */
    documentElement: HTMLElement;
    /** Clone of the render target; must exist before mounting. */
    clonedReferenceElement: HTMLElement | undefined;
    /** nodeName of the original render target, for error messages. */
    referenceElementName: string;
    /** [clonedNode, scrollLeft, scrollTop] pairs captured during cloning. */
    scrolledElements: [Element, number, number][];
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
    cloneIframeContainer.scrolling = 'no'; // ios won't scroll without it
    cloneIframeContainer.setAttribute(IGNORE_ATTRIBUTE, 'true');

    // Use custom container if provided, otherwise use body
    const container = customContainer || ownerDocument.body;
    container.appendChild(cloneIframeContainer);

    return cloneIframeContainer;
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
            reject(new DOMException('The operation was aborted.', 'AbortError'));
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

const restoreOwnerScroll = (ownerDocument: Document | null, x: number, y: number) => {
    if (
        ownerDocument &&
        ownerDocument.defaultView &&
        (x !== ownerDocument.defaultView.pageXOffset || y !== ownerDocument.defaultView.pageYOffset)
    ) {
        ownerDocument.defaultView.scrollTo(x, y);
    }
};

const restoreNodeScroll = ([element, x, y]: [Element, number, number]) => {
    element.scrollLeft = x;
    element.scrollTop = y;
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
    signal: AbortSignal
): Promise<void> => {
    const ownerWindow = ownerDocument.defaultView!;
    const scrollX = ownerWindow.pageXOffset;
    const scrollY = ownerWindow.pageYOffset;
    const baseUri = ownerDocument.baseURI;
    documentClone.open();
    const rawHTML = serializeDoctype(ownerDocument.doctype) + '<html></html>';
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
    const adoptedNode = documentClone.adoptNode(mount.documentElement);
    addBase(adoptedNode, baseUri);
    documentClone.replaceChild(adoptedNode, documentClone.documentElement);
    await cloneResourcesReady(documentClone, { logger: context.logger, signal, imageTimeout: mount.imageTimeout });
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
        await Promise.all([
            iframeLoader(iframe, context.logger, controller.signal),
            populateClone(context, ownerDocument, documentClone, mount, controller.signal)
        ]);
        throwIfAborted(signal);
        const fontsReady = documentClone.fonts?.ready;
        if (fontsReady) {
            await waitWithAbort(fontsReady, signal);
            throwIfAborted(signal);
        }

        // Restore scroll positions after styles, fonts and images have
        // settled. Before that a scroller can still be
        // unstyled (no overflow, no height), and the browser clamps its
        // scrollTop to 0 (issue #259). The window offset comes after, so the
        // requested scrollX/scrollY wins over a restored <html> scroll.
        mount.scrolledElements.forEach(restoreNodeScroll);
        cloneWindow.scrollTo(windowSize.left, windowSize.top);

        if (typeof onclone === 'function') {
            await waitWithAbort(
                Promise.resolve().then(() => onclone(documentClone, referenceElement)),
                signal
            );
            throwIfAborted(signal);
        }

        // onclone can change layout above the viewport and trigger browser scroll
        // anchoring. Reapply the requested offset after the callback so element
        // bounds stay aligned with the window bounds used by the renderer.
        cloneWindow.scrollTo(windowSize.left, windowSize.top);
        if (
            /AppleWebKit/g.test(navigator.userAgent) &&
            (cloneWindow.scrollY !== windowSize.top || cloneWindow.scrollX !== windowSize.left)
        ) {
            context.logger.warn('Unable to restore scroll position for cloned document');
            context.adjustWindowBounds(cloneWindow.scrollX - windowSize.left, cloneWindow.scrollY - windowSize.top);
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
