import { asString } from '../../css/types/color-utilities';
import type { ControlFrame, ToggleFace } from '../../dom/control-border';
import type { Box } from '../box-sizing';
import { appendControlRect } from './canvas-path';
import { releaseSurface, reserveSurface, type SurfaceBudget } from './surface-budget';

// Only use a raster for a control when a one-to-one device-pixel copy
// is possible. The caller retains its vector fallback.
export const withControlSurface = (
    ctx: CanvasRenderingContext2D,
    budget: SurfaceBudget,
    width: number,
    height: number,
    paint: (surface: CanvasRenderingContext2D) => boolean
): boolean => {
    const reserved = reserveSurface(budget, width, height);
    if (!reserved) return false;
    let canvas: HTMLCanvasElement | undefined;
    try {
        canvas = ctx.canvas.ownerDocument.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const surface = canvas.getContext('2d', { willReadFrequently: true });
        return !!surface && paint(surface);
    } finally {
        if (canvas) releaseSurface(canvas);
        budget.pixels -= reserved;
    }
};

// Desktop WebKit paints a one-device-pixel rim around its light search
// field with a second, fainter line under the 2x theme. The CSS border
// widths still determine the text origin.
const searchRim = (
    ctx: CanvasRenderingContext2D,
    { left, top, width, height }: Box,
    { fill, border, radius = 4 }: ControlFrame,
    density: number
): void => {
    const pixel = 1 / density;
    ctx.beginPath();
    appendControlRect(ctx, left, top, width, height, radius);
    ctx.fillStyle = asString(fill);
    ctx.fill();
    appendControlRect(ctx, left - pixel, top - pixel, width + 2 * pixel, height + pixel + 1, radius + pixel);
    const bottom = top + height;
    // Keep the hard stop inside the span. Core Graphics can discard the
    // leading colour of two coincident stops exactly at the origin.
    const rim = ctx.createLinearGradient(0, bottom - pixel, 0, bottom + 1);
    const disabled = fill !== 0xffffffff;
    const start = pixel / (1 + pixel);
    const shade = asString(disabled ? 0x0000001b : 0x0000003d);
    rim.addColorStop(start, asString(border));
    rim.addColorStop(start, shade);
    if (density > 1) {
        rim.addColorStop(2 * start, shade);
        rim.addColorStop(2 * start, asString(disabled ? 0x00000010 : 0x0000001f));
    }
    ctx.fillStyle = rim;
    ctx.fill('evenodd');
};

const paintSearch = (ctx: CanvasRenderingContext2D, box: Box, frame: ControlFrame, budget?: SurfaceBudget): void => {
    const m = ctx.getTransform();
    const d = m.d;
    const x = box.left - 1,
        y = box.top - 1,
        w = box.width + 2,
        h = box.height + 2;
    // Above 2x the platform resamples its 2x asset. The CPU canvas
    // uses the same interpolation as the platform's image renderer.
    if (!budget || d <= 2 || m.a !== d || m.b || m.c || ![d, w, h, x * d + m.e, y * d + m.f].every(Number.isInteger)) {
        return searchRim(ctx, box, frame, d > 1 ? 2 : 1);
    }
    const copied = withControlSurface(ctx, budget, w * d, h * d, (target) =>
        withControlSurface(ctx, budget, w * 2, h * 2, (source) => {
            source.scale(2, 2);
            searchRim(source, { ...box, left: 1, top: 1 }, frame, 2);
            target.drawImage(source.canvas, 0, 0, w * d, h * d);
            if (frame.fill === 0xffffffff) {
                // Integer interpolation truncates both sides of the transition.
                // Restore complementary coverage inside the opaque face.
                target.globalCompositeOperation = 'lighter';
                target.fillStyle = asString(0xffffff01);
                target.beginPath();
                appendControlRect(target, d, d, box.width * d, box.height * d, (frame.radius ?? 4) * d);
                target.fill();
                // The straight shadow bands also lose one alpha level.
                // These are measured transition intervals in sixteenths
                // of a 2x theme pixel. Select destination pixel centres.
                const margin = ((frame.radius ?? 4) + 1) * d;
                const span = w * d - 2 * margin;
                if (span > 0) {
                    const edge = (step: number) => Math.ceil((d * step) / 32 - 0.5);
                    const top = edge(19),
                        bottom = edge(17),
                        end = edge(23);
                    target.fillStyle = asString(0x00000001);
                    target.fillRect(margin, top, span, end - top);
                    target.fillRect(margin, (h - 1) * d + bottom, span, end - bottom);
                }
            }
            ctx.drawImage(target.canvas, x, y, w, h);
            return true;
        })
    );
    if (!copied) searchRim(ctx, box, frame, 2);
};

// Coverage over transparent, black and white backgrounds at the theme's
// native 2x. Each row gives side, upper and lower outsets in CSS pixels
// and the added alpha. A separate blur per widget stalls GPU readback.
const LIGHT_RIM = [
    [1.625, 1.375, 2, 3],
    [1.125, 0.875, 1.5, 8],
    [0.625, 0.25, 1, 17],
    [0.125, -0.25, 0.5, 30]
] as const;
const DARK_RIM = [
    [0.85, 0.85, 1.5, 10],
    [0.5, 0.5, 1, 21],
    [0.35, 0.25, 0.5, 42]
] as const;

const paintToggle = (
    ctx: CanvasRenderingContext2D,
    box: Box,
    { shadow, highlight, limit, trimRight, trimTop }: ToggleFace,
    radius: number,
    fill: number,
    end: number
): void => {
    // The subpixel edge of a shortened image covers about one quarter
    // of its leading pixel. Its lower edge stays on the same baseline.
    const left = box.left;
    const top = box.top + trimTop * 0.75;
    const width = box.width - trimRight;
    const height = box.height - trimTop * 0.75;
    if (width <= 0 || height <= 0) return;
    ctx.save();
    try {
        if (limit !== undefined && limit < width + 2) {
            ctx.beginPath();
            ctx.rect(left - 2, top - 2, limit + 2, height + 4);
            ctx.clip();
        }
        if (shadow !== undefined) {
            for (const [side, above, below, alpha] of highlight ? DARK_RIM : LIGHT_RIM) {
                ctx.fillStyle = asString((shadow & 0xffffff00) | alpha);
                ctx.beginPath();
                appendControlRect(
                    ctx,
                    left - side,
                    top - above,
                    width + 2 * side,
                    height + above + below,
                    radius + side
                );
                ctx.fill();
            }
        }
        // Fold the resampled lower edge into the gradient instead of
        // creating and scaling a new pair of canvases for every toggle.
        // A fractional image origin spreads the transition over two
        // device pixels, slightly biased towards the lower pixel.
        const band = 3 / 16;
        const fade = highlight || shadow === undefined ? 0 : trimTop ? Math.min(band, (trimTop * 17) / 16) : 1 / 8;
        const gradient = ctx.createLinearGradient(0, top, 0, top + height + fade);
        if (highlight) {
            gradient.addColorStop(0.035, asString(highlight));
            gradient.addColorStop(0.07, asString(fill));
            gradient.addColorStop(1, asString(end));
        } else {
            gradient.addColorStop(0, asString(fill));
            if (fade) {
                const start = trimTop ? Math.min(band, (trimTop * 15) / 16) : band;
                gradient.addColorStop((height - start) / (height + fade), asString(end));
                gradient.addColorStop(1, asString(end & 0xffffff00));
            } else gradient.addColorStop(1, asString(end));
        }
        ctx.beginPath();
        appendControlRect(ctx, left, top, width, height + fade, radius);
        ctx.fillStyle = gradient;
        ctx.fill();
    } finally {
        ctx.restore();
    }
};

export const paintControlFrame = (
    ctx: CanvasRenderingContext2D,
    box: Box,
    frame: ControlFrame,
    budget?: SurfaceBudget,
    inset = 1
): void => {
    const { left, top, width, height } = box;
    if (width <= 0 || height <= 0) return;
    if (frame.search) return paintSearch(ctx, box, frame, budget);
    const { fill, border, base, end, radius = 5 } = frame;
    if (frame.toggle && end !== undefined) return paintToggle(ctx, box, frame.toggle, radius, fill, end);
    if (base && width > 2 * base.inset && height > 2 * base.inset) {
        const d = base.inset;
        ctx.beginPath();
        appendControlRect(ctx, left + d, top + d, width - 2 * d, height - 2 * d, radius - d);
        ctx.fillStyle = asString(base.color);
        ctx.fill();
    }
    ctx.beginPath();
    if (fill !== border && width > 2 * inset && height > 2 * inset) {
        appendControlRect(ctx, left + inset, top + inset, width - 2 * inset, height - 2 * inset, radius - inset);
        if (fill) {
            ctx.fillStyle = asString(fill);
            ctx.fill();
        }
    }
    appendControlRect(ctx, left, top, width, height, radius);
    if (end !== undefined) {
        const gradient = ctx.createLinearGradient(0, top, 0, top + height);
        gradient.addColorStop(0, asString(fill));
        gradient.addColorStop(1, asString(end));
        ctx.fillStyle = gradient;
    } else ctx.fillStyle = asString(border);
    ctx.fill('evenodd');
};
