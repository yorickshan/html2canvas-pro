/**
 * Background Renderer
 *
 * Handles rendering of element backgrounds including:
 * - Background colors
 * - Background images (URL)
 * - Linear gradients
 * - Radial gradients
 * - Background patterns and repeats
 */

import { Context } from '../../core/context';
import { Bounds } from '../../css/layout/bounds';
import { at } from '../../core/util';
import { ElementContainer } from '../../dom/element-container';
import { Path } from '../path';
import { CSSImageType, CSSGradientImage, CSSURLImage, isGradient } from '../../css/types/image';
import { calculateBackgroundRendering, getBackgroundValueForIndex } from '../background';
import { asString, isTransparent } from '../../css/types/color-utilities';
import { IMAGE_RENDERING } from '../../css/property-descriptors/image-rendering';
import { BACKGROUND_REPEAT } from '../../css/property-descriptors/background-repeat';
import { createCanvasPath } from './canvas-path';
import { BACKGROUND_CLIP } from '../../css/property-descriptors/background-clip';
import { BoundCurves, calculateBorderBoxPath, calculateContentBoxPath, calculatePaddingBoxPath } from '../bound-curves';
import { MAX_SURFACE_PIXELS, reserveSurface, SurfaceBudget } from './surface-bounds';
import { releaseSurface } from './filter-surface';
import { isSolidGradient, paintGradient } from './gradient-rasterizer';
import { LRUMap } from '../../core/lru-map';
import { PATTERN_CACHE_MAX } from '../../core/constants';
import { createTilePattern, hasTileSize, imageTileScale, repeatMode } from './tile-pattern';

// A full cache should retain at most one surface budget of tile pixels.
const MAX_CACHED_TILE_PIXELS = MAX_SURFACE_PIXELS / PATTERN_CACHE_MAX;

/**
 * Dependencies required for BackgroundRenderer
 */
export interface BackgroundRendererDependencies {
    ctx: CanvasRenderingContext2D;
    context: Context;
    canvas: HTMLCanvasElement;
    options: {
        width: number;
        height: number;
        scale: number;
    };
}

/**
 * Background Renderer
 *
 * Specialized renderer for element backgrounds.
 * Extracted from CanvasRenderer to improve code organization and maintainability.
 */
export class BackgroundRenderer {
    private readonly ctx: CanvasRenderingContext2D;
    private readonly context: Context;
    private readonly canvas: HTMLCanvasElement;
    private readonly scale: number;

    /**
     * Instance-level LRU cache for background-image patterns.
     * CanvasPatterns are tied to the rendering context and must not be
     * shared across different render passes. This cache lives for the
     * duration of one html2canvas() call.
     */
    private readonly patternCache = new LRUMap<string, CanvasPattern>(PATTERN_CACHE_MAX);

    constructor(deps: BackgroundRendererDependencies) {
        this.ctx = deps.ctx;
        this.context = deps.context;
        this.canvas = deps.canvas;
        this.scale = deps.options.scale;
    }

    async renderBackground(container: ElementContainer, curves: BoundCurves, budget: SurfaceBudget): Promise<void> {
        const { styles, bounds } = container;
        const hasBlend =
            styles.backgroundImage.length > 0 &&
            (styles.backgroundImage.length > 1 || !isTransparent(styles.backgroundColor)) &&
            styles.backgroundBlendMode.some((mode) => mode !== 'normal');
        if (!hasBlend) return this.paintBackground(container, curves);

        // Background layers blend only with this element's other layers and
        // colour. The page behind transparent regions must stay out of the mix.
        const scale = this.scale;
        const width = Math.ceil(bounds.width * scale);
        const height = Math.ceil(bounds.height * scale);
        const reserved = reserveSurface(budget, width, height);
        if (reserved) {
            let canvas: HTMLCanvasElement | undefined;
            try {
                canvas = this.canvas.ownerDocument.createElement('canvas');
                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d');
                if (ctx) {
                    ctx.scale(scale, scale);
                    ctx.translate(-bounds.left, -bounds.top);
                    ctx.imageSmoothingEnabled = this.ctx.imageSmoothingEnabled;
                    ctx.imageSmoothingQuality = this.ctx.imageSmoothingQuality;
                    const renderer = new BackgroundRenderer({
                        ctx,
                        canvas,
                        context: this.context,
                        options: { width, height, scale }
                    });
                    await renderer.paintBackground(container, curves);
                    this.ctx.drawImage(canvas, bounds.left, bounds.top, width / scale, height / scale);
                    return;
                }
            } finally {
                if (canvas) releaseSurface(canvas);
                budget.pixels -= reserved;
            }
        }
        // Keep the background visible when an isolated surface is unavailable.
        await this.paintBackground(container, curves, false);
    }

    private async paintBackground(container: ElementContainer, curves: BoundCurves, blend = true): Promise<void> {
        const { backgroundImage, backgroundClip, backgroundColor } = container.styles;
        const separateClips = backgroundImage.length > 1 && backgroundClip.length > 1;
        const colorClip = getBackgroundValueForIndex(backgroundClip, Math.max(0, backgroundImage.length - 1));
        this.ctx.save();
        try {
            // Most elements have a single clip shared by the colour and all images.
            if (!separateClips || !isTransparent(backgroundColor)) {
                this.path(calculateBackgroundCurvedPaintingArea(colorClip, curves));
                if (!separateClips) this.ctx.clip();
                if (!isTransparent(backgroundColor)) {
                    this.ctx.fillStyle = asString(backgroundColor);
                    this.ctx.fill();
                }
            }
            if (backgroundImage.length) {
                await this.renderBackgroundImage(container, separateClips ? curves : undefined, blend);
            }
        } finally {
            this.ctx.restore();
        }
    }

    async renderBackgroundImage(container: ElementContainer, curves?: BoundCurves, blend = true): Promise<void> {
        const {
            backgroundImage: images,
            backgroundBlendMode: modes,
            backgroundClip,
            backgroundColor
        } = container.styles;
        // Paint back to front, indexing every property in CSS declaration order.
        for (let index = images.length - 1; index >= 0; index--) {
            const backgroundImage = at(images, index);
            if (backgroundImage.type === CSSImageType.NONE) continue;
            const hasBackdrop = index < images.length - 1 || !isTransparent(backgroundColor);
            const mode = blend && hasBackdrop && modes.length ? getBackgroundValueForIndex(modes, index) : 'normal';
            const save = !!curves || mode !== 'normal';
            if (save) this.ctx.save();
            try {
                if (curves) {
                    this.path(
                        calculateBackgroundCurvedPaintingArea(getBackgroundValueForIndex(backgroundClip, index), curves)
                    );
                    this.ctx.clip();
                }
                if (mode !== 'normal') this.ctx.globalCompositeOperation = mode;
                if (backgroundImage.type === CSSImageType.URL) {
                    await this.renderBackgroundURLImage(container, backgroundImage as CSSURLImage, index);
                } else if (isGradient(backgroundImage)) {
                    this.renderGradient(container, backgroundImage, index);
                }
            } finally {
                if (save) this.ctx.restore();
            }
        }
    }

    /**
     * Render a URL-based background image
     */
    private async renderBackgroundURLImage(
        container: ElementContainer,
        backgroundImage: CSSURLImage,
        index: number
    ): Promise<void> {
        let image;
        const url = backgroundImage.url;
        try {
            image = await this.context.cache.match(url);
        } catch (e) {
            // Load failures are reported to onError once, by the cache; this
            // catch adds the usage context to the log only.
            this.context.logger.error(`Error loading background-image ${url}`);
        }

        if (image) {
            const imageWidth = isNaN(image.width) || image.width === 0 ? 1 : image.width;
            const imageHeight = isNaN(image.height) || image.height === 0 ? 1 : image.height;
            const density = backgroundImage.resolution ?? 1;
            const [path, x, y, width, height, { repeat, gap }] = calculateBackgroundRendering(container, index, [
                imageWidth / density,
                imageHeight / density,
                imageWidth / imageHeight
            ]);

            if (!hasTileSize(width, height)) return;
            const mode = repeatMode(repeat);
            const rendering = container.styles.imageRendering;
            if (mode === 'no-repeat') {
                // The enclosing background clip is already in place. Draw
                // the full source directly at output resolution.
                this.ctx.save();
                try {
                    this.configureSmoothing(this.ctx, rendering);
                    this.ctx.drawImage(image, x, y, width, height);
                } finally {
                    this.ctx.restore();
                }
                return;
            }
            const pattern = this.backgroundPattern(
                container.bounds,
                width,
                height,
                mode,
                `url|${url}|${rendering}`,
                (tile) => {
                    this.configureSmoothing(tile, rendering);
                    tile.drawImage(image, 0, 0, imageWidth, imageHeight, 0, 0, width, height);
                },
                imageTileScale(this.scale, width, height, imageWidth, imageHeight),
                gap
            );
            if (pattern) this.renderRepeat(path, pattern, x, y);
        }
    }

    private renderGradient(container: ElementContainer, image: CSSGradientImage, index: number): void {
        const [path, left, top, width, height, { repeat, gap }] = calculateBackgroundRendering(container, index, [
            null,
            null,
            null
        ]);
        if (!hasTileSize(width, height)) return;
        const hasGap = gap[0] > 0 || gap[1] > 0;
        const tiled =
            repeat !== BACKGROUND_REPEAT.NO_REPEAT &&
            (width < container.bounds.width ||
                height < container.bounds.height ||
                left !== container.bounds.left ||
                top !== container.bounds.top);

        // Reuse common linear gradients and tiles. A full-size radial,
        // repeating or conic gradient can be drawn directly at output scale.
        if (
            (!hasGap && isSolidGradient(image)) ||
            (!tiled &&
                (image.type !== CSSImageType.LINEAR_GRADIENT ||
                    width * height * this.scale * this.scale > MAX_CACHED_TILE_PIXELS))
        ) {
            this.path(path);
            paintGradient(this.ctx, image, { left, top, width, height }, true);
            return;
        }

        const pattern = this.backgroundPattern(
            container.bounds,
            width,
            height,
            'repeat',
            image,
            (ctx) => paintGradient(ctx, image, { left: 0, top: 0, width, height }),
            undefined,
            gap
        );
        if (pattern) this.renderRepeat(path, pattern, left, top);
    }

    private backgroundPattern(
        bounds: Bounds,
        width: number,
        height: number,
        mode: string,
        source: string | CSSGradientImage,
        paint: (tile: CanvasRenderingContext2D) => void,
        pixelRatio = Math.max(1, this.scale),
        [gapX, gapY]: [number, number] = [0, 0]
    ): CanvasPattern | undefined {
        // A tile spanning the entire axis only needs one resampling pass.
        // Paint at its CSS size into a pixel-aligned bitmap. Smaller tiles
        // retain their fractional period so the error cannot accumulate.
        const w = width >= 1 && width >= bounds.width ? Math.round(width * pixelRatio) / pixelRatio : width + gapX;
        const h = height >= 1 && height >= bounds.height ? Math.round(height * pixelRatio) / pixelRatio : height + gapY;
        if (w * h * pixelRatio * pixelRatio > MAX_CACHED_TILE_PIXELS) {
            return createTilePattern(this.ctx, this.canvas.ownerDocument, w, h, mode, paint, pixelRatio);
        }
        const id = typeof source === 'string' ? source : JSON.stringify(source);
        const key = `${id}|${mode}|${width}x${height}|${w}x${h}`;
        const cached = this.patternCache.get(key);
        if (cached) return cached;
        const pattern = createTilePattern(this.ctx, this.canvas.ownerDocument, w, h, mode, paint, pixelRatio);
        if (pattern) this.patternCache.set(key, pattern);
        return pattern;
    }

    /**
     * Render a repeating pattern with offset
     *
     * @param path - Path to fill
     * @param pattern - Canvas pattern or gradient
     * @param offsetX - X offset for pattern
     * @param offsetY - Y offset for pattern
     */
    private renderRepeat(
        path: Path[],
        pattern: CanvasPattern | CanvasGradient,
        offsetX: number,
        offsetY: number
    ): void {
        this.path(path);
        this.ctx.fillStyle = pattern;
        this.ctx.translate(offsetX, offsetY);
        try {
            this.ctx.fill();
        } finally {
            this.ctx.translate(-offsetX, -offsetY);
        }
    }

    private configureSmoothing(ctx: CanvasRenderingContext2D, imageRendering: IMAGE_RENDERING): void {
        // Apply image smoothing based on CSS image-rendering property
        if (imageRendering === IMAGE_RENDERING.PIXELATED || imageRendering === IMAGE_RENDERING.CRISP_EDGES) {
            this.context.logger.debug(`Disabling image smoothing for background image due to CSS image-rendering`);
            ctx.imageSmoothingEnabled = false;
        } else if (imageRendering === IMAGE_RENDERING.SMOOTH) {
            this.context.logger.debug(
                `Enabling image smoothing for background image due to CSS image-rendering: smooth`
            );
            ctx.imageSmoothingEnabled = true;
        } else {
            // AUTO: inherit from main renderer context
            ctx.imageSmoothingEnabled = this.ctx.imageSmoothingEnabled;
        }

        // Inherit quality setting
        if (this.ctx.imageSmoothingQuality) {
            ctx.imageSmoothingQuality = this.ctx.imageSmoothingQuality;
        }
    }

    /**
     * Create a canvas path from path array
     *
     * @param paths - Array of path points
     */
    private path(paths: Path[]): void {
        createCanvasPath(this.ctx, paths);
    }
}

const calculateBackgroundCurvedPaintingArea = (clip: BACKGROUND_CLIP, curves: BoundCurves): Path[] => {
    switch (clip) {
        case BACKGROUND_CLIP.BORDER_BOX:
            return calculateBorderBoxPath(curves);
        case BACKGROUND_CLIP.CONTENT_BOX:
            return calculateContentBoxPath(curves);
        case BACKGROUND_CLIP.PADDING_BOX:
        default:
            return calculatePaddingBoxPath(curves);
    }
};
