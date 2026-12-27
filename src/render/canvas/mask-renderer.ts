/**
 * Mask Renderer
 *
 * Paints CSS mask-image layers into a mask surface (alpha mask) which the
 * caller composites onto the element surface via `destination-in`.
 *
 * Value grammars are shared with background-image (position/size/repeat), so
 * the layer maths mirrors the background renderer but works in the local
 * coordinate space of the mask positioning area (default: border box) and
 * always fills the whole area — a mask surface is about alpha coverage, not
 * about what is visible underneath.
 *
 * Gradient layers share the background and border painter. Mask mode is
 * alpha-only and layers composite with source-over (the default add mode).
 */

import { CSSImageType, CSSURLImage, ICSSImage, isGradient } from '../../css/types/image';
import { LengthPercentageTuple, ZERO_LENGTH } from '../../css/types/length-percentage';
import { BACKGROUND_REPEAT } from '../../css/property-descriptors/background-repeat';
import { BackgroundSizeInfo } from '../../css/property-descriptors/background-size';
import { at } from '../../core/util';
import { paintGradient } from './gradient-rasterizer';
import { calculateBackgroundSize, calculateBackgroundTiling, getBackgroundValueForIndex } from '../background';
import { createTilePattern, hasTileSize, imageTileScale, repeatMode } from './tile-pattern';

/**
 * CSS layer lists cycle: a single mask-size applies to every mask-image
 * layer, so index access must wrap instead of throwing.
 */
const valueForIndex = <T>(values: T[], index: number): T | undefined =>
    values.length ? getBackgroundValueForIndex(values, index) : undefined;

export interface MaskLayerStyles {
    maskPosition: LengthPercentageTuple[];
    maskRepeat: BACKGROUND_REPEAT[];
    maskSize: BackgroundSizeInfo[][];
}

export interface MaskArea {
    left: number;
    top: number;
    width: number;
    height: number;
}

export type MaskImageSource = HTMLImageElement | HTMLCanvasElement;

/** Paint alpha masks in page coordinates, clipped to the mask border box. */
export const paintMaskLayers = async (
    ctx: CanvasRenderingContext2D,
    layers: ICSSImage[],
    styles: MaskLayerStyles,
    area: MaskArea,
    matchImage: (url: string) => Promise<MaskImageSource | undefined>,
    scale = 1
): Promise<void> => {
    if (!hasTileSize(area.width, area.height)) return;
    for (let i = layers.length - 1; i >= 0; i--) {
        const layer = at(layers, i);
        const image = layer.type === CSSImageType.URL ? await matchImage((layer as CSSURLImage).url) : undefined;
        if (!image && !isGradient(layer)) continue;

        const naturalWidth = (image as HTMLImageElement | undefined)?.naturalWidth || image?.width || area.width;
        const naturalHeight = (image as HTMLImageElement | undefined)?.naturalHeight || image?.height || area.height;
        const density = image ? ((layer as CSSURLImage).resolution ?? 1) : 1;
        const size = valueForIndex(styles.maskSize, i);
        const imageSize: [number, number] = size?.length
            ? calculateBackgroundSize(
                  size,
                  image
                      ? [naturalWidth / density, naturalHeight / density, naturalWidth / naturalHeight]
                      : [null, null, null],
                  area
              )
            : [naturalWidth / density, naturalHeight / density];
        const {
            repeat,
            size: [width, height],
            position: [x, y],
            gap: [gapX, gapY]
        } = calculateBackgroundTiling(
            valueForIndex(styles.maskRepeat, i) ?? BACKGROUND_REPEAT.REPEAT,
            imageSize,
            size ?? [],
            image ? naturalWidth / naturalHeight : null,
            valueForIndex(styles.maskPosition, i) ?? [ZERO_LENGTH],
            area
        );
        if (!hasTileSize(width, height)) continue;

        const left = area.left + x;
        const top = area.top + y;
        const single =
            repeat === BACKGROUND_REPEAT.NO_REPEAT ||
            (x <= 0 && y <= 0 && x + width >= area.width && y + height >= area.height);
        if (single) {
            const clip = x < 0 || y < 0 || x + width > area.width || y + height > area.height;
            if (clip) {
                ctx.save();
                ctx.beginPath();
                ctx.rect(area.left, area.top, area.width, area.height);
                ctx.clip();
            }
            try {
                if (image) ctx.drawImage(image, left, top, width, height);
                else if (isGradient(layer)) paintGradient(ctx, layer, { left, top, width, height });
            } finally {
                if (clip) ctx.restore();
            }
            continue;
        }

        // One fill covers the whole mask even for tiny subpixel-size tiles.
        // Explicit drawImage loops can require millions of calls in this case.
        const mode = repeatMode(repeat);
        let pattern: CanvasPattern | null | undefined;
        if (image && width === naturalWidth && height === naturalHeight && !gapX && !gapY) {
            pattern = ctx.createPattern(image, mode);
        } else {
            // Resample before repeating. Scaling a repeat-x/y pattern directly
            // blends transparent pixels into its two non-repeating edges.
            const ratio = image ? imageTileScale(scale, width, height, naturalWidth, naturalHeight) : scale;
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
                ratio
            );
        }
        if (pattern) {
            ctx.save();
            try {
                ctx.translate(left, top);
                ctx.fillStyle = pattern;
                ctx.fillRect(-x, -y, area.width, area.height);
            } finally {
                ctx.restore();
            }
        }
    }
};
