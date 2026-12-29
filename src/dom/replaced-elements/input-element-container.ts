import { type ElementContainerOptions, computedStyle } from '../element-container';
import { effectiveZoom } from '../layout-zoom';
import { TextControlContainer } from '../text-control';
import { applyControlTheme, darkControlScheme, type ControlFrame } from '../control-border';
import { BORDER_STYLE } from '../../css/property-descriptors/border-style';
import { BACKGROUND_CLIP } from '../../css/property-descriptors/background-clip';
import { BACKGROUND_ORIGIN } from '../../css/property-descriptors/background-origin';
import { TokenType } from '../../css/syntax/tokenizer';
import { LengthPercentageTuple } from '../../css/types/length-percentage';
import { Bounds } from '../../css/layout/bounds';
import { Context } from '../../core/context';
import { FEATURES } from '../../core/features';
import { isBlink, isGecko, isWebKit, paintModel } from '../../core/paint-model';
import { pack } from '../../css/types/color-utilities';
import { parseColor, TRANSPARENT_COLOR } from '../../css/types/color';
import { rgb2rgbLinear } from '../../css/types/color-spaces/srgb';
import { contentBox, snapBox } from '../../render/box-sizing';
import { IDENTITY_MATRIX } from '../../render/matrix';
import type { Matrix } from '../../css/property-descriptors/transform';
import { cellExtent, vectorControlColors, WEBKIT_ACCENT, webKitCell, webKitToggleFrame } from './webkit-toggle';

const CHECKBOX_BORDER_RADIUS: LengthPercentageTuple = [
    {
        type: TokenType.DIMENSION_TOKEN,
        flags: 0,
        unit: 'px',
        number: 3
    }
];

const RADIO_BORDER_RADIUS: LengthPercentageTuple = [
    {
        type: TokenType.PERCENTAGE_TOKEN,
        flags: 0,
        number: 50
    }
];

const controlBox = (box: Bounds, zoom: number, snapEdges: boolean, density: number, grid = 1): Bounds => {
    if (snapEdges) {
        const { left, top, width, height } = snapBox(box, density);
        return new Bounds(left, top, width, height);
    }
    if (!isBlink()) return box;
    // Blink's older layout model aligns both edges. Newer versions
    // align the origin and size independently. The native theme then
    // takes whole, unzoomed CSS units before centring its artwork.
    const snap = (n: number) => Math.round(n * grid) / grid;
    const length = (value: number) => Math.floor(value / zoom) * zoom || value;
    if (FEATURES.UNSCALED_ZOOM_RECTS) {
        const { left, top, width, height } = snapBox(box, grid);
        return new Bounds(left, top, length(width), length(height));
    }
    return new Bounds(
        snap(box.left),
        snap(box.top),
        length(snap(box.width)) || box.width,
        length(snap(box.height)) || box.height
    );
};

export const controlBounds = (
    { left, top, width, height }: Bounds,
    desktopWebKit: boolean,
    zoom: number,
    radio: boolean
): Bounds => {
    const size = Math.min(width, height);
    if (!desktopWebKit || size <= 0) {
        return new Bounds(left + (width - size) / 2, top + (height - size) / 2, size, size);
    }
    if (FEATURES.WEBKIT_VECTOR_CONTROLS) return new Bounds(left, top + (height - size) / 2, size, size);
    // Approximate the four desktop WebKit theme sizes. The leading
    // inset and the vertical centring are in unzoomed control units.
    const side =
        size >= Math.floor(16 * zoom)
            ? 16
            : size >= Math.floor(14 * zoom)
              ? 14
              : size >= Math.floor(12 * zoom)
                ? 12
                : 10;
    const extra = height / zoom - side;
    const gap = cellExtent(top, height) / zoom - side;
    if (side === 10) {
        // The mini cell retains a one-pixel leading inset even when
        // the available height is smaller than the artwork.
        const y = top + Math.max(1, extra - Math.ceil(gap / 2) + 1) * zoom;
        return radio
            ? new Bounds(left - zoom / 2, y - zoom / 2, 9 * zoom, 9 * zoom)
            : new Bounds(left, y, 10 * zoom, 10 * zoom);
    }
    const x = side === 16 ? left + zoom : left;
    const bottom = Math.ceil((gap + (radio && side > 12 ? 0 : 1)) / 2);
    return new Bounds(x, top + Math.max(0, extra - bottom) * zoom, side * zoom, side * zoom);
};

export const CHECKBOX = 'checkbox';
export const RADIO = 'radio';
export { PASSWORD, PLACEHOLDER_COLOR } from '../text-control';
export const RANGE = 'range';
export const COLOR = 'color';
const NON_TEXT_INPUTS: ReadonlySet<string> = new Set([CHECKBOX, RADIO, RANGE, COLOR]);
// Fallback for accent-color:auto in the default light theme.
export const INPUT_COLOR = 0x0075ffff;

const WHITE = 0xffffffff;
const DARK = 0x3b3b3bff;

// Native themes flatten translucent accents before choosing a contrasting
// glyph. CSSOM exposes the specified colour, not the two used colours.
export const controlColors = (
    accent: number | null,
    dark: boolean,
    disabled: boolean
): { face: number; border: number; fill: number; ink: number; end?: number } => {
    const model = paintModel();
    const adwaita = FEATURES.ADWAITA_CONTROLS;
    if (model === 'webkit' && FEATURES.WEBKIT_VECTOR_CONTROLS) return vectorControlColors(accent, dark, disabled);
    if (disabled && !adwaita) {
        if (model === 'gecko') {
            // The radio's inner ring uses the same translucent white as
            // the check mark. The dot composites on top of that ring.
            const fill = dark ? 0x5050547f : 0xc7c7cb7f;
            return { face: dark ? 0x222128ff : 0xffffff80, border: fill, fill, ink: dark ? 0xffffff66 : 0xffffffcc };
        }
        if (model === 'webkit') {
            const face = dark ? 0xffffff10 : 0xffffff80;
            return {
                face,
                border: dark ? face : 0xe3e3e380,
                fill: face,
                ink: dark ? 0xffffff40 : 0x00000040,
                end: dark ? 0xffffff24 : undefined
            };
        }
        return dark
            ? { face: 0x393939ad, border: 0x626262ff, fill: 0x757575ff, ink: 0x525252ff }
            : { face: 0xf5f5f5ad, border: 0x7676764d, fill: 0x7676764d, ink: 0xffffff99 };
    }
    const face = dark ? (model === 'webkit' ? 0xffffff40 : model === 'gecko' ? 0x2b2a33ff : DARK) : WHITE;
    const border =
        model === 'webkit'
            ? 0xd1d1d1ff
            : model === 'gecko'
              ? dark
                  ? 0x949297ff
                  : 0x817f84ff
              : dark
                ? 0x858585ff
                : 0x767676ff;
    if (accent == null && !adwaita) {
        const darkBlue = model === 'blink' && dark;
        const fill =
            model === 'gecko'
                ? FEATURES.GECKO_DEFAULT_ACCENT
                : model === 'webkit'
                  ? WEBKIT_ACCENT
                  : darkBlue
                    ? 0x99c8ffff
                    : INPUT_COLOR;
        return { face, border, fill, ink: darkBlue ? DARK : WHITE };
    }
    let fill = accent ?? 0x3484e4ff;
    const alpha = (fill & 255) / 255;
    if (alpha !== 1) {
        const backdrop = adwaita && dark ? 30 : 255;
        const channel = (shift: number) => Math.round(((fill >>> shift) & 255) * alpha + backdrop * (1 - alpha));
        fill = pack(channel(24), channel(16), channel(8), 1);
    }
    if (model === 'webkit' && !adwaita) {
        // The desktop theme darkens light greys to keep the white mark visible.
        const gray = fill >>> 24 === ((fill >>> 16) & 255) && fill >>> 24 === ((fill >>> 8) & 255);
        return { face, border, fill: gray ? Math.min(fill, 0x666666ff) : fill, ink: WHITE };
    }
    const [r, g, b] = rgb2rgbLinear([(fill >>> 24) / 255, ((fill >>> 16) & 255) / 255, ((fill >>> 8) & 255) / 255]);
    const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (adwaita) {
        const shade = (shift: number) => Math.round(((fill >>> shift) & 255) / 5);
        return {
            face: dark ? 0x2d2d2dff : WHITE,
            border: dark ? 0xffffff32 : 0x00000032,
            fill,
            ink: luminance > 0.5 ? pack(shade(24), shade(16), shade(8), 1) : WHITE
        };
    }
    const ink = luminance > (model === 'gecko' ? 0.35 : 0.3) ? DARK : WHITE;
    return { face, border, fill, ink };
};

// The translucent rim partially overlaps the base. Black and white
// backdrop samples at 1–4x distinguish this from a single opacity.
export const disabledToggleFrame = (
    { face, border, fill, ink, end }: ReturnType<typeof controlColors>,
    selected: boolean,
    radio: boolean
): ControlFrame => {
    if (isWebKit()) return { fill: face, border, end };
    const solid = selected && !radio;
    const frame: ControlFrame = { border: selected ? fill : border, fill: solid ? fill : TRANSPARENT_COLOR };
    if (isBlink()) frame.base = { color: face, inset: 0.2 };
    else if (!solid) frame.base = { color: selected ? ink : face, inset: 0.5 };
    return frame;
};

// valueAsNumber already reflects the browser's step and validity rules.
export const rangeFraction = (input: HTMLInputElement): number => {
    const lower = parseFloat(input.min);
    const min = Number.isFinite(lower) ? lower : 0;
    const upper = parseFloat(input.max);
    const max = Number.isFinite(upper) ? upper : 100;
    const value = input.valueAsNumber;
    return max > min && Number.isFinite(value) ? Math.max(0, Math.min(1, (value - min) / (max - min))) : 0;
};

export class InputElementContainer extends TextControlContainer {
    get paintsText(): boolean {
        return !NON_TEXT_INPUTS.has(this.type);
    }

    readonly type: string;
    readonly checked: boolean;
    declare startInset?: number;
    declare endInset?: number;
    declare readonly mark?: { mixed: boolean; color: number };
    declare readonly toggle?: { fill: number; border: number; disabled: boolean };
    declare readonly slider?: { fraction: number; fill: number; dark: boolean; disabled: boolean };
    declare readonly swatch?: number;

    // Gecko snaps the four theme edges in device space, then centres a
    // square with a truncated side (Theme.cpp, CheckBoxRadioRect). Keep
    // the float32 inverse here. At 7x, for example, a 16px side may map
    // back to 15.999998 depending on its position in the viewport.
    snapToggle([sx, b, c, sy, tx, ty]: Matrix = IDENTITY_MATRIX): void {
        if ((this.type !== CHECKBOX && this.type !== RADIO) || b || c || sx <= 0 || sy <= 0) return;
        const { left, top, width, height } = this.bounds;
        const density = this.context.config.window.devicePixelRatio || 1;
        const zoom = this.layoutZoom?.scale ?? 1;
        const dx = tx - this.context.windowBounds.left;
        const dy = ty - this.context.windowBounds.top;
        const f = Math.fround;
        const a = f((sx * density) / zoom);
        const d = f((sy * density) / zoom);
        const inv = f(1 / f(a * d));
        if (!Number.isFinite(inv)) return;
        const x = (p: number) => f(Math.round(f((p * sx + dx) * density)) * f(d * inv));
        const y = (p: number) => f(Math.round(f((p * sy + dy) * density)) * f(a * inv));
        const l = x(left);
        const t = y(top);
        const w = f(x(left + width) - l);
        const h = f(y(top + height) - t);
        const side = Math.trunc(Math.min(w, h));
        if (!(side > 0) || !Number.isFinite(side)) return;
        const size = side / zoom;
        this.controlBounds = new Bounds(
            (l + (w - side) / 2) / zoom - dx / sx,
            (t + (h - side) / 2) / zoom - dy / sy,
            size,
            size
        );
        if (this.type === RADIO && this.controlFrame) this.controlFrame.radius = size / 2;
    }

    constructor(context: Context, input: HTMLInputElement, options: ElementContainerOptions = {}) {
        const computed = computedStyle(context, input, options);
        super(context, input, options, computed);
        this.type = input.type.toLowerCase();
        this.checked = input.checked;
        if (this.paintsText) return;

        const appearance = computed.appearance || computed.webkitAppearance;
        if (this.type === COLOR) {
            // The inner swatch survives appearance:none on the outer box.
            this.swatch = parseColor(context, input.value);
            return;
        }
        if (appearance === 'none') return;
        const adwaita = FEATURES.ADWAITA_CONTROLS;
        if (this.type === RANGE && appearance) {
            const disabled = input.matches(':disabled');
            const dark = darkControlScheme(computed, context.config.window);
            const { fill, ink } = controlColors(this.styles.accentColor, dark, disabled);
            this.slider = {
                fraction: rangeFraction(input),
                fill,
                dark: adwaita || FEATURES.WEBKIT_VECTOR_CONTROLS ? dark : ink === DARK,
                disabled
            };
            // The UA background color is a theme input, not a solid box.
            this.styles.backgroundColor = TRANSPARENT_COLOR;
            // The Adwaita track replaces the CSS frame. The thumb still
            // uses its content box, so retain the measured border widths.
            if (adwaita) {
                this.styles.backgroundImage = [];
                this.styles.borderTopColor =
                    this.styles.borderRightColor =
                    this.styles.borderBottomColor =
                    this.styles.borderLeftColor =
                        TRANSPARENT_COLOR;
            }
        } else if (this.type === CHECKBOX || this.type === RADIO) {
            const desktopWebKit =
                !adwaita && isWebKit() && !!context.config.window.matchMedia?.('(pointer:fine)').matches;
            const mixed = this.type === CHECKBOX && input.indeterminate;
            const selected = this.checked || mixed;
            const disabled = input.matches(':disabled');
            const dark = darkControlScheme(computed, context.config.window);
            const radio = this.type === RADIO;
            this.styles.backgroundImage = [];
            const zoom = effectiveZoom(input, this.styles.zoom);
            const density = context.config.window.devicePixelRatio || 1;
            const vector = desktopWebKit && FEATURES.WEBKIT_VECTOR_CONTROLS;
            if (vector) {
                // Centre in the CSS box before snapping. At fractional
                // origins the four snapped edges can differ by one pixel.
                this.controlBounds = controlBox(controlBounds(this.bounds, true, zoom, radio), zoom, true, density);
            } else {
                this.bounds = controlBox(this.bounds, zoom, desktopWebKit || adwaita, density, context.blinkGrid);
                const cell = desktopWebKit ? webKitCell(this.bounds) : this.bounds;
                this.controlBounds = controlBounds(cell, desktopWebKit, zoom, radio);
            }
            // The theme changes the painted border, never the CSS reference
            // box. Keep only the geometry if a clip actually references it.
            const s = this.styles;
            if (s.clipPath.box) {
                this.clipBoxStyle = {
                    borderTopWidth: s.borderTopWidth,
                    borderRightWidth: s.borderRightWidth,
                    borderBottomWidth: s.borderBottomWidth,
                    borderLeftWidth: s.borderLeftWidth,
                    borderTopLeftRadius: s.borderTopLeftRadius,
                    borderTopRightRadius: s.borderTopRightRadius,
                    borderBottomRightRadius: s.borderBottomRightRadius,
                    borderBottomLeftRadius: s.borderBottomLeftRadius,
                    paddingTop: s.paddingTop,
                    paddingRight: s.paddingRight,
                    paddingBottom: s.paddingBottom,
                    paddingLeft: s.paddingLeft,
                    maskImage: s.maskImage
                };
            }
            this.styles.borderTopRightRadius =
                this.styles.borderTopLeftRadius =
                this.styles.borderBottomRightRadius =
                this.styles.borderBottomLeftRadius =
                    this.type === CHECKBOX ? CHECKBOX_BORDER_RADIUS : RADIO_BORDER_RADIUS;
            this.styles.borderTopWidth =
                this.styles.borderRightWidth =
                this.styles.borderBottomWidth =
                this.styles.borderLeftWidth =
                    adwaita ? 0 : 1;
            if (desktopWebKit && !vector && selected && !disabled) {
                this.mark = { mixed, color: dark && !radio ? 0xffffffd9 : WHITE };
                const frame = webKitToggleFrame(
                    s.accentColor ?? WEBKIT_ACCENT,
                    dark,
                    radio,
                    this.bounds,
                    this.controlBounds,
                    zoom,
                    s.isTransformed() ? 0 : density
                );
                applyControlTheme(this, { frame });
                return;
            }
            const colors = controlColors(selected ? s.accentColor : null, dark, disabled);
            const { face, border, fill, ink } = colors;
            const dot = radio && !desktopWebKit && !adwaita;
            if (selected) this.mark = { mixed, color: dot ? fill : ink };
            if (vector) {
                const radius = this.controlBounds.width * (radio ? 0.5 : 5.5 / 16);
                applyControlTheme(this, {
                    frame: { fill: selected ? fill : face, border: selected ? fill : border, radius, inset: 1.5 }
                });
                return;
            }
            if (adwaita) {
                this.toggle = { fill: selected ? fill : face, border, disabled };
                this.styles.backgroundColor = TRANSPARENT_COLOR;
                return;
            }
            if (disabled) {
                const frame = disabledToggleFrame(colors, selected, dot);
                frame.radius = this.type === RADIO ? this.controlBounds.width / 2 : 3;
                applyControlTheme(this, { frame });
                return;
            }
            this.styles.backgroundColor = !selected ? face : dot ? ink : fill;
            this.styles.borderTopColor =
                this.styles.borderRightColor =
                this.styles.borderBottomColor =
                this.styles.borderLeftColor =
                    selected ? fill : border;
            this.styles.borderTopStyle =
                this.styles.borderRightStyle =
                this.styles.borderBottomStyle =
                this.styles.borderLeftStyle =
                    BORDER_STYLE.SOLID;
            this.styles.backgroundClip = [BACKGROUND_CLIP.BORDER_BOX];
            this.styles.backgroundOrigin = [BACKGROUND_ORIGIN.BORDER_BOX];
        }
    }
}

export interface InputProbe {
    element: HTMLInputElement;
    field: InputElementContainer;
}

// Native controls can reserve space for buttons without exposing their
// CSS dimensions. Read all widths before each style change, after parsing
// the tree. The number of forced layouts is independent of the field count.
export const measureInputInsets = (doc: Document, probes: InputProbe[], nonce?: string): void => {
    const marker = doc.createElement('style');
    try {
        if (isGecko()) {
            // Number inputs expose the editable content width, excluding
            // both the stepper and the author's padding.
            for (const { element, field } of probes) {
                const inset = Math.round(contentBox(field).width) - element.clientWidth;
                if (inset > 0) field.endInset = inset;
            }
            return;
        }

        if (nonce) marker.nonce = nonce;
        // Force overflow without changing any value. The same indent
        // cancels out when the button is hidden. A hidden button or a
        // blocked stylesheet leaves the original CSS box unchanged.
        marker.textContent =
            'input:is([type=search i],[type=number i]){text-indent:65536px!important;transition:none!important}';
        doc.head?.appendChild(marker);
        if (!marker.sheet?.cssRules.length) return;
        const widths = probes.map(({ element }) => element.scrollWidth);
        marker.textContent +=
            'input::-webkit-search-cancel-button,input::-webkit-inner-spin-button{display:none!important}';
        for (const [i, { element, field }] of probes.entries()) {
            const width = element.scrollWidth;
            const inset = widths[i]! - width;
            if (inset > 0 && inset < element.clientWidth) field.endInset = inset;
            widths[i] = width;
        }
        if (isWebKit() && probes.some(({ field }) => field.type === 'search')) {
            // An author can also size the decoration at inline-start.
            marker.textContent += 'input::-webkit-search-decoration{display:none!important}';
            for (const [i, { element, field }] of probes.entries()) {
                if (field.type !== 'search') continue;
                const inset = widths[i]! - element.scrollWidth;
                if (inset > 0 && inset < element.clientWidth) field.startInset = inset;
            }
        }
    } catch {
        // Layout reads are optional when the host restricts DOM access.
    } finally {
        marker.remove();
    }
};
