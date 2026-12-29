import { isWebKit, isGecko, paintModel } from '../../core/paint-model';
import { Bounds } from '../../css/layout/bounds';
import { TextBounds } from '../../css/layout/text';
import { DIRECTION } from '../../css/property-descriptors/direction';
import { TEXT_ALIGN } from '../../css/property-descriptors/text-align';
import { asString, isTransparent } from '../../css/types/color-utilities';
import { getAbsoluteValue } from '../../css/types/length-percentage';
import { layoutBounds } from '../../dom/layout-zoom';
import type { SelectElementContainer, SelectRow } from '../../dom/elements/select-element-container';
import { contentBox, paddingBox, snapBox } from '../box-sizing';
import { appendControlRect } from './canvas-path';
import { positionControlLine, type TextRenderer } from './text-renderer';

// The native widget and its reserved insets aren't exposed through CSSOM.
// Keep both together so that long labels cannot overwrite the indicator.
export const paintMenu = (
    ctx: CanvasRenderingContext2D,
    menu: SelectElementContainer,
    box: Bounds,
    rtl: boolean
): Bounds => {
    const frame = paddingBox(menu);
    const { left, top, width, height } = frame;
    if (width <= 0 || height <= 0) return frame;
    const edge = rtl ? left : left + width;
    const sign = rtl ? 1 : -1;
    const mid = top + height / 2;
    let start = 4;
    let end = 12;
    ctx.save();
    try {
        ctx.beginPath();
        ctx.rect(left, top, width, height);
        ctx.clip();
        ctx.beginPath();
        const color = asString(menu.styles.color);
        if (isGecko()) {
            // Gecko fits the glyph in an 18px square, shrinking to the
            // available content height. Trailing padding shares its space.
            const trailing = rtl ? box.left - left : left + width - box.left - box.width;
            start = 0;
            end = Math.max(0, 18 - trailing);
            if (box.height > 0) {
                const unit = Math.min(1, box.height / 18);
                ctx.translate(edge + sign * 9, box.top + box.height / 2);
                ctx.scale(unit, unit);
                ctx.fillStyle = color;
                ctx.moveTo(-4, -2);
                ctx.lineTo(-3, -2);
                ctx.lineTo(0, 1.5);
                ctx.lineTo(3, -2);
                ctx.lineTo(4, -2);
                ctx.lineTo(4, -1);
                ctx.lineTo(0.5, 3);
                ctx.lineTo(-0.5, 3);
                ctx.lineTo(-4, -1);
                ctx.fill();
            }
        } else if (menu.arrowColor !== undefined) {
            // Adwaita anchors its indicator to the outer border even with
            // custom padding or a thicker author border.
            start = 5;
            end = 21;
            const x = menu.bounds.left + (rtl ? 13 : menu.bounds.width - 13);
            const y = menu.bounds.top + Math.floor(menu.bounds.height / 2) - 2;
            ctx.fillStyle = asString(menu.arrowColor);
            ctx.moveTo(x - 5, y);
            ctx.lineTo(x + 5, y);
            ctx.lineTo(x, y + 5);
            ctx.fill();
        } else if (isWebKit()) {
            start = 8;
            end = menu.systemMenu ? 23 : 24;
            let unit = menu.styles.fontSize.number / 16;
            let x = edge + sign * (6 + 4.5 * unit);
            let y = mid;
            ctx.strokeStyle = color;
            if (menu.systemMenu) {
                // Desktop WebKit has three fixed system button sizes.
                const size = height <= 18 ? 12 : height <= 22 ? 16 : 24;
                x = edge + sign * (size / 2 + (size < 24 ? 3 : 1));
                y = top + Math.floor(height / 2);
                unit = size === 12 ? 0.55 : size === 16 ? 0.8 : 1;
                if (menu.buttonColor !== undefined) {
                    ctx.fillStyle = asString(menu.buttonColor);
                    appendControlRect(ctx, x - size / 2, y - size / 2, size, size, size / 5);
                    ctx.fill();
                    ctx.beginPath();
                    ctx.strokeStyle = 'white';
                }
            }
            ctx.lineWidth = unit * 1.7;
            ctx.lineCap = ctx.lineJoin = 'round';
            for (const direction of [-1, 1]) {
                ctx.moveTo(x - unit * 3.6, y + direction * unit * 1.3);
                ctx.lineTo(x, y + direction * unit * 4.9);
                ctx.lineTo(x + unit * 3.6, y + direction * unit * 1.3);
            }
            ctx.stroke();
        } else {
            const x = edge + (rtl ? 5 : -6);
            const y = top + Math.floor(height / 2);
            ctx.strokeStyle = color;
            ctx.lineWidth = 2;
            ctx.lineCap = 'butt';
            ctx.lineJoin = 'miter';
            ctx.moveTo(x - 4, y - 2);
            ctx.lineTo(x, y + 2);
            ctx.lineTo(x + 4, y - 2);
            ctx.stroke();
        }
    } finally {
        ctx.restore();
    }
    return box.add(rtl ? end : start, 0, -start - end, 0);
};

export const paintListBox = (
    ctx: CanvasRenderingContext2D,
    text: TextRenderer,
    field: SelectElementContainer,
    rows: SelectRow[],
    scale: number
): void => {
    const model = paintModel();
    const webkit = model === 'webkit';
    const box = webkit ? contentBox(field) : paddingBox(field);
    if (box.width <= 0 || box.height <= 0) return;
    ctx.save();
    try {
        ctx.beginPath();
        ctx.rect(box.left, box.top, box.width, box.height);
        ctx.clip();
        for (const row of rows) {
            const rect = field.layoutZoom ? layoutBounds(row.bounds, field.layoutZoom) : row.bounds;
            // WebKit scrolls by whole rows. Other engines show partial
            // rows in the padding at both ends of the scrollport.
            if (
                webkit &&
                rect.height <= box.height &&
                (rect.top < box.top - 0.5 || rect.top + rect.height > box.top + box.height + 0.5)
            )
                continue;
            const { styles, label } = row;
            if (!isTransparent(styles.backgroundColor)) {
                const b = snapBox(rect, model === 'blink' ? 1 : scale, field.layoutZoom);
                ctx.fillStyle = asString(styles.backgroundColor);
                ctx.fillRect(b.left, b.top, b.width, b.height);
            }
            if (!label) continue;
            const rtl = styles.direction === DIRECTION.RTL;
            const fixed = webkit || (row.group && model === 'blink');
            const left = fixed ? (row.nested && !rtl ? 20 : 2) : getAbsoluteValue(styles.paddingLeft, rect.width);
            const right = fixed ? (row.nested && rtl ? 20 : 2) : getAbsoluteValue(styles.paddingRight, rect.width);
            const { baseline, height } = text.applyFont(styles);
            ctx.fillStyle = asString(styles.webkitTextFillColor ?? styles.color);
            let spacing = styles.letterSpacing;
            if (typeof ctx.letterSpacing === 'string') {
                ctx.letterSpacing = spacing + 'px';
                spacing = 0;
            }
            // WebKit's native list uses the physical left edge for end.
            const align = webkit && styles.textAlign === TEXT_ALIGN.END ? TEXT_ALIGN.LEFT : styles.textAlign;
            const original = align === TEXT_ALIGN.JUSTIFY ? ctx.wordSpacing : undefined;
            const x =
                rect.left + left + positionControlLine(ctx, label, rect.width - left - right, spacing, align, rtl);
            let y = rect.top;
            if (model === 'blink') y = Math.round(y + getAbsoluteValue(styles.paddingTop, rect.width));
            else if (model === 'gecko')
                y = Math.round((y + (rect.height - height) / 2 + baseline) * scale) / scale - baseline;
            text.renderTextWithLetterSpacing(
                new TextBounds(label, new Bounds(x, y, 0, 0)),
                spacing,
                baseline,
                styles.writingMode
            );
            if (original !== undefined) ctx.wordSpacing = original || '0px';
        }
    } finally {
        ctx.restore();
    }
};
