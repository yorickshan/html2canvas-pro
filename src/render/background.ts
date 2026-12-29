import { geckoBackgroundAxis, geckoContainFills } from './object-fit';
import { TokenType } from '../css/syntax/token-types';
import { Bounds } from '../css/layout/bounds';
import { at } from '../core/util';
import { FEATURES } from '../core/features';
import { isSVG } from '../core/image-loader';
import { isBlink, isWebKit, isGecko, paintModel } from '../core/paint-model';
import type { CSSURLImage } from '../css/types/image';
import { isLinearGradient, type CSSLinearGradientImage, type ICSSImage } from '../css/types/image-types';
import { BACKGROUND_ORIGIN } from '../css/property-descriptors/background-origin';
import { ElementContainer } from '../dom/element-container';
import { BACKGROUND_SIZE, BackgroundSizeInfo } from '../css/property-descriptors/background-size';
import { rectanglePath, type Vector } from './vector';
import { BACKGROUND_REPEAT, RepeatStyle, repeatAxes } from '../css/property-descriptors/background-repeat';
import { IMAGE_RENDERING } from '../css/property-descriptors/image-rendering';
import {
    getAbsoluteValue,
    getAbsoluteValueForTuple,
    isLengthPercentage,
    LengthPercentage,
    LengthPercentageTuple
} from '../css/types/length-percentage';
import { CSSValue, isIdentToken } from '../css/syntax/parser';
import { BORDER_STYLE } from '../css/property-descriptors/border-style';
import { type Box, contentBox, paddingBox, snapBox } from './box-sizing';
import { isTransparent } from '../css/types/color-utilities';
import { BACKGROUND_CLIP } from '../css/property-descriptors/background-clip';

export const blendsBackgrounds = (styles: ElementContainer['styles']): boolean =>
    styles.backgroundImage.length > 0 &&
    (styles.backgroundImage.length > 1 || !isTransparent(styles.backgroundColor)) &&
    styles.backgroundBlendMode.some((mode) => mode !== 'normal');

// Keep selection and resource identity independent of the used CSS size.
// Blink uses intrinsic SVG dimensions even in a 2x candidate. WebKit
// ignores the descriptor for list markers, including raster images.
export const imageDensity = (image: CSSURLImage, usage: 'background' | 'mask' | 'marker'): number => {
    if (!image.resolution || image.resolution === 1) return 1;
    const model = paintModel();
    if (
        (model === 'blink' && isSVG(image.url)) ||
        (model === 'webkit' && usage === 'marker' && !FEATURES.FONT_SIZED_MARKERS)
    )
        return 1;
    return image.resolution;
};

export const calculateBackgroundPositioningArea = (
    backgroundOrigin: BACKGROUND_ORIGIN,
    element: ElementContainer,
    bounds = element.bounds
): Bounds => {
    if (backgroundOrigin === BACKGROUND_ORIGIN.BORDER_BOX) {
        return bounds;
    }

    if (backgroundOrigin === BACKGROUND_ORIGIN.CONTENT_BOX) {
        return contentBox(element, bounds);
    }

    return paddingBox(element, bounds);
};

export const calculateBackgroundPaintingArea = (
    backgroundClip: BACKGROUND_CLIP,
    element: ElementContainer,
    bounds = element.bounds
): Bounds => {
    if (backgroundClip === BACKGROUND_CLIP.BORDER_BOX) {
        return bounds;
    }

    if (backgroundClip === BACKGROUND_CLIP.CONTENT_BOX) {
        return contentBox(element, bounds);
    }

    return paddingBox(element, bounds);
};

export type IntrinsicSize = [
    width: number | null,
    height: number | null,
    ratio: number | null,
    /** WebKit also scales the default size of an SVG in image-set(). */
    fallbackDensity?: number,
    /** WebKit SVG tiles can use the area ratio or a subpixel size. */
    sizing?: { fromArea?: boolean; fractional?: boolean }
];

export interface TileLayout {
    x: number;
    y: number;
    width: number;
    height: number;
    gapX: number;
    gapY: number;
    repeat: BACKGROUND_REPEAT;
    /** The SVG viewport can be empty even when the snapped tile is visible. */
    emptyViewport?: boolean;
}

const roundToFit = (span: number, size: number): number =>
    span > 0 && size > 0 ? span / Math.max(1, Math.round(span / size)) : size;

// An undefined gap means fewer than two tiles fit. A zero gap still pins
// the first and last edges and ignores the specified position.
const spaceToFit = (span: number, size: number): number | undefined => {
    const count = size > 0 ? Math.floor(span / size) : 0;
    if (count >= 2) {
        const gap = Math.max(0, (span - count * size) / (count - 1));
        return isBlink() ? Math.trunc(gap * 64) / 64 : gap;
    }
};

const repeatsX = (mode: BACKGROUND_REPEAT) => mode === BACKGROUND_REPEAT.REPEAT || mode === BACKGROUND_REPEAT.REPEAT_X;
const repeatsY = (mode: BACKGROUND_REPEAT) => mode === BACKGROUND_REPEAT.REPEAT || mode === BACKGROUND_REPEAT.REPEAT_Y;

// WebKit resolves percentages inside a pixel-aligned area. It then measures
// the tile and the distance to the preceding tile from the same destination
// edge. Rounding the origin, offset and period independently shifts stripes.
const snapWebKitTile = (
    tile: TileLayout,
    area: Box,
    bounds: Box,
    scale: number,
    natural: boolean,
    definite: boolean
): void => {
    const snap = (value: number) => Math.round(value * scale) / scale;
    const axis = (
        origin: number,
        edge: number,
        position: number,
        size: number,
        gap: number,
        repeated: boolean
    ): [number, number] => {
        const offset = origin - edge + position;
        const start = repeated ? edge : edge + Math.max(offset, 0);
        const period = size + gap;
        // A whole device-pixel period cancels from the phase. Keep the
        // original tile so a covering image can still use a single draw.
        const phase =
            repeated && offset && !Number.isInteger(period * scale)
                ? period - (offset % period)
                : repeated
                  ? -offset
                  : Math.max(-offset, 0);
        const aligned = snap(start);
        // Resolve the local end first to retain half-pixel ties. A
        // definite length already received its minimum before positioning.
        // Snapping it a second time can turn an empty row into a solid fill.
        const extent =
            (definite || (natural && !repeated)) && size * scale < 1
                ? snap(edge + ((repeated ? 0 : Math.max(offset, 0)) + size)) - aligned
                : Math.max(1 / scale, snap(start + size) - aligned);
        const previous = snap(start + phase);
        if (definite && !repeated && offset < 0) {
            // The destination is clipped before snapping. A rounded phase
            // of one full tile wraps to the next copy only when some of
            // the original destination still covers the clipping edge.
            const end = snap(edge + (layoutUnit(offset) + layoutUnit(size)));
            if (end <= aligned) return [aligned - origin, 0];
            if (previous >= snap(start + size)) return [Math.min(aligned, end - extent) - origin, extent];
        }
        return [aligned - (previous - aligned) - origin, extent];
    };
    const { width, height, x, y, gapX, gapY, repeat } = tile;
    [tile.x, tile.width] = axis(area.left, bounds.left, x, width, gapX, repeatsX(repeat));
    [tile.y, tile.height] = axis(area.top, bounds.top, y, height, gapY, repeatsY(repeat));
    tile.gapX = snap(gapX);
    tile.gapY = snap(gapY);
};

// Backgrounds and masks use the same positioning area and repeat grammar.
// Resolve each layer independently. Never change the cached parsed values.
export const calculateTileLayout = (
    area: Box,
    size: BackgroundSizeInfo[] | undefined,
    position: LengthPercentageTuple,
    style: RepeatStyle,
    intrinsic: IntrinsicSize,
    scale = 1,
    bounds = area
): TileLayout => {
    const webkit = isWebKit();
    let span = area;
    if (webkit && (!Number.isInteger(area.width * scale) || !Number.isInteger(area.height * scale))) {
        const extent = (edge: number, length: number) =>
            (Math.round((edge + length) * scale) - Math.round(edge * scale)) / scale;
        span = { ...area, width: extent(bounds.left, area.width), height: extent(bounds.top, area.height) };
    }
    // WebKit resolves definite lengths on its layout grid before
    // deriving the auto axis from the aspect ratio. Round and space
    // have their own fitting step and can change the period.
    const definite = webkit && typeof style === 'number' && !!size?.some(isLengthPercentage);
    const minimum = definite ? layoutUnit(1 / scale) : 0;
    // Some WebKit ports place a tiny SVG at its specified size, but
    // still apply the device minimum when deriving the SVG viewport.
    // Testing both is necessary only if a declared length would clamp.
    const fractional =
        minimum > 0 &&
        intrinsic[4]?.fractional &&
        size?.some((value, axis) => {
            if (!isLengthPercentage(value)) return false;
            const length = layoutUnit(getAbsoluteValue(value, axis ? span.height : span.width));
            return length > 0 && length < minimum;
        });
    const tile = layoutTile(span, size, position, style, intrinsic, fractional ? 1 / 64 : minimum);
    if (webkit && tile.width > 0 && tile.height > 0) {
        const natural = intrinsic[0] !== null && intrinsic[1] !== null && isAutoSize(size);
        if (definite) {
            if (tile.width <= minimum) tile.x = layoutUnit(tile.x);
            if (tile.height <= minimum) tile.y = layoutUnit(tile.y);
            if (
                Math.min(tile.width, tile.height) < 0.5 &&
                (!fractional ||
                    minimum < 0.5 ||
                    Math.min(...calculateBackgroundSize(size ?? AUTO_SIZE, intrinsic, span, minimum)) < 0.5)
            )
                tile.emptyViewport = true;
        }
        snapWebKitTile(tile, area, bounds, scale, natural, definite);
    }
    return tile;
};

// Reflection masks omit the property altogether. With only a viewBox,
// auto still needs to resolve the natural ratio inside the local area.
const AUTO_SIZE: BackgroundSizeInfo[] = [{ type: TokenType.IDENT_TOKEN, value: BACKGROUND_SIZE.AUTO }];

const layoutTile = (
    area: Pick<Bounds, 'width' | 'height'>,
    size: BackgroundSizeInfo[] | undefined,
    position: LengthPercentageTuple,
    style: RepeatStyle,
    intrinsic: IntrinsicSize,
    minimum: number
): TileLayout => {
    const [baseWidth, baseHeight] = calculateBackgroundSize(size ?? AUTO_SIZE, intrinsic, area, minimum);
    if (typeof style === 'number') {
        const [x, y] = getAbsoluteValueForTuple(position, area.width - baseWidth, area.height - baseHeight);
        return { x, y, width: baseWidth, height: baseHeight, gapX: 0, gapY: 0, repeat: style };
    }
    const [horizontal, vertical] = style;
    const roundX = horizontal === 'round';
    const roundY = vertical === 'round';
    let width = roundX ? roundToFit(area.width, baseWidth) : baseWidth;
    let height = roundY ? roundToFit(area.height, baseHeight) : baseHeight;
    const gecko = isGecko();
    // Restore the aspect ratio only if the opposite dimension was automatic.
    // Gecko also treats cover/contain and gradient dimensions as definite.
    if (roundX !== roundY && (intrinsic[2] || !gecko)) {
        const first = size?.[0];
        const second = size?.[1];
        const fitted = first && !isLengthPercentage(first) && !isAuto(first);
        if (roundX && baseWidth > 0 && (second ? isAuto(second) : !fitted || !gecko)) height *= width / baseWidth;
        if (roundY && baseHeight > 0 && (!first || isAuto(first) || (fitted && !gecko))) width *= height / baseHeight;
    }

    // Gecko positions the adjusted tile. Blink and WebKit resolve percentages
    // against the original dimensions before fitting an integer number.
    const [x, y] = getAbsoluteValueForTuple(
        position,
        area.width - (gecko ? width : baseWidth),
        area.height - (gecko ? height : baseHeight)
    );
    const gapX = horizontal === 'space' ? spaceToFit(area.width, width) : undefined;
    const gapY = vertical === 'space' ? spaceToFit(area.height, height) : undefined;
    return {
        x: gapX === undefined ? x : 0,
        y: gapY === undefined ? y : 0,
        width,
        height,
        gapX: gapX ?? 0,
        gapY: gapY ?? 0,
        repeat: repeatAxes(
            roundX || horizontal === 'repeat' || gapX !== undefined,
            roundY || vertical === 'repeat' || gapY !== undefined
        )
    };
};

// Moving a texture can change the dither of a ramp or a translucent
// colour. Solid bands with coincident stops have no pixels to interpolate.
const hasFlatBands = (image: CSSLinearGradientImage, extent: number): boolean => {
    if (image.interpolation?.hueMethod === 'longer') return false;
    return image.stops.every(({ color, stop, hint, oklab }, i, stops) => {
        if (hint || oklab || (!isTransparent(color) && (color & 255) !== 255)) return false;
        const previous = stops[i - 1];
        return (
            !previous ||
            previous.color === color ||
            (!!previous.stop && !!stop && getAbsoluteValue(previous.stop, extent) === getAbsoluteValue(stop, extent))
        );
    });
};

// Only the repeated axes carry a texture phase. Blink snaps the box to
// its layout grid while preserving the phase in layout units. Gecko snaps the
// positioned tile to device pixels. WebKit has already aligned both.
export const tileOrigin = (
    area: Box,
    tile: TileLayout,
    scale: number,
    rendering: IMAGE_RENDERING | 'mask',
    cssScale = 1,
    image?: ICSSImage
): [number, number] => {
    const model = paintModel();
    const nearest = rendering === IMAGE_RENDERING.PIXELATED || rendering === IMAGE_RENDERING.CRISP_EDGES;
    const offset = (origin: number, position: number, repeated: boolean) => {
        const value = origin + position;
        if (!repeated) {
            if (rendering === 'mask') return value;
            // A negative offset clips a pattern but preserves its phase.
            // Single images have no pattern.
            if (model === 'blink' && tile.repeat !== BACKGROUND_REPEAT.NO_REPEAT && position < 0)
                return Math.round(origin * cssScale) / cssScale + position;
            const grid = model === 'blink' ? cssScale : scale;
            return Math.round(value * grid) / grid;
        }
        if (model === 'blink')
            return (
                Math.round(origin * cssScale) / cssScale +
                (nearest
                    ? Math.round(position * scale) / scale
                    : Math.trunc(position * 64 * cssScale) / (64 * cssScale))
            );
        if (model === 'webkit') return Math.ceil(value * scale - 0.5) / scale;
        return Math.round(value * scale) / scale;
    };
    let x = offset(area.left, tile.x, repeatsX(tile.repeat));
    let y = offset(area.top, tile.y, repeatsY(tile.repeat));
    // A fractional translation makes Blink filter a pattern on both axes.
    // Only align a constant, gapless axis when the texture would otherwise
    // be unfiltered. Fractional device periods still need the original phase.
    if (
        model === 'blink' &&
        tile.repeat === BACKGROUND_REPEAT.REPEAT &&
        (tile.gapX || tile.gapY) &&
        image &&
        isLinearGradient(image) &&
        !image.line &&
        typeof image.angle === 'number' &&
        Number.isInteger((tile.width + tile.gapX) * scale) &&
        Number.isInteger((tile.height + tile.gapY) * scale)
    ) {
        const angle = Math.abs(image.angle % Math.PI);
        if (!tile.gapY && angle === Math.PI / 2 && hasFlatBands(image, tile.width)) y = Math.round(y * scale) / scale;
        if (!tile.gapX && angle === 0 && hasFlatBands(image, tile.height)) x = Math.round(x * scale) / scale;
    }
    return [x, y];
};

export const attachmentAt = (container: ElementContainer, index: number) => {
    const list = container.styles.backgroundAttachment;
    return list?.length ? getBackgroundValueForIndex(list, index) : 'scroll';
};

export type PositionedImage = Pick<TileLayout, 'x' | 'y' | 'width' | 'height'> & { crop?: Box };

const layoutUnit = (value: number) => Math.trunc(value * 64) / 64;

// The source of a clipped Blink sprite follows the fractional CSS offset.
// Align only the destination. A rounded negative offset can pick up an
// adjacent sprite, even on an otherwise integer grid.
export const positionSingleBitmap = (
    container: ElementContainer,
    index: number,
    intrinsic: IntrinsicSize,
    bitmap: Pick<HTMLImageElement, 'naturalWidth' | 'naturalHeight'>
): PositionedImage | undefined => {
    const { styles, bounds, paintOffset } = container;
    if (
        getBackgroundValueForIndex(styles.backgroundRepeat, index) !== BACKGROUND_REPEAT.NO_REPEAT ||
        attachmentAt(container, index) !== 'scroll' ||
        container.layoutZoom ||
        (paintOffset && paintOffset.scale !== 1)
    )
        return;
    const clip = getBackgroundValueForIndex(styles.backgroundClip, index);
    if (clip === BACKGROUND_CLIP.TEXT) return;
    const size = getBackgroundValueForIndex(styles.backgroundSize, index);
    const first = size?.[0];
    if (!first) return;
    const origin = getBackgroundValueForIndex(styles.backgroundOrigin, index);
    const area = calculateBackgroundPositioningArea(origin, container);
    const visible = calculateBackgroundPaintingArea(clip, container);
    const grid = container.blinkGrid ?? 1;
    const aligned = snapBox(area, grid, paintOffset);
    const snap = (n: number) => Math.round(n * grid) / grid;
    const fit = isIdentToken(first) ? first.value : undefined;
    const cover = fit === BACKGROUND_SIZE.COVER;
    const contain = fit === BACKGROUND_SIZE.CONTAIN;
    const [w, h] = calculateBackgroundSize(size, intrinsic, cover || contain ? aligned : area);
    const [x, y = x] = getBackgroundValueForIndex(styles.backgroundPosition, index);
    // An opaque border can move the leading sample edge. The final
    // background clip still owns coverage at the far edge and corners.
    const axis = (edge: 'left' | 'top', value: number, position: LengthPercentage, pixels: number, shift: number) => {
        const span = edge === 'left' ? 'width' : 'height';
        const border = edge === 'left' ? styles.borderLeftWidth : styles.borderTopWidth;
        const style = edge === 'left' ? styles.borderLeftStyle : styles.borderTopStyle;
        const color = edge === 'left' ? styles.borderLeftColor : styles.borderTopColor;
        const inset =
            clip === BACKGROUND_CLIP.BORDER_BOX &&
            border &&
            !styles.borderImageSource &&
            style === BORDER_STYLE.SOLID &&
            (color & 255) === 255
                ? border
                : 0;
        const tile = contain
            ? Math.max(1 / grid, snap(value))
            : Math.max(cover ? 1 / grid : 0, layoutUnit(value * grid) / grid);
        if (!(tile > 0 && Number.isFinite(tile))) return;
        const from = visible[edge] + inset;
        const end = bounds[edge] + bounds[span];
        const offset = (length: number) => layoutUnit(getAbsoluteValue(position, length - tile) * grid) / grid;
        const phase = area[edge] - from + offset(FEATURES.SNAPS_BACKGROUND_SOURCE ? aligned[span] : area[span]);
        const skip = Math.max(0, -phase);
        const used = Math.min(tile - skip, end - from - Math.max(0, phase));
        if (!(used > 0)) return;
        const start = snap(from + shift + Math.max(0, phase));
        // Only the inner border has to meet an already snapped edge.
        // Retain the fractional content or outer edge on the other side.
        let adjustment = 0;
        if (phase <= 0) {
            adjustment = offset(aligned[span]);
            if (area[edge] !== from) {
                const fitOrigin = origin === BACKGROUND_ORIGIN.PADDING_BOX ? aligned[edge] : area[edge];
                const inner =
                    clip === BACKGROUND_CLIP.PADDING_BOX ||
                    (clip === BACKGROUND_CLIP.BORDER_BOX && (!border || !!inset));
                adjustment += fitOrigin + shift - (inner ? snap(from + shift) : from + shift);
            }
        }
        const length = snap(Math.min(end + shift, start + tile + adjustment)) - start;
        if (!(length > 0)) return;
        const unit = Math.fround(tile / pixels);
        return {
            start: start - shift,
            length,
            source: Math.fround(skip / unit),
            amount: used === tile ? pixels : Math.fround(used / unit)
        };
    };
    const horizontal = axis('left', w, x, bitmap.naturalWidth, paintOffset?.x ?? 0);
    const vertical = axis('top', h, y, bitmap.naturalHeight, paintOffset?.y ?? 0);
    if (!horizontal || !vertical) return;
    const image: PositionedImage = {
        x: horizontal.start,
        y: vertical.start,
        width: horizontal.length,
        height: vertical.length
    };
    if (horizontal.amount !== bitmap.naturalWidth || vertical.amount !== bitmap.naturalHeight)
        image.crop = {
            left: horizontal.source,
            top: vertical.source,
            width: horizontal.amount,
            height: vertical.amount
        };
    return image;
};

export const isContainSize = (size: BackgroundSizeInfo[] | undefined): boolean => {
    const first = size?.[0];
    return !!first && isIdentToken(first) && first.value === BACKGROUND_SIZE.CONTAIN;
};

// A repeated image that fills the visible box can be sampled directly.
// Preserve the tile phase if an offset, padding or border exposes a neighbour.
const containedTile = (
    area: Box,
    visible: Box,
    position: LengthPercentageTuple,
    mode: RepeatStyle
): TileLayout | undefined => {
    const [x, y] = getAbsoluteValueForTuple(position, 0, 0);
    const { width, height } = area;
    if (
        mode !== BACKGROUND_REPEAT.NO_REPEAT &&
        (x ||
            y ||
            visible.left < area.left ||
            visible.top < area.top ||
            visible.left + visible.width > area.left + width ||
            visible.top + visible.height > area.top + height)
    )
        return;
    return { x, y, width, height, gapX: 0, gapY: 0, repeat: BACKGROUND_REPEAT.NO_REPEAT };
};

// Only these explicit sizes can opt into the extra full-tile check.
// Keep the common auto-size path free of a canvas transform read.
export const isBoxFit = (size: BackgroundSizeInfo[] | undefined): boolean => {
    const first = size?.[0];
    return (
        !!first &&
        (isIdentToken(first)
            ? first.value === BACKGROUND_SIZE.COVER
            : first.type === TokenType.PERCENTAGE_TOKEN && first.number === 100)
    );
};

const alignedArea = (area: Box, visible: Box, scale: number, { a, b, c, d, e, f }: DOMMatrixReadOnly): boolean =>
    a === scale &&
    d === scale &&
    !b &&
    !c &&
    Number.isInteger(e) &&
    Number.isInteger(f) &&
    visible.left === area.left &&
    visible.top === area.top &&
    visible.width === area.width &&
    visible.height === area.height;

// Dense Gecko backgrounds can use a pre-scaled tile only if both
// dimensions survive the float matrix calculation exactly. The minor
// scale comes from the determinant, so rounding the two axes separately
// gives a different result even for a square image.
const canPrescale = (w: number, h: number, sw: number, sh: number): boolean => {
    const major = Math.fround(w / sw);
    const minor = Math.fround(Math.fround(major * Math.fround(h / sh)) / major);
    return Math.fround(major * sw) === w && Math.fround(minor * sh) === h;
};

type RepeatedBitmap = PositionedImage & { prescale: boolean };

// A bitmap can supply the pattern directly. Preserve its fractional
// repeat period and snap only the axis that fills the box.
const repeatedBitmap = (
    area: Box,
    visible: Box,
    tile: TileLayout,
    position: LengthPercentageTuple,
    intrinsic: IntrinsicSize,
    scale: number,
    matrix: DOMMatrixReadOnly,
    nearest: boolean
): RepeatedBitmap | undefined => {
    const [sw, sh] = intrinsic;
    const { e, f } = matrix;
    if (
        !sw ||
        !sh ||
        !alignedArea(area, visible, scale, matrix) ||
        !position.every(
            (p) => p.number === 0 || (p.type === TokenType.PERCENTAGE_TOKEN && p.number >= 0 && p.number <= 100)
        )
    )
        return;
    let prescale = false;
    if (nearest) {
        const w = tile.width * scale;
        const h = tile.height * scale;
        if (w >= sw || h >= sh) return;
        // Rounding the two edges out can admit one more visible tile.
        const excess = Math.max(area.width * scale - 5 * w, area.height * scale - 5 * h);
        if (excess >= -2) {
            if (
                excess < 0 ||
                !Number.isInteger(area.left * scale) ||
                !Number.isInteger(area.top * scale) ||
                !Number.isInteger(area.width * scale) ||
                !Number.isInteger(area.height * scale)
            )
                return;
            prescale = canPrescale(w, h, sw, sh);
        }
    } else if (
        tile.width * scale < sw ||
        tile.height * scale < sh ||
        tile.width * 2 <= area.width ||
        tile.height * 2 <= area.height
    )
        return;
    const [u, v = u] = position;
    const x = geckoBackgroundAxis(area.left, area.width, tile.width, u, false, scale, e, true);
    const y = geckoBackgroundAxis(area.top, area.height, tile.height, v, false, scale, f, true);
    if (!x || !y) return;
    const left = x.sample(sw);
    const top = y.sample(sh);
    // An integral origin already fits the ordinary repeat grid.
    if (nearest && Number.isInteger(left * scale) && Number.isInteger(top * scale)) return;
    if (prescale) {
        // After the anchor moves, the rounded source rectangle still
        // needs to cover both edges of the original fill.
        if (
            left * scale < Math.floor(x.start * scale) ||
            left * scale > Math.ceil(x.start * scale) ||
            top * scale < Math.floor(y.start * scale) ||
            top * scale > Math.ceil(y.start * scale)
        )
            return;
    }
    return { x: left, y: top, width: x.span, height: y.span, prescale };
};

interface ProjectedTile extends Box {
    inside: boolean;
    sample: (width: number, height: number) => PositionedImage;
}

export const calculateBackgroundRendering = (
    container: ElementContainer,
    index: number,
    intrinsicSize: IntrinsicSize,
    scale = 1,
    bitmapTransform?: DOMMatrixReadOnly,
    checkFullTile = false,
    nearestPattern = false
): TileLayout & {
    path: ReturnType<typeof calculateBackgroundRepeatPath>;
    direct: boolean;
    projected?: ProjectedTile;
    pattern?: RepeatedBitmap;
} => {
    const attachment = attachmentAt(container, index);
    const viewport = attachment === 'fixed' ? container.backgroundViewport : undefined;
    const scroll = attachment === 'local' ? container.backgroundScroll : undefined;
    const area =
        viewport ??
        calculateBackgroundPositioningArea(
            getBackgroundValueForIndex(container.styles.backgroundOrigin, index),
            container,
            scroll
        );

    const visible = scroll
        ? paddingBox(container)
        : calculateBackgroundPaintingArea(
              getBackgroundValueForIndex(container.styles.backgroundClip, index),
              container
          );

    // Align the CSS and device grids after zoom. Offset their origins
    // together so layout lengths, percentages and intrinsic sizes stay
    // in local units. Only the final path and tile origin move back.
    const zoom = container.paintOffset ?? ((scroll || viewport) && container.layoutZoom);
    const cssScale = zoom?.scale ?? 1;
    const dx = zoom ? zoom.x / cssScale : 0;
    const dy = zoom ? zoom.y / cssScale : 0;
    let backgroundPositioningArea = area;
    let edge = scroll ?? container.bounds;
    if (zoom) {
        backgroundPositioningArea = backgroundPositioningArea.add(dx, dy, 0, 0);
        edge = edge.add(dx, dy, 0, 0);
    }
    const size = getBackgroundValueForIndex(container.styles.backgroundSize, index);
    const position = getBackgroundValueForIndex(container.styles.backgroundPosition, index);
    const mode = getBackgroundValueForIndex(container.styles.backgroundRepeat, index);
    const project = bitmapTransform && attachment === 'scroll' && !container.layoutZoom && cssScale === 1;
    const contained =
        project && isContainSize(size) && intrinsicSize[2] && geckoContainFills(area, intrinsicSize[2])
            ? containedTile(area, visible, position, mode)
            : undefined;
    const tile =
        contained ??
        calculateTileLayout(backgroundPositioningArea, size, position, mode, intrinsicSize, scale * cssScale, edge);
    const { repeat } = tile;
    // An exact fit cannot expose a neighbour. Keep the known layout
    // extent for a full percentage instead of truncating the rounded
    // client width or height a second time.
    const full =
        checkFullTile &&
        project &&
        !zoom &&
        !tile.x &&
        !tile.y &&
        tile.width === area.width &&
        tile.height === area.height &&
        intrinsicSize[0] &&
        intrinsicSize[1] &&
        area.width * scale >= intrinsicSize[0] &&
        area.height * scale >= intrinsicSize[1] &&
        alignedArea(area, visible, scale, bitmapTransform);
    if (project && (contained || full || mode === BACKGROUND_REPEAT.NO_REPEAT)) {
        const { a, b, c, d, e, f } = bitmapTransform;
        const left = area.left + tile.x;
        const top = area.top + tile.y;
        const single = {
            ...tile,
            x: left,
            y: top,
            path: rectanglePath(left, top, left + tile.width, top + tile.height),
            direct: true
        };
        // An oblique or reversed axis cannot be snapped independently.
        if (!(a > 0 && d > 0) || Math.abs(b) > 1e-12 || Math.abs(c) > 1e-12) return single;
        const [u, v = u] = position;
        const x = geckoBackgroundAxis(
            area.left,
            area.width,
            tile.width,
            u,
            !full && size?.[0]?.type === TokenType.PERCENTAGE_TOKEN,
            a,
            e
        );
        const y = geckoBackgroundAxis(
            area.top,
            area.height,
            tile.height,
            v,
            !full && size?.[1]?.type === TokenType.PERCENTAGE_TOKEN,
            d,
            f
        );
        if (!x || !y) return single;
        return {
            ...single,
            projected: {
                inside: x.inside && y.inside,
                left: x.edge,
                top: y.edge,
                width: x.length,
                height: y.length,
                sample: (w, h) => ({ x: x.sample(w), y: y.sample(h), width: x.span, height: y.span })
            }
        };
    }
    const grid = (isBlink() ? (container.blinkGrid ?? 1) : scale) * cssScale;
    const [x, y] = tileOrigin(
        backgroundPositioningArea,
        tile,
        scale * cssScale,
        container.styles.imageRendering,
        grid,
        container.styles.backgroundImage?.[index]
    );
    const path = calculateBackgroundRepeatPath(
        repeat,
        [x - backgroundPositioningArea.left, y - backgroundPositioningArea.top],
        [tile.width, tile.height],
        backgroundPositioningArea,
        zoom ? visible.add(dx, dy, 0, 0) : visible,
        grid
    );

    if (zoom)
        for (const point of path) {
            point.x -= dx;
            point.y -= dy;
        }
    const offsetX = x - dx;
    const offsetY = y - dy;

    // Even with repeat, one tile can span the visible box. Avoid a
    // scratch surface the size of the viewport or scrolling contents.
    const direct =
        !!(viewport || scroll) &&
        (repeat === BACKGROUND_REPEAT.NO_REPEAT ||
            (offsetX <= visible.left &&
                offsetY <= visible.top &&
                offsetX + tile.width >= visible.left + visible.width &&
                offsetY + tile.height >= visible.top + visible.height));
    const pattern =
        project && !zoom && mode === BACKGROUND_REPEAT.REPEAT && (nearestPattern || isContainSize(size))
            ? repeatedBitmap(area, visible, tile, position, intrinsicSize, scale, bitmapTransform, nearestPattern)
            : undefined;
    return { ...tile, path, direct, x: offsetX, y: offsetY, pattern };
};

export const isAuto = (token: CSSValue): boolean => isIdentToken(token) && token.value === BACKGROUND_SIZE.AUTO;

export const isAutoSize = (size?: BackgroundSizeInfo[]): boolean => !size || size.every(isAuto);

// A length that already collapsed to zero layout units must stay empty.
const tileLength = (length: LengthPercentage, span: number, minimum: number): number => {
    const value = getAbsoluteValue(length, span);
    if (!minimum || value <= 0) return value;
    const units = layoutUnit(value);
    return units > minimum ? value : units ? minimum : 0;
};

export const calculateBackgroundSize = (
    size: BackgroundSizeInfo[],
    [naturalWidth, naturalHeight, ratio, fallbackDensity = 1, sizing]: IntrinsicSize,
    bounds: Pick<Bounds, 'width' | 'height'>,
    minimum = 0
): [number, number] => {
    const [first, second] = size;
    if (!first) return [0, 0];

    const width = isLengthPercentage(first) ? tileLength(first, bounds.width, minimum) : null;
    const height = second && isLengthPercentage(second) ? tileLength(second, bounds.height, minimum) : null;
    if (width !== null && height !== null) return [width, height];

    const autoWidth = isAuto(first);
    const autoHeight = !second || isAuto(second);
    const automatic = autoWidth && autoHeight;
    const cover = isIdentToken(first) && first.value === BACKGROUND_SIZE.COVER;
    // Older WebKit can synthesize a ratio by substituting the positioning
    // area on the missing axis. A single auto axis and a contain/cover
    // constraint did not switch to natural sizing at the same time.
    const unconstrained = naturalWidth === null && naturalHeight === null;
    if (!automatic && !unconstrained && ratio === null && (sizing?.fromArea || sizing?.fractional)) {
        if (!sizing.fromArea && (width !== null || height !== null))
            return [width ?? bounds.width, height ?? bounds.height];
        const w = layoutUnit(naturalWidth ?? bounds.width / fallbackDensity);
        const h = layoutUnit(naturalHeight ?? bounds.height / fallbackDensity);
        if (w > 0 && h > 0) ratio = w / h;
    }
    // CSS Backgrounds §2.9: auto auto uses contain if only a natural ratio is available.
    if (cover || (isIdentToken(first) && first.value === BACKGROUND_SIZE.CONTAIN) || (automatic && unconstrained)) {
        const w = automatic ? bounds.width / fallbackDensity : bounds.width;
        const h = automatic ? bounds.height / fallbackDensity : bounds.height;
        if (ratio === null) return [w, h];
        return w / h < ratio !== cover ? [w, w / ratio] : [h * ratio, h];
    }

    if (automatic) {
        if (ratio !== null) {
            if (naturalWidth === null && naturalHeight !== null) return [naturalHeight * ratio, naturalHeight];
            if (naturalHeight === null && naturalWidth !== null) return [naturalWidth, naturalWidth / ratio];
        }
        return [naturalWidth ?? bounds.width / fallbackDensity, naturalHeight ?? bounds.height / fallbackDensity];
    }

    if (unconstrained && sizing?.fromArea && bounds.width > 0 && bounds.height > 0)
        ratio = bounds.width / bounds.height;
    if (ratio !== null) {
        const w = width ?? 0;
        const h = height ?? 0;
        return [autoWidth ? h * ratio : w, autoHeight ? w / ratio : h];
    }

    // With no ratio, prefer the natural size on the auto axis. Some callers
    // provide two dimensions without a separate ratio. Preserve their scaling.
    if (width !== null && autoHeight) {
        const h =
            naturalWidth !== null && naturalHeight !== null
                ? (width / naturalWidth) * naturalHeight
                : (naturalHeight ?? bounds.height / fallbackDensity);
        return [width, h];
    }
    if (height !== null && autoWidth) {
        const w =
            naturalWidth !== null && naturalHeight !== null
                ? (height / naturalHeight) * naturalWidth
                : (naturalWidth ?? bounds.width / fallbackDensity);
        return [w, height];
    }
    throw new Error('Unable to calculate background-size for element');
};

export const getBackgroundValueForIndex = <T>(values: T[], index: number): T => {
    return at(values, index % values.length);
};

export const calculateBackgroundRepeatPath = (
    repeat: BACKGROUND_REPEAT,
    [x, y]: [number, number],
    [width, height]: [number, number],
    backgroundPositioningArea: Bounds,
    backgroundPaintingArea: Bounds,
    grid = 1
): [Vector, Vector, Vector, Vector] => {
    // Only the non-repeating axes are bounded by the positioned tile.
    // Repeated pixels can extend from the origin into the entire clip box.
    const repeatX = repeatsX(repeat);
    const repeatY = repeatsY(repeat);
    const rawLeft = repeatX ? backgroundPaintingArea.left : backgroundPositioningArea.left + x;
    const rawTop = repeatY ? backgroundPaintingArea.top : backgroundPositioningArea.top + y;
    const left = Math.round(rawLeft * grid) / grid;
    const top = Math.round(rawTop * grid) / grid;
    const right = Math.round((rawLeft + (repeatX ? backgroundPaintingArea.width : width)) * grid) / grid;
    const bottom = Math.round((rawTop + (repeatY ? backgroundPaintingArea.height : height)) * grid) / grid;
    return rectanglePath(left, top, right, bottom);
};
