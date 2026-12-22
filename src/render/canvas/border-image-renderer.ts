/**
 * Border Image Renderer
 *
 * Renders CSS border-image using 9-slice scaling.
 * The source image is divided into 9 regions (4 corners, 4 edges, 1 center)
 * based on border-image-slice values, then each region is drawn to the
 * corresponding area of the element's border box.
 */

import { BorderImageSlice } from '../../css/property-descriptors/border-image-slice';
import { BORDER_IMAGE_REPEAT, BorderImageRepeat } from '../../css/property-descriptors/border-image-repeat';
import { Bounds } from '../../css/layout/bounds';
import { createTilePattern, hasTileSize } from './tile-pattern';

type BorderSource = HTMLImageElement | HTMLCanvasElement;
type Sides = [number, number, number, number];
const MAX_DIRECT_TILES = 1024;

export interface BorderImageSides {
    top: number;
    right: number;
    bottom: number;
    left: number;
}

/**
 * Resolve border-image-width to per-side pixel widths. `auto` uses the
 * intrinsic slice width when available. Numbers multiply the corresponding
 * border width, lengths are absolute and
 * percentages refer to the border image area (width for left/right, height
 * for top/bottom).
 */
export const resolveBorderImageWidths = (
    width: {
        top: { kind: string; value?: number };
        right: { kind: string; value?: number };
        bottom: { kind: string; value?: number };
        left: { kind: string; value?: number };
    } | null,
    borderWidths: [number, number, number, number],
    area: Bounds,
    intrinsicSlices?: Sides
): Sides => {
    const sides = width ? [width.top, width.right, width.bottom, width.left] : null;
    return [0, 1, 2, 3].map((i) => {
        const side = sides ? sides[i] : null;
        const borderWidth = borderWidths[i] ?? 0;
        if (!side) return borderWidth;
        if (side.kind === 'auto') return intrinsicSlices?.[i] ?? borderWidth;
        if (side.kind === 'number') return borderWidth * (side.value ?? 1);
        if (side.kind === 'length') return side.value ?? 0;
        // percentage: left/right of the area width, top/bottom of its height
        return ((side.value ?? 0) / 100) * (i === 0 || i === 2 ? area.height : area.width);
    }) as [number, number, number, number];
};

/** Resolve border-image-outset to per-side pixel offsets (numbers multiply the border width). */
export const resolveBorderImageOutset = (
    outset: {
        top: { kind: string; value?: number };
        right: { kind: string; value?: number };
        bottom: { kind: string; value?: number };
        left: { kind: string; value?: number };
    } | null,
    borderWidths: [number, number, number, number]
): BorderImageSides => {
    const sides = outset ? [outset.top, outset.right, outset.bottom, outset.left] : null;
    const px = (i: number): number => {
        const side = sides ? sides[i] : null;
        if (!side) return 0;
        if (side.kind === 'number') return (borderWidths[i] ?? 0) * (side.value ?? 0);
        return side.value ?? 0;
    };
    return { top: px(0), right: px(1), bottom: px(2), left: px(3) };
};

interface Strip {
    source: number;
    extent: number;
    target: number;
    size: number;
}

const strips = (
    length: number,
    start: number,
    end: number,
    position: number,
    size: number,
    before: number,
    after: number
): Strip[] => [
    { source: 0, extent: start, target: position, size: before },
    { source: start, extent: length - start - end, target: position + before, size: size - before - after },
    { source: length - end, extent: end, target: position + size - after, size: after }
];

interface Tiles {
    size: number;
    step: number;
    offset: number;
    count: number;
}

// CSS Backgrounds §5.6 positions a whole repeat tile at the centre, while
// space distributes the remainder on both ends and between whole tiles.
const tiles = (mode: BORDER_IMAGE_REPEAT, size: number, span: number): Tiles => {
    switch (mode) {
        case BORDER_IMAGE_REPEAT.ROUND: {
            const count = Math.max(1, Math.round(span / size));
            return { size: span / count, step: span / count, offset: 0, count };
        }
        case BORDER_IMAGE_REPEAT.SPACE: {
            const count = Math.floor(span / size);
            const gap = (span - count * size) / (count + 1);
            return { size, step: size + gap, offset: gap, count };
        }
        case BORDER_IMAGE_REPEAT.REPEAT: {
            const middle = (span - size) / 2;
            const offset = middle - Math.max(0, Math.ceil(middle / size)) * size;
            return { size, step: size, offset, count: Math.ceil((span - offset) / size) };
        }
        default:
            return { size: span, step: span, offset: 0, count: 1 };
    }
};

const fit = (width: number, slice: number) => (width > 0 && slice > 0 ? width / slice : 0);

export class BorderImageRenderer {
    constructor(private readonly ctx: CanvasRenderingContext2D) {}

    renderBorderImage(
        area: Bounds,
        image: BorderSource,
        slice: BorderImageSlice,
        repeat: BorderImageRepeat,
        borderTopWidth: number,
        borderRightWidth: number,
        borderBottomWidth: number,
        borderLeftWidth: number,
        width: Parameters<typeof resolveBorderImageWidths>[0] = null
    ): void {
        if (!hasTileSize(area.width, area.height)) return;
        // A generated gradient can have a reduced backing store. Resolve
        // slice numbers in its original coordinate space before sampling it.
        const intrinsic = 'naturalWidth' in image;
        const w = intrinsic ? image.naturalWidth || image.width : Math.ceil(area.width);
        const h = intrinsic ? image.naturalHeight || image.height : Math.ceil(area.height);
        if (!hasTileSize(w, h)) return;
        const cut = (side: number, length: number, index: number) =>
            Math.min(length, (slice.units?.[index] ?? slice.unit) === 'percent' ? (side * length) / 100 : side);
        const slices: Sides = [
            cut(slice.top, h, 0),
            cut(slice.right, w, 1),
            cut(slice.bottom, h, 2),
            cut(slice.left, w, 3)
        ];
        const [sT, sR, sB, sL] = slices;
        const widths = resolveBorderImageWidths(
            width,
            [borderTopWidth, borderRightWidth, borderBottomWidth, borderLeftWidth],
            area,
            intrinsic ? slices : undefined
        );
        const [top, right, bottom, left] = widths;
        // Opposing widths that overlap are reduced proportionally on all sides.
        const ratio = Math.min(1, area.width / (left + right), area.height / (top + bottom));
        const dT = top * ratio,
            dR = right * ratio,
            dB = bottom * ratio,
            dL = left * ratio;
        const columns = strips(w, sL, sR, area.left, area.width, dL, dR);
        const rows = strips(h, sT, sB, area.top, area.height, dT, dB);
        const scaleX = intrinsic ? 1 : image.width / w;
        const scaleY = intrinsic ? 1 : image.height / h;

        // Scale each edge to its thickness first. The middle takes its
        // horizontal scale from the top edge and its vertical scale from
        // the left, falling back to their opposite edges if necessary.
        for (const [row, y] of rows.entries()) {
            if (y.extent <= 0 || y.size <= 0) continue;
            for (const [col, x] of columns.entries()) {
                if (x.extent <= 0 || x.size <= 0 || (row === 1 && col === 1 && !slice.fill)) continue;
                const xScale = row === 1 ? fit(dT, sT) || fit(dB, sB) || 1 : y.size / y.extent;
                const yScale = col === 1 ? fit(dL, sL) || fit(dR, sR) || 1 : x.size / x.extent;
                const horizontal = tiles(
                    col === 1 ? repeat.horizontal : BORDER_IMAGE_REPEAT.STRETCH,
                    x.extent * xScale,
                    x.size
                );
                const vertical = tiles(
                    row === 1 ? repeat.vertical : BORDER_IMAGE_REPEAT.STRETCH,
                    y.extent * yScale,
                    y.size
                );
                this.drawRegion(image, x, y, horizontal, vertical, scaleX, scaleY);
            }
        }
    }

    private drawRegion(
        image: BorderSource,
        x: Strip,
        y: Strip,
        columns: Tiles,
        rows: Tiles,
        scaleX: number,
        scaleY: number
    ): void {
        if (!columns.count || !rows.count || !hasTileSize(columns.step, rows.step)) return;
        const { ctx } = this;
        const draw = (target: CanvasRenderingContext2D, left: number, top: number) =>
            target.drawImage(
                image,
                x.source * scaleX,
                y.source * scaleY,
                x.extent * scaleX,
                y.extent * scaleY,
                left,
                top,
                columns.size,
                rows.size
            );

        if (columns.size === x.size && rows.size === y.size) {
            draw(ctx, x.target, y.target);
            return;
        }

        ctx.save();
        try {
            ctx.beginPath();
            ctx.rect(x.target, y.target, x.size, y.size);
            ctx.clip();
            const left = x.target + columns.offset;
            const top = y.target + rows.offset;
            // Near-touching slices can yield millions of subpixel tiles.
            // Paint their period once instead of looping over the whole box.
            if (columns.count * rows.count > MAX_DIRECT_TILES) {
                const pattern = createTilePattern(
                    ctx,
                    ctx.canvas.ownerDocument,
                    columns.step,
                    rows.step,
                    'repeat',
                    (tile) => {
                        tile.imageSmoothingEnabled = ctx.imageSmoothingEnabled;
                        draw(tile, 0, 0);
                    }
                );
                if (pattern) {
                    ctx.translate(left, top);
                    ctx.fillStyle = pattern;
                    ctx.fillRect(-columns.offset, -rows.offset, x.size, y.size);
                }
                return;
            }
            for (let row = 0; row < rows.count; row++) {
                for (let col = 0; col < columns.count; col++) {
                    draw(ctx, left + col * columns.step, top + row * rows.step);
                }
            }
        } finally {
            ctx.restore();
        }
    }
}
