import type { CanvasLanguage } from '../../css/grouped/font-styles';
import { IFrameElementContainer } from '../../dom/replaced-elements/iframe-element-container';
import { ElementPaint, PaintResources, parseStackingContexts, StackingContext } from '../stacking-context';
import { FEATURES } from '../../core/features';
import { isBlink, paintModel } from '../../core/paint-model';
import { Color } from '../../css/types/color';
import { asString, isTransparent } from '../../css/types/color-utilities';
import { ElementContainer } from '../../dom/element-container';
import { Path } from '../path';
import { hasTextBackgroundClip } from '../../css/property-descriptors/background-clip';
import { BoundCurves, calculateContentBoxPath } from '../bound-curves';
import { CSSImageType, CSSURLImage, isGradient, isLinearGradient } from '../../css/types/image-types';
import { paintGradient } from './gradient-rasterizer';
import { rasterizeTile } from './tile-pattern';
import { at } from '../../core/util';
import { ReplacedElementContainer } from '../../dom/replaced-elements';
import { blendOperation, EffectTarget, isClipEffect } from '../effects';
import { MIX_BLEND_MODE } from '../../css/property-descriptors/mix-blend-mode';
import {
    FilterSurfaceError,
    filterOutset,
    isIdentityFilter,
    parseFilterChain,
    releaseSurface,
    renderFilterSurface,
    ParsedFilter
} from './filter-surface';
import {
    canComposite,
    releaseImageSample,
    reserveGroupSurface,
    reserveSurface,
    surfaceBounds,
    union,
    SurfaceBoundsCache,
    SurfaceBudget
} from './surface-bounds';
import { IDENTITY_MATRIX, isIdentityMatrix } from '../matrix';
import type { Matrix } from '../../css/property-descriptors/transform';
import { transformMatrix } from '../element-transform';
import { Bounds } from '../../css/layout/bounds';
import { TextRenderer } from './text-renderer';
import { Context } from '../../core/context';
import { throwIfAborted, waitWithAbort } from '../../core/abort-helper';
import { readCachedImage, type ImageSource } from './image-resource';
import { OBJECT_FIT } from '../../css/property-descriptors/object-fit';
import { readSvgImage, svgViewport, type SvgImageCache } from './svg-image';
import { BackgroundRenderer } from './background-renderer';
import { BorderRenderer, visibleBorders } from './border-renderer';
import { BorderImageRenderer, resolveBorderImageOutset } from './border-image-renderer';
import { EffectsRenderer } from './effects-renderer';
import { createCanvasPath, formatCanvasPath } from './canvas-path';
import { paintControlFrame } from './control-frame';
import { coversMaskSurface, paintMaskLayers } from './mask-renderer';
import type { MaskPatterns } from './webkit-gradient';
import { BoxReflect } from '../../css/property-descriptors/webkit-box-reflect';
import { isBezierCurve } from '../bezier-curve';
import {
    drawAnchoredImage,
    drawResampledImage,
    needsWebKitImageSizing,
    placeReplacedImage,
    resizeGeckoImage,
    traceFractionalClip
} from './replaced-image';
import { renderReplacedElements, renderFormElements } from './content-renderer';
import { ListMarker, measureListMarkers, renderListMarker } from './list-marker';
import { paintBackdrop } from './backdrop-filter';
import { createRenderTarget, sizeCanvas } from './render-target';
import { paintBoxShadow } from './box-shadow-painter';
import { TextClipRenderer } from './text-clip-renderer';
import { WRITING_MODE } from '../../css/property-descriptors/writing-mode';

export type RenderConfigurations = RenderOptions & {
    backgroundColor: Color | null;
    signal?: AbortSignal;
    imageTimeout?: number;
    /** Zoom inherited from accessible embedding frames, independent of the output scale. */
    frameScale?: number;
    /** Document whose fonts are visible only inside the clone. */
    fontDocument?: Document;
    /** Isolated font resolution for internally owned canvases only. */
    languages?: CanvasLanguage;
    /**
     * Enable/disable image smoothing (anti-aliasing).
     * When disabled, images are rendered with pixel-perfect sharpness (no interpolation).
     * CSS `image-rendering` property on individual elements takes precedence.
     * @default browser default (usually true)
     */
    imageSmoothing?: boolean;
    /**
     * Image smoothing quality level when imageSmoothing is enabled.
     * Higher quality may be slower for large images.
     * A native quality hint when supported. Without it, 'high' keeps
     * the renderer's high-quality bitmap resizer available.
     * @default browser default
     */
    imageSmoothingQuality?: 'low' | 'medium' | 'high';
    /**
     * `'clip'` cuts overflowing `text-overflow: ellipsis` text at the element's
     * edge instead of drawing an ellipsis.
     * @default 'auto'
     */
    textOverflow?: 'auto' | 'clip';
};

export interface RenderOptions {
    scale: number;
    canvas?: HTMLCanvasElement;
    x: number;
    y: number;
    width: number;
    height: number;
}

interface CaptureSurfaces extends SurfaceBudget, MaskPatterns {
    bounds?: SurfaceBoundsCache;
    markers?: WeakMap<ElementContainer, ListMarker>;
}

// Group isolation is independent of whether the filter changes pixels.
// Zero blur and full opacity do not run a colour conversion.
const canSkipFilterPass = (filter: ParsedFilter): boolean =>
    isIdentityFilter(filter) &&
    (!filter.functions.some((fn) => fn.kind === 'unitless' && fn.name !== 'opacity') ||
        !FEATURES.GECKO_FILTER_ROUNDING);

// A native Canvas attribute lives on the prototype. An own property
// (e.g. a previous write on Firefox) survives save/restore.
const supportsQuality = (ctx: CanvasRenderingContext2D): boolean =>
    'imageSmoothingQuality' in ctx && !Object.prototype.hasOwnProperty.call(ctx, 'imageSmoothingQuality');

export class CanvasRenderer {
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
    private readonly context: Context;
    private readonly options: RenderConfigurations;
    private readonly svgImages: SvgImageCache = {};
    private readonly backgroundRenderer: BackgroundRenderer;
    private readonly borderRenderer: BorderRenderer;
    private readonly borderImageRenderer: BorderImageRenderer;
    private readonly effectsRenderer: EffectsRenderer;
    private readonly textRenderer: TextRenderer;
    private readonly textClipRenderer: TextClipRenderer;
    private legacySubtree = false;
    private grayscaleScaledText = false;

    constructor(
        context: Context,
        options: RenderConfigurations,
        private readonly surfaceRoot?: ElementPaint,
        private readonly surfaceBudget: CaptureSurfaces = { pixels: 0 },
        private readonly raster: Matrix = IDENTITY_MATRIX
    ) {
        this.context = context;
        const owner = surfaceRoot && options.fontDocument ? options.fontDocument : context.resourceDocument;
        const target = createRenderTarget(owner, options, surfaceRoot ? 'surface' : 'canvas');
        this.canvas = target.canvas;
        this.ctx = target.ctx;
        // An unsupported 'high' hint must not disable the bounded image
        // and background resizer. Keep low and medium on the direct path.
        if (options.imageSmoothingQuality === 'high' && !supportsQuality(this.ctx)) {
            options = { ...options, imageSmoothingQuality: undefined };
        }
        this.options = options;
        if (surfaceRoot) this.initializeContext();

        // Initialize specialized renderers
        this.backgroundRenderer = new BackgroundRenderer({
            svgImages: this.svgImages,
            ctx: this.ctx,
            context: this.context,
            canvas: this.canvas,
            options,
            unclipped: (box) => !this.surfaceRoot && this.effectsRenderer.unclipped(box),
            budget: this.surfaceBudget
        });

        this.borderRenderer = new BorderRenderer(
            { ctx: this.ctx, budget: this.surfaceBudget },
            {
                path: (paths) => this.path(paths),
                formatPath: (paths) => this.formatPath(paths)
            }
        );

        this.borderImageRenderer = new BorderImageRenderer(this.ctx);

        this.effectsRenderer = new EffectsRenderer(
            { ctx: this.ctx, scale: options.scale },
            { path: (paths) => this.path(paths) }
        );

        this.textRenderer = new TextRenderer({
            ctx: this.ctx,
            options: { scale: options.scale, textOverflow: options.textOverflow, languages: options.languages }
        });

        this.textClipRenderer = new TextClipRenderer({
            ctx: this.ctx,
            context: this.context,
            signal: options.signal,
            imageSmoothingQuality: options.imageSmoothingQuality,
            scale: options.scale,
            textOverflow: options.textOverflow,
            languages: options.languages
        });

        this.context.logger.debug(
            `Canvas renderer initialized (${options.width}x${options.height}) with scale ${options.scale}`
        );
    }

    private positionContext(ctx: CanvasRenderingContext2D): void {
        const { scale, x, y } = this.options;
        ctx.scale(scale, scale);
        ctx.translate(-x, -y);
        if (!isIdentityMatrix(this.raster)) ctx.transform(...this.raster);
    }

    private initializeContext(): void {
        const { options } = this;
        this.positionContext(this.ctx);
        this.ctx.textBaseline = 'bottom';

        // Set image smoothing options
        if (options.imageSmoothing !== undefined) {
            this.ctx.imageSmoothingEnabled = options.imageSmoothing;
        }
        if (options.imageSmoothingQuality && supportsQuality(this.ctx)) {
            this.ctx.imageSmoothingQuality = options.imageSmoothingQuality;
        }
    }

    async renderStack(stack: StackingContext): Promise<void> {
        throwIfAborted(this.options.signal);
        const styles = stack.element.container.styles;
        if (styles.isSubtreeVisible()) {
            const filter = parseFilterChain(styles.filter);
            const hasFilter = filter !== null && filter.functions.length > 0;
            const hasMask = styles.maskImage.length > 0;
            const reflect = styles.webkitBoxReflect;
            // mix-blend-mode blends the element (background + content) as one
            // isolated group with the backdrop, so it also requires the
            // composited surface path — setting globalCompositeOperation on
            // the main canvas would blend each paint call separately and,
            // for light-coloured content (white text over multiply), erase it.
            const hasBlend = styles.mixBlendMode !== MIX_BLEND_MODE.NORMAL;
            // box-reflect draws the reflection by mirroring element-space
            // coordinates; a non-identity ancestor transform would need a
            // transformed reflection path, which is not implemented — keep
            // that rare combination on the legacy path (and say so).
            const reflectTransformed =
                reflect &&
                !isIdentityMatrix(
                    transformMatrix(stack.element.getEffects(EffectTarget.CONTENT, this.surfaceRoot), this.raster)
                );
            if (reflectTransformed) {
                this.context.logger.warn(
                    '-webkit-box-reflect under an ancestor transform is not supported; ' +
                        'the reflection is skipped for this subtree'
                );
            }
            if (
                stack.element !== this.surfaceRoot &&
                !this.legacySubtree &&
                !reflectTransformed &&
                (hasMask ||
                    reflect ||
                    hasBlend ||
                    (stack.hasBackdropReader && stack.element.container.createsRealStackingContext) ||
                    (filter !== null && (hasFilter || styles.opacity < 1)))
            ) {
                const ink = this.compositeBounds(stack.element);
                if (!ink) return this.renderStackContent(stack);
                if (!(await this.renderCompositedStack(stack, ink, filter, hasMask, reflect, hasBlend))) {
                    // The failed pass may already have painted the subtree.
                    // Retry directly, without recursively retrying its filters.
                    this.legacySubtree = true;
                    try {
                        await this.renderStackContent(stack);
                    } finally {
                        this.legacySubtree = false;
                    }
                }
                return;
            }
            await this.renderStackContent(stack);
        }
    }

    // A successful surface validates all its descendants. Reuse both valid
    // bounds and rejected subtrees during this capture, never cropped windows.
    private compositeBounds(paint: ElementPaint): Bounds | null {
        const cache = (this.surfaceBudget.bounds ??= new WeakMap());
        const cached = cache.get(paint.container);
        if (cached !== undefined) return cached;
        let ancestor = paint.parent;
        while (ancestor && ancestor !== this.surfaceRoot) {
            if (!canComposite(ancestor.container, this.surfaceBudget.markers)) return null;
            ancestor = ancestor.parent;
        }
        const ink = surfaceBounds(paint.container, cache, this.surfaceBudget.markers, paint.layerGrid);
        if (!ink || !paint.container.documentLayer?.grouped) return ink;
        const { x, y, width, height } = this.options;
        return union(ink, { left: x, top: y, width, height });
    }

    private async renderCompositedStack(
        stack: StackingContext,
        ink: Bounds,
        filter: ParsedFilter | null,
        hasMask: boolean,
        reflect: BoxReflect | null,
        hasBlend = false
    ): Promise<boolean> {
        const signal = this.options.signal;
        const container = stack.element.container;
        const effects = stack.element.getCompositeEffects(this.surfaceRoot);
        const grid = stack.element.filterOffset;
        const group = reserveGroupSurface(
            this.surfaceBudget,
            ink,
            new Bounds(this.options.x, this.options.y, this.options.width, this.options.height),
            transformMatrix(effects, this.raster),
            this.options.scale,
            filter ? filterOutset(filter, container.filterReferences) : 0,
            !!filter?.functions.some((fn) => fn.kind !== 'unitless'),
            grid && grid !== stack.element.parent?.filterOffset ? { x: grid.x, y: grid.y, box: container.bounds } : grid
        );
        if (!group) return true;
        const { bounds: surfaceWindow, scale, reserved, raster, undo } = group;
        if (!reserved) {
            this.context.logger.warn('Filter surface budget exceeded; painting this group directly');
            // Nothing has been painted yet. Smaller child surfaces can still
            // fit the shared budget, even if this isolation group cannot.
            await this.renderStackContent(stack);
            return true;
        }
        const options = {
            ...this.options,
            scale,
            canvas: undefined,
            backgroundColor: null,
            x: surfaceWindow.left,
            y: surfaceWindow.top,
            width: surfaceWindow.width,
            height: surfaceWindow.height
        };
        let bitmap: HTMLCanvasElement | undefined;
        let filtered: HTMLCanvasElement | undefined;
        let blend = hasBlend ? blendOperation(container.styles.mixBlendMode) : undefined;
        try {
            const source = new CanvasRenderer(this.context, options, stack.element, this.surfaceBudget, raster);
            bitmap = source.canvas;
            const backdrop = container.styles.backdropFilter && container.styles.isVisible();
            // Skia can blend document and single-axis overflow groups
            // directly. Applying alpha to a second bitmap first rounds
            // translucent channels twice. Masks, reflections and filters
            // can still need the intermediate bitmap.
            const { documentLayer } = container;
            const mix = documentLayer?.mix && documentLayer.bodyBackdrop;
            const directOpacity =
                !mix &&
                container.styles.opacity < 1 &&
                filter?.functions.length === 0 &&
                !hasMask &&
                !reflect &&
                !blend &&
                !backdrop &&
                !stack.hasBackdropReader &&
                (paintModel() !== 'webkit' || FEATURES.WEBKIT_SKIA) &&
                (documentLayer !== undefined ||
                    stack.element.effects.some((effect) => isClipEffect(effect) && effect.strip));
            const groupFilter =
                !directOpacity && filter && (container.styles.opacity < 1 || !canSkipFilterPass(filter))
                    ? filter
                    : undefined;
            // In Blink, a colour filter acts on the two layers separately.
            // Blending descendants and nested filters need the foreground
            // in isolation, even if this element uses normal blending.
            const separateBackdrop =
                backdrop &&
                !hasMask &&
                !reflect &&
                (groupFilter
                    ? container.styles.opacity === 1 &&
                      isBlink() &&
                      groupFilter.functions.every((fn) => fn.kind === 'unitless' && fn.name !== 'opacity')
                    : blend || (stack.hasBackdropReader && isBlink()));
            if (backdrop && !blend && !separateBackdrop) {
                this.effectsRenderer.applyEffects(effects);
                await this.drawBackdrop(stack.element, source.ctx);
            }
            // The propagated fill covers the viewport even if the laid
            // out root is shorter. Composite it once with the descendants.
            if (documentLayer?.grouped && !mix) this.paintBackground(source.ctx);
            await source.renderStackContent(stack);
            source.effectsRenderer.applyEffects([]);
            if (backdrop && blend && !separateBackdrop) {
                this.effectsRenderer.applyEffects(effects);
                const mixed = await this.blendBackdrop(source, stack.element, blend);
                if (mixed) {
                    releaseSurface(bitmap);
                    bitmap = mixed;
                    blend = undefined;
                }
            }
            if (groupFilter) {
                filtered = await renderFilterSurface(
                    bitmap,
                    groupFilter,
                    container.styles.opacity,
                    options.scale,
                    signal,
                    {
                        references: container.filterReferences,
                        origin: {
                            x: container.bounds.left - surfaceWindow.left,
                            y: container.bounds.top - surfaceWindow.top
                        }
                    }
                );
            }
            const composited = filtered ?? bitmap;
            if (hasMask && !(await source.applyMask(composited, stack.element, ink))) return true;
            if (mix) {
                // Add the uncovered share of the body before placing the
                // whole result over a translucent root. A second source-over
                // fill would count the root colour twice.
                const ctx = composited.getContext('2d');
                if (ctx) {
                    ctx.save();
                    try {
                        ctx.setTransform(1, 0, 0, 1, 0, 0);
                        ctx.globalAlpha = 1 - container.styles.opacity;
                        ctx.globalCompositeOperation = 'lighter';
                        ctx.fillStyle = asString(mix);
                        ctx.fillRect(0, 0, composited.width, composited.height);
                    } finally {
                        ctx.restore();
                    }
                }
            }
            throwIfAborted(signal);
            this.effectsRenderer.applyEffects(effects);
            // Do not change the parent until all foreground passes succeed.
            if (separateBackdrop) {
                if (blend) await this.drawBackdrop(stack.element, this.ctx, groupFilter);
                else await this.drawBehindForeground(source, stack.element, composited, groupFilter);
                throwIfAborted(signal);
            }
            if (blend || undo || directOpacity) this.ctx.save();
            try {
                // Retain the transformed clips but do not transform an
                // output-aligned bitmap a second time.
                if (undo) this.ctx.transform(...undo);
                if (blend) this.ctx.globalCompositeOperation = blend;
                if (directOpacity) this.ctx.globalAlpha *= container.styles.opacity;
                this.ctx.drawImage(
                    composited,
                    options.x,
                    options.y,
                    composited.width / options.scale,
                    composited.height / options.scale
                );
            } finally {
                if (blend || undo || directOpacity) this.ctx.restore();
            }
            if (reflect) {
                await this.drawReflection(composited, container.bounds, surfaceWindow, reflect);
            }
            return true;
        } catch (error) {
            if (!(error instanceof FilterSurfaceError)) throw error;
            this.context.logger.info(`${error.message}; using the existing renderer`);
            return false;
        } finally {
            if (bitmap) releaseSurface(bitmap);
            if (filtered) releaseSurface(filtered);
            this.surfaceBudget.pixels -= reserved;
        }
    }

    // Reuse the foreground surface. Compositing once on the parent also
    // applies antialiased clips just once along the edge of the group.
    private async drawBehindForeground(
        source: CanvasRenderer,
        paint: ElementPaint,
        foreground: HTMLCanvasElement,
        tint?: ParsedFilter
    ): Promise<void> {
        const target = foreground === source.canvas ? source.ctx : foreground.getContext('2d');
        if (!target) throw new FilterSurfaceError('Filtered foreground canvas is unavailable');
        target.save();
        try {
            if (target !== source.ctx) source.positionContext(target);
            target.globalCompositeOperation = 'destination-over';
            await this.drawBackdrop(paint, target, tint);
        } finally {
            target.restore();
        }
    }

    private drawBackdrop(paint: ElementPaint, target = this.ctx, tint?: ParsedFilter): Promise<boolean> {
        return paintBackdrop(target, this.ctx, paint, this.options, this.context, this.surfaceBudget, tint);
    }

    // Extra group effects operate on the complete blend. Use the group's
    // reserved output slot and retire the foreground before the next pass.
    private async blendBackdrop(
        source: CanvasRenderer,
        paint: ElementPaint,
        operation: GlobalCompositeOperation
    ): Promise<HTMLCanvasElement | undefined> {
        const canvas = this.context.resourceDocument.createElement('canvas');
        let complete = false;
        try {
            canvas.width = source.canvas.width;
            canvas.height = source.canvas.height;
            const ctx = canvas.getContext('2d');
            if (!ctx) return;
            source.positionContext(ctx);
            if (!(await this.drawBackdrop(paint, ctx))) return;
            throwIfAborted(this.options.signal);
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.globalCompositeOperation = operation;
            ctx.drawImage(source.canvas, 0, 0);
            ctx.globalCompositeOperation = 'source-over';
            complete = true;
            return canvas;
        } finally {
            if (!complete) releaseSurface(canvas);
        }
    }

    // Composite the finished mask once so group opacity and filters apply
    // equally to every layer, including overflow outside the border box.
    private async applyMask(surface: HTMLCanvasElement, paint: ElementPaint, ink: Bounds): Promise<boolean> {
        const { styles } = paint.container;
        const ctx = surface.getContext('2d');
        if (!ctx) return false;
        if (
            !styles.backdropFilter &&
            styles.mixBlendMode === MIX_BLEND_MODE.NORMAL &&
            isIdentityMatrix(this.raster) &&
            coversMaskSurface(paint, this.options, surface)
        )
            return true;
        const maskCanvas = this.context.resourceDocument.createElement('canvas');
        try {
            maskCanvas.width = surface.width;
            maskCanvas.height = surface.height;
            // Multiple CSS masks are composited into a software alpha
            // surface on Core Graphics. Dithering an opaque gradient
            // before source-in/out would leak the lower layer through.
            const software =
                styles.maskMode?.includes(true) ||
                (styles.maskImage.length > 1 &&
                    styles.maskImage.some(isLinearGradient) &&
                    FEATURES.WEBKIT_GRADIENT_DITHER);
            const maskCtx = software
                ? maskCanvas.getContext('2d', { willReadFrequently: true })
                : maskCanvas.getContext('2d');
            if (!maskCtx) return false;
            this.positionContext(maskCtx);
            try {
                await paintMaskLayers(
                    maskCtx,
                    styles.maskImage,
                    styles,
                    ink,
                    (url) => readCachedImage(this.context, url, 'mask-image', this.options.signal),
                    this.options.scale,
                    paint,
                    {
                        context: this.context,
                        options: this.options,
                        svgImages: this.svgImages,
                        tiles: this.surfaceBudget
                    }
                );
            } catch (error) {
                throwIfAborted(this.options.signal);
                this.context.logger.error(
                    `Error rendering mask-image: ${error instanceof Error ? error.message : error}`
                );
                // A failed or unreadable layer must not reveal the group.
                return false;
            }
            throwIfAborted(this.options.signal);
            ctx.save();
            try {
                ctx.setTransform(1, 0, 0, 1, 0, 0);
                // The filtered surface already carries the group's opacity.
                ctx.globalAlpha = 1;
                ctx.globalCompositeOperation = 'destination-in';
                ctx.drawImage(maskCanvas, 0, 0);
            } finally {
                ctx.restore();
            }
            return true;
        } finally {
            releaseSurface(maskCanvas);
        }
    }

    /**
     * Mirror the element surface in the given direction and offset, optionally
     * masked (the -webkit-box-reflect mask applies in element space, so it is
     * composited in the mirrored space where the reflection was drawn).
     */
    private async drawReflection(
        composited: HTMLCanvasElement,
        elementBounds: Bounds,
        surfaceBoundsObj: Bounds,
        reflect: BoxReflect
    ): Promise<void> {
        const scale = this.options.scale;
        const w = Math.ceil(elementBounds.width * scale);
        const h = Math.ceil(elementBounds.height * scale);
        if (w <= 0 || h <= 0) {
            return;
        }
        const reserved = reserveSurface(this.surfaceBudget, w, h);
        if (!reserved) {
            return;
        }
        let refCanvas: HTMLCanvasElement | undefined;
        let maskCanvas: HTMLCanvasElement | undefined;
        try {
            refCanvas = this.context.resourceDocument.createElement('canvas');
            refCanvas.width = w;
            refCanvas.height = h;
            const ctx = refCanvas.getContext('2d');
            if (!ctx) {
                return;
            }
            const offX = Math.round((elementBounds.left - surfaceBoundsObj.left) * scale);
            const offY = Math.round((elementBounds.top - surfaceBoundsObj.top) * scale);
            const horizontal = reflect.direction === 'left' || reflect.direction === 'right';
            ctx.save();
            try {
                if (horizontal) {
                    ctx.translate(w, 0);
                    ctx.scale(-1, 1);
                } else {
                    ctx.translate(0, h);
                    ctx.scale(1, -1);
                }
                ctx.drawImage(composited, -offX, -offY);
            } finally {
                ctx.restore();
            }

            if (reflect.mask) {
                // The mask surface must match the reflection's device-pixel
                // size (w×h here is already device scale). Painting it at CSS
                // dimensions would only cover the top-left fraction of the
                // reflection, and destination-in would erase the rest.
                maskCanvas = this.context.resourceDocument.createElement('canvas');
                maskCanvas.width = w;
                maskCanvas.height = h;
                const mctx = maskCanvas.getContext('2d');
                if (mctx) {
                    mctx.scale(scale, scale);
                    await paintMaskLayers(
                        mctx,
                        [reflect.mask],
                        {
                            maskPosition: [],
                            maskRepeat: [],
                            maskSize: []
                        },
                        { left: 0, top: 0, width: elementBounds.width, height: elementBounds.height },
                        (url) => readCachedImage(this.context, url, 'reflection mask', this.options.signal),
                        this.options.scale,
                        undefined,
                        { context: this.context, options: this.options, svgImages: this.svgImages }
                    );
                    ctx.save();
                    try {
                        if (horizontal) {
                            ctx.translate(w, 0);
                            ctx.scale(-1, 1);
                        } else {
                            ctx.translate(0, h);
                            ctx.scale(1, -1);
                        }
                        ctx.globalCompositeOperation = 'destination-in';
                        ctx.drawImage(maskCanvas, 0, 0, w, h);
                    } finally {
                        ctx.restore();
                    }
                }
            }

            const offset = reflect.offset;
            let x = elementBounds.left;
            let y = elementBounds.top;
            if (reflect.direction === 'below') y = elementBounds.top + elementBounds.height + offset;
            else if (reflect.direction === 'above') y = elementBounds.top - elementBounds.height - offset;
            else if (reflect.direction === 'right') x = elementBounds.left + elementBounds.width + offset;
            else x = elementBounds.left - elementBounds.width - offset;

            this.ctx.save();
            try {
                this.ctx.filter = 'none';
                this.ctx.drawImage(refCanvas, x, y, elementBounds.width, elementBounds.height);
            } finally {
                this.ctx.restore();
            }
        } finally {
            if (refCanvas) releaseSurface(refCanvas);
            if (maskCanvas) releaseSurface(maskCanvas);
            this.surfaceBudget.pixels -= reserved;
        }
    }

    async renderNode(paint: ElementPaint): Promise<void> {
        throwIfAborted(this.options.signal);
        if (paint.container.debugRender) {
            debugger;
        }

        if (paint.container.styles.isVisible()) {
            await this.renderNodeBackgroundAndBorders(paint);
            throwIfAborted(this.options.signal);
            await this.renderNodeContent(paint);
        }
    }

    async renderReplacedElement(
        container: ReplacedElementContainer,
        curves: BoundCurves,
        image: HTMLImageElement | HTMLCanvasElement
    ): Promise<void> {
        const { scale, imageSmoothingQuality, signal } = this.options;
        const model = paintModel();
        const matrix = model === 'gecko' ? this.ctx.getTransform() : undefined;
        const smooth = this.ctx.imageSmoothingEnabled;
        const useSampler = !smooth || !imageSmoothingQuality;
        // A curved clip or a nested zoomed surface has its own edge coverage.
        const filterOrigin =
            matrix && curves.rectangle && !this.surfaceRoot?.container.layoutZoom
                ? this.surfaceRoot?.filterOffset
                : undefined;
        const svg =
            'src' in container && 'naturalWidth' in image
                ? readSvgImage(image, container.src, 1, this.svgImages)
                : undefined;
        const webkit =
            model === 'webkit' && needsWebKitImageSizing(container, image, svg)
                ? await waitWithAbort(FEATURES.WEBKIT_IMAGE_SIZING, signal)
                : undefined;
        const placement = placeReplacedImage(
            container,
            image,
            scale,
            matrix,
            useSampler,
            filterOrigin,
            svg,
            webkit?.objectFit
        );
        if (!placement) return;
        const { box, rect, raster } = placement;
        const { left, top, width, height } = rect;
        let source: CanvasImageSource = image;
        if (svg) {
            source = await svgViewport(
                svg,
                width,
                height,
                scale,
                this.context,
                signal,
                this.options.imageTimeout,
                container.styles.objectFit !== OBJECT_FIT.FILL ? 'object' : undefined
            );
            throwIfAborted(signal);
        }
        const rounded = curves.contentBox.some(isBezierCurve);
        const { fractionalClip } = placement;
        // Layout and density sizing keep the fractional content clip.
        // The decoded-size model snaps both the image and its clip.
        const clipSizing =
            fractionalClip && !rounded
                ? (webkit ?? (await waitWithAbort(FEATURES.WEBKIT_IMAGE_SIZING, signal)))
                : undefined;
        this.ctx.save();
        try {
            if (rounded) {
                this.path(calculateContentBoxPath(curves));
                this.ctx.clip();
            } else if (
                // Gecko also clips the antialiased edge of a rotated image.
                model === 'gecko' ||
                left < box.left ||
                top < box.top ||
                left + width > box.left + box.width ||
                top + height > box.top + box.height
            ) {
                this.ctx.beginPath();
                if (fractionalClip && clipSizing && clipSizing.objectFit !== 'decoded')
                    traceFractionalClip(this.ctx, fractionalClip);
                else this.ctx.rect(box.left, box.top, box.width, box.height);
                this.ctx.clip();
            }
            if (raster && useSampler) {
                if (model === 'webkit') {
                    if (drawResampledImage(this.ctx, image, rect, box, scale, this.surfaceBudget)) return;
                } else if (!smooth) {
                    if (drawAnchoredImage(this.ctx, image, rect, scale)) return;
                } else if ('naturalWidth' in image) {
                    source =
                        (await resizeGeckoImage(
                            this.ctx,
                            image,
                            width,
                            height,
                            scale,
                            this.surfaceBudget,
                            signal,
                            matrix
                        )) ?? image;
                    if (source === image && 'sampleLeft' in rect && drawAnchoredImage(this.ctx, image, rect, scale))
                        return;
                }
            }
            this.ctx.drawImage(source, left, top, width, height);
        } finally {
            this.ctx.restore();
        }
    }

    async renderNodeContent(paint: ElementPaint): Promise<void> {
        const container = paint.container;
        const styles = container.styles;
        const replaced = 'intrinsicWidth' in container || container instanceof IFrameElementContainer;
        const marker = this.surfaceBudget.markers?.get(container);
        const form = 'value' in container && typeof container.value === 'string';
        if (!container.textNodes.length && !replaced && !form && !marker) return;

        this.effectsRenderer.applyPath(paint.getEffectPath(EffectTarget.CONTENT, this.surfaceRoot));
        if (container.textNodes.length) {
            if (
                this.grayscaleScaledText &&
                paint.scaledLayer &&
                styles.writingMode === WRITING_MODE.HORIZONTAL_TB &&
                !styles.textShadow.length &&
                !styles.webkitTextStrokeWidth &&
                this.ctx.filter === 'none'
            ) {
                // An identity filter requests grayscale glyph coverage without
                // changing the backing store or unscaled text in this capture.
                this.ctx.filter = 'opacity(1)';
                try {
                    this.textRenderer.renderTextNodes(container);
                } finally {
                    this.ctx.filter = 'none';
                }
            } else if (paint.snapTextBaseline && !this.surfaceRoot && FEATURES.WEBKIT_SKIA) {
                this.textRenderer.renderTextNodes(container, styles, true);
            } else this.textRenderer.renderTextNodes(container);
        }

        if (replaced) {
            await renderReplacedElements(
                this.ctx,
                this.context,
                this.options,
                // Nested iframe surfaces share the capture's pixel budget.
                (ctx, opts) => new CanvasRenderer(ctx, opts, undefined, this.surfaceBudget),
                container,
                paint.curves,
                styles,
                (c, cv, img) => this.renderReplacedElement(c, cv, img)
            );
        }
        if (form)
            renderFormElements(
                this.ctx,
                this.textRenderer,
                this.path.bind(this),
                container,
                styles,
                this.options.scale,
                this.surfaceBudget
            );
        if (marker) renderListMarker(this.ctx, this.textRenderer, styles, marker);
    }

    async renderStackContent(stack: StackingContext): Promise<void> {
        if (stack.element.container.debugRender) {
            debugger;
        }
        const signal = this.options.signal;
        // https://www.w3.org/TR/css-position-3/#painting-order
        // 1. the background and borders of the element forming the stacking context.
        const layer = stack.element.container.documentLayer;
        if (layer?.grouped && stack.element !== this.surfaceRoot) {
            // The group failed or exceeded the shared surface budget.
            // Keep its fill on the same direct-paint fallback as its ink.
            this.ctx.save();
            try {
                this.ctx.globalAlpha *= layer.mix ? 1 - layer.opacity : layer.opacity;
                this.paintBackground(this.ctx, layer.mix ? layer.bodyBackdrop : this.options.backgroundColor);
            } finally {
                this.ctx.restore();
            }
        }
        const visible = stack.element.container.styles.isVisible();
        if (visible) await this.renderNodeBackgroundAndBorders(stack.element);
        // 2. the child stacking contexts with negative stack levels (most negative first).
        for (const child of stack.negativeZIndex) {
            await this.renderStack(child);
        }
        // 3. For all its in-flow, non-positioned, block-level descendants in tree order:
        throwIfAborted(signal);
        if (visible) await this.renderNodeContent(stack.element);

        for (const child of stack.nonInlineLevel) {
            await this.renderNode(child);
        }
        // 4. All non-positioned floating descendants, in tree order. For each one of these,
        // treat the element as if it created a new stacking context, but any positioned descendants and descendants
        // which actually create a new stacking context should be considered part of the parent stacking context,
        // not this new one.
        for (const child of stack.nonPositionedFloats) {
            await this.renderStack(child);
        }
        // 5. the in-flow, inline-level, non-positioned descendants, including inline tables and inline blocks.
        for (const child of stack.nonPositionedInlineLevel) {
            await this.renderStack(child);
        }
        for (const child of stack.inlineLevel) {
            await this.renderNode(child);
        }
        // An inset outline covers in-flow content, including descendants.
        // Positioned descendants paint above it in their own stack.
        if (stack.outlines) {
            for (const paint of stack.outlines) {
                this.applyBoxEffects(paint, true);
                this.borderRenderer.renderOutline(paint, this.options.scale);
            }
        }
        // 6. All positioned, opacity or transform descendants, in tree order that fall into the following categories:
        //  All positioned descendants with 'z-index: auto' or 'z-index: 0', in tree order.
        //  For those with 'z-index: auto', treat the element as if it created a new stacking context,
        //  but any positioned descendants and descendants which actually create a new stacking context should be
        //  considered part of the parent stacking context, not this new one. For those with 'z-index: 0',
        //  treat the stacking context generated atomically.
        //
        //  All opacity descendants with opacity less than 1
        //
        //  All transform descendants with transform other than none
        for (const child of stack.zeroOrAutoZIndexOrTransformedOrOpacity) {
            await this.renderStack(child);
        }
        // 7. Stacking contexts formed by positioned descendants with z-indices greater than or equal to 1 in z-index
        // order (smallest first) then tree order.
        for (const child of stack.positiveZIndex) {
            await this.renderStack(child);
        }
    }

    path(paths: Path[]): void {
        createCanvasPath(this.ctx, paths);
    }

    formatPath(paths: Path[]): void {
        formatCanvasPath(this.ctx, paths);
    }

    private applyBoxEffects(paint: ElementPaint, outerInk: boolean): void {
        // Overflow clips descendants and content, never the box's own outer ink.
        if (outerInk && paint.effects.some(isClipEffect)) {
            const effects = paint.getEffects(EffectTarget.BACKGROUND_BORDERS, this.surfaceRoot);
            this.effectsRenderer.applyEffects(
                effects.filter(
                    (effect) =>
                        !isClipEffect(effect) ||
                        !paint.effects.some((local) => isClipEffect(local) && local.path === effect.path)
                )
            );
        } else {
            this.effectsRenderer.applyPath(paint.getEffectPath(EffectTarget.BACKGROUND_BORDERS, this.surfaceRoot));
        }
    }

    async renderNodeBackgroundAndBorders(paint: ElementPaint): Promise<void> {
        const { styles, controlFrame } = paint.container;
        const hasBackground = !isTransparent(styles.backgroundColor) || styles.backgroundImage.length;
        const borders = visibleBorders(styles);
        const outerInk = styles.boxShadow.length || styles.borderImageSource;
        if (!hasBackground && !controlFrame && !borders && !outerInk && !styles.backdropFilter) return;

        this.applyBoxEffects(paint, !!outerInk);
        // A descendant can read the pixels painted so far on this surface,
        // never content behind an isolated ancestor.
        if (paint !== this.surfaceRoot && styles.backdropFilter) {
            await this.drawBackdrop(paint);
        }

        if (hasBackground) {
            if (hasTextBackgroundClip(styles.backgroundClip, styles.backgroundImage.length)) {
                await this.textClipRenderer.render(paint, this.surfaceBudget);
            } else {
                await this.backgroundRenderer.renderBackground(paint.container, paint.curves, this.surfaceBudget);
            }
        }

        if (controlFrame)
            paintControlFrame(
                this.ctx,
                paint.container.controlBounds ?? paint.container.bounds,
                controlFrame,
                this.surfaceBudget
            );

        for (let i = styles.boxShadow.length - 1; i >= 0; i--) {
            const shadow = at(styles.boxShadow, i);
            await paintBoxShadow(this.ctx, paint, shadow, this.options, this.surfaceBudget, !!this.surfaceRoot);
        }

        // Render border-image if present (replaces traditional borders per CSS spec)
        if (styles.borderImageSource) {
            const source = styles.borderImageSource;
            const bounds = paint.container.bounds;
            const borderWidths: [number, number, number, number] = [
                Math.max(0, styles.borderTopWidth),
                Math.max(0, styles.borderRightWidth),
                Math.max(0, styles.borderBottomWidth),
                Math.max(0, styles.borderLeftWidth)
            ];
            const outset = resolveBorderImageOutset(styles.borderImageOutset, borderWidths);
            const area = bounds.add(-outset.left, -outset.top, outset.left + outset.right, outset.top + outset.bottom);
            let image: ImageSource | undefined;
            let generated: HTMLCanvasElement | undefined;
            if (source.type === CSSImageType.URL) {
                image = await readCachedImage(
                    this.context,
                    (source as CSSURLImage).url,
                    'border-image',
                    this.options.signal
                );
            } else if (isGradient(source)) {
                const width = Math.ceil(area.width);
                const height = Math.ceil(area.height);
                generated = rasterizeTile(this.canvas.ownerDocument, width, height, (ctx) =>
                    paintGradient(ctx, source, { left: 0, top: 0, width, height })
                );
                image = generated;
            }
            if (image) {
                try {
                    this.borderImageRenderer.renderBorderImage(
                        area,
                        image,
                        styles.borderImageSlice,
                        styles.borderImageRepeat,
                        ...borderWidths,
                        styles.borderImageWidth
                    );
                } finally {
                    if (generated) releaseSurface(generated);
                }
                return;
            }
            // If loading or rasterisation failed, CSS uses the normal borders.
        }

        if (borders) this.borderRenderer.render(paint, borders, this.options.scale);
    }

    // On Blink an opaque backing store can match the page's LCD text.
    // Gecko can expose LCD coverage on that canvas even when the page
    // uses grayscale. Only probe the opaque path for the Blink paint model.
    private opaqueTextCanvas({ hasText, hasScroller }: PaintResources): HTMLCanvasElement | undefined {
        const { scale, backgroundColor } = this.options;
        const width = Math.floor(this.options.width * scale);
        const height = Math.floor(this.options.height * scale);
        if (
            !hasText ||
            hasScroller ||
            this.options.canvas ||
            this.surfaceRoot ||
            this.surfaceBudget.pixels ||
            backgroundColor === null ||
            (backgroundColor & 255) !== 255 ||
            !reserveSurface({ pixels: 0 }, width, height) ||
            !FEATURES.SUPPORT_LCD_TEXT
        )
            return;
        const canvas = (this.options.fontDocument ?? this.context.resourceDocument).createElement('canvas');
        try {
            canvas.width = width;
            canvas.height = height;
            if (canvas.getContext('2d', { alpha: false })) return canvas;
        } catch {
            // An optional optimization may be unavailable for this size.
        }
        releaseSurface(canvas);
        return;
    }

    async render(element: ElementContainer): Promise<HTMLCanvasElement> {
        let opaque: HTMLCanvasElement | undefined;
        try {
            // Create both JS objects in the configured realm. Creating
            // the returned canvas inside an iframe would keep that frame
            // alive after removal, even after adopting the canvas back.
            const fonts = !this.options.canvas && !this.surfaceRoot && this.options.fontDocument;
            if (fonts) fonts.adoptNode(this.canvas);
            releaseImageSample(this.surfaceBudget);
            const blink = isBlink();
            const resources: PaintResources = {
                markers: [],
                grid: blink ? (this.context.blinkGrid ?? this.options.frameScale ?? 1) : this.options.scale,
                zoomedFrame: !blink && (this.options.frameScale ?? 1) !== 1,
                rasterLayer: blink && !this.options.canvas && !this.surfaceRoot ? false : undefined
            };
            const stack = parseStackingContexts(element, resources);
            if (blink && !element.documentLayer?.grouped) opaque = this.opaqueTextCanvas(resources);
            if (opaque) {
                // Keep a single full-size backing store while filters are
                // active. Copy only after the last group has released its
                // surfaces, so clearRect on the result is still transparent.
                const painter = new CanvasRenderer(
                    this.context,
                    { ...this.options, canvas: opaque },
                    undefined,
                    this.surfaceBudget
                );
                painter.grayscaleScaledText = !!resources.rasterLayer;
                await painter.paint(stack, resources.markers);
            }
            if (!this.options.canvas && !this.surfaceRoot) {
                sizeCanvas(this.canvas, this.options);
                if (opaque) this.ctx.drawImage(opaque, 0, 0);
                this.initializeContext();
            }
            if (!opaque) await this.paint(stack, resources.markers);
            if (fonts) this.context.resourceDocument.adoptNode(this.canvas);
            return this.canvas;
        } catch (error) {
            // Failed captures have no returned canvas. Release only our backing
            // store; a canvas supplied by the caller remains caller-owned.
            if (!this.options.canvas) releaseSurface(this.canvas);
            throw error;
        } finally {
            releaseImageSample(this.surfaceBudget);
            this.surfaceBudget.maskPatterns?.clear();
            if (opaque) releaseSurface(opaque);
        }
    }

    private paintBackground(ctx: CanvasRenderingContext2D, backgroundColor = this.options.backgroundColor): void {
        const { x, y, width, height } = this.options;
        if (!backgroundColor) return;
        ctx.fillStyle = asString(backgroundColor);
        ctx.fillRect(x, y, width, height);
    }

    private async paint(stack: StackingContext, items: ElementPaint[]): Promise<void> {
        const external = this.options.canvas && !this.surfaceRoot;
        // A caller-defined lang property is not part of native Canvas state.
        const custom = external && 'lang' in this.ctx && Object.hasOwn(this.ctx, 'lang') ? this.ctx : null;
        const language = custom?.lang;
        if (external) this.ctx.save();
        try {
            if (external) this.initializeContext();
            if (this.options.backgroundColor) {
                const layer = stack.element.container.documentLayer;
                if (!layer?.grouped || layer.bodyBackdrop) this.paintBackground(this.ctx);
                if (layer?.bodyBackdrop && !layer.mix) {
                    this.paintBackground(this.ctx, layer.bodyBackdrop);
                }
            }

            if (items.length) {
                await measureListMarkers(
                    this.ctx,
                    this.context,
                    this.textRenderer,
                    items,
                    (this.surfaceBudget.markers ??= new WeakMap()),
                    this.options.scale,
                    this.options.signal
                );
            }

            await this.renderStack(stack);
            throwIfAborted(this.options.signal);
        } finally {
            this.effectsRenderer.applyEffects([]);
            this.options.languages?.release();
            if (external) this.ctx.restore();
            if (custom && custom.lang !== language) custom.lang = language;
        }
    }
}
