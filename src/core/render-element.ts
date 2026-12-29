import { CanvasLanguage } from '../css/grouped/font-styles';
import { Bounds, parseBounds, parseDocumentSize } from '../css/layout/bounds';
import { TRANSPARENT_COLOR } from '../css/types/color';
import { resolveImageSets } from '../css/types/functions/image-set';
import { releaseResponsiveImages, resolveAutoSizes } from '../dom/responsive-images';
import { CloneConfigurations, DocumentCloner } from '../dom/document-cloner';
import { isBodyElement, isHTMLElement } from '../dom/node-type-guards';
import { clientRectScale } from '../dom/layout-zoom';
import { parseTree } from '../dom/node-parser';
import { prepareAutoLayout } from '../dom/content-visibility';
import { prepareDetailsLayout } from '../dom/details';
import { ElementContainer } from '../dom/element-container';
import { CanvasRenderer, RenderConfigurations } from '../render/canvas/canvas-renderer';
import { blendsBackgrounds } from '../render/background';
import { releaseSurface } from '../render/canvas/filter-surface';
import { ForeignObjectRenderer } from '../render/canvas/foreignobject-renderer';
import { Context } from './context';
import { isBlink, isWebKit } from './paint-model';
import { guardCallback } from './callback';
import { Html2CanvasConfig } from '../config';
import { canvasSizeError, createDefaultValidator } from './validator';
import { PerformanceMonitor } from './performance-monitor';
import type { Options } from '../options';
import { throwIfAborted } from './abort-helper';
import {
    coerceNumberOptions,
    assembleResourceOptions,
    assembleContextOptions,
    assembleWindowOptions,
    assembleCloneOptions,
    assembleRenderOptions
} from './config-assembler';
import { documentBackground, parseBackgroundColor } from './background-parser';

/**
 * Progress milestones emitted via `Options.onProgress`.
 * Phase names are stable API; percentages are coarse estimates.
 */
export const enum ProgressPhase {
    CLONE = 'clone',
    PARSE = 'parse',
    PRELOAD = 'preload',
    LAYOUT = 'layout',
    RENDER = 'render'
}

export const renderElement = async (
    element: HTMLElement,
    options: Partial<Options>,
    config: Html2CanvasConfig
): Promise<HTMLCanvasElement> => {
    const opts = { ...options };
    coerceNumberOptions(opts);

    // Input validation (unless explicitly skipped)
    if (!opts.skipValidation) {
        const validator = opts.validator || createDefaultValidator();

        const elementValidation = validator.validateElement(element);
        if (!elementValidation.valid) {
            throw new Error(elementValidation.error);
        }

        const optionsValidation = validator.validateOptions(opts);
        if (!optionsValidation.valid) {
            throw new Error(`Invalid options: ${optionsValidation.error}`);
        }
    }

    if (!element || typeof element !== 'object') {
        throw new Error('Invalid element provided as first argument');
    }
    const ownerDocument = element.ownerDocument;

    if (!ownerDocument) {
        throw new Error(`Element is not attached to a Document`);
    }

    const defaultView = ownerDocument.defaultView;

    if (!defaultView) {
        throw new Error(`Document is not attached to a Window`);
    }

    const resourceOptions = assembleResourceOptions(opts);
    const contextOptions = assembleContextOptions(opts, config, resourceOptions);
    const windowOptions = assembleWindowOptions(opts, defaultView);

    const windowBounds = new Bounds(
        windowOptions.scrollX,
        windowOptions.scrollY,
        windowOptions.windowWidth,
        windowOptions.windowHeight
    );

    const context = new Context(contextOptions, windowBounds, config);

    const performanceMonitoring = opts.enablePerformanceMonitoring ?? opts.logging ?? false;
    const perfMonitor = new PerformanceMonitor(context.logger, performanceMonitoring);

    perfMonitor.start('total', {
        width: windowOptions.windowWidth,
        height: windowOptions.windowHeight
    });

    const signal = opts.signal;

    throwIfAborted(signal);

    const foreignObjectRendering = opts.foreignObjectRendering ?? false;
    const cloneOptions: CloneConfigurations = assembleCloneOptions(opts, config, foreignObjectRendering);

    context.logger.debug(
        `Starting document clone with size ${windowBounds.width}x${
            windowBounds.height
        } scrolled to ${-windowBounds.left},${-windowBounds.top}`
    );

    const progress =
        opts.onProgress && guardCallback(context.logger, contextOptions.logging, 'onProgress', opts.onProgress, signal);
    progress?.(ProgressPhase.CLONE, 10);
    throwIfAborted(signal);

    // Declared outside the try so the cleanup below can reach the iframe when
    // a render step after the successful mount throws. A mount REJECTION is
    // cleaned up by the mount itself (iframe-mount removes the container it
    // appended); from here on the reference exists and destroy() owns it.
    let container: HTMLIFrameElement | undefined;
    let canvas: HTMLCanvasElement;
    let root: ElementContainer | undefined;
    let restoreAuto: (() => void) | undefined;
    let restoreDetails: (() => void) | undefined;
    let releaseCache: (() => void) | undefined;

    try {
        // Bitmap snapshots may already exist if a user-supplied element
        // filter throws partway through synchronous cloning.
        perfMonitor.start('clone');
        const documentCloner = new DocumentCloner(context, element, cloneOptions);
        const clonedElement = documentCloner.clonedReferenceElement;
        if (!clonedElement) {
            throw new Error('Unable to find element in cloned iframe');
        }
        container = await documentCloner.toIFrame(ownerDocument, windowBounds);
        perfMonitor.end('clone');

        progress?.(ProgressPhase.CLONE, 30);

        throwIfAborted(signal);

        if (documentCloner.generatedDetails) {
            // The foreignObject clone already carries the computed styles.
            // A hook may have replaced the heading or changed its cascade.
            restoreDetails = prepareDetailsLayout(
                documentCloner.generatedDetails,
                cloneOptions.copyStyles && !cloneOptions.onclone
            );
        }
        if (!foreignObjectRendering && opts.normalizeDom !== false) {
            restoreAuto = prepareAutoLayout(clonedElement, documentCloner.autoContents, !!cloneOptions.onclone);
        }

        const images = resolveAutoSizes(
            context,
            clonedElement,
            signal,
            cloneOptions.imageTimeout,
            // A replacement candidate may start a request. Restrict that
            // to hooks without an application-provided resource policy.
            !!cloneOptions.onclone && !contextOptions.cache && !resourceOptions.customIsSameOrigin
        );
        if (images) {
            await images;
            throwIfAborted(signal);
        }

        const { width, height, left, top } =
            isBodyElement(clonedElement) || isHTMLElement(clonedElement)
                ? parseDocumentSize(clonedElement.ownerDocument)
                : parseBounds(context, clonedElement, clientRectScale(clonedElement));

        // The temporary mount is always a frame. The source window
        // determines whether the original document was embedded.
        const background = documentBackground(context, clonedElement, undefined, defaultView.top === defaultView);
        const backgroundColor = parseBackgroundColor(context, clonedElement, opts.backgroundColor, background);

        const renderOptions: RenderConfigurations = assembleRenderOptions(
            opts,
            backgroundColor,
            left,
            top,
            width,
            height,
            defaultView.devicePixelRatio ?? 1
        );

        if (!opts.skipValidation) {
            const error = canvasSizeError(renderOptions.width, renderOptions.height, renderOptions.scale);
            if (error) throw new Error(error);
        }

        if (foreignObjectRendering) {
            context.logger.debug(`Document cloned, using foreign object rendering`);
            perfMonitor.start('render-foreignobject');
            const renderer = new ForeignObjectRenderer(context, {
                ...renderOptions,
                x: opts.x ?? 0,
                y: opts.y ?? 0,
                cloneOptions,
                frameStyles: documentCloner.frameStyles,
                hasFrames: documentCloner.hasFrames || (cloneOptions.onclone ? undefined : false)
            });
            canvas = await renderer.render(
                clonedElement,
                !!cloneOptions.onclone || documentCloner.hasScrolledElements,
                background?.element,
                background?.layer
            );
            perfMonitor.end('render-foreignobject');
        } else {
            context.logger.debug(
                `Document cloned, element located at ${left},${top} with size ${width}x${height} using computed rendering`
            );

            context.logger.debug(`Starting DOM parsing`);
            perfMonitor.start('parse');
            throwIfAborted(signal);
            // Enter defer mode: collect all image URLs during parse without
            // starting individual loads. This avoids serialised loading in
            // DOM-traversal order.
            releaseCache = context.cache.retainForRender?.();
            context.cache.startDefer();
            // A hook can introduce a face that must stay private to the
            // clone. Measure and draw it against the same font set.
            if (cloneOptions.onclone && !renderOptions.canvas && clonedElement.ownerDocument.fonts?.size) {
                renderOptions.fontDocument = clonedElement.ownerDocument;
            }
            if (
                !renderOptions.canvas &&
                (isBlink() || isWebKit()) &&
                typeof CanvasRenderingContext2D !== 'undefined' &&
                !('lang' in CanvasRenderingContext2D.prototype)
            ) {
                renderOptions.languages = new CanvasLanguage(clonedElement.ownerDocument);
            }
            root = parseTree(context, clonedElement, {
                backgroundSource: background?.element,
                normalizeDom: opts.normalizeDom,
                cspNonce: cloneOptions.cspNonce,
                languages: renderOptions.languages,
                fontDocument: renderOptions.fontDocument
            });
            if (background?.layer) root.documentLayer = background.layer;
            resolveImageSets(context, clonedElement.ownerDocument);
            perfMonitor.end('parse');

            progress?.(ProgressPhase.PARSE, 50);

            // Preload up to ten images at a time and report progress across
            // the 50→60 range. Cancellation stops scheduling and waiting.
            perfMonitor.start('preload');
            await context.cache.preloadAll(
                10,
                progress &&
                    ((loaded, total) => progress(ProgressPhase.PRELOAD, 50 + Math.round((loaded / total) * 10))),
                signal
            );
            perfMonitor.end('preload');

            // Element bounds and text layout were measured during parse; with
            // image resources resolved the layout information is final.
            progress?.(ProgressPhase.LAYOUT, 60);

            // An opaque canvas fill cannot supply pixels inside an
            // isolated layer, a filter or a background blend. Keep that
            // source colour, but never apply a translucent fill twice.
            if (
                backgroundColor === root.styles.backgroundColor &&
                (root.documentLayer ||
                    (backgroundColor & 255) !== 255 ||
                    (!root.createsRealStackingContext && !blendsBackgrounds(root.styles)))
            ) {
                root.styles.backgroundColor = TRANSPARENT_COLOR;
            }

            context.logger.debug(
                `Starting renderer for element at ${renderOptions.x},${renderOptions.y} with size ${renderOptions.width}x${renderOptions.height}`
            );

            perfMonitor.start('render');
            throwIfAborted(signal);
            // Blink and WebKit fold a zoomed embedding frame into the child DPR.
            // Only the relative scale affects CSS pixel alignment. Stop
            // at a cross-origin boundary, where frameElement is null.
            if (defaultView.frameElement && (isBlink() || isWebKit())) {
                let outer: Window = defaultView;
                while (outer.frameElement && outer !== outer.parent) outer = outer.parent;
                const frameScale = defaultView.devicePixelRatio / outer.devicePixelRatio;
                if (frameScale > 0 && Number.isFinite(frameScale)) renderOptions.frameScale = frameScale;
            }
            const renderer = new CanvasRenderer(context, renderOptions);
            canvas = await renderer.render(root);
            perfMonitor.end('render');
        }

        progress?.(ProgressPhase.RENDER, 90);
    } finally {
        perfMonitor.start('cleanup');
        try {
            try {
                if (root) root.restoreTree();
            } finally {
                try {
                    restoreAuto?.();
                } finally {
                    restoreDetails?.();
                }
            }
        } finally {
            releaseResponsiveImages(context);
            releaseCache?.();
            if (container && (opts.removeContainer ?? true)) DocumentCloner.destroy(container);
            if (cloneOptions.temporaryCanvases) {
                for (const bitmap of cloneOptions.temporaryCanvases) bitmap.width = 0;
            }
            perfMonitor.end('cleanup');
        }
    }
    // An abort may race the renderer's return or come from the 90%
    // notification. A discarded result still owns its backing store.
    if (signal?.aborted) {
        if (!opts.canvas) releaseSurface(canvas);
        throwIfAborted(signal);
    }
    perfMonitor.end('total');
    context.logger.debug(`Finished rendering`);
    if (performanceMonitoring) perfMonitor.logSummary();
    progress?.(ProgressPhase.RENDER, 100);
    return canvas;
};
