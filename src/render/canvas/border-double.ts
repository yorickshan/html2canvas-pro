import { paintModel } from '../../core/paint-model';
import type { Color } from '../../css/types/color';
import { asString } from '../../css/types/color-utilities';
import { parsePathForBorder, sidePath, type BorderPaint } from '../border';
import { blinkLayoutGrid, snapBox, type Box } from '../box-sizing';
import type { Path } from '../path';
import { rectanglePath } from '../vector';
import { insetRadii } from './canvas-path';

type Fill = (path: Path[]) => void;

// WebKit lays out each opaque rectangle as four sides. The start and
// length enter the layout grid separately. Rounding a stripe in isolation
// shifts its inside edge by a pixel at fractional origins and 3x density.
const webkitSides = (box: Box, width: number, stripe: number, scale: number, fill: Fill) => {
    const thickness = Math.trunc(stripe * 64);
    const edge = (start: number, end: boolean) =>
        Math.round(((Math.trunc(start * 64) + (end ? thickness : 0)) * scale) / 64) / scale;
    const path = (inset: number, inside: boolean) =>
        rectanglePath(
            edge(box.left + inset, inside),
            edge(box.top + inset, inside),
            edge(box.left + box.width - inset - stripe, !inside),
            edge(box.top + box.height - inset - stripe, !inside)
        );
    const outside = path(0, false);
    const outer = path(0, true);
    const inner = path(width - stripe, false);
    const inside = path(width - stripe, true);
    for (let side = 0; side < 4; side++) {
        fill(sidePath(outside, outer, side));
        fill(sidePath(inner, inside, side));
    }
};

const layout = (length: number) => Math.trunc(length * 64) / 64;

// Draw two concentric rings together so translucent corners blend once.
// Return false when the existing per-side paths have the desired coverage.
export const drawDoubleBorder = (
    ctx: CanvasRenderingContext2D,
    { curves, container }: BorderPaint,
    { color, width }: { color: Color; width: number },
    scale: number,
    fill: Fill
): boolean => {
    const { bounds, layoutZoom } = container;
    const model = paintModel();
    const square = !!curves.rectangle || curves.radii.every(([x, y]) => !x && !y);
    const webkit = model === 'webkit';
    // Recover the number of display pixels before dividing the used
    // width. CSSOM serializes ratios such as four thirds with rounding.
    const display = model === 'blink' ? (container.blinkGrid ?? 1) : 1;
    const grid = model === 'blink' ? blinkLayoutGrid(container) : 1;
    const pixels = grid === 1 ? width : Math.max(1, Math.round(width * grid));
    width = pixels / grid;
    let outer = Math.round(pixels / 3) / grid;
    let inner = width - outer;
    if (webkit && square && (color & 255) === 255) {
        // CSSOM serializes widths to six decimals. Recover the device
        // pixel count before WebKit's single-precision conversion.
        const css = Math.fround(Math.round(width * scale) / scale);
        const used = layout(Math.floor(Math.fround(css * scale)) / scale);
        outer = Math.ceil((used * scale) / 3) / scale;
        inner = used - outer;
        if (scale > 1 || !curves.rectangle) {
            if (used * scale >= 3 && outer < inner) webkitSides(bounds, used, outer, scale, fill);
            else for (let side = 0; side < 4; side++) fill(parsePathForBorder(curves, side));
            return true;
        }
    } else if (webkit) {
        // The two offsets cross the 1/64 CSS pixel layout grid separately.
        outer = Math.floor(layout(width / 3) * scale) / scale;
        inner = Math.ceil(layout((2 * width) / 3) * scale) / scale;
    }
    const split = (webkit ? width * scale : pixels) >= 3 && outer < inner;
    if (!square && (!split || (width >= 3 && 3 * outer === width))) return false;

    // Gecko retains fractional rounded edges at high density. At unit
    // density an axis-aligned translation is part of the snapping origin.
    let box = curves.rectangle ?? snapBox(bounds, model === 'blink' ? display : scale, layoutZoom);
    if (model === 'gecko' && scale > 1 && !square) box = bounds;
    if (model === 'gecko' && scale === 1) {
        const m = ctx.getTransform();
        if (!m.b && !m.c) {
            if (m.a === 1 && m.d === 1) box = snapBox(bounds, 1, { left: -m.e, top: -m.f });
            else if (square) return false;
        }
    }

    // A nested even-odd path and rectangular strokes use different
    // antialiasing at a fractional stripe edge. Keep the shared path
    // for touching sides, rounded corners and matching pixel grids.
    if (
        display !== 1 &&
        !Number.isInteger(scale / display) &&
        square &&
        box.width >= width * 2 &&
        box.height >= width * 2
    ) {
        ctx.save();
        try {
            const band = split ? Math.round(pixels / 3) : pixels;
            const w = Math.round(box.width * grid);
            const h = Math.round(box.height * grid);
            ctx.scale(1 / grid, 1 / grid);
            ctx.strokeStyle = asString(color);
            ctx.lineJoin = 'miter';
            ctx.miterLimit = 10;
            ctx.lineWidth = band;
            ctx.setLineDash([]);
            const stroke = (i: number) => ctx.strokeRect(box.left * grid + i, box.top * grid + i, w - 2 * i, h - 2 * i);
            stroke(band / 2);
            if (split) stroke(pixels - band / 2);
        } finally {
            ctx.restore();
        }
        return true;
    }

    const inset = (i: number) => {
        const fractional = webkit && (i * 64) % 1;
        const from = fractional ? bounds : box;
        const d = fractional ? layout(i) : i;
        const width = from.width - 2 * d;
        const height = from.height - 2 * d;
        if (width <= 0 || height <= 0) return;
        const edge = { left: from.left + d, top: from.top + d, width, height };
        const b = fractional ? snapBox(edge, scale, layoutZoom) : edge;
        if (square) ctx.rect(b.left, b.top, b.width, b.height);
        else ctx.roundRect(b.left, b.top, b.width, b.height, insetRadii(curves.radii, i));
    };
    ctx.fillStyle = asString(color);
    ctx.beginPath();
    inset(0);
    if (split) {
        inset(outer);
        inset(inner);
    }
    inset(width);
    ctx.fill('evenodd');
    return true;
};
