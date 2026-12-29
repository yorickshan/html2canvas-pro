import { Bounds } from '../../css/layout/bounds';
import type { Color } from '../../css/types/color';
import { hsl2rgb, pack, rgbToHslTurns, unpackSrgb } from '../../css/types/color-utilities';
import type { ControlFrame } from '../control-border';

export const WEBKIT_ACCENT = 0x007affff;

// WebKit snaps lengths relative to the fractional layout origin. Its
// theme then takes the size of a single-precision rectangle. Those two
// round trips affect different things: the chosen cell size and its
// vertical alignment. Preserve the CSS box for transforms and clipping.
const f = Math.fround;
const CHANNELS = [0, 1, 2] as const;
const cellLength = (origin: number, size: number): number => {
    const phase = origin % 1;
    return f(f(phase + size) - f(phase));
};

export const webKitCell = ({ left, top, width, height }: Bounds): Bounds =>
    new Bounds(left, top, cellLength(left, width), cellLength(top, height));

export const cellExtent = (origin: number, size: number): number => f(f(f(origin) + size) - f(origin));

// CSSOM returns the requested accent. The desktop theme composites it
// over a scheme-specific background, then uses a slightly rotated hue
// and a compressed neutral component. These are approximations from
// light/dark samples, including greys and translucent accents.
const tint = (accent: Color, dark: boolean) => {
    const rgb = unpackSrgb(accent);
    if (accent !== WEBKIT_ACCENT) {
        const alpha = (accent & 255) / 255;
        const backdrop = dark ? (alpha ? 31 : 61) / 255 : 1;
        if (alpha < 1) for (const i of CHANNELS) rgb[i] = rgb[i] * alpha + backdrop * (1 - alpha);
        const hue = hsl2rgb([rgbToHslTurns(rgb)[0] + 1 / 68, 1, 0.5]);
        const min = Math.min(...rgb);
        const range = Math.max(...rgb) - min;
        const base = (min * (hue[0] + hue[1] + hue[2])) / 3;
        for (const i of CHANNELS) rgb[i] = base + range * hue[i];
    }
    const [r, g, b] = rgb;
    return (slope: number, offset: number): Color =>
        pack(Math.round(slope * r + offset), Math.round(slope * g + offset), Math.round(slope * b + offset), 1);
};

export const webKitToggleFrame = (
    accent: Color,
    dark: boolean,
    radio: boolean,
    css: Bounds,
    widget: Bounds,
    zoom: number,
    density: number
): ControlFrame => {
    const shade = tint(accent, dark);
    const fill = dark ? shade(206, 23) : shade(215, 40);
    const side = widget.width / zoom;
    // Only whole device pixels of the unscaled theme image survive.
    // The image is aligned to the left and the bottom of the cell.
    const pixel = zoom === 1 && density > 0 && Number.isInteger(density) ? 1 / density : 0;
    const bottom = f(css.top) + cellExtent(css.top, cellLength(css.top, css.height));
    const aligned = side <= 10 && css.height <= 11 ? f(css.top) === css.top : bottom === css.top + css.height;
    let limit: number | undefined;
    if (radio && side >= 16) {
        // The large radio has a leading inset but no right overhang.
        // A rounded-down cell crossing a whole CSS pixel boundary loses
        // the last device pixel, even for a whole-pixel layout width.
        const span = cellExtent(css.left, cellLength(css.left, css.width));
        limit = (css.width - (span < Math.floor(css.width) ? pixel : 0)) / zoom - 1;
    }
    return {
        fill,
        border: fill,
        end: dark ? shade(184, 20) : shade(254, 1),
        radius: radio ? side / 2 : side === 10 ? 1.5 : side / 4,
        toggle: {
            shadow: side <= 10 && !(dark && radio) ? undefined : dark ? 0 : shade(255, 0),
            highlight: dark ? shade(145, 93) : undefined,
            trimRight: f(widget.left) === widget.left ? 0 : pixel,
            trimTop: aligned ? 0 : pixel,
            limit
        }
    };
};
