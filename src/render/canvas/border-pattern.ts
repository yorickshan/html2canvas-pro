import { FEATURES } from '../../core/features';
import { MAX_CACHED_TILE_PIXELS } from '../../core/constants';
import { paintModel } from '../../core/paint-model';
import { BORDER_STYLE } from '../../css/property-descriptors/border-style';
import type { Color } from '../../css/types/color';
import { asString } from '../../css/types/color-utilities';
import { blinkLayoutGrid, type Box } from '../box-sizing';
import type { BorderPaint } from '../border';
import { releaseSurface, reserveSurface, type SurfaceBudget } from './surface-budget';

// Keep the two end dashes whole, choosing the closest positive spacing.
const fitGap = (length: number, dash: number, gap: number): number => {
    const count = Math.floor((length + gap) / (dash + gap));
    const wider = (length - count * dash) / (count - 1);
    const narrower = (length - (count + 1) * dash) / count;
    return narrower <= 0 || Math.abs(gap - wider) < Math.abs(gap - narrower) ? wider : narrower;
};

export const fitDashes = (length: number, width: number, dotted: boolean): [number, number] | undefined => {
    const dash = dotted ? width : width * (width < 3 ? 3 : 2);
    const gap = dotted ? width : dash - width;
    if (length <= dash * 2) return;
    const pair = dash * 2 + gap;
    if (length <= pair) {
        const factor = length / pair;
        return [dash * factor, gap * factor];
    }
    return [dash, fitGap(length, dash, gap)];
};

type Stroke = (from: number, to: number, dash: number, gap?: number, phase?: number) => void;

// WebKit paints solid ends and centres a run of equal strokes and gaps.
// The edges of a device-pixel-wide rule snap in the direction of the run.
const webkitPattern = (
    ctx: CanvasRenderingContext2D,
    stroke: Stroke,
    length: number,
    width: number,
    dotted: boolean,
    scale: number,
    vertical: boolean,
    joined: boolean
) => {
    const cap = dotted ? width : Math.min(2 * width, Math.max(width, length / 3));
    const room = length - 2 * cap;
    const dash = dotted ? width : Math.min(3 * width, Math.max(width, room / 3));
    if (room <= 0) {
        ctx.fillRect(0, 0, length, width);
        return;
    }
    // Skia antialiases isolated edges and scaled strokes. At unit scale
    // joined sides use whole pixels and a constant dash width.
    const skia = FEATURES.WEBKIT_SKIA;
    const precise = skia && (!joined || scale !== 1);
    const hasInterior = room > dash + 1;
    const short = !precise && room < 2 * dash;
    const centre = (length - dash) / 2;
    let end = cap;
    if (short) {
        if (skia) end = Math.round(hasInterior ? centre : cap);
        else if (hasInterior) end = Math.ceil(centre * scale) / scale;
    }
    ctx.fillRect(0, 0, end, width);
    ctx.fillRect(length - end, 0, end, width);
    if (!hasInterior || short) return;
    if (!precise && room <= 3 * dash && dash !== width) {
        const left = skia ? Math.round(centre) : Math.floor(centre * scale) / scale;
        const right = skia ? Math.round((length + dash) / 2) : length - left;
        ctx.fillRect(left, 0, right - left, width);
        return;
    }
    const count = Math.floor(room / dash);
    const offset = ((count % 2 ? 0 : dash) - (room - count * dash)) / 2;
    if (skia) return stroke(cap, length - cap, dash, dash, dash + (precise ? offset : Math.floor(offset)));
    const thin = width * scale === 1;
    const shift = (thin && vertical ? Math.floor : Math.ceil)(offset * scale) / scale;
    const extra = thin ? 0 : 2 * (shift - offset);
    if (extra >= dash) stroke(cap, length - cap, dash, dash, dash + offset);
    else stroke(cap, length - cap, dash + extra, dash - extra, dash + shift);
};

const geckoPattern = (
    ctx: CanvasRenderingContext2D,
    stroke: Stroke,
    length: number,
    width: number,
    dotted: boolean,
    joined: boolean,
    side: number,
    box: Box,
    source: Box
) => {
    if (!dotted) {
        // Half dashes meet solid corners. Free ends both need a full dash.
        const cap = joined && width > 1 ? width : 0;
        const room = length - 2 * cap;
        if (room < (cap ? 2 : 3) * width) {
            ctx.fillRect(0, 0, length, width);
            return;
        }
        const count = Math.floor(room / (1.5 * width));
        const ends = cap ? 0 : 2;
        const dash = (2 * room) / (4 * Math.ceil((count - ends) / 4) + ends);
        if (cap) {
            ctx.fillRect(0, 0, cap, width);
            ctx.fillRect(length - cap, 0, cap, width);
        }
        stroke(cap, length - cap, dash, dash, cap ? dash / 2 : 0);
    } else if (width <= 2) {
        // Thin square dots continue clockwise across the four sides.
        const x = box.width - width;
        const y = box.height - width;
        const phase = !joined || !side ? 0 : side === 1 ? x : side === 2 ? -2 * x - y : -2 * (x + y);
        // The first dot of a hairline starts at a whole CSS pixel even
        // when the box has been snapped to a denser device grid.
        const start = (rect: Box) =>
            side % 2 ? rect.top + (side === 3 ? rect.height : 0) : rect.left + (side === 2 ? rect.width : 0);
        const offset = width < 2 ? Math.round(start(source)) - start(box) : 0;
        if (side < 2) stroke(offset, length, width, width, phase);
        else stroke(0, length + offset, width, width, phase - offset);
    } else {
        const radius = width / 2;
        const span = length - width;
        if (span < width && !joined) return;
        const steps = 2 * Math.ceil(Math.round(span / width) / 2);
        if (steps < 2) return;
        const step = span / steps;
        // Bound path construction on long rules. A zero-length dash with
        // round caps repeats entirely in the native stroke implementation.
        if (steps > 4096) {
            ctx.lineCap = 'round';
            stroke(radius + (joined ? 0 : step), length - radius, 0, step * 2);
            return;
        }
        ctx.beginPath();
        for (let i = joined ? 0 : 1; i <= steps; i += 2) {
            const center = radius + i * step;
            ctx.moveTo(center + radius, radius);
            ctx.arc(center, radius, radius, 0, 2 * Math.PI);
        }
        ctx.fill();
    }
};

const blinkPattern = (
    ctx: CanvasRenderingContext2D,
    stroke: Stroke,
    length: number,
    width: number,
    dotted: boolean
) => {
    if (!dotted) {
        const pattern = fitDashes(length, width, false);
        if (!pattern) ctx.fillRect(0, 0, length, width);
        else stroke(0, length, pattern[0], pattern[1]);
    } else if (width <= 3 && Number.isInteger(width) && Number.isInteger(length)) {
        // Narrow dots are square. Distribute the remaining integral pixels
        // over the end gaps instead of smearing every dot by a fraction.
        const period = 2 * width;
        const delta = (length % period || (width === 2 ? 0 : period)) - width;
        if (!delta) {
            stroke(0, length, width);
            return;
        }
        const first = width + Number(delta === width);
        const last = width + Number(delta === 3);
        ctx.beginPath();
        ctx.rect(0, 0, first, width);
        ctx.rect(length - last, 0, last, width);
        ctx.fill();
        stroke(period + Math.sign(delta), length - last - 1, width);
    } else {
        // Move the centres inside the edge. Bias a repeated zero-length
        // dash slightly inwards to keep the last cap on the path.
        const radius = width / 2;
        if (length <= width) {
            ctx.beginPath();
            ctx.arc(radius, radius, radius, 0, 2 * Math.PI);
            ctx.fill();
            return;
        }
        const distance =
            length < 2 * width ? 2 * width : length < 3 * width ? length - width : width + fitGap(length, width, width);
        ctx.lineCap = 'round';
        stroke(radius, length - radius, 0, Math.max(width / 2, distance - 0.01));
    }
};

type Pattern = { style: BORDER_STYLE; width: number; color: Color };
const DOT_ORDER = [0, 2, 3, 1];

// Paint the vertical strokes over the horizontal ones, including their
// shared end dots. A translucent border needs the union's alpha once.
export const drawDottedBox = (
    ctx: CanvasRenderingContext2D,
    paint: BorderPaint,
    border: Pattern,
    scale: number,
    budget?: SurfaceBudget
): boolean => {
    const box = paint.curves.rectangle;
    if (!box) return false;
    const draw = (target: CanvasRenderingContext2D, edge: Pattern) => {
        for (const side of DOT_ORDER) drawPatternedSide(target, paint, side, edge, true, scale);
    };
    const alpha = border.color & 255;
    if (alpha === 255 && ctx.globalAlpha === 1) {
        draw(ctx, border);
        return true;
    }
    if (!budget) return false;
    const { a, b, c, d, e, f } = ctx.getTransform();
    if (b || c || a <= 0 || d <= 0) return false;
    const left = Math.max(0, Math.floor(box.left * a + e));
    const top = Math.max(0, Math.floor(box.top * d + f));
    const width = Math.min(ctx.canvas.width, Math.ceil((box.left + box.width) * a + e)) - left;
    const height = Math.min(ctx.canvas.height, Math.ceil((box.top + box.height) * d + f)) - top;
    if (width <= 0 || height <= 0) return true;
    // A fully visible tile starting on a device pixel can be reused
    // across translations. The colour is opaque until the final draw.
    const full =
        width * height <= MAX_CACHED_TILE_PIXELS &&
        box.left * a + e === left &&
        box.top * d + f === top &&
        box.width * a === width &&
        box.height * d === height;
    // Clearing and repainting a used tile can change Skia's edge coverage.
    // Reuse the finished pixels only. Alpha is applied separately below.
    const key = full
        ? `${a}/${d}/${blinkLayoutGrid(paint.container)}/${border.width}/${border.color >>> 8}`
        : undefined;
    const sample = budget.sample;
    const cached =
        key &&
        sample?.source === 'dots' &&
        sample.key === key &&
        sample.bitmap.width === width &&
        sample.bitmap.height === height
            ? sample
            : undefined;
    const reserved = cached?.reserved ?? reserveSurface(budget, width, height);
    if (!reserved) return false;

    // Check the surface out while painting. An exception or a failed
    // getContext must release both the pixels and their reservation.
    if (cached) budget.sample = undefined;
    let surface = cached?.bitmap;
    try {
        if (!surface) {
            surface = ctx.canvas.ownerDocument.createElement('canvas');
            surface.width = width;
            surface.height = height;
            const target = surface.getContext('2d');
            if (!target) return false;
            target.setTransform(a, 0, 0, d, e - left, f - top);
            draw(target, { ...border, color: (border.color | 255) >>> 0 });
        }
        ctx.save();
        try {
            ctx.resetTransform();
            ctx.globalAlpha *= alpha / 255;
            ctx.drawImage(surface, left, top);
        } finally {
            ctx.restore();
        }
        if (key) budget.sample = cached ?? { source: 'dots', bitmap: surface, reserved, key };
        return true;
    } finally {
        if (!budget.sample) {
            budget.pixels -= reserved;
            if (surface) releaseSurface(surface);
        }
    }
};

// A straight side is a horizontal stroke in local coordinates. Curved
// joins and mixed adjacent borders keep their original clipped paths.
export const drawPatternedSide = (
    ctx: CanvasRenderingContext2D,
    paint: BorderPaint,
    side: number,
    border: Pattern,
    joined: boolean,
    scale: number
): boolean => {
    const box = paint.curves.rectangle;
    if (!box) return false;
    const { style, color } = border;
    const dotted = style === BORDER_STYLE.DOTTED;
    const model = paintModel();
    if (joined && model === 'blink' && !dotted) {
        // Transformed dashes need the shared diagonal clips, including
        // when the transform came from a parent or a fractional crop.
        const m = ctx.getTransform();
        if (m.a !== scale || m.b || m.c || m.d !== scale || m.e % 1 || m.f % 1) return false;
    }
    const vertical = side === 1 || side === 3;
    // Blink fits the end dots and switches from square to circular
    // dots in layout pixels. The capture scale is independent.
    const grid = model === 'blink' && dotted ? blinkLayoutGrid(paint.container) : 1;
    const width = grid === 1 ? border.width : Math.max(1, Math.round(border.width * grid));
    const span = vertical ? box.height : box.width;
    const length = grid === 1 ? span : Math.round(span * grid);
    if (length <= 0) return true;
    const x = box.left + (side === 1 ? box.width - border.width : 0);
    const y = box.top + (side === 2 ? box.height - border.width : 0);
    ctx.save();
    try {
        if (vertical) ctx.transform(0, 1, 1, 0, x, y);
        else ctx.translate(x, y);
        if (grid !== 1) ctx.scale(1 / grid, 1 / grid);
        const sharedDots =
            dotted &&
            ((model === 'blink' && (color & 255) === 255 && ctx.globalAlpha === 1) ||
                (model === 'gecko' && width <= 2));
        if (vertical && joined && !sharedDots) {
            // Do not blend a shared corner twice.
            if (length <= width * 2) return true;
            ctx.beginPath();
            ctx.rect(width, 0, length - 2 * width, width);
            ctx.clip();
        }
        ctx.fillStyle = ctx.strokeStyle = asString(color);
        ctx.lineWidth = width;
        ctx.lineCap = 'butt';
        const stroke: Stroke = (from, to, dash, gap = dash, phase = 0) => {
            if (from >= to) return;
            ctx.setLineDash([dash, gap]);
            ctx.lineDashOffset = phase;
            ctx.beginPath();
            ctx.moveTo(from, width / 2);
            ctx.lineTo(to, width / 2);
            ctx.stroke();
        };
        if (model === 'webkit') webkitPattern(ctx, stroke, length, width, dotted, scale, vertical, joined);
        else if (model === 'gecko')
            geckoPattern(ctx, stroke, length, width, dotted, joined, side, box, paint.container.bounds);
        else blinkPattern(ctx, stroke, length, width, dotted);
        return true;
    } finally {
        ctx.restore();
    }
};
