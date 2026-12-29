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
import { FEATURES } from '../../core/features';
import { isBlink, isGecko, isWebKit, paintModel } from '../../core/paint-model';
import { isSVG } from '../../core/image-loader';
import {
    emptySvgViewport,
    needsSvgTile,
    prepareSvgTile,
    readSvgImage,
    svgViewport,
    type SvgImageCache
} from './svg-image';
import { readCachedImage, type ImageSource } from './image-resource';
import { throwIfAborted, waitWithAbort } from '../../core/abort-helper';
import { Bounds } from '../../css/layout/bounds';
import { at } from '../../core/util';
import { ElementContainer } from '../../dom/element-container';
import { Path } from '../path';
import { hasBorder, type Box } from '../box-sizing';
import { CSSImageType, CSSGradientImage, CSSURLImage, type ICSSImage, isGradient } from '../../css/types/image-types';
import {
    attachmentAt,
    blendsBackgrounds,
    calculateBackgroundPaintingArea,
    calculateBackgroundRendering,
    getBackgroundValueForIndex,
    imageDensity,
    isAutoSize,
    isBoxFit,
    isContainSize,
    positionSingleBitmap,
    type PositionedImage,
    TileLayout
} from '../background';
import { asString, isTransparent } from '../../css/types/color-utilities';
import { IMAGE_RENDERING } from '../../css/property-descriptors/image-rendering';
import { BACKGROUND_REPEAT } from '../../css/property-descriptors/background-repeat';
import { appendRoundRect, createCanvasPath } from './canvas-path';
import { BACKGROUND_CLIP } from '../../css/property-descriptors/background-clip';
import { CLIP_PATH_TYPE } from '../../css/property-descriptors/clip-path';
import { TokenType } from '../../css/syntax/token-types';
import { BoundCurves, calculateBackgroundCurvedPaintingArea } from '../bound-curves';
import {
    MAX_SURFACE_SIDE,
    releaseImageSample,
    releaseSurface,
    reserveSurface,
    type SurfaceBudget
} from './surface-budget';
import {
    type GradientCache,
    isSolidGradient,
    paintGradient,
    resolveGradientTile,
    canSampleRadialRepeat
} from './gradient-rasterizer';
import { LRUMap } from '../../core/lru-map';
import { MAX_CACHED_TILE_PIXELS, PATTERN_CACHE_MAX, WEBKIT_CPU_PIXELS } from '../../core/constants';
import {
    createImagePattern,
    createPaddedPattern,
    createTilePattern,
    hasTileSize,
    imageTileScale,
    repeatMode,
    tileEdge
} from './tile-pattern';
import { drawAnchoredImage, drawResampledImage, resizeGeckoImage } from './replaced-image';
import { webKitGradientPattern } from './webkit-gradient';

const isURLImage = (image: ICSSImage | undefined): image is CSSURLImage => image?.type === CSSImageType.URL;

// Borders and effects use the same fractional path as the background.
const needsFractionalPath = ({ controlBounds, styles }: ElementContainer): boolean =>
    Boolean(
        controlBounds ||
        hasBorder(styles) ||
        styles.boxShadow?.length ||
        styles.filter ||
        styles.backdropFilter ||
        styles.clip ||
        styles.clipPath?.type
    );

const plainBitmap = (container: ElementContainer): boolean =>
    !needsFractionalPath(container) && !container.styles.maskImage?.length && !blendsBackgrounds(container.styles);

// A destination centre lands on a texel boundary when (2*i+1)*source
// is divisible by 2*target. This can occur only if source contains more
// factors of two than target. Compare the lowest set bits of the bounded
// pixel counts to exclude those ties without walking the tile.
const untiedReduction = (source: number, target: number): boolean =>
    Number.isInteger(target) && source > target && (source & -source) <= (target & -target);

const isPowerOfTwo = (period: number): boolean =>
    Number.isInteger(period) && period > 0 && (period & (period - 1)) === 0;

const isHalfPixel = (offset: number): boolean => Math.abs(offset - Math.round(offset)) === 0.5;

type RepeatSample = PositionedImage & { tied?: boolean };

const nearestRepeat = (
    layout: ReturnType<typeof calculateBackgroundRendering>,
    image: HTMLImageElement,
    container: ElementContainer,
    index: number,
    scale: number,
    matrix: DOMMatrixReadOnly | undefined
): RepeatSample | undefined => {
    const { x, y, width, height, pattern } = layout;
    const w = width * scale;
    const h = height * scale;
    // A 1x1 device tile is a solid colour. A transformed pattern can
    // change the selected texel from one copy to the next in Gecko.
    if (
        (w === 1 && h === 1) ||
        !matrix ||
        matrix.a !== scale ||
        matrix.d !== scale ||
        matrix.b ||
        matrix.c ||
        !Number.isInteger(x * scale + matrix.e) ||
        !Number.isInteger(y * scale + matrix.f)
    )
        return;

    const untiedX = untiedReduction(image.width, w);
    const untiedY = untiedReduction(image.height, h);
    if (!untiedX || !untiedY) {
        // The pre-scaled tile takes the preceding texel at a boundary.
        // Moving the origin by half a source pixel matches that choice
        // only if every sample along the tied axis lands on a boundary.
        // With a power-of-two period this follows from the tie itself.
        // Other periods can drift across a long CSS repeat.
        if (!pattern?.prescale || (!untiedX && !isPowerOfTwo(w)) || (!untiedY && !isPowerOfTwo(h))) return;

        // The only odd power of two is a single row or column. It can
        // share the snapped grid when both axes have uniform ties.
        // A half-pixel anchor can duplicate a sample at the seam, but
        // in a one-pixel direction its neighbour is the same texel.
        if (
            (w % 2 !== 0 || h % 2 !== 0) &&
            (untiedX ||
                untiedY ||
                (w !== 1 && isHalfPixel(pattern.x * scale)) ||
                (h !== 1 && isHalfPixel(pattern.y * scale)))
        )
            return;
        return {
            x: Math.round(pattern.x * scale) / scale + (untiedX ? 0 : width / (2 * image.width)),
            y: Math.round(pattern.y * scale) / scale + (untiedY ? 0 : height / (2 * image.height)),
            width,
            height,
            tied: true
        };
    }
    if (pattern) return pattern;
    // Interior percentages require a resolved sample anchor.
    const aligned = getBackgroundValueForIndex(container.styles.backgroundPosition, index).every(
        (p) =>
            p.type === TokenType.DIMENSION_TOKEN ||
            (p.type === TokenType.PERCENTAGE_TOKEN && (p.number === 0 || p.number === 100))
    );
    return aligned ? layout : undefined;
};

// Skia paints full ovals with a different rasterizer. Normalising
// oversized CSS radii can leave either axis one ULP short of half.
const isOval = (rx: number, ry: number, radii: BoundCurves['radii']): boolean =>
    (isBlink() || FEATURES.WEBKIT_SKIA) &&
    radii.every(([x, y]) => Math.abs(x - rx) <= rx * Number.EPSILON && Math.abs(y - ry) <= ry * Number.EPSILON);

/**
 * Dependencies required for BackgroundRenderer
 */
export interface BackgroundRendererDependencies {
    ctx: CanvasRenderingContext2D;
    context: Context;
    canvas: HTMLCanvasElement;
    budget?: SurfaceBudget;
    svgImages?: SvgImageCache;
    unclipped?: (box: Box) => boolean;
    options: {
        width: number;
        height: number;
        scale: number;
        signal?: AbortSignal;
        imageTimeout?: number;
        imageSmoothingQuality?: ImageSmoothingQuality;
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
    private readonly options: BackgroundRendererDependencies['options'];
    private readonly budget?: SurfaceBudget;
    private readonly unclipped?: BackgroundRendererDependencies['unclipped'];

    /**
     * Instance-level LRU cache for background-image patterns.
     * CanvasPatterns are tied to the rendering context and must not be
     * shared across different render passes. This cache lives for the
     * duration of one html2canvas() call.
     */
    private readonly patternCache = new LRUMap<string, CanvasPattern | null>(PATTERN_CACHE_MAX);
    private readonly gradientCache: GradientCache = {};
    // The first getContext() fixes the sampler for the canvas lifetime.
    // Keep separate empty canvases even after releasing their bitmaps.
    private gradientTile?: HTMLCanvasElement;
    private softwareTile?: HTMLCanvasElement;
    // A failed transfer or a second use of the same ramp favours patterns.
    private transferTile?: OffscreenCanvas | null;
    private gradientKey?: { image: CSSGradientImage; key: string };
    private readonly svgImages: SvgImageCache;
    private imageIds?: WeakMap<ImageSource, number>;
    private nextImageId = 0;

    constructor(deps: BackgroundRendererDependencies) {
        this.ctx = deps.ctx;
        this.context = deps.context;
        this.canvas = deps.canvas;
        this.options = deps.options;
        this.budget = deps.budget;
        this.svgImages = deps.svgImages ?? {};
        this.unclipped = deps.unclipped;
    }

    async renderBackground(container: ElementContainer, curves: BoundCurves, budget: SurfaceBudget): Promise<void> {
        const { styles, bounds } = container;
        // Filling and clipping the same path twice attenuates antialiased
        // edges. Masked groups still need coverage at the mask boundary.
        if (
            !container.backgroundScroll &&
            !styles.backgroundImage.length &&
            styles.backgroundClip[0] === BACKGROUND_CLIP.BORDER_BOX &&
            !styles.maskImage.length
        ) {
            if (curves.rectangle) {
                const { left, top, width, height } = curves.rectangle;
                this.ctx.fillStyle = asString(styles.backgroundColor);
                this.ctx.fillRect(left, top, width, height);
                return;
            }
            if (this.geckoDeviceBox(container, curves, 'fill')) return;
        }
        if (!blendsBackgrounds(styles)) return this.paintBackground(container, curves);

        // Background layers blend only with this element's other layers and
        // colour. The page behind transparent regions must stay out of the mix.
        const { scale } = this.options;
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
                        svgImages: this.svgImages,
                        budget,
                        options: { ...this.options, width, height, scale }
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

    // On accelerated WebKit Skia a solid ellipse can have very different
    // edge coverage from CSS. Rasterize just the shape, only when a 1:1
    // copy can preserve every device pixel and the tile fits our cache.
    private paintEllipseTile(box: Box, color: number): boolean {
        const { ctx, budget, canvas } = this;
        if (!budget || canvas.width * canvas.height <= WEBKIT_CPU_PIXELS) return false;
        const m = ctx.getTransform();
        if (m.b || m.c) return false;
        const x = box.left * m.a + m.e;
        const y = box.top * m.d + m.f;
        const w = box.width * m.a;
        const h = box.height * m.d;
        if (w * h > MAX_CACHED_TILE_PIXELS || ![x, y, w, h].every(Number.isInteger)) return false;
        const key = `oval|${color}|${w}x${h}`;
        let tile = this.patternCache.get(key);
        if (!tile) {
            const reserved = reserveSurface(budget, w, h);
            if (!reserved) return false;
            try {
                tile = createTilePattern(
                    ctx,
                    canvas.ownerDocument,
                    w,
                    h,
                    'no-repeat',
                    (target) => {
                        target.fillStyle = asString(color);
                        target.ellipse(w / 2, h / 2, w / 2, h / 2, 0, 0, 2 * Math.PI);
                        target.fill();
                    },
                    1,
                    { settings: { willReadFrequently: true } }
                );
                if (!tile) return false;
                this.patternCache.set(key, tile);
            } catch {
                return false;
            } finally {
                budget.pixels -= reserved;
            }
        }
        ctx.setTransform(1, 0, 0, 1, x, y);
        ctx.fillStyle = tile;
        ctx.fillRect(0, 0, w, h);
        return true;
    }

    // A local layer is clipped twice, first to the scrollable painting
    // area and then to the stationary rounded edge of the scrollport.
    private localPath(container: ElementContainer, curves: BoundCurves, clip: BACKGROUND_CLIP, scroll: Bounds): void {
        // Blink and WebKit keep a rounded content clip at the element's
        // own corners. Gecko moves it and omits the bottom padding.
        const content = clip === BACKGROUND_CLIP.CONTENT_BOX;
        if (content && !isGecko() && curves.radii.some(([x, y]) => x > 0 && y > 0)) {
            this.path(calculateBackgroundCurvedPaintingArea(clip, curves));
            return;
        }
        const box = calculateBackgroundPaintingArea(clip, container, scroll);
        const bottom =
            content && isGecko()
                ? scroll.top + scroll.height - container.styles.borderBottomWidth
                : box.top + box.height;
        this.ctx.beginPath();
        this.ctx.rect(box.left, box.top, Math.max(0, box.width), Math.max(0, bottom - box.top));
        this.ctx.clip();
        this.path(calculateBackgroundCurvedPaintingArea(BACKGROUND_CLIP.PADDING_BOX, curves));
    }

    async paintBackground(
        container: ElementContainer,
        curves: BoundCurves,
        blend = true,
        paintText?: (index?: number) => Promise<void>
    ): Promise<void> {
        const { backgroundImage, backgroundClip, backgroundColor } = container.styles;
        const scroll = container.backgroundScroll;
        const separateClips = !!scroll || (backgroundImage.length > 1 && backgroundClip.length > 1);
        const last = Math.max(0, backgroundImage.length - 1);
        const colorClip = getBackgroundValueForIndex(backgroundClip, last);
        this.ctx.save();
        try {
            // A rectangular repeating texture already has its own paint
            // bounds. Avoid multiplying the same fractional edge by a
            // second clip. Fixed and local layers can draw an unclipped tile.
            if (
                container.blinkGrid &&
                curves.rectangle &&
                backgroundImage.length === 1 &&
                !separateClips &&
                colorClip === BACKGROUND_CLIP.BORDER_BOX &&
                isTransparent(backgroundColor) &&
                !container.layoutZoom &&
                !container.paintOffset &&
                attachmentAt(container, 0) === 'scroll'
            ) {
                const image = at(backgroundImage, 0);
                const repeat = container.styles.backgroundRepeat[0];
                if (isURLImage(image) && typeof repeat === 'number' && repeat !== BACKGROUND_REPEAT.NO_REPEAT) {
                    await this.renderBackgroundURLImage(container, image, 0, curves.rectangle);
                    return;
                }
            }

            // Most elements have a single clip shared by the colour and all images.
            if (paintText && colorClip === BACKGROUND_CLIP.TEXT) {
                if (!isTransparent(backgroundColor)) await paintText();
            } else if (scroll && attachmentAt(container, last) === 'local') {
                if (!isTransparent(backgroundColor)) {
                    this.ctx.save();
                    try {
                        this.localPath(container, curves, colorClip, scroll);
                        this.ctx.fillStyle = asString(backgroundColor);
                        this.ctx.fill();
                    } finally {
                        this.ctx.restore();
                    }
                }
            } else if (!separateClips || !isTransparent(backgroundColor)) {
                const rounded = colorClip === BACKGROUND_CLIP.BORDER_BOX && curves.rounded;
                if (rounded) {
                    const ctx = this.ctx;
                    const rx = rounded.width / 2;
                    const ry = rounded.height / 2;
                    ctx.beginPath();
                    if (isOval(rx, ry, curves.radii)) {
                        if (
                            !backgroundImage.length &&
                            FEATURES.WEBKIT_SKIA &&
                            this.paintEllipseTile(rounded, backgroundColor)
                        )
                            return;
                        ctx.ellipse(rounded.left + rx, rounded.top + ry, rx, ry, 0, 0, 2 * Math.PI);
                    } else appendRoundRect(ctx, rounded, curves.radii);
                    ctx.closePath();
                } else if (
                    colorClip !== BACKGROUND_CLIP.BORDER_BOX ||
                    !this.geckoDeviceBox(container, curves, 'clip')
                ) {
                    this.path(calculateBackgroundCurvedPaintingArea(colorClip, curves));
                }
                // Large canvases can lose antialiasing on clip(). WebKit
                // normally clips more accurately, but its software path
                // can also drop coverage at the 16K raster boundary.
                if (rounded && backgroundImage.length === 1 && isTransparent(backgroundColor)) {
                    const image = at(backgroundImage, 0);
                    if (
                        isGradient(image) &&
                        (!isWebKit() || this.canvas.width >= 16384 || this.canvas.height >= 16384)
                    ) {
                        const painting = this.renderGradient(container, image, 0, curves);
                        if (painting) await painting;
                        return;
                    }
                }
                // Filling a solid rounded path already covers the edge once.
                // Clipping to that same path would multiply its antialiasing.
                if (!separateClips && (!rounded || backgroundImage.length)) this.ctx.clip();
                if (!isTransparent(backgroundColor)) {
                    this.ctx.fillStyle = asString(backgroundColor);
                    this.ctx.fill();
                }
            }
            if (backgroundImage.length) {
                if (
                    backgroundImage.length === 1 &&
                    !separateClips &&
                    curves.rectangle &&
                    colorClip === BACKGROUND_CLIP.BORDER_BOX &&
                    isTransparent(backgroundColor) &&
                    this.patternCache.size >= PATTERN_CACHE_MAX
                ) {
                    const image = at(backgroundImage, 0);
                    if (isGradient(image)) {
                        const painting = this.renderGradient(container, image, 0, curves);
                        if (painting) await painting;
                        return;
                    }
                }
                await this.renderBackgroundImage(container, separateClips ? curves : undefined, blend, paintText);
            }
        } finally {
            this.ctx.restore();
        }
    }

    async renderBackgroundImage(
        container: ElementContainer,
        curves?: BoundCurves,
        blend = true,
        paintText?: (index: number) => Promise<void>
    ): Promise<void> {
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
                if (mode !== 'normal') this.ctx.globalCompositeOperation = mode;
                if (curves) {
                    const clip = getBackgroundValueForIndex(backgroundClip, index);
                    if (paintText && clip === BACKGROUND_CLIP.TEXT) {
                        await paintText(index);
                        continue;
                    }
                    const scroll = container.backgroundScroll;
                    if (scroll && attachmentAt(container, index) === 'local')
                        this.localPath(container, curves, clip, scroll);
                    else this.path(calculateBackgroundCurvedPaintingArea(clip, curves));
                    this.ctx.clip();
                }
                const painting = this.paintImageLayer(container, index);
                if (painting) await painting;
            } finally {
                if (save) this.ctx.restore();
            }
        }
    }

    paintImageLayer(container: ElementContainer, index: number): void | Promise<void> {
        const image = at(container.styles.backgroundImage, index);
        if (isURLImage(image)) {
            return this.renderBackgroundURLImage(container, image, index);
        } else if (isGradient(image)) {
            return this.renderGradient(container, image, index);
        }
    }

    /**
     * Render a URL-based background image
     */
    private async renderBackgroundURLImage(
        container: ElementContainer,
        backgroundImage: CSSURLImage,
        index: number,
        clip?: Box
    ): Promise<void> {
        const { scale, signal, imageSmoothingQuality } = this.options;
        const { url } = backgroundImage;
        const image = await readCachedImage(this.context, url, 'background-image', signal);
        throwIfAborted(signal);
        if (!image) return;
        const imageWidth = image.width || 1;
        const imageHeight = image.height || 1;
        const density = imageDensity(backgroundImage, 'background');
        const model = paintModel();
        const bitmap = 'naturalWidth' in image && !isSVG(url) ? image : undefined;
        const intrinsic: [number, number, number] = [
            imageWidth / density,
            imageHeight / density,
            imageWidth / imageHeight
        ];
        if (model === 'blink' && bitmap?.naturalWidth && bitmap.naturalHeight) {
            const imageBox = positionSingleBitmap(container, index, intrinsic, bitmap);
            if (imageBox) return this.drawSingleImage(container, imageBox, bitmap);
        }
        const svg = !bitmap && 'naturalWidth' in image ? readSvgImage(image, url, density, this.svgImages) : undefined;
        if (svg && needsSvgTile(svg, getBackgroundValueForIndex(container.styles.backgroundSize, index), scale))
            await prepareSvgTile(svg, signal);
        const rendering = container.styles.imageRendering;
        const smooth =
            rendering === IMAGE_RENDERING.SMOOTH ||
            (rendering === IMAGE_RENDERING.AUTO && this.ctx.imageSmoothingEnabled);
        let bitmapTransform: DOMMatrixReadOnly | undefined;
        let checkFullTile = false;
        let nearestPattern = false;
        if (model === 'gecko' && bitmap?.naturalWidth && bitmap.naturalHeight) {
            const mode = getBackgroundValueForIndex(container.styles.backgroundRepeat, index);
            const size = getBackgroundValueForIndex(container.styles.backgroundSize, index);
            checkFullTile =
                (mode === BACKGROUND_REPEAT.REPEAT || mode === BACKGROUND_REPEAT.NO_REPEAT) &&
                isBoxFit(size) &&
                smooth &&
                !imageSmoothingQuality &&
                density === 1 &&
                plainBitmap(container);
            nearestPattern = !smooth && mode === BACKGROUND_REPEAT.REPEAT && Number.isInteger(scale);
            if (checkFullTile || nearestPattern || mode === BACKGROUND_REPEAT.NO_REPEAT || isContainSize(size))
                bitmapTransform = this.ctx.getTransform();
        }
        const layout = calculateBackgroundRendering(
            container,
            index,
            svg?.tileSize ?? svg?.size ?? intrinsic,
            scale,
            bitmapTransform,
            checkFullTile,
            nearestPattern
        );
        if (
            emptySvgViewport(image, url, density, layout.emptyViewport) &&
            (layout.emptyViewport || isAutoSize(getBackgroundValueForIndex(container.styles.backgroundSize, index)))
        )
            return;
        const { projected } = layout;
        const { path, x, y, width, height, repeat, gapX, gapY } = layout;
        const spaced = gapX > 0 || gapY > 0;
        if (!hasTileSize(width, height)) return;
        // A one-axis repeat may run past the box on its other axis.
        // Clip it there and let the repeated axis fill through that clip.
        if (
            clip &&
            (path[0].x < clip.left ||
                path[0].y < clip.top ||
                path[2].x > clip.left + clip.width ||
                path[2].y > clip.top + clip.height)
        ) {
            this.ctx.beginPath();
            this.ctx.rect(clip.left, clip.top, clip.width, clip.height);
            this.ctx.clip();
            const [tl, tr, br, bl] = path;
            if (repeat !== BACKGROUND_REPEAT.REPEAT_Y) {
                tl.x = bl.x = Math.floor(tl.x);
                tr.x = br.x = Math.ceil(br.x);
            }
            if (repeat !== BACKGROUND_REPEAT.REPEAT_X) {
                tl.y = tr.y = Math.floor(tl.y);
                bl.y = br.y = Math.ceil(br.y);
            }
        }
        const mode = repeatMode(repeat);
        const single = repeat === BACKGROUND_REPEAT.NO_REPEAT || layout.direct;
        if (
            model === 'webkit' &&
            !single &&
            !spaced &&
            bitmap?.naturalWidth &&
            smooth &&
            !imageSmoothingQuality &&
            (width * scale > imageWidth || height * scale > imageHeight) &&
            Number.isInteger(width * scale) &&
            Number.isInteger(height * scale) &&
            imageWidth * imageHeight <= MAX_CACHED_TILE_PIXELS &&
            this.budget &&
            FEATURES.WEBKIT_SKIA &&
            this.renderPaddedTile(container, layout, bitmap, this.budget)
        )
            return;
        // Gecko's drawImage can interpolate reduced tiles even with
        // smoothing disabled. Sample the original repeating pattern on
        // the aligned device grid, sharing the existing texture cache.
        let sample: RepeatSample | undefined = smooth && !imageSmoothingQuality ? layout.pattern : undefined;
        if (
            // 'round' can also resolve to a gapless repeat after layout.
            model === 'gecko' &&
            !smooth &&
            !single &&
            !spaced &&
            repeat === BACKGROUND_REPEAT.REPEAT &&
            bitmap &&
            // Preserve the source crop of a resized cache entry.
            bitmap.naturalWidth === imageWidth &&
            bitmap.naturalHeight === imageHeight &&
            Number.isInteger(scale)
        )
            sample = nearestRepeat(layout, bitmap, container, index, scale, bitmapTransform ?? this.ctx.getTransform());
        if (
            sample &&
            bitmap &&
            density === 1 &&
            imageWidth * imageHeight <= MAX_CACHED_TILE_PIXELS &&
            plainBitmap(container)
        ) {
            // Probe only for a texture we can actually use. If a clip or
            // blocked readback makes the grid uncertain, keep the tile path.
            let sourceGrid: boolean | undefined = true;
            if (layout.pattern?.prescale)
                sourceGrid = this.unclipped?.(container.bounds)
                    ? await waitWithAbort(FEATURES.SAMPLES_ACROSS_TILES, signal)
                    : undefined;
            if (sourceGrid && sample.tied) {
                // On the source grid the unsnapped anchor selects the
                // boundary texel. Keep both pattern ratios exact so the
                // choice cannot drift across distant repetitions.
                sample = isPowerOfTwo(imageWidth) && isPowerOfTwo(imageHeight) ? layout.pattern : undefined;
            }
            if (sourceGrid !== undefined && sample) {
                const key = `repeat|${this.sourceId(bitmap)}|${sample.width}x${sample.height}`;
                let direct = this.patternCache.get(key);
                if (!direct) {
                    direct = this.scaledPattern(
                        bitmap,
                        'repeat',
                        sample.width / imageWidth,
                        sample.height / imageHeight
                    );
                    if (direct) this.patternCache.set(key, direct);
                }
                if (direct) {
                    const snap = !sourceGrid && !sample.tied;
                    const x = snap ? Math.round(sample.x * scale) / scale : sample.x;
                    const y = snap ? Math.round(sample.y * scale) / scale : sample.y;
                    return this.renderRepeat(path, direct, x, y, rendering);
                }
            }
        }
        let ratio = Math.max(1, scale);
        // Decoded SVG dimensions do not limit vector detail.
        if (!svg && !single && !spaced && (model === 'blink' || (model === 'gecko' && bitmap))) {
            const source = imageTileScale(scale, width, height, imageWidth, imageHeight);
            // Small two-axis Gecko patterns interpolate across the source
            // edges. For dense or one-axis repeats check the actual backend.
            if (
                source < ratio &&
                (model === 'blink' ||
                    (repeat === BACKGROUND_REPEAT.REPEAT &&
                        container.bounds.width < 5 * width &&
                        container.bounds.height < 5 * height) ||
                    (smooth && (await waitWithAbort(FEATURES.SAMPLES_ACROSS_TILES, signal))))
            ) {
                ratio = source;
            }
        }
        const tile = single ? undefined : this.lookupTile(container.bounds, layout, mode, image, ratio, rendering);
        if (tile?.cached) {
            this.renderRepeat(path, tile.cached, x, y, rendering);
            return;
        }

        const resizable = bitmap && smooth && !imageSmoothingQuality;
        const downsample = resizable && imageWidth > width * scale && imageHeight > height * scale;
        // Use the same bounded high-quality resizer, cancellation and cleanup
        // as <img>. A cached tile can be painted without resizing again.
        const resized =
            model === 'gecko' && resizable && (single || downsample) && this.budget
                ? await resizeGeckoImage(
                      this.ctx,
                      bitmap,
                      projected?.width ?? width,
                      projected?.height ?? height,
                      scale,
                      this.budget,
                      signal,
                      single ? (bitmapTransform ?? this.ctx.getTransform()) : undefined
                  )
                : undefined;
        const source = svg
            ? await svgViewport(svg, width, height, scale, this.context, signal, this.options.imageTimeout, 'tile')
            : (resized ?? image);
        throwIfAborted(signal);
        if (!tile) {
            const sampler = model === 'webkit' && !imageSmoothingQuality ? bitmap : undefined;
            const rect =
                projected && bitmap
                    ? projected.sample(resized?.width ?? bitmap.naturalWidth, resized?.height ?? bitmap.naturalHeight)
                    : layout;
            // A shifted sample can expose a transparent strip on a full
            // tile. Crops, masks and blended layers need their original
            // edge coverage.
            const clamp =
                smooth &&
                projected?.inside &&
                (rect.x !== projected.left || rect.y !== projected.top) &&
                plainBitmap(container);
            return this.drawSingleImage(container, rect, source, sampler, !smooth || clamp ? projected : undefined);
        }
        // On Blink a single-axis pattern samples transparent pixels across
        // the edge when enlarged. The path already limits the exposed axis.
        const enlarged =
            (repeat === BACKGROUND_REPEAT.REPEAT_X && height * scale > imageHeight) ||
            (repeat === BACKGROUND_REPEAT.REPEAT_Y && width * scale > imageWidth);
        const patternMode = model === 'blink' && enlarged && bitmap?.naturalWidth ? 'repeat' : mode;
        let pattern: CanvasPattern | undefined;
        if (
            model === 'blink' &&
            !spaced &&
            bitmap &&
            bitmap.naturalWidth &&
            imageWidth * imageHeight <= MAX_CACHED_TILE_PIXELS &&
            (width < container.bounds.width || height < container.bounds.height)
        ) {
            // Sample a repeated raster once, including across tile edges.
            pattern = this.scaledPattern(bitmap, patternMode, width / imageWidth, height / imageHeight);
        }
        if (!pattern) this.releaseSoftwareTile();
        pattern ??= createTilePattern(
            this.ctx,
            this.canvas.ownerDocument,
            tile.w,
            tile.h,
            patternMode,
            (target) => {
                this.configureSmoothing(target, rendering);
                if (model === 'webkit' && downsample && !FEATURES.WEBKIT_SKIA) target.imageSmoothingQuality = 'high';
                // A browser's default bitmap dimensions are not a source
                // crop for a dimensionless SVG. Sample the entire vector.
                if (svg && (source !== image || (svg.size[0] === null && svg.size[1] === null))) {
                    target.drawImage(source, 0, 0, width, height);
                    return;
                }
                target.drawImage(
                    source,
                    0,
                    0,
                    resized?.width ?? imageWidth,
                    resized?.height ?? imageHeight,
                    0,
                    0,
                    width,
                    height
                );
            },
            ratio,
            // WebKit's CPU sampler matches CSS bitmap interpolation at
            // device scale. Gradients retain their native precision.
            {
                spaced,
                // Blink rasterizes a repeated SVG on the nearest device
                // grid. The pattern transform keeps the exact CSS period.
                roundToNearest: model === 'blink' && !!svg,
                settings: model === 'webkit' && bitmap ? { willReadFrequently: true } : undefined
            }
        );
        if (!pattern) return;
        if (tile.key) this.patternCache.set(tile.key, pattern);
        this.renderRepeat(path, pattern, x, y, rendering);
    }

    // Paint the box or build a clipping path in the device grid. The
    // current path survives restore(), but the identity transform must not.
    private geckoDeviceBox(container: ElementContainer, curves: BoundCurves, mode: 'fill' | 'clip'): boolean {
        if (!isGecko()) return false;
        const { styles, bounds } = container;
        if (mode === 'clip') {
            const image = styles.backgroundImage[0];
            if (
                styles.backgroundImage.length !== 1 ||
                !isURLImage(image) ||
                isSVG(image.url) ||
                !isTransparent(styles.backgroundColor) ||
                styles.backgroundRepeat[0] !== BACKGROUND_REPEAT.NO_REPEAT ||
                attachmentAt(container, 0) !== 'scroll' ||
                container.layoutZoom ||
                container.backgroundScroll ||
                styles.maskImage?.length
            )
                return false;
        }
        if (needsFractionalPath(container) || curves.radii.some(([x, y]) => x || y)) return false;
        const ctx = this.ctx;
        const matrix = ctx.getTransform();
        const { a, b, c, d, e, f } = matrix;
        const zero = (n: number) => Math.abs(n) < 1e-12;
        if (!(zero(b) && zero(c)) && !(zero(a) && zero(d))) return false;
        // Unlike fills, reversed and rotated bitmaps retain fractional coverage.
        if (mode === 'clip' && (!(a > 0 && d > 0) || !zero(b) || !zero(c))) return false;
        const { left, top, width, height } = bounds;
        const right = left + width;
        const bottom = top + height;
        // Match the float precision of the rasterizer at half-pixel ties.
        const edge = (n: number) => Math.round(Math.fround(n));
        const x0 = edge(a * left + c * top + e);
        const y0 = edge(b * left + d * top + f);
        const x1 = edge(a * right + c * bottom + e);
        const y1 = edge(b * right + d * bottom + f);
        if (x0 === x1 || y0 === y1) return false;
        ctx.save();
        try {
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            if (mode === 'clip') {
                ctx.beginPath();
                ctx.rect(x0, y0, x1 - x0, y1 - y0);
            } else {
                ctx.fillStyle = asString(styles.backgroundColor);
                ctx.fillRect(Math.min(x0, x1), Math.min(y0, y1), Math.abs(x1 - x0), Math.abs(y1 - y0));
            }
            return true;
        } finally {
            ctx.restore();
        }
    }

    private renderPaddedTile(
        container: ElementContainer,
        layout: ReturnType<typeof calculateBackgroundRendering>,
        bitmap: HTMLImageElement,
        budget: SurfaceBudget
    ): boolean {
        const { width, height, path, x, y } = layout;
        const { scale } = this.options;
        const rendering = container.styles.imageRendering;
        const h = tileEdge(x, width, bitmap.width, path[0].x, path[2].x, scale);
        const v = tileEdge(y, height, bitmap.height, path[0].y, path[2].y, scale);
        if (!(h.wrap || v.wrap || h.extra || v.extra)) return false;
        // Include both edge modes and the exposed part of the final
        // tile in the key. The next layer may have a different clip.
        const sampled = { ...layout, gapX: h.extra, gapY: v.extra };
        const tile = this.lookupTile(container.bounds, sampled, `edge-${h.wrap}-${v.wrap}`, bitmap, scale, rendering);
        const pattern =
            tile.cached ??
            createPaddedPattern(this.ctx, this.canvas.ownerDocument, bitmap, width, height, h, v, scale, budget);
        if (!pattern) return false;
        if (!tile.cached && tile.key) this.patternCache.set(tile.key, pattern);
        this.renderRepeat(path, pattern, h.origin, v.origin, rendering);
        return true;
    }

    private drawSingleImage(
        container: ElementContainer,
        { x: left, y: top, width, height, crop }: PositionedImage,
        source: CanvasImageSource,
        sampler?: HTMLImageElement,
        projected?: Box
    ): void {
        this.ctx.save();
        try {
            this.configureSmoothing(this.ctx, container.styles.imageRendering);
            // Share the image sampler. With smoothing off, Gecko needs
            // a pattern only for reductions on both axes.
            if (
                projected &&
                'naturalWidth' in source &&
                (this.ctx.imageSmoothingEnabled ||
                    (source.naturalWidth > projected.width * this.options.scale &&
                        source.naturalHeight > projected.height * this.options.scale)) &&
                drawAnchoredImage(
                    this.ctx,
                    source,
                    { left: projected.left, top: projected.top, width, height, sampleLeft: left, sampleTop: top },
                    this.options.scale,
                    'background'
                )
            )
                return;
            if (
                sampler &&
                this.budget &&
                drawResampledImage(
                    this.ctx,
                    sampler,
                    { left, top, width, height },
                    container.bounds,
                    this.options.scale,
                    this.budget
                )
            )
                return;
            if (crop && 'naturalWidth' in source) {
                const m = this.ctx.getTransform();
                const scale = this.options.scale;
                // A partial image starting at a fractional output pixel can
                // lose that pixel to a hard drawImage edge. When the box
                // crops both ends, let its clip own coverage instead.
                const fractionalCrop =
                    !container.paintOffset &&
                    ((crop.left > 0 &&
                        crop.left + crop.width < source.naturalWidth &&
                        (!Number.isInteger(left * scale) || !Number.isInteger(width * scale))) ||
                        (crop.top > 0 &&
                            crop.top + crop.height < source.naturalHeight &&
                            (!Number.isInteger(top * scale) || !Number.isInteger(height * scale)))) &&
                    plainBitmap(container);
                // For a transformed texture, a tight crop can lose the
                // neighbouring texels needed at a filtered edge. Keep the
                // full image when fewer than two source samples (rounded) fall
                // into a device pixel on either axis.
                if (
                    (fractionalCrop || m.b || m.c || Math.abs(m.a) !== scale || Math.abs(m.d) !== scale) &&
                    (crop.width < 1.5 * width * Math.hypot(m.a, m.b) ||
                        crop.height < 1.5 * height * Math.hypot(m.c, m.d))
                ) {
                    const sx = width / crop.width;
                    const sy = height / crop.height;
                    this.ctx.drawImage(
                        source,
                        left - crop.left * sx,
                        top - crop.top * sy,
                        source.naturalWidth * sx,
                        source.naturalHeight * sy
                    );
                } else {
                    this.ctx.drawImage(source, crop.left, crop.top, crop.width, crop.height, left, top, width, height);
                }
                return;
            }

            this.ctx.drawImage(source, left, top, width, height);
        } finally {
            this.ctx.restore();
        }
    }

    private renderGradient(
        container: ElementContainer,
        image: CSSGradientImage,
        index: number,
        curves?: BoundCurves
    ): void | Promise<void> {
        const rounded = curves?.rounded;
        const layout = calculateBackgroundRendering(container, index, [null, null, null], this.options.scale);
        const { x: left, y: top, width, height, repeat, gapX, gapY } = layout;
        const spaced = gapX > 0 || gapY > 0;
        if (!hasTileSize(width, height)) return;
        let path: Path[] | undefined = layout.path;
        if (rounded) {
            // On a non-repeating axis a smaller tile must still stop at
            // its positioned edge, even when the other axis repeats.
            const [start, , end] = layout.path;
            if (
                repeat === BACKGROUND_REPEAT.REPEAT ||
                (start.x <= rounded.left &&
                    start.y <= rounded.top &&
                    end.x >= rounded.left + rounded.width &&
                    end.y >= rounded.top + rounded.height)
            ) {
                path = undefined;
            } else {
                this.ctx.clip();
            }
        }
        const tiled =
            repeat !== BACKGROUND_REPEAT.NO_REPEAT &&
            (width < container.bounds.width ||
                height < container.bounds.height ||
                left !== container.bounds.left ||
                top !== container.bounds.top);

        image = resolveGradientTile(
            image,
            layout,
            !tiled && width <= container.bounds.width && height <= container.bounds.height
        );

        // Reuse linear gradients and small aligned software ramps. Other
        // single gradients can be drawn directly at output resolution.
        const ratio = Math.max(1, this.options.scale);
        const single = !tiled && !spaced;
        const direct =
            layout.direct ||
            (!spaced && isSolidGradient(image)) ||
            (!tiled && width * height * this.options.scale * this.options.scale > MAX_CACHED_TILE_PIXELS);
        const software = !direct && single && this.useSoftwareRamp(container, image, layout, ratio);
        if (!direct && (tiled || image.type === CSSImageType.LINEAR_GRADIENT || software)) {
            const tile = this.lookupTile(container.bounds, layout, software ? 'software' : 'repeat', image, ratio);
            // A second use means the page may reuse the other ramps as
            // well. Avoid a transfer followed by a snapshot for every pair.
            if (tile.cached === null) this.transferTile = null;
            if (
                software &&
                curves?.rectangle &&
                this.patternCache.size >= PATTERN_CACHE_MAX &&
                tile.key &&
                tile.cached === undefined &&
                this.transferRamp(image, container.bounds, ratio)
            ) {
                // A null entry marks a first use. On the second use admit
                // a reusable pattern, with the same LRU limit as before.
                this.patternCache.set(tile.key, null);
                return;
            }
            if (!tile.cached) this.releaseSoftwareTile(software ? this.softwareTile : undefined);
            const draw = (native?: CanvasPattern) => {
                const pattern =
                    tile.cached ??
                    native ??
                    createTilePattern(
                        this.ctx,
                        this.canvas.ownerDocument,
                        tile.w,
                        tile.h,
                        'repeat',
                        (ctx) =>
                            paintGradient(ctx, image, { left: 0, top: 0, width, height }, false, undefined, software),
                        ratio,
                        software
                            ? {
                                  canvas: (this.softwareTile ??= this.canvas.ownerDocument.createElement('canvas')),
                                  settings: { willReadFrequently: true },
                                  // High-cardinality ramps quickly displace one another.
                                  // Only hold a bitmap once the pattern cache fills.
                                  reuse: this.patternCache.size >= PATTERN_CACHE_MAX ? this.budget : undefined
                              }
                            : {
                                  spaced,
                                  canvas: (this.gradientTile ??= this.canvas.ownerDocument.createElement('canvas'))
                              }
                    );

                if (pattern) {
                    if (!tile.cached && tile.key) this.patternCache.set(tile.key, pattern);
                    this.renderRepeat(path, pattern, left, top);
                    return true;
                }
                return false;
            };
            if (spaced && !tile.cached) {
                const pending = webKitGradientPattern(this.ctx, this.context, this.options, image, layout, ratio);
                if (pending)
                    return pending.then((pattern) => {
                        throwIfAborted(this.options.signal);
                        draw(pattern);
                    });
            }
            // A single tile needs no pattern. Keep the gradient visible
            // when an extra context or pattern cannot be allocated.
            if (draw() || !single) return;
        }
        if (path) this.path(path);
        paintGradient(this.ctx, image, { left, top, width, height }, true, this.gradientCache);
    }

    // Avoid a pattern snapshot for each distinct Core Graphics gradient.
    // The transferred bitmap is the only live tile when we draw it.
    private transferRamp(image: CSSGradientImage, bounds: Box, ratio: number): boolean {
        const { ctx, budget } = this;
        const Surface = this.canvas.ownerDocument.defaultView?.OffscreenCanvas;
        if (
            !budget ||
            budget.sample?.source ||
            this.transferTile === null ||
            !Surface?.prototype?.transferToImageBitmap ||
            ctx.globalAlpha !== 1 ||
            ctx.globalCompositeOperation !== 'source-over' ||
            (ctx.filter && ctx.filter !== 'none') ||
            !this.unclipped?.(bounds)
        )
            return false;
        const { left, top, width, height } = bounds;
        const w = width * ratio;
        const h = height * ratio;
        const reserved = reserveSurface(budget, w, h);
        if (!reserved) return false;

        let bitmap: ImageBitmap | undefined;
        try {
            let canvas: OffscreenCanvas | undefined;
            try {
                canvas = this.transferTile ??= new Surface(0, 0);
                canvas.width = w;
                canvas.height = h;
                const tile = canvas.getContext('2d', { willReadFrequently: true });
                if (!tile) {
                    this.transferTile = null;
                    return false;
                }
                if (ratio !== 1) tile.scale(ratio, ratio);
                paintGradient(tile, image, { left: 0, top: 0, width, height }, false, undefined, true);
                bitmap = canvas.transferToImageBitmap();
            } catch {
                this.transferTile = null;
                return false;
            } finally {
                if (canvas) canvas.width = canvas.height = 0;
            }
            ctx.drawImage(bitmap, left, top, width, height);
            return true;
        } finally {
            budget.pixels -= reserved;
            bitmap?.close();
        }
    }

    // Do not keep a second backing store when another background needs a tile.
    private releaseSoftwareTile(next?: HTMLCanvasElement): void {
        const budget = this.budget;
        if (budget?.sample?.source === null && budget.sample.bitmap !== next) releaseImageSample(budget);
    }

    // On WebKit with Core Graphics the software sampler matches a single
    // CSS ramp and avoids a GPU readback per pattern. Repeated, resampled
    // or composited tiles can have different edge coverage.
    private useSoftwareRamp(
        { styles, bounds }: ElementContainer,
        image: CSSGradientImage,
        { x, y, width, height }: TileLayout,
        ratio: number
    ): boolean {
        if (
            !isWebKit() ||
            FEATURES.WEBKIT_SKIA ||
            (image.type === CSSImageType.LINEAR_GRADIENT
                ? image.line
                : image.type !== CSSImageType.REPEATING_RADIAL_GRADIENT) ||
            image.interpolation ||
            styles.backgroundImage.length !== 1 ||
            styles.clipPath?.type !== CLIP_PATH_TYPE.NONE ||
            styles.opacity < 1 ||
            styles.maskImage?.length ||
            styles.filter ||
            x !== bounds.left ||
            y !== bounds.top ||
            width !== bounds.width ||
            height !== bounds.height
        )
            return false;

        const m = this.ctx.getTransform();
        if (
            m.b ||
            m.c ||
            m.a !== ratio ||
            m.d !== ratio ||
            !Number.isInteger(x * ratio + m.e) ||
            !Number.isInteger(y * ratio + m.f) ||
            !Number.isInteger(width * ratio) ||
            !Number.isInteger(height * ratio)
        )
            return false;

        if (image.type === CSSImageType.REPEATING_RADIAL_GRADIENT)
            return Math.max(width, height) * ratio <= MAX_SURFACE_SIDE && canSampleRadialRepeat(image, bounds);
        // Preserve the interpolation path for extended and sampled stops.
        return image.stops.every(
            ({ oklab, hint, stop }) =>
                !oklab &&
                !hint &&
                (!stop || (stop.type === TokenType.PERCENTAGE_TOKEN && stop.number >= 0 && stop.number <= 100))
        );
    }

    // A shared cache can return a new image for the same URL. Using the
    // resource identity also keeps long data URLs out of the pattern keys.
    private sourceId(source: ImageSource | CSSGradientImage): string | number {
        if ('stops' in source) {
            // Equal gradients can come from different layer lists. Keep
            // structural matching without serializing every repeated tile.
            if (this.gradientKey?.image !== source) this.gradientKey = { image: source, key: JSON.stringify(source) };
            return this.gradientKey.key;
        }
        const ids = (this.imageIds ??= new WeakMap());
        let id = ids.get(source);
        if (id === undefined) ids.set(source, (id = this.nextImageId++));
        return id;
    }

    private scaledPattern(image: HTMLImageElement, mode: string, a: number, d: number): CanvasPattern | undefined {
        const pattern = createImagePattern(this.ctx, image, mode);
        if (!pattern?.setTransform) return;
        try {
            pattern.setTransform({ a, d });
            return pattern;
        } catch {
            // A backend can support canvas patterns but reject a transform
            // on an image pattern. Retry through the existing tile path.
            return;
        }
    }

    private lookupTile(
        bounds: Bounds,
        { width, height, gapX, gapY }: TileLayout,
        mode: string,
        source: ImageSource | CSSGradientImage,
        pixelRatio: number,
        rendering?: IMAGE_RENDERING
    ) {
        // A tile spanning the entire axis only needs one resampling pass.
        // Paint at its CSS size into a pixel-aligned bitmap. Smaller tiles
        // retain their fractional period so the error cannot accumulate.
        const w = gapX
            ? width + gapX
            : width >= 1 && width >= bounds.width
              ? Math.round(width * pixelRatio) / pixelRatio
              : width;
        const h = gapY
            ? height + gapY
            : height >= 1 && height >= bounds.height
              ? Math.round(height * pixelRatio) / pixelRatio
              : height;
        if (w * h * pixelRatio * pixelRatio > MAX_CACHED_TILE_PIXELS) return { w, h };
        const key = `${this.sourceId(source)}|${rendering}|${mode}|${width}x${height}|${w}x${h}|${pixelRatio}`;
        return { w, h, key, cached: this.patternCache.get(key) };
    }

    private renderRepeat(
        path: Path[] | undefined,
        pattern: CanvasPattern | CanvasGradient,
        offsetX: number,
        offsetY: number,
        rendering?: IMAGE_RENDERING
    ): void {
        if (path) this.path(path);
        this.ctx.fillStyle = pattern;
        const smooth = this.ctx.imageSmoothingEnabled;
        this.ctx.translate(offsetX, offsetY);
        try {
            if (rendering !== undefined && rendering !== IMAGE_RENDERING.AUTO)
                this.configureSmoothing(this.ctx, rendering);
            this.ctx.fill();
        } finally {
            if (this.ctx.imageSmoothingEnabled !== smooth) this.ctx.imageSmoothingEnabled = smooth;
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
