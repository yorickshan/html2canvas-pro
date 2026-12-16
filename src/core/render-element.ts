import { Bounds, parseBounds, parseDocumentSize } from '../css/layout/bounds';
import { TRANSPARENT_COLOR } from '../css/types/color';
import { CloneConfigurations, DocumentCloner } from '../dom/document-cloner';
import { isBodyElement, isHTMLElement } from '../dom/node-type-guards';
import { parseTree } from '../dom/node-parser';
import { ElementContainer } from '../dom/element-container';
import { CanvasRenderer, RenderConfigurations } from '../render/canvas/canvas-renderer';
import { ForeignObjectRenderer } from '../render/canvas/foreignobject-renderer';
import { Context } from './context';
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
import { parseBackgroundColor } from './background-parser';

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

const emitProgress = (
    onProgress: ((phase: string, progress: number) => void) | undefined,
    context: Context,
    phase: string,
    progress: number
): void => {
    if (!onProgress) {
        return;
    }
    const failed = (error: unknown): void => context.logger.error(`onProgress callback failed: ${String(error)}`);
    try {
        Promise.resolve(onProgress(phase, progress)).catch(failed);
    } catch (error) {
        failed(error);
    }
};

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

    emitProgress(opts.onProgress, context, ProgressPhase.CLONE, 10);

    perfMonitor.start('clone');
    const documentCloner = new DocumentCloner(context, element, cloneOptions);
    const clonedElement = documentCloner.clonedReferenceElement;
    if (!clonedElement) {
        throw new Error('Unable to find element in cloned iframe');
    }

    // Declared outside the try so the cleanup below can reach the iframe when
    // a render step after the successful mount throws. A mount REJECTION is
    // cleaned up by the mount itself (iframe-mount removes the container it
    // appended); from here on the reference exists and destroy() owns it.
    let container: HTMLIFrameElement | undefined;
    let canvas: HTMLCanvasElement;
    let root: ElementContainer | undefined;
    let releaseCache: (() => void) | undefined;

    try {
        container = await documentCloner.toIFrame(ownerDocument, windowBounds);
        perfMonitor.end('clone');

        emitProgress(opts.onProgress, context, ProgressPhase.CLONE, 30);

        throwIfAborted(signal);

        const { width, height, left, top } =
            isBodyElement(clonedElement) || isHTMLElement(clonedElement)
                ? parseDocumentSize(clonedElement.ownerDocument)
                : parseBounds(context, clonedElement);

        const backgroundColor = parseBackgroundColor(context, clonedElement, opts.backgroundColor);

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
            const renderer = new ForeignObjectRenderer(context, { ...renderOptions, x: opts.x ?? 0, y: opts.y ?? 0 });
            canvas = await renderer.render(clonedElement);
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
            root = parseTree(context, clonedElement, { normalizeDom: opts.normalizeDom });
            perfMonitor.end('parse');

            emitProgress(opts.onProgress, context, ProgressPhase.PARSE, 50);

            // Batch-preload all collected images in parallel before rendering,
            // reporting progress across the 50→60 range. The abort signal
            // stops the wait as soon as it fires instead of after the
            // slowest batch's images settle.
            perfMonitor.start('preload');
            await context.cache.preloadAll(
                10,
                (loaded, total) => {
                    emitProgress(
                        opts.onProgress,
                        context,
                        ProgressPhase.PRELOAD,
                        50 + Math.round((loaded / total) * 10)
                    );
                },
                signal
            );
            perfMonitor.end('preload');

            // Element bounds and text layout were measured during parse; with
            // image resources resolved the layout information is final.
            emitProgress(opts.onProgress, context, ProgressPhase.LAYOUT, 60);

            if (backgroundColor === root.styles.backgroundColor) {
                root.styles.backgroundColor = TRANSPARENT_COLOR;
            }

            context.logger.debug(
                `Starting renderer for element at ${renderOptions.x},${renderOptions.y} with size ${renderOptions.width}x${renderOptions.height}`
            );

            perfMonitor.start('render');
            throwIfAborted(signal);
            const renderer = new CanvasRenderer(context, renderOptions);
            canvas = await renderer.render(root);
            perfMonitor.end('render');
        }

        emitProgress(opts.onProgress, context, ProgressPhase.RENDER, 90);
    } finally {
        perfMonitor.start('cleanup');
        try {
            if (root) root.restoreTree();
        } finally {
            releaseCache?.();
            if (container && (opts.removeContainer ?? true)) DocumentCloner.destroy(container);
            perfMonitor.end('cleanup');
        }
    }
    perfMonitor.end('total');
    context.logger.debug(`Finished rendering`);
    if (performanceMonitoring) perfMonitor.logSummary();
    emitProgress(opts.onProgress, context, ProgressPhase.RENDER, 100);
    return canvas;
};
