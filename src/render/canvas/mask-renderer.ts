/**
 * Mask Renderer
 *
 * Paints CSS mask-image layers into a mask surface (alpha mask) which the
 * caller composites onto the element surface via `destination-in`.
 *
 * The origin determines tile sizes and positions. The clip determines
 * how far the mask paints, including repeated pixels outside the origin.
 *
 * Composite back to front. Each source meets the combined layers below
 * it. The bottom layer has no destination, so its operator is ignored.
 */

import { MAX_SURFACE_PIXELS, MAX_SURFACE_SIDE } from '../../core/constants';
import { releaseSurface } from './surface-budget';
import { throwIfAborted } from '../../core/abort-helper';
import type { Context } from '../../core/context';
import {
    emptySvgViewport,
    needsSvgTile,
    prepareSvgTile,
    readSvgImage,
    svgViewport,
    type SvgImageCache,
    type SvgImage
} from './svg-image';
import {
    CSSImageType,
    CSSURLImage,
    ICSSImage,
    isGradient,
    isLinearGradient,
    type CSSGradientImage
} from '../../css/types/image-types';
import { isCalcWithPercentage, LengthPercentageTuple, ZERO_LENGTH } from '../../css/types/length-percentage';
import { BACKGROUND_REPEAT, BackgroundRepeat } from '../../css/property-descriptors/background-repeat';
import { BackgroundSizeInfo } from '../../css/property-descriptors/background-size';
import { BACKGROUND_CLIP } from '../../css/property-descriptors/background-clip';
import type { ElementPaint } from '../stacking-context';
import { createCanvasPath } from './canvas-path';
import { calculateBackgroundCurvedPaintingArea } from '../bound-curves';
import { isBezierCurve } from '../bezier-curve';
import { snapBox, type Box } from '../box-sizing';
import type { ImageSource } from './image-resource';
import type { MaskOrigin, MaskClip, MaskComposite, MaskMode } from '../../css/property-descriptors/mask';
import { at } from '../../core/util';
import { isBlink, paintModel } from '../../core/paint-model';
import { asAlphaGradient, luminanceToAlpha, paintLuminanceLayer } from './mask-luminance';
import { isSolidGradient, paintGradient, resolveGradientTile } from './gradient-rasterizer';
import { webKitGradientPattern, type MaskPatterns } from './webkit-gradient';
import {
    calculateBackgroundPaintingArea,
    calculateTileLayout,
    tileOrigin,
    getBackgroundValueForIndex,
    imageDensity,
    isAutoSize,
    type TileLayout
} from '../background';
import {
    createImagePattern,
    createTilePattern,
    hasTileSize,
    imageTileScale,
    rasterizeTile,
    repeatMode
} from './tile-pattern';

/**
 * CSS layer lists cycle: a single mask-size applies to every mask-image
 * layer, so index access must wrap instead of throwing.
 */
const valueForIndex = <T>(values: T[], index: number): T | undefined =>
    values.length ? getBackgroundValueForIndex(values, index) : undefined;

export interface MaskLayerStyles {
    maskPosition: LengthPercentageTuple[];
    maskRepeat: BackgroundRepeat;
    maskComposite?: MaskComposite;
    maskMode?: MaskMode;
    maskOrigin?: MaskOrigin;
    maskClip?: MaskClip;
    maskSize: BackgroundSizeInfo[][];
}

// A solid alpha mask has no effect when its one opaque tile covers
// the complete surface. Keep the group isolated for opacity and clips.
export const coversMaskSurface = (
    paint: ElementPaint,
    { x, y, scale }: { x: number; y: number; scale: number },
    surface: HTMLCanvasElement
): boolean => {
    const { styles, bounds } = paint.container;
    const layer = styles.maskImage[0];
    if (!layer || styles.maskImage.length !== 1 || !isLinearGradient(layer) || !paint.curves.rectangle) return false;
    if (
        bounds.left !== x ||
        bounds.top !== y ||
        surface.width !== bounds.width * scale ||
        surface.height !== bounds.height * scale ||
        !hasTileSize(surface.width, surface.height)
    )
        return false;

    return (
        !styles.maskMode?.[0] &&
        (styles.maskOrigin?.[0] ?? BACKGROUND_CLIP.BORDER_BOX) === BACKGROUND_CLIP.BORDER_BOX &&
        (styles.maskClip?.[0] ?? BACKGROUND_CLIP.BORDER_BOX) === BACKGROUND_CLIP.BORDER_BOX &&
        (styles.maskRepeat[0] ?? BACKGROUND_REPEAT.REPEAT) === BACKGROUND_REPEAT.REPEAT &&
        !styles.maskSize[0]?.some((size) => !('value' in size) || size.value !== 'auto') &&
        !styles.maskPosition[0]?.some((value) => value.number !== 0 || isCalcWithPercentage(value)) &&
        isSolidGradient(layer) &&
        (at(layer.stops, 0).color & 255) === 255
    );
};

export type MaskArea = Box;
export type MaskImageSource = ImageSource;

interface MaskResources {
    context: Context;
    options: { signal?: AbortSignal; imageTimeout?: number };
    svgImages: SvgImageCache;
    tiles?: MaskPatterns;
}

interface MaskGroup {
    styles: MaskLayerStyles;
    ink: MaskArea;
    scale: number;
    paint?: ElementPaint;
    bottom: number;
}

// A failed layer leaves the initially transparent mask untouched in Blink.
// Gecko suppresses the entire group, including mixed "none". WebKit skips
// failed downloads but suppresses masks whose URL cannot be resolved.
const suppressMask = (layer: ICSSImage, canvas: HTMLCanvasElement): boolean => {
    const model = paintModel();
    if (model !== 'webkit' || layer.type !== CSSImageType.URL) return model === 'gecko';
    try {
        // Computed URLs already have their base applied. Foreign and opaque
        // blob origins cannot establish a readable mask after load failure.
        const url = new URL((layer as CSSURLImage).url);
        return (
            url.protocol === 'blob:' && (url.origin === 'null' || url.origin !== canvas.ownerDocument?.location?.origin)
        );
    } catch {
        return true;
    }
};

/** The mask surface shares the element transform. Reflection masks use a local rectangle. */
export const paintMaskLayers = async (
    ctx: CanvasRenderingContext2D,
    layers: ICSSImage[],
    styles: MaskLayerStyles,
    area: MaskArea,
    matchImage: (url: string) => Promise<MaskImageSource | undefined>,
    scale = 1,
    paint?: ElementPaint,
    resources?: MaskResources
): Promise<void> => {
    if (!hasTileSize(area.width, area.height)) return;
    const group = { styles, ink: area, scale, paint, bottom: layers.length - 1 };
    for (let i = group.bottom; i >= 0; i--) {
        const layer = at(layers, i);
        let image = layer.type === CSSImageType.URL ? await matchImage((layer as CSSURLImage).url) : undefined;
        if (!image && !isGradient(layer)) {
            if (layers.length === 1) return;
            if (suppressMask(layer, ctx.canvas)) {
                if (i < group.bottom) {
                    ctx.save();
                    try {
                        ctx.setTransform(1, 0, 0, 1, 0, 0);
                        ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
                    } finally {
                        ctx.restore();
                    }
                }
                return;
            }
            continue;
        }

        const density = image ? imageDensity(layer as CSSURLImage, 'mask') : 1;
        const svg =
            resources && image && 'naturalWidth' in image
                ? readSvgImage(image, (layer as CSSURLImage).url, density, resources.svgImages)
                : undefined;
        if (svg && needsSvgTile(svg, valueForIndex(styles.maskSize, i), scale))
            await prepareSvgTile(svg, resources?.options.signal);
        const op = i < group.bottom && styles.maskComposite ? valueForIndex(styles.maskComposite, i) : undefined;
        const previous = ctx.globalCompositeOperation;
        const operation = op && op !== 'source-over' ? op : previous;
        const layout = layoutMaskLayer(layer, image, group, i, density, operation, svg);
        if (!layout) continue;
        // Decode before installing the operator or clip. Aborting the
        // request must leave the caller's drawing state untouched.
        if (layout.svg && resources) {
            const { context, options } = resources;
            const { model, tile, area } = layout;
            const cropped =
                (tile.repeat === BACKGROUND_REPEAT.REPEAT_Y && tile.width > area.width) ||
                (tile.repeat === BACKGROUND_REPEAT.REPEAT_X && tile.height > area.height);
            image = await svgViewport(
                layout.svg,
                tile.width,
                tile.height,
                scale,
                context,
                options.signal,
                options.imageTimeout,
                model === 'gecko' || (model === 'blink' && cropped) ? 'mask' : 'tile'
            );
            throwIfAborted(options.signal);
        }
        let pattern: CanvasPattern | undefined;
        if (
            resources &&
            !image &&
            !layout.single &&
            !layout.tile.gapX &&
            !layout.tile.gapY &&
            layout.rect.width === layout.tile.width &&
            layout.rect.height === layout.tile.height &&
            !layout.luminance
        ) {
            const pending = webKitGradientPattern(
                ctx,
                resources.context,
                resources.options,
                layer,
                layout.tile,
                scale,
                resources.tiles
            );
            if (pending) {
                pattern = await pending;
                throwIfAborted(resources.options.signal);
            }
        }
        if (operation !== previous) ctx.globalCompositeOperation = operation;
        try {
            paintMaskLayer(ctx, layer, image, group, layout, i, pattern);
        } finally {
            if (operation !== previous) ctx.globalCompositeOperation = previous;
        }
    }
};

// Snap the edges on un-repeated axes. A repeated axis must retain its
// phase and period or small rounding differences accumulate across tiles.
function maskTileBox(
    box: Box,
    repeat: BACKGROUND_REPEAT,
    scale: number,
    bitmap: boolean,
    operation: GlobalCompositeOperation,
    blinkGrid: number
): Box {
    if (repeat === BACKGROUND_REPEAT.REPEAT) return box;
    const blink = isBlink();
    // Blink snaps a normal layer's position and extent separately. Other
    // blend operators sample the source at its fractional layout position.
    if (blink && operation !== 'source-over') return box;
    const snapped = snapBox(box, blink ? blinkGrid : scale);
    if (snapped === box) return box;
    const result = { ...snapped };
    if (blink) {
        result.width = Math.round(box.width * blinkGrid) / blinkGrid || box.width;
        result.height = Math.round(box.height * blinkGrid) / blinkGrid || box.height;
        if (!bitmap) {
            // A single gradient ends at its original extent even if the
            // clip grew. Patterns retain the raster's fractional size.
            const single = repeat === BACKGROUND_REPEAT.NO_REPEAT;
            result.width = single ? Math.min(result.width, box.width) : box.width;
            result.height = single ? Math.min(result.height, box.height) : box.height;
        }
    }
    if (repeat === BACKGROUND_REPEAT.REPEAT_X) {
        result.left = box.left;
        result.width = box.width;
    } else if (repeat === BACKGROUND_REPEAT.REPEAT_Y) {
        result.top = box.top;
        result.height = box.height;
    }
    return result;
}

function layoutMaskLayer(
    layer: ICSSImage,
    image: MaskImageSource | undefined,
    { styles, ink, scale, paint }: MaskGroup,
    i: number,
    density: number,
    op: GlobalCompositeOperation,
    svg?: SvgImage
) {
    const origin = styles.maskOrigin && valueForIndex(styles.maskOrigin, i);
    const clip = styles.maskClip && valueForIndex(styles.maskClip, i);
    const model = paintModel();
    const originBox = origin ?? BACKGROUND_CLIP.BORDER_BOX;
    const clipBox =
        clip === 'no-clip' && model === 'webkit' ? BACKGROUND_CLIP.BORDER_BOX : (clip ?? BACKGROUND_CLIP.BORDER_BOX);
    const area = paint ? calculateBackgroundPaintingArea(originBox, paint.container) : ink;
    const region =
        !paint || clipBox === 'no-clip'
            ? ink
            : clipBox === originBox
              ? area
              : calculateBackgroundPaintingArea(clipBox, paint.container);
    if (!hasTileSize(region.width, region.height)) return;
    const naturalWidth = (image as HTMLImageElement | undefined)?.naturalWidth || image?.width || area.width;
    const naturalHeight = (image as HTMLImageElement | undefined)?.naturalHeight || image?.height || area.height;
    const size = valueForIndex(styles.maskSize, i);
    const tile = calculateTileLayout(
        area,
        size?.length ? size : undefined,
        valueForIndex(styles.maskPosition, i) ?? [ZERO_LENGTH],
        valueForIndex(styles.maskRepeat, i) ?? BACKGROUND_REPEAT.REPEAT,
        svg?.tileSize ??
            svg?.size ??
            (image
                ? [naturalWidth / density, naturalHeight / density, naturalWidth / naturalHeight]
                : [null, null, null]),
        scale,
        paint?.container.bounds
    );
    if (!hasTileSize(tile.width, tile.height)) return;
    if (
        image &&
        (tile.emptyViewport || isAutoSize(size)) &&
        emptySvgViewport(image, (layer as CSSURLImage).url, density, tile.emptyViewport)
    )
        return;
    const { repeat } = tile;
    const grid = paint?.container.blinkGrid ?? 1;
    const [x, y] = tileOrigin(area, tile, scale, 'mask', grid, layer);
    const source = { left: x, top: y, width: tile.width, height: tile.height };
    const rect = maskTileBox(source, repeat, scale, !!image, op, grid);
    const { left, top, width, height } = rect;
    const single =
        repeat === BACKGROUND_REPEAT.NO_REPEAT ||
        (left <= region.left &&
            top <= region.top &&
            left + width >= region.left + region.width &&
            top + height >= region.top + region.height);
    const luminance = styles.maskMode && valueForIndex(styles.maskMode, i);
    return { model, clipBox, area, region, tile, svg, source, rect, single, luminance };
}

type MaskLayout = NonNullable<ReturnType<typeof layoutMaskLayer>>;

function paintMaskLayer(
    ctx: CanvasRenderingContext2D,
    layer: ICSSImage,
    image: MaskImageSource | undefined,
    { scale, paint, bottom }: MaskGroup,
    { model, clipBox, region, tile, svg, source, rect, single, luminance }: MaskLayout,
    i: number,
    pattern?: CanvasPattern
): void {
    const op = ctx.globalCompositeOperation;
    const { left, top, width, height } = rect;
    const overflows =
        single &&
        (left < region.left ||
            top < region.top ||
            left + width > region.left + region.width ||
            top + height > region.top + region.height);
    const replaces = op === 'source-in' || op === 'destination-in' || op === 'source-out';
    const rounded =
        paint && clipBox !== 'no-clip' && !paint.curves.rectangle
            ? calculateBackgroundCurvedPaintingArea(clipBox, paint.curves)
            : undefined;
    // Gecko applies destructive operations across the destination for
    // straight edges. Clipping first would leave ink outside the box.
    const scoped = overflows || rounded || (replaces && model !== 'gecko');
    const cropAfter = scoped && replaces && model === 'gecko' && !rounded?.some(isBezierCurve);
    if (scoped) ctx.save();
    try {
        if (scoped && !cropAfter) {
            if (rounded) createCanvasPath(ctx, rounded);
            else {
                ctx.beginPath();
                ctx.rect(region.left, region.top, region.width, region.height);
            }
            ctx.clip();
        }
        // WebKit further restricts destructive operators to the extent of
        // the source image. Blink uses the entire mask clipping box.
        if (single && replaces && model === 'webkit') {
            ctx.beginPath();
            ctx.rect(left, top, width, height);
            ctx.clip();
        }
        // A luminance mask may be rasterized into a separate image even
        // when its bounds fit. Only use direct painting for an alpha mask.
        if (isGradient(layer)) layer = resolveGradientTile(layer, rect, single && !overflows && !luminance);
        const converted = luminance && isGradient(layer) ? asAlphaGradient(layer) : undefined;
        const sourceLayer = converted ?? layer;
        const draw = (target: CanvasRenderingContext2D) => {
            if (!single) paintRepeatedMask(target, sourceLayer, image, region, rect, tile, scale, !!svg, pattern);
            else if (image) target.drawImage(image, left, top, width, height);
            else if (isGradient(sourceLayer)) paintMaskGradient(target, sourceLayer, source, rect);
        };
        if (luminance && !converted && i !== bottom) {
            paintLuminanceLayer(ctx, draw);
        } else {
            draw(ctx);
            if (luminance && !converted) luminanceToAlpha(ctx);
        }
        if (cropAfter) {
            ctx.globalCompositeOperation = 'destination-in';
            ctx.fillStyle = '#000';
            ctx.fillRect(region.left, region.top, region.width, region.height);
        }
    } finally {
        if (scoped) ctx.restore();
    }
}

function paintMaskGradient(ctx: CanvasRenderingContext2D, image: CSSGradientImage, source: Box, rect: Box) {
    if (rect === source) return paintGradient(ctx, image, source);
    const { left, top, width, height } = rect;
    ctx.beginPath();
    ctx.rect(left, top, width, height);
    if (!isBlink()) return paintGradient(ctx, image, source, true);
    // Evaluate the ramp in tile coordinates. Moving its stops into
    // document coordinates can move a hard stop by a pixel.
    ctx.save();
    try {
        ctx.translate(left, top);
        paintGradient(ctx, image, { left: 0, top: 0, width: source.width, height: source.height }, true);
    } finally {
        ctx.restore();
    }
}

// Blink can sample across the boundary of a single-axis SVG pattern
// when the other axis covers the clip but lands between device pixels.
// Supply just the two neighbouring texels. Repeating on both axes would
// also change interpolation throughout the interior of the tile.
function borderedMaskPattern(
    ctx: CanvasRenderingContext2D,
    image: MaskImageSource,
    area: MaskArea,
    { left, top, width, height }: MaskArea,
    repeat: BACKGROUND_REPEAT,
    scale: number
): CanvasPattern | undefined {
    const horizontal = repeat === BACKGROUND_REPEAT.REPEAT_Y;
    if (
        horizontal
            ? left > area.left || left + width < area.left + area.width
            : top > area.top || top + height < area.top + area.height
    )
        return;
    if (!Number.isInteger((horizontal ? width : height) * scale)) return;
    const m = ctx.getTransform();
    if (m.b || m.c || m.a !== scale || m.d !== scale) return;
    if (Number.isInteger(horizontal ? left * scale + m.e : top * scale + m.f)) return;
    const x = horizontal ? 1 : 0;
    const y = horizontal ? 0 : 1;
    const w = Math.max(1, Math.floor(width * scale));
    const h = Math.max(1, Math.floor(height * scale));
    const paddedWidth = w + 2 * x;
    const paddedHeight = h + 2 * y;
    // A capped tile should use the usual fallback, with no extra allocation.
    if (
        paddedWidth > MAX_SURFACE_SIDE ||
        paddedHeight > MAX_SURFACE_SIDE ||
        paddedWidth * paddedHeight > MAX_SURFACE_PIXELS
    )
        return;
    const canvas = rasterizeTile(ctx.canvas.ownerDocument, paddedWidth, paddedHeight, (tile) => {
        tile.drawImage(image, x, y, w, h);
        if (horizontal) {
            tile.drawImage(tile.canvas, w, 0, 1, h, 0, 0, 1, h);
            tile.drawImage(tile.canvas, 1, 0, 1, h, w + 1, 0, 1, h);
        } else {
            tile.drawImage(tile.canvas, 0, h, w, 1, 0, 0, w, 1);
            tile.drawImage(tile.canvas, 0, 1, w, 1, 0, h + 1, w, 1);
        }
    });
    if (!canvas) return;
    try {
        const pattern = ctx.createPattern(canvas, repeatMode(repeat));
        if (!pattern) return;
        pattern.setTransform({ a: width / w, d: height / h, e: x ? -width / w : 0, f: y ? -height / h : 0 });
        return pattern;
    } finally {
        releaseSurface(canvas);
    }
}

function paintRepeatedMask(
    ctx: CanvasRenderingContext2D,
    layer: ICSSImage,
    image: MaskImageSource | undefined,
    area: MaskArea,
    rect: MaskArea,
    { repeat, gapX, gapY }: TileLayout,
    scale: number,
    vector: boolean,
    pattern?: CanvasPattern | null
) {
    const { left, top, width, height } = rect;
    const naturalWidth = (image as HTMLImageElement | undefined)?.naturalWidth || image?.width;
    const naturalHeight = (image as HTMLImageElement | undefined)?.naturalHeight || image?.height;
    // One fill covers the whole mask even for tiny subpixel-size tiles.
    // Explicit drawImage loops can require millions of calls in this case.
    const mode = repeatMode(repeat);
    const spaced = gapX > 0 || gapY > 0;
    // Even a natural-size repeat-x/y image needs a device-scale tile
    // when magnified. Sampling the pattern would blend transparent
    // pixels into both ends of its non-repeating axis.
    // An SVG's natural dimensions are CSS pixels. Rasterize a repeated
    // vector at the output scale, subject to the usual tile budget.
    const sampleAtScale = spaced || ((vector || repeat !== BACKGROUND_REPEAT.REPEAT) && scale > 1);
    if (image && vector && !spaced && scale > 1 && repeat !== BACKGROUND_REPEAT.REPEAT && isBlink()) {
        pattern = borderedMaskPattern(ctx, image, area, rect, repeat, scale);
    }
    if (image && !sampleAtScale && width === naturalWidth && height === naturalHeight) {
        pattern = createImagePattern(ctx, image, mode);
    }
    if (!pattern) {
        const ratio =
            image && !sampleAtScale && naturalWidth && naturalHeight
                ? imageTileScale(scale, width, height, naturalWidth, naturalHeight)
                : scale;
        pattern = createTilePattern(
            ctx,
            ctx.canvas.ownerDocument,
            width + gapX,
            height + gapY,
            mode,
            (tile) => {
                if (image) tile.drawImage(image, 0, 0, width, height);
                else if (isGradient(layer)) paintGradient(tile, layer, { left: 0, top: 0, width, height });
            },
            ratio,
            spaced ? { spaced } : undefined
        );
    }
    if (pattern) {
        ctx.save();
        try {
            ctx.translate(left, top);
            ctx.fillStyle = pattern;
            ctx.fillRect(-(left - area.left), -(top - area.top), area.width, area.height);
        } finally {
            ctx.restore();
        }
    }
}
