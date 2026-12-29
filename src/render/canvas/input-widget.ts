import { FEATURES } from '../../core/features';
import { isWebKit, isGecko, paintModel } from '../../core/paint-model';
import { WEBKIT_CPU_PIXELS } from '../../core/constants';
import type { Context } from '../../core/context';
import { Bounds } from '../../css/layout/bounds';
import { DIRECTION } from '../../css/property-descriptors/direction';
import { isVerticalWritingMode } from '../../css/property-descriptors/writing-mode';
import { asString } from '../../css/types/color-utilities';
import { parseColor, type Color } from '../../css/types/color';
import { darkControlScheme } from '../../dom/control-border';
import {
    type InputElementContainer,
    CHECKBOX,
    RADIO,
    RANGE,
    rangeFraction,
    controlBounds,
    controlColors,
    disabledToggleFrame
} from '../../dom/replaced-elements/input-element-container';
import { contentBox, type Box } from '../box-sizing';
import { createSvgElement } from './filter-surface';
import { appendControlRect } from './canvas-path';
import { paintControlFrame, withControlSurface } from './control-frame';
import type { SurfaceBudget } from './surface-budget';

// The four desktop cell sizes use different artwork, including a
// different knee and line weight. Coordinates are in local CSS pixels.
// Each row specifies the start, knee, tip, then the pen width.
const CHECK_MARKS = [
    [2.75, 5.5, 4.4, 7.3, 7.3, 3, 1.5],
    [2.95, 6.375, 5.25, 9, 9.15, 3.15, 1.75],
    [3.3, 7.45, 6, 10.5, 10.6, 3.625, 2.05],
    [3.56, 8.94, 6.9, 12.7, 12.45, 4.24, 2.14]
] as const;
const MIXED_INSETS = [2.5, 2.75, 3.25, 3.5] as const;

// The vector theme scales the same artwork to the control, including
// sizes above 16px. Share its geometry with serialized SVG images.
const VECTOR_CHECK = { points: [4.25, 8.5, 7, 11.9, 11.75, 4.75], width: 1.85 } as const;
const VECTOR_DASH = { points: [6, 8, 10, 8], width: 2.5 } as const;

export const paintWebKitMark = (
    ctx: CanvasRenderingContext2D,
    { left, top, width: size, height }: Box,
    radio: boolean,
    { mixed, color }: NonNullable<InputElementContainer['mark']>
): void => {
    ctx.beginPath();
    if (FEATURES.WEBKIT_VECTOR_CONTROLS) {
        ctx.translate(left, top);
        ctx.scale(size / 16, height / 16);
        if (radio) {
            ctx.arc(8, 8, 2.4, 0, Math.PI * 2);
            ctx.fill();
        } else {
            const {
                points: [x0, y0, x1, y1, x2, y2],
                width
            } = mixed ? VECTOR_DASH : VECTOR_CHECK;
            ctx.strokeStyle = ctx.fillStyle;
            ctx.lineJoin = ctx.lineCap = 'round';
            ctx.moveTo(x0, y0);
            ctx.lineTo(x1, y1);
            if (x2 !== undefined && y2 !== undefined) ctx.lineTo(x2, y2);
            ctx.lineWidth = width;
            ctx.stroke();
        }
        return;
    }
    if (radio) {
        const r = size <= 9 ? 1.7 : size <= 12 ? 2.25 : 3;
        ctx.arc(left + size / 2, top + size / 2, r, 0, Math.PI * 2);
        ctx.fill();
        return;
    }
    ctx.strokeStyle = ctx.fillStyle;
    ctx.lineJoin = ctx.lineCap = 'round';
    const index = size <= 10 ? 0 : size <= 12 ? 1 : size <= 14 ? 2 : 3;
    if (mixed) {
        ctx.lineWidth = Math.min(2.5, size * 0.16);
        const inset = MIXED_INSETS[index];
        const y = top + size / 2 - (index ? 0.125 : 0);
        ctx.moveTo(left + inset, y);
        ctx.lineTo(left + size - inset, y);
    } else {
        const [x0, y0, x1, y1, x2, y2, width] = CHECK_MARKS[index];
        ctx.moveTo(left + x0, top + y0);
        ctx.lineTo(left + x1, top + y1);
        ctx.lineTo(left + x2, top + y2);
        ctx.lineWidth = width;
        // Above the native 2x resolution the OS interpolates the mark.
        // Approximate that transition with two narrow bands, only when
        // extra coverage cannot change the opacity of the solid centre.
        const matrix = ctx.getTransform();
        if (Math.hypot(matrix.c, matrix.d) > 2 && (color & 255) === 255 && ctx.globalAlpha === 1) {
            ctx.globalAlpha = 0.25;
            ctx.lineWidth = width + 0.5;
            ctx.stroke();
            ctx.globalAlpha = 0.8;
            ctx.lineWidth = width - 1 / 16;
            ctx.stroke();
            ctx.globalAlpha = 1;
            ctx.lineWidth = width - 9 / 16;
        }
    }
    ctx.stroke();
};

// Local coordinates run from the minimum to the maximum value. Both
// paths rotate or mirror the whole track, including its rounded ends.
const vectorSlider = (
    length: number,
    fraction: number,
    fill: Color,
    dark: boolean,
    band: (start: number, width: number, radius: number, color: string) => void
): void => {
    const size = Math.min(length, 24);
    const x = fraction * (length - size);
    if (length > 2) {
        band(1, length - 2, 4, dark ? '#ffffff19' : '#00000019');
        band(1, x + size / 2 - 1, 4, asString(fill));
    }
    band(x, size, 8, 'white');
};

// The outer image can finish before a nested SVG background paints
// on the first capture. Keep the widget shapes inside the same SVG.
const widgetSvg = (field: HTMLInputElement): SVGElement => {
    const svg = createSvgElement(field.ownerDocument, 'svg');
    const css = svg.style;
    css.cssText = field.style.cssText;
    css.appearance = 'none';
    css.background = 'none';
    if (field.type !== RANGE) {
        css.border = 'none';
        css.padding = '0';
    }
    return svg;
};

const widgetRect = (
    parent: SVGElement,
    x: number,
    y: number,
    width: number,
    height: number,
    rx: number,
    color: Color | string
) =>
    parent.appendChild(
        createSvgElement(parent.ownerDocument, 'rect', {
            x,
            y,
            width,
            height,
            rx,
            fill: typeof color === 'string' ? color : asString(color)
        })
    );

// A serialized SVG can lose the native slider. Keep the thumb half
// its width from either end, including on a resized or RTL track.
const sliderBackground = (field: HTMLInputElement, context: Context): string | SVGElement => {
    const { accentColor, writingMode, direction } = field.style;
    const disabled = field.matches(':disabled');
    const vertical = writingMode.startsWith('vertical');
    const rtl = direction === 'rtl';
    const fraction = rangeFraction(field);
    if (FEATURES.WEBKIT_VECTOR_CONTROLS) {
        const accent = accentColor && accentColor !== 'auto' ? parseColor(context, accentColor) : null;
        const dark = darkControlScheme(field.style, context.config.window);
        const { fill } = controlColors(accent, dark, disabled);
        const length = parseFloat(vertical ? field.style.height : field.style.width);
        if (!(length > 0 && Number.isFinite(length))) return 'none';
        const cross = parseFloat(vertical ? field.style.width : field.style.height);
        if (!Number.isFinite(cross)) return 'none';
        const svg = widgetSvg(field);
        const transform =
            (vertical ? `translate(${cross / 2} 0) rotate(90)` : `translate(0 ${cross / 2})`) +
            (rtl ? ` translate(${length}) scale(-1 1)` : '');
        const track = svg.appendChild(createSvgElement(field.ownerDocument, 'g', { transform }));
        vectorSlider(length, fraction, fill, dark, (x, width, r, color) => {
            widgetRect(track, x, -r, width, 2 * r, r, color);
        });
        return svg;
    }
    const fill = disabled
        ? '#c7c7ce'
        : !accentColor || accentColor === 'auto'
          ? asString(FEATURES.GECKO_DEFAULT_ACCENT)
          : accentColor;
    const f = rtl ? 1 - fraction : fraction;
    const center = `calc(${f * 100}% + ${10 - f * 20}px)`;
    const position = vertical ? `center ${center}` : `${center} center`;
    const thumb = `radial-gradient(circle at ${position}, ${disabled ? '#8f8f9d' : '#676774'} 7.5px, white 8.5px 9.5px, rgba(0,0,0,.1) 10.5px, transparent 13px)`;
    const track = (face: string, width: number): string => {
        const size = vertical ? `${width}px 100%` : `100% ${width}px`;
        return `linear-gradient(to ${vertical ? 'bottom' : 'right'}, ${rtl ? face : fill} ${center}, ${rtl ? fill : face} ${center}) center/${size} content-box no-repeat`;
    };
    return [
        thumb + ' content-box',
        track(disabled ? '#f4f4f6' : '#e9e9ed', 4),
        track(disabled ? '#c4c4cc' : '#8f8f9d', 6)
    ].join(',');
};

// SVG images can lose the native mark in WebKit or the entire control
// in Gecko. Indeterminate has no serializable HTML attribute in any engine.
let toggleGradientId = 0;
const toggleImage = (field: HTMLInputElement, context: Context): SVGElement | undefined => {
    const style = field.style;
    if ((style.appearance || style.webkitAppearance) === 'none') return;
    const radio = field.type === RADIO;
    const mixed = !radio && field.indeterminate;
    const checked = field.checked || mixed;
    const gecko = isGecko();
    const adwaita = FEATURES.ADWAITA_CONTROLS;
    const webkit = isWebKit() && !adwaita;
    const vector = webkit && FEATURES.WEBKIT_VECTOR_CONTROLS;
    if (!gecko && !mixed && !(webkit && checked) && !vector) return;
    const disabled = field.matches(':disabled');
    if (webkit && disabled && !mixed && !vector) return;

    const view = context.config.window;
    const desktop = webkit && !!view.matchMedia?.('(pointer:fine)').matches;
    const bounds = new Bounds(0, 0, parseFloat(style.width || '14'), parseFloat(style.height || '14'));
    const { left, top, width: size } = controlBounds(bounds, desktop, 1, radio);
    if (!Number.isFinite(size + left + top) || size <= 0) return;
    const accent =
        checked && style.accentColor && style.accentColor !== 'auto' ? parseColor(context, style.accentColor) : null;
    const colors = controlColors(accent, darkControlScheme(style, view), disabled);
    const { face, fill, border, ink } = colors;
    const doc = field.ownerDocument;
    const svg = widgetSvg(field);
    const group = svg.appendChild(createSvgElement(doc, 'g', { transform: `translate(${left} ${top})` }));
    if (disabled && adwaita) group.setAttribute('opacity', '.5');
    const mid = size / 2;
    const dot = radio && !desktop && !adwaita;
    const radius = radio ? mid : adwaita ? size * 0.3 : vector ? (size * 5.5) / 16 : 3;
    const frame = disabled && !adwaita && !vector ? disabledToggleFrame(colors, checked, radio) : undefined;
    const edge = checked ? fill : border;
    if (frame?.base && size > 2 * frame.base.inset) {
        const { inset, color } = frame.base;
        widgetRect(group, inset, inset, size - 2 * inset, size - 2 * inset, radius - inset, color);
    }
    if (frame && !frame.fill && size > 2) {
        const rim = widgetRect(group, 0.5, 0.5, size - 1, size - 1, radius - 0.5, 'none');
        rim.setAttribute('stroke', asString(edge));
    } else {
        let faceColor: Color | string = edge;
        if (frame?.end) {
            const id = 'html2canvas-face-' + ++toggleGradientId;
            const ramp = group.appendChild(createSvgElement(doc, 'linearGradient', { id, x2: 0, y2: 1 }));
            ramp.appendChild(createSvgElement(doc, 'stop', { 'stop-color': asString(frame.fill) }));
            ramp.appendChild(createSvgElement(doc, 'stop', { offset: 1, 'stop-color': asString(frame.end) }));
            faceColor = `url(#${id})`;
        }
        widgetRect(group, 0, 0, size, size, radius, faceColor);
        const d = vector ? 1.5 : 1;
        if ((!checked || dot) && size > 2 * d)
            widgetRect(group, d, d, size - 2 * d, size - 2 * d, Math.max(0, radius - d), checked ? ink : face);
    }
    if (checked) {
        if (radio) {
            const r = gecko ? Math.max(0, mid - 4) : size * (vector ? 0.15 : 0.17);
            widgetRect(group, mid - r, mid - r, 2 * r, 2 * r, r, dot ? fill : ink);
        } else if (mixed && !vector) {
            const w = size * (gecko ? 0.83 : adwaita ? 10 / 14 : 0.64);
            const h = size * (gecko ? 1 / 14 : adwaita ? 0.287 : 0.16);
            widgetRect(group, mid - w / 2, mid - h / 2, w, h, adwaita ? h / 2 : 0, ink);
        } else {
            const { points, width } = mixed ? VECTOR_DASH : VECTOR_CHECK;
            const d = vector
                ? `M${points.join(' ')}`
                : `M${size * 0.22} ${mid} L${size * 0.4} ${size * 0.7} L${size * 0.75} ${size * 0.28}`;
            const path = group.appendChild(
                createSvgElement(doc, 'path', {
                    d,
                    fill: 'none',
                    stroke: asString(ink),
                    'stroke-width': vector ? width : size / 7,
                    'stroke-linejoin': 'round',
                    'stroke-linecap': 'round'
                })
            );
            if (vector) path.setAttribute('transform', `scale(${size / 16})`);
        }
    }
    return svg;
};

// Preserve the computed CSS box. Native colour wells and Gecko sliders
// need only an empty button with a CSS background.
export const snapshotWidget = (field: HTMLInputElement, context: Context): Element | undefined => {
    const color = field.type === 'color';
    const style = field.style;
    if (field.type === CHECKBOX || field.type === RADIO) return toggleImage(field, context);
    let background: string | undefined;
    if (color) {
        if (!isWebKit()) return;
    } else {
        if (field.type !== RANGE || style.appearance === 'none' || (!isGecko() && !FEATURES.WEBKIT_VECTOR_CONTROLS))
            return;
        const slider = sliderBackground(field, context);
        if (typeof slider !== 'string') return slider;
        background = slider;
    }
    const copy = field.cloneNode(false) as HTMLInputElement;
    copy.type = 'button';
    copy.defaultValue = copy.value = '';
    const css = copy.style;
    css.appearance = 'none';
    if (background !== undefined) {
        css.background = background;
    } else {
        css.backgroundColor = field.value;
        css.backgroundClip = 'content-box';
        css.padding = '4px';
        if (style.appearance !== 'none' && !style.border) {
            css.border = '1px solid #ddd';
            css.borderRadius = '4px';
            css.paddingBottom = '5px';
        }
    }
    return copy;
};

const paintSwatch = (ctx: CanvasRenderingContext2D, box: Box, color: number, themed: boolean): void => {
    const model = paintModel();
    const x = model === 'gecko' ? 0 : 2;
    const y = model === 'gecko' ? 0 : 4;
    const w = box.width - 2 * x;
    const h = box.height - 2 * y - (themed && model === 'webkit' ? 1 : 0);
    if (w <= 0 || h <= 0) return;
    ctx.beginPath();
    appendControlRect(ctx, box.left + x, box.top + y, w, h, model === 'webkit' ? 2 : 0);
    ctx.fillStyle = asString(color);
    ctx.fill();
    if (model !== 'webkit' && w > 2 && h > 2) {
        ctx.lineWidth = 1;
        ctx.strokeStyle = model === 'blink' ? '#777' : '#808080';
        ctx.strokeRect(box.left + x + 0.5, box.top + y + 0.5, w - 1, h - 1);
    }
};

const paintToggle = (ctx: CanvasRenderingContext2D, field: InputElementContainer, box: Box, isolated = false): void => {
    const { mark, toggle } = field;
    if (!toggle) return;
    ctx.translate(box.left, box.top);
    ctx.scale(box.width / 14, box.height / 14);
    if (toggle.disabled && !isolated) ctx.globalAlpha *= 0.5;
    const radio = field.type === RADIO;
    const radius = radio ? 7 : 4.2;
    if (!mark)
        return paintControlFrame(ctx, { left: 0, top: 0, width: 14, height: 14 }, { ...toggle, radius, inset: 1.4 });
    ctx.beginPath();
    appendControlRect(ctx, 0, 0, 14, 14, radius);
    // A solid face also covers the antialiased pixels under the mark.
    const solid = isolated || ctx.globalAlpha === 1;
    if (solid) {
        ctx.fillStyle = asString(toggle.fill);
        ctx.fill();
    } else ctx.clip();
    ctx.beginPath();
    // WebKit's ToggleButtonAdwaita uses a 14-unit mark. The outer
    // tip reaches the right edge, outside the rounded corner.
    if (radio) ctx.arc(7, 7, 2.8, 0, Math.PI * 2);
    else if (mark.mixed) appendControlRect(ctx, 2, 5, 10, 4, 2);
    else {
        ctx.moveTo(2.43, 6.57);
        ctx.lineTo(4.56, 4.44);
        ctx.lineTo(7.5, 7.38);
        ctx.lineTo(14, 1);
        ctx.lineTo(14, 5);
        ctx.lineTo(7.5, 11.63);
        ctx.closePath();
    }
    ctx.fillStyle = asString(mark.color);
    ctx.fill();
    if (solid) return;
    // A translucent fallback cannot overpaint the mark. Only the clip
    // should antialias the outside edge, so extend the fill past it.
    ctx.rect(-1, -1, 16, 16);
    ctx.fillStyle = asString(toggle.fill);
    ctx.fill('evenodd');
};

// Fade a disabled mark with its face. On large high-density targets the
// same small CPU surface preserves the native coverage at the glyph edge
// without moving the page's shadows and filters off the accelerated path.
const paintToggleLayer = (
    ctx: CanvasRenderingContext2D,
    field: InputElementContainer,
    box: Box,
    budget: SurfaceBudget
): boolean => {
    const m = ctx.getTransform();
    if (m.b || m.c) return false;
    const width = box.width * m.a;
    const height = box.height * m.d;
    if (!field.toggle?.disabled && width * height > WEBKIT_CPU_PIXELS) return false;
    if (![width, height, box.left * m.a + m.e, box.top * m.d + m.f].every(Number.isInteger)) return false;
    return withControlSurface(ctx, budget, width, height, (group) => {
        paintToggle(group, field, { left: 0, top: 0, width, height }, true);
        if (field.toggle?.disabled) ctx.globalAlpha *= 0.5;
        ctx.drawImage(group.canvas, box.left, box.top, box.width, box.height);
        return true;
    });
};

// Work along the inline axis. The selected value moves the center of the
// thumb between its two end stops, each inset by half its width.
const paintSlider = (
    ctx: CanvasRenderingContext2D,
    length: number,
    slider: NonNullable<InputElementContainer['slider']>,
    offset: number,
    span: number
): void => {
    const { fraction, disabled, fill, dark } = slider;
    const model = paintModel();
    const gecko = model === 'gecko';
    const webkit = model === 'webkit';
    const adwaita = FEATURES.ADWAITA_CONTROLS;
    if (webkit && FEATURES.WEBKIT_VECTOR_CONTROLS) {
        return vectorSlider(length, fraction, fill, dark, (x, width, r, color) => {
            ctx.beginPath();
            appendControlRect(ctx, x, -r, width, 2 * r, r);
            ctx.fillStyle = color;
            ctx.fill();
        });
    }
    const radius = Math.min(length / 2, gecko || adwaita ? 10 : webkit ? 8 : 7.5);
    const center = radius + (length - 2 * radius) * fraction;
    const track = (end: number, thickness: number, style: string | CanvasGradient, start = inset) => {
        ctx.beginPath();
        ctx.lineCap = 'round';
        ctx.lineWidth = thickness;
        ctx.strokeStyle = style;
        ctx.moveTo(start, 0);
        ctx.lineTo(end, 0);
        ctx.stroke();
    };
    const inset = Math.min(length / 2, gecko || webkit ? 3 : 5);
    const disc = (r: number, style: string) => {
        ctx.beginPath();
        ctx.arc(center, 0, r, 0, Math.PI * 2);
        ctx.fillStyle = style;
        ctx.fill();
    };
    if (adwaita) {
        const alpha = ctx.globalAlpha;
        if (disabled) ctx.globalAlpha *= 0.5;
        track(offset + span - inset, 6, dark ? '#ffffff1e' : '#00000028', center);
        track(center, 6, asString(fill), offset + inset);
        ctx.globalAlpha = alpha;
        disc(radius, '#00000032');
        disc(Math.max(0, radius - 1), dark ? (disabled ? '#969696' : '#d2d2d2') : disabled ? '#f4f4f4' : 'white');
        return;
    }
    if (webkit) {
        const shading = ctx.createLinearGradient(0, -2, 0, 2);
        shading.addColorStop(0, '#5d5d5d');
        shading.addColorStop(1, '#d4d4d4');
        track(length - inset, 5, shading);
        disc(radius, '#ccc');
        disc(Math.max(0, radius - 0.65), 'white');
        return;
    }
    const thickness = gecko ? 6 : 8;
    const edge = gecko ? (disabled ? '#c4c4cc' : '#8f8f9d') : disabled ? '#d2d2d2' : dark ? '#858585' : '#b2b2b2';
    const face = gecko ? (disabled ? '#f4f4f6' : '#e9e9ed') : disabled ? '#fafafa' : dark ? '#3b3b3b' : '#efefef';
    track(length - inset, thickness, edge);
    track(length - inset, thickness - 2, face);
    const accent = disabled ? (gecko ? '#c7c7ce' : '#cbcbcb') : asString(fill);
    track(center, thickness, accent);
    if (gecko) {
        disc(radius, 'white');
        disc(radius * 0.8, disabled ? '#8f8f9d' : '#676774');
    } else disc(radius, accent);
};

export const paintInputWidget = (
    ctx: CanvasRenderingContext2D,
    field: InputElementContainer,
    budget?: SurfaceBudget,
    scale = 1
): void => {
    const { styles, slider, swatch } = field;
    const box = field.controlBounds ?? contentBox(field);
    if (box.width <= 0 || box.height <= 0) return;
    ctx.save();
    try {
        if (field.toggle) {
            const dense = scale > 2 && ctx.canvas.width * ctx.canvas.height > WEBKIT_CPU_PIXELS;
            if (field.mark && budget && (field.toggle.disabled || dense) && paintToggleLayer(ctx, field, box, budget))
                return;
            paintToggle(ctx, field, box);
        } else if (swatch !== undefined) paintSwatch(ctx, box, swatch, field.controlBorder !== undefined);
        else if (slider) {
            const vertical = isVerticalWritingMode(styles.writingMode);
            const rtl = styles.direction === DIRECTION.RTL;
            const length = vertical ? box.height : box.width;
            ctx.translate(box.left + box.width / 2, box.top + box.height / 2);
            if (vertical) ctx.rotate(Math.PI / 2);
            if (rtl) ctx.scale(-1, 1);
            ctx.translate(-length / 2, 0);
            const span = vertical ? field.bounds.height : field.bounds.width;
            const start = vertical ? box.top - field.bounds.top : box.left - field.bounds.left;
            paintSlider(ctx, length, slider, rtl ? start + length - span : -start, span);
        }
    } finally {
        ctx.restore();
    }
};
