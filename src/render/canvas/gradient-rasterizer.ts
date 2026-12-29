/** Shared Canvas gradient painting for backgrounds, masks and border images. */
import {
    CSSGradientImage,
    CSSImageType,
    CSSRadialGradientImage,
    CSSRadialShape,
    CSSRadialExtent,
    GradientColorStop,
    isLinearGradient,
    isRepeatingLinearGradient,
    isConicGradient,
    isRepeatingConicGradient
} from '../../css/types/image-types';
import { calculateGradientDirection, calculateRadius, processColorStops } from '../../css/types/functions/gradient';
import { FIFTY_PERCENT, getAbsoluteValue } from '../../css/types/length-percentage';
import { asString, pack } from '../../css/types/color-utilities';
import { at } from '../../core/util';
import type { Box } from '../box-sizing';
import { FEATURES } from '../../core/features';
import { isBlink, isWebKit } from '../../core/paint-model';

export interface StringColorStop {
    stop: number;
    color: string;
}

// CSS interpolates premultiplied colours. Canvas interpolates RGB and
// alpha separately, so transparent black can darken a coloured fade.
const mix = (a: number, b: number, t: number): number => {
    const left = (a & 255) * (1 - t);
    const right = (b & 255) * t;
    const alpha = left + right;
    if (!alpha) return 0;
    const channel = (shift: number) =>
        Math.round((((a >>> shift) & 255) * left + ((b >>> shift) & 255) * right) / alpha);
    return pack(channel(24), channel(16), channel(8), alpha / 255);
};

/** Clip in colour space as well as position, including partially visible cycles. */
export const toCanvasStops = (processed: GradientColorStop[], extent = 1): StringColorStop[] => {
    const stops: StringColorStop[] = [];
    let previous: GradientColorStop | undefined;
    const push = (stop: number, color: number) => stops.push({ stop, color: asString(color) });
    for (const current of processed) {
        if (previous && current.stop > 0 && previous.stop < extent && current.stop > previous.stop) {
            const from = previous.stop;
            const span = current.stop - from;
            const start = Math.max(0, from);
            const end = Math.min(extent, current.stop);
            const a = from < 0 ? mix(previous.color, current.color, -from / span) : previous.color;
            const b =
                current.stop > extent ? mix(previous.color, current.color, (extent - from) / span) : current.color;
            if (from < 0) push(0, a);
            if ((a & 255) !== (b & 255) && a >>> 8 !== b >>> 8) {
                if (!(a & 255)) push(start / extent, b & 0xffffff00);
                else if (!(b & 255)) push(end / extent, a & 0xffffff00);
                else {
                    // A few intermediate colours approximate the non-linear
                    // unpremultiplication when both endpoints are visible.
                    for (let i = 1; i < 8; i++) push((start + (end - start) * (i / 8)) / extent, mix(a, b, i / 8));
                }
            }
            if (current.stop > extent) push(1, b);
        }
        if (current.stop > extent) {
            if (!stops.length) push(1, current.color);
            break;
        }
        if (current.stop >= 0) push(current.stop / extent, current.color);
        previous = current;
    }
    if (!stops.length && previous) push(0, previous.color);
    return stops;
};

/**
 * Preserve the phase of the first stop. Start one cycle before zero when
 * necessary, and let toCanvasStops interpolate the two clipped edges.
 */
const expandStops = (
    processed: GradientColorStop[],
    extent: number,
    webKitCorner = false
): GradientColorStop[] | null => {
    const first = at(processed, 0);
    const last = at(processed, processed.length - 1);
    const period = last.stop - first.stop;
    if (!(period > 0)) return null;

    const maxCycles = Math.min(1024, Math.max(1, Math.floor(16384 / processed.length)));
    const reach = webKitCorner ? Math.max(extent, last.stop) : extent;
    if (reach / period > maxCycles) {
        // Very dense repeats converge to the weighted mean of one cycle.
        // No period stretching, and no unbounded stop expansion.
        let color = first.color;
        let weight = 0;
        for (let i = 1; i < processed.length; i++) {
            const a = at(processed, i - 1);
            const b = at(processed, i);
            const span = b.stop - a.stop;
            if (span <= 0) continue;
            weight += span;
            color = mix(color, mix(a.color, b.color, 0.5), span / weight);
        }
        return [
            { stop: 0, color },
            { stop: 1, color }
        ];
    }

    const remainder = first.stop % period;
    const start = remainder > 0 ? remainder - period : remainder;
    const cycles = Math.ceil((reach - start) / period) + (webKitCorner ? 1 : 0);
    // WebKit stops adding colours after it crosses the unscaled corner.
    // Keep a complete original cycle if it already covers that distance.
    const end = webKitCorner ? Math.fround(extent) : 0;
    const keepOriginal = webKitCorner && Math.fround(last.stop) >= end;
    const repeated: GradientColorStop[] = [];
    for (let k = 0; k < cycles; k++) {
        const origin = start + k * period;
        for (const item of processed) {
            const stop = origin + (item.stop - first.stop);
            repeated.push({ stop, color: item.color });
            if (webKitCorner && !item.sampled) {
                const done = keepOriginal
                    ? item === last && Math.fround(stop) >= Math.fround(last.stop)
                    : Math.fround(stop) > end;
                if (done) return repeated;
            }
        }
    }
    return repeated;
};

export const stackRepeatingStops = (processed: GradientColorStop[], extent = 1): StringColorStop[] | null => {
    const repeated = expandStops(processed, extent);
    return repeated && toCanvasStops(repeated, extent);
};

export const isSolidGradient = (image: CSSGradientImage): boolean => {
    const first = image.stops[0];
    return (
        !!first &&
        !('startCircle' in image && image.startCircle) &&
        image.interpolation?.hueMethod !== 'longer' &&
        image.stops.every((stop) => stop.hint || stop.color === first.color)
    );
};

const addStops = (gradient: CanvasGradient, processed: GradientColorStop[], repeating: boolean, extent = 1) => {
    const stops = repeating ? stackRepeatingStops(processed, extent) : toCanvasStops(processed, extent);
    if (!stops) {
        const color = asString(at(processed, processed.length - 1).color);
        gradient.addColorStop(0, color);
        gradient.addColorStop(1, color);
        return;
    }
    for (const stop of stops) gradient.addColorStop(stop.stop, stop.color);
};

// A singular ellipse transform paints black in WebKit with Skia. Core
// Graphics leaves a directly painted tile transparent, but can draw the
// last stop when tiling. Resolve this before the solid or luminance shortcuts.
export const resolveGradientTile = (
    image: CSSGradientImage,
    { width, height }: Pick<Box, 'width' | 'height'>,
    direct: boolean
): CSSGradientImage => {
    if (!('shape' in image) || image.shape !== CSSRadialShape.ELLIPSE || image.startCircle || !isWebKit()) return image;
    const { size } = image;
    // A single explicit radius denotes a circle, even when CSSOM omits
    // the keyword. Farthest-side/corner cannot collapse on a positive tile.
    if (
        Array.isArray(size)
            ? size.length !== 2
            : size === CSSRadialExtent.FARTHEST_SIDE || size === CSSRadialExtent.FARTHEST_CORNER
    )
        return image;
    const skia = FEATURES.WEBKIT_SKIA;
    if (!skia && !direct) return image;
    const cx = getAbsoluteValue(image.position[0] ?? FIFTY_PERCENT, width);
    const cy = getAbsoluteValue(image.position[1] ?? FIFTY_PERCENT, height);
    const [rx, ry] = calculateRadius(image, cx, cy, width, height);
    if (rx > 0 && ry > 0) return image;
    return { type: CSSImageType.LINEAR_GRADIENT, angle: 0, stops: [{ color: skia ? 0xff : 0, stop: null }] };
};

// Keep only the most recent numeric ramp on the background renderer.
// Its length resolves absolute stops. The origin, repeat count and
// destination transform are applied separately on every draw.
export interface GradientCache {
    last?: { image: CSSGradientImage; length: number; stops: GradientColorStop[] };
}

const resolveStops = (image: CSSGradientImage, length: number, cache?: GradientCache): GradientColorStop[] => {
    const last = cache?.last;
    if (last?.image === image && last.length === length) return last.stops;
    const stops = processColorStops(image.stops, length, image.interpolation);
    if (cache) cache.last = { image, length, stops };
    return stops;
};

const collapsedRadialColor = (image: CSSRadialGradientImage, cache?: GradientCache): number => {
    const last = at(image.stops, image.stops.length - 1).color;
    if (image.type !== CSSImageType.REPEATING_RADIAL_GRADIENT || !isBlink()) return last;

    // Blink averages the four channels independently, before compositing.
    // Each endpoint contributes half of each adjacent interval. Hard stops
    // therefore have no weight on the side where the interval vanishes.
    const stops = resolveStops(image, 0, cache);
    let r = 0,
        g = 0,
        b = 0,
        alpha = 0,
        total = 0;
    for (let i = 0; i < stops.length; i++) {
        const { color, stop } = at(stops, i);
        const weight = (stops[i + 1]?.stop ?? stop) - (stops[i - 1]?.stop ?? stop);
        r += (color >>> 24) * weight;
        g += ((color >>> 16) & 255) * weight;
        b += ((color >>> 8) & 255) * weight;
        alpha += (color & 255) * weight;
        total += weight;
    }
    return total > 0
        ? pack(Math.round(r / total), Math.round(g / total), Math.round(b / total), alpha / total / 255)
        : last;
};

const circleGradient = (
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    { position, radius }: NonNullable<CSSRadialGradientImage['startCircle']>,
    stops: CSSRadialGradientImage['stops'],
    { left, top, width, height }: Box,
    x: number,
    y: number,
    r: number
): CanvasGradient | string => {
    const x0 = left + getAbsoluteValue(position[0], width);
    const y0 = top + getAbsoluteValue(position[1], height);
    const x1 = left + x;
    const y1 = top + y;
    if (x0 === x1 && y0 === y1 && radius === r) {
        const last = asString(at(stops, stops.length - 1).color);
        if (r === 0) return last;
        // Identical circles have no swept area in Canvas. Blink instead
        // paints the limiting hard edge between the two endpoint colours.
        if (isBlink()) {
            const edge = ctx.createRadialGradient(x0, y0, 0, x1, y1, r);
            edge.addColorStop(1, asString(at(stops, 0).color));
            edge.addColorStop(1, last);
            return edge;
        }
    }
    if (stops.length === 1 && Math.hypot(x1 - x0, y1 - y0) < Math.abs(r - radius)) return asString(at(stops, 0).color);
    const gradient = ctx.createRadialGradient(x0, y0, radius, x1, y1, r);
    addStops(gradient, processColorStops(stops, 1), false);
    return gradient;
};

// The Core Graphics software ramp uses its final generated stop as
// the radius. Limit this path to transitions that Canvas can reproduce
// directly. Other paint targets keep the full geometric radius.
export const canSampleRadialRepeat = (
    image: CSSRadialGradientImage,
    { width, height }: Pick<Box, 'width' | 'height'>
): boolean => {
    if (
        image.startCircle ||
        image.shape !== CSSRadialShape.ELLIPSE ||
        !image.stops.every((s) => !s.oklab && !s.hint && (s.color & 255) === 255)
    )
        return false;
    const x = getAbsoluteValue(image.position[0] ?? FIFTY_PERCENT, width);
    const y = getAbsoluteValue(image.position[1] ?? FIFTY_PERCENT, height);
    if (x < 0 || y < 0 || x > width || y > height) return false;
    const [rx, ry] = calculateRadius(image, x, y, width, height);
    const first = image.stops[0]?.stop;
    return rx > ry && ry > 0 && (!first || getAbsoluteValue(first, rx) === 0);
};

/**
 * The path, if any, was constructed in page coordinates before applying
 * the gradient transform. Rectangular masks and border images use fillRect.
 */
export const paintGradient = (
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    image: CSSGradientImage,
    area: Box,
    useCurrentPath = false,
    cache?: GradientCache,
    softwareTile = false
): void => {
    const { left, top, width, height } = area;
    const { type } = image;
    if (!image.stops.length) return;
    if (isSolidGradient(image)) {
        // Skip the offscreen bitmap and colour dithering for flat fills.
        ctx.fillStyle = asString(at(image.stops, 0).color);
    } else if (isLinearGradient(image) || isRepeatingLinearGradient(image)) {
        const [length, x0, x1, y0, y1] = calculateGradientDirection(image.angle, width, height, image.line);
        if (!length && !isWebKit()) {
            ctx.fillStyle = asString(at(image.stops, image.stops.length - 1).color);
        } else {
            // WebKit uses a one-pixel horizontal ramp for coincident endpoints.
            const gradient = ctx.createLinearGradient(left + x0, top + y0, left + (length ? x1 : x0 + 1), top + y1);
            addStops(
                gradient,
                resolveStops(image, length || 1, cache),
                type === CSSImageType.REPEATING_LINEAR_GRADIENT
            );
            ctx.fillStyle = gradient;
        }
    } else {
        const cx = getAbsoluteValue(image.position[0] ?? FIFTY_PERCENT, width);
        const cy = getAbsoluteValue(image.position[1] ?? FIFTY_PERCENT, height);
        if (isConicGradient(image) || isRepeatingConicGradient(image)) {
            // Canvas starts at 3 o'clock, CSS starts at 12 o'clock.
            const gradient = ctx.createConicGradient(image.angle - Math.PI / 2, left + cx, top + cy);
            addStops(gradient, resolveStops(image, 1, cache), type === CSSImageType.REPEATING_CONIC_GRADIENT);
            ctx.fillStyle = gradient;
        } else {
            const [rx, ry] = calculateRadius(image, cx, cy, width, height);
            if (image.startCircle) {
                ctx.fillStyle = circleGradient(ctx, image.startCircle, image.stops, area, cx, cy, rx);
            } else if (!(rx > 0 && ry > 0)) {
                ctx.fillStyle = asString(collapsedRadialColor(image, cache));
            } else {
                let repeating = type === CSSImageType.REPEATING_RADIAL_GRADIENT;
                // Radial stops can lie beyond the ending ellipse. Extend to
                // the last stop, or all the way to the corner for repeats.
                let processed = resolveStops(image, rx, cache);
                let extent: number;
                if (repeating) {
                    const dx = Math.max(cx, width - cx);
                    const dy = Math.max(cy, height - cy);
                    extent = Math.max(1, Math.hypot(dx / rx, dy / ry));
                    // WebKit determines the repeat count before it scales the
                    // ellipse. A wide ellipse can run out of stops early.
                    // Off-tile centres and transition hints have different
                    // geometry or sampling. Keep the normal range for them.
                    if (rx > ry && dx <= width && dy <= height && isWebKit() && !image.stops.some((s) => s.hint)) {
                        const corner = Math.max(1, Math.hypot(dx, dy) / rx);
                        const expanded = softwareTile || corner < extent ? expandStops(processed, corner, true) : null;
                        if (expanded) {
                            processed = expanded;
                            repeating = false;
                            if (softwareTile) extent = at(processed, processed.length - 1).stop;
                        }
                    }
                } else extent = Math.max(1, processed[processed.length - 1]?.stop ?? 1);
                ctx.save();
                try {
                    ctx.translate(left + cx, top + cy);
                    if (rx !== ry) ctx.scale(1, ry / rx);
                    // Canvas extends the last stop itself. An opaque underlay
                    // would show through transparent stops inside the ellipse.
                    const gradient = ctx.createRadialGradient(0, 0, 0, 0, 0, rx * extent);
                    addStops(gradient, processed, repeating, extent);
                    ctx.fillStyle = gradient;
                    if (useCurrentPath) ctx.fill();
                    else ctx.fillRect(-cx, (-cy * rx) / ry, width, (height * rx) / ry);
                } finally {
                    ctx.restore();
                }
                return;
            }
        }
    }
    if (useCurrentPath) ctx.fill();
    else ctx.fillRect(left, top, width, height);
};
