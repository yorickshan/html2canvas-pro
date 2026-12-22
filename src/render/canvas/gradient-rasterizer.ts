/** Shared Canvas gradient painting for backgrounds, masks and border images. */
import {
    CSSGradientImage,
    CSSImageType,
    GradientColorStop,
    isLinearGradient,
    isRepeatingLinearGradient,
    isConicGradient,
    isRepeatingConicGradient
} from '../../css/types/image';
import { calculateGradientDirection, calculateRadius, processColorStops } from '../../css/types/functions/gradient';
import { FIFTY_PERCENT, getAbsoluteValue } from '../../css/types/length-percentage';
import { asString, pack } from '../../css/types/color-utilities';
import { at } from '../../core/util';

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
export const stackRepeatingStops = (processed: GradientColorStop[], extent = 1): StringColorStop[] | null => {
    const first = at(processed, 0);
    const last = at(processed, processed.length - 1);
    const period = last.stop - first.stop;
    if (!(period > 0)) return null;

    const maxCycles = Math.min(1024, Math.max(1, Math.floor(16384 / processed.length)));
    if (extent / period > maxCycles) {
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
            { stop: 0, color: asString(color) },
            { stop: 1, color: asString(color) }
        ];
    }

    const remainder = first.stop % period;
    const start = remainder > 0 ? remainder - period : remainder;
    const cycles = Math.ceil((extent - start) / period);
    const repeated: GradientColorStop[] = [];
    for (let k = 0; k < cycles; k++) {
        const origin = start + k * period;
        for (const item of processed) {
            repeated.push({ stop: origin + (item.stop - first.stop), color: item.color });
        }
    }
    return toCanvasStops(repeated, extent);
};

interface GradientArea {
    left: number;
    top: number;
    width: number;
    height: number;
}

export const isSolidGradient = (image: CSSGradientImage): boolean => {
    const first = image.stops[0];
    return (
        !!first &&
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

/**
 * The path, if any, was constructed in page coordinates before applying
 * the gradient transform. Rectangular masks and border images use fillRect.
 */
export const paintGradient = (
    ctx: CanvasRenderingContext2D,
    image: CSSGradientImage,
    area: GradientArea,
    useCurrentPath = false
): void => {
    const { left, top, width, height } = area;
    const { type } = image;
    if (isSolidGradient(image)) {
        // Skip the offscreen bitmap and colour dithering for flat fills.
        ctx.fillStyle = asString(at(image.stops, 0).color);
    } else if (isLinearGradient(image) || isRepeatingLinearGradient(image)) {
        const [length, x0, x1, y0, y1] = calculateGradientDirection(image.angle, width, height);
        const gradient = ctx.createLinearGradient(left + x0, top + y0, left + x1, top + y1);
        addStops(
            gradient,
            processColorStops(image.stops, length || 1, image.interpolation),
            type === CSSImageType.REPEATING_LINEAR_GRADIENT
        );
        ctx.fillStyle = gradient;
    } else {
        const cx = getAbsoluteValue(image.position[0] ?? FIFTY_PERCENT, width);
        const cy = getAbsoluteValue(image.position[1] ?? FIFTY_PERCENT, height);
        if (isConicGradient(image) || isRepeatingConicGradient(image)) {
            // Canvas starts at 3 o'clock, CSS starts at 12 o'clock.
            const gradient = ctx.createConicGradient(image.angle - Math.PI / 2, left + cx, top + cy);
            addStops(
                gradient,
                processColorStops(image.stops, 1, image.interpolation),
                type === CSSImageType.REPEATING_CONIC_GRADIENT
            );
            ctx.fillStyle = gradient;
        } else {
            const [rx, ry] = calculateRadius(image, cx, cy, width, height);
            if (!(rx > 0 && ry > 0)) {
                ctx.fillStyle = asString(at(image.stops, image.stops.length - 1).color);
            } else {
                const repeating = type === CSSImageType.REPEATING_RADIAL_GRADIENT;
                // Radial stops can lie beyond the ending ellipse. Extend to
                // the last stop, or all the way to the corner for repeats.
                const processed = processColorStops(image.stops, rx, image.interpolation);
                const extent = Math.max(
                    1,
                    repeating
                        ? Math.hypot(Math.max(cx, width - cx) / rx, Math.max(cy, height - cy) / ry)
                        : (processed[processed.length - 1]?.stop ?? 1)
                );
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
