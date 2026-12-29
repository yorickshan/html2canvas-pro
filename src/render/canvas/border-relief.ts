import { FEATURES } from '../../core/features';
import { BORDER_STYLE } from '../../css/property-descriptors/border-style';
import type { Color } from '../../css/types/color';
import { asString, pack } from '../../css/types/color-utilities';
import { rgb2rgbLinear } from '../../css/types/color-spaces/srgb';
import { blinkLayoutGrid } from '../box-sizing';
import type { BorderPaint } from '../border';

const luminance = (color: Color): number => {
    const [r, g, b] = rgb2rgbLinear([(color >>> 24) / 255, ((color >>> 16) & 255) / 255, ((color >>> 8) & 255) / 255]);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

// CSS leaves the exact 3D colours to the UA. Gecko keeps the source as
// its highlight. The other engines scale sRGB channels together, using
// two highlights for very dark colours so black still has contrast.
export const borderShades = (color: Color, gecko: boolean, webkit: boolean): [Color, Color] => {
    const r = color >>> 24;
    const g = (color >>> 16) & 255;
    const b = (color >>> 8) & 255;
    const a = (color & 255) / 255;
    if (gecko) {
        return r || g || b
            ? [pack((2 * r) / 3, (2 * g) / 3, (2 * b) / 3, a), color]
            : [pack(76, 76, 76, a), pack(178, 178, 178, a)];
    }
    const light = luminance(color);
    const shade = (red: number, green: number, blue: number, shift: number): Color => {
        const value = Math.max(red, green, blue);
        if (value === 0) return shift < 0 ? color : pack(84, 84, 84, a);
        const factor = Math.min(255, Math.max(0, value + shift * 255)) / value;
        const channel = (c: number) => (webkit ? Math.round(c * factor) : (c * factor * 256) / 255);
        return pack(channel(red), channel(green), channel(blue), a);
    };
    if (!webkit && FEATURES.GRAY_TABLE_BORDER) {
        // Blink used the original colour for the highlight unless the
        // two sides would have less than 1.75:1 contrast.
        const dark = shade(r, g, b, -0.33);
        return [dark, (light + 0.05) / (luminance(dark) + 0.05) < 1.75 ? shade(r, g, b, 0.33) : color];
    }
    // Relative luminance of #202020 and #ebebeb, respectively.
    if (light <= 0.014444) {
        const first = shade(r, g, b, 0.33);
        if (webkit && FEATURES.WEBKIT_SINGLE_HIGHLIGHT) return [color, first];
        return [first, shade(first >>> 24, (first >>> 16) & 255, (first >>> 8) & 255, 0.33)];
    }
    return [shade(r, g, b, -0.33), light > 0.83077 ? color : shade(r, g, b, 0.33)];
};

// A uniform opaque groove/ridge can overpaint both horizontal edges.
// The vertical edges have one hard join (same shade) and one antialiased
// join (different shades). Canvas clips always antialias a diagonal, so
// use one rectangular step per output pixel for the hard edge. Bound the
// work for thick or highly magnified styles and keep the general paths.
const MAX_JOIN_STEPS = 64;
export const drawReliefBox = (
    ctx: CanvasRenderingContext2D,
    { curves, container }: BorderPaint,
    { width, color, style }: { width: number; color: Color; style: BORDER_STYLE }
): boolean => {
    const box = curves.rectangle;
    if (!box || !container.blinkGrid || (color & 255) !== 255) return false;
    const grid = blinkLayoutGrid(container);
    const pixels = Math.round(width * grid);
    const span = pixels / grid;
    if (pixels < 2 || 2 * span > Math.min(box.width, box.height)) return false;
    const { a, b, c, d, f } = ctx.getTransform();
    const steps = Math.round(a * span);
    if (b || c || a !== d || steps < 1 || steps > MAX_JOIN_STEPS) return false;

    const { left, top, width: w, height: h } = box;
    const [dark, light] = borderShades(color, false, false);
    const groove = style === BORDER_STYLE.GROOVE;
    const first = asString(groove ? dark : light);
    const last = asString(groove ? light : dark);
    const lead = Math.ceil(pixels / 2) / grid;
    const trail = span - lead;
    for (const y of [top, top + h - span]) {
        ctx.fillStyle = first;
        ctx.fillRect(left, y, w, lead);
        ctx.fillStyle = last;
        ctx.fillRect(left, y + lead, w, trail);
    }

    // Start at the bottom left or top right. Walk towards the opposite
    // corner in output pixels, but keep the shade transition in layout pixels.
    for (const sign of [1, -1]) {
        const x = sign === 1 ? left : left + w;
        const y = sign === 1 ? top + h : top;
        const end = sign === 1 ? top : top + h;
        const start = sign === 1 ? left : left + w - span;
        const step = sign / a;
        ctx.save();
        try {
            ctx.beginPath();
            ctx.moveTo(x, y);
            ctx.lineTo(x, end);
            for (let i = 0; i < steps; i++) {
                const row = end + i * step;
                ctx.lineTo(x + i * step, row);
                ctx.lineTo(x + (i + 1) * step, row);
            }
            ctx.lineTo(x + sign * span, y);
            ctx.clip();

            // Blink extends its angled clip by a tenth of a layout pixel.
            // It affects coverage when magnified or clipped at the top edge.
            const outset = a > grid || y * a + f <= 0 ? (sign * 0.1) / grid : 0;
            ctx.beginPath();
            ctx.moveTo(x, y + outset);
            ctx.lineTo(x, end);
            ctx.lineTo(x + sign * span, end);
            ctx.lineTo(x + sign * span, y - sign * span + outset);
            ctx.clip();
            ctx.fillStyle = first;
            ctx.fillRect(start, top, lead, h);
            ctx.fillStyle = last;
            ctx.fillRect(start + lead, top, trail, h);
        } finally {
            ctx.restore();
        }
    }
    return true;
};
