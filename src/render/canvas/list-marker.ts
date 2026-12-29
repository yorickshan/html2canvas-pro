import { throwIfAborted } from '../../core/abort-helper';
import { readCachedImage, type ImageSource } from './image-resource';
import { CSSParsedDeclaration } from '../../css';
import { Context } from '../../core/context';
import { FEATURES } from '../../core/features';
import { isSVG } from '../../core/image-loader';
import { paintModel } from '../../core/paint-model';
import { Bounds } from '../../css/layout/bounds';
import { TextBounds } from '../../css/layout/text';
import { DIRECTION } from '../../css/property-descriptors/direction';
import { computeLineHeight } from '../../css/property-descriptors/line-height';
import { LIST_STYLE_POSITION } from '../../css/property-descriptors/list-style-position';
import { LIST_STYLE_TYPE } from '../../css/property-descriptors/list-style-type';
import { TEXT_ALIGN } from '../../css/property-descriptors/text-align';
import { WHITE_SPACE } from '../../css/property-descriptors/white-space';
import {
    isSidewaysWritingMode,
    isVerticalWritingMode,
    WRITING_MODE
} from '../../css/property-descriptors/writing-mode';
import { disclosureGlyph } from '../../css/types/functions/counter';
import { asString } from '../../css/types/color-utilities';
import { CSSGradientImage, CSSImageType, CSSURLImage, isGradient } from '../../css/types/image-types';
import { disclosureZoom, type ElementContainer } from '../../dom/element-container';
import { layoutBounds } from '../../dom/layout-zoom';
import { type Box, contentBox, snapBox } from '../box-sizing';
import { imageDensity } from '../background';
import { ElementPaint } from '../stacking-context';
import { paintGradient } from './gradient-rasterizer';
import { measureLine, TextRenderer } from './text-renderer';

// A marker shares the first line's baseline even when a tall image pushes
// the text down. Reuse the Range already measured for that line.
const firstRun = (item: ElementContainer): Bounds | undefined => {
    let first = item;
    for (;;) {
        for (const text of first.textNodes) {
            const run = text.textBounds[0];
            if (run) return item.layoutZoom ? layoutBounds(run.bounds, item.layoutZoom) : run.bounds;
        }
        const child = first.elements[0];
        if (!child || !child.styles.isInlineLevel() || child.styles.fontSize.number !== item.styles.fontSize.number)
            return;
        first = child;
    }
};

// Snap in page coordinates, then return to the marker's layout space.
// CSSOM returns floats. Recover the original tie after undoing zoom.
const snapPosition = (value: number, factor: number, offset: number, grid: number): number =>
    (Math.round(Math.fround((value * factor + offset) * grid)) / grid - offset) / factor;

export type ListMarker =
    | { kind: 'image'; ink: Bounds; image: ImageSource; clip?: Box }
    | { kind: 'gradient'; ink: Bounds; gradient: CSSGradientImage }
    | { kind: 'shape'; ink: Bounds; box: Bounds; type?: LIST_STYLE_TYPE; zoomedTriangle?: boolean }
    | {
          kind: 'text';
          ink: Bounds;
          run: TextBounds;
          baseline: number;
          font?: string;
          fontScale?: number;
          mode?: WRITING_MODE;
      };

// Collect markers during stack construction. Measure before surface planning
// so overflow, transforms and the actual draw all use the same coordinates.
export async function measureListMarkers(
    ctx: CanvasRenderingContext2D,
    context: Context,
    text: TextRenderer,
    items: ElementPaint[],
    markers: WeakMap<ElementContainer, ListMarker>,
    scale: number,
    signal?: AbortSignal
): Promise<void> {
    ctx.save();
    try {
        for (const paint of items) {
            throwIfAborted(signal);
            const { container } = paint;
            const marker = container.summaryMarker === undefined ? container.styles.listStyleImage : null;
            if (
                !marker &&
                container.summaryMarker === undefined &&
                container.styles.listStyleType === LIST_STYLE_TYPE.NONE
            )
                continue;
            const source = marker?.type === CSSImageType.URL ? (marker as CSSURLImage) : undefined;
            const image = source ? await readCachedImage(context, source.url, 'list-style-image', signal) : undefined;
            const layout = measureMarker(ctx, text, paint, scale, image, source ? imageDensity(source, 'marker') : 1);
            if (layout) markers.set(container, layout);
        }
    } finally {
        ctx.restore();
    }
}

function measureMarker(
    ctx: CanvasRenderingContext2D,
    text: TextRenderer,
    { container, listValue }: ElementPaint,
    scale: number,
    image: ImageSource | undefined,
    density: number
): ListMarker | undefined {
    const { styles, bounds } = container;
    const custom = container.markerText;
    if (custom === '') return;
    if (custom !== undefined) listValue = custom;
    const summary = container.summaryMarker !== undefined;
    const marker = summary ? null : styles.listStyleImage;
    const inside = summary || styles.listStylePosition === LIST_STYLE_POSITION.INSIDE;
    const rtl = styles.direction === DIRECTION.RTL;
    const content = contentBox(container);
    const box = inside ? content : bounds;
    const size = styles.fontSize.number;
    if (size <= 0 && !image) return;
    const metrics = text.applyFont(styles);
    const { markerRun, layoutZoom } = container;
    const anchor = markerRun && layoutZoom ? layoutBounds(markerRun, layoutZoom) : markerRun;
    let run = container.markerFont ? undefined : firstRun(container);
    // Whitespace alone has layout but no text ink. A nested inline, on
    // the other hand, contributes its own ascent via the line probe.
    if (!run && !container.elements.length) run = anchor;
    const measured = container.lineMetrics;
    const line = measured?.lineHeight ?? computeLineHeight(styles.lineHeight, size);
    const model = paintModel();
    const layoutScale = container.blinkGrid ?? 1;
    const type = container.summaryMarker ?? styles.listStyleType;
    const disclosure =
        custom === undefined &&
        (type === LIST_STYLE_TYPE.DISCLOSURE_OPEN || type === LIST_STYLE_TYPE.DISCLOSURE_CLOSED);
    const zoom = disclosure && inside ? disclosureZoom(container) : undefined;
    const unit = layoutScale * 64 * (zoom?.scale ?? 1);
    const triangle = disclosure && (summary || model === 'blink');
    const symbolSide = triangle ? Math.floor(size * 0.66 * unit) / unit : 0;
    let edge = rtl ? box.left + box.width : box.left;
    const markerAdvance = measured?.markerAdvance;
    // A taller first inline is resolved by the shared line probe. For
    // direct text the first measured run tells us whether it wrapped.
    if (
        container.markerOnOwnLine ||
        (inside &&
            disclosure &&
            !marker &&
            run &&
            !container.elements.length &&
            !isVerticalWritingMode(styles.writingMode) &&
            line > 0 &&
            run.top + run.height / 2 >= content.top + line)
    ) {
        // On an otherwise empty RTL line Blink aligns a zero-width
        // marker box. The symbol overflows that box to the right.
        const emptyRTL =
            model === 'blink' &&
            rtl &&
            (container.markerOnOwnLine || container.textNodes.length === 1) &&
            styles.whiteSpace === WHITE_SPACE.NORMAL;
        run = undefined;
        let offset = rtl ? box.width : 0;
        // An aligned last line can supply a rectangle even though the
        // marker itself occupies a separate, start-aligned first line.
        const firstLineAligned =
            styles.textAlign === TEXT_ALIGN.CENTER ||
            styles.textAlign === TEXT_ALIGN.END ||
            styles.textAlign === (rtl ? TEXT_ALIGN.LEFT : TEXT_ALIGN.RIGHT);
        if (markerAdvance && anchor && firstLineAligned) {
            const advance = emptyRTL ? markerAdvance - symbolSide : markerAdvance;
            const free = Math.max(0, box.width - advance);
            const inset = styles.textAlign === TEXT_ALIGN.CENTER ? free / 2 : free;
            offset += rtl ? -inset : inset;
        }
        // Centering can halve a layout unit. Recover that precision
        // before truncation when CSSOM has divided the offset by zoom.
        if (model === 'blink') {
            const distance = offset * unit;
            offset = Math.floor(zoom ? Math.round(distance * 2) / 2 : distance) / unit;
        }
        edge = box.left + offset;
        if (emptyRTL) {
            // A zero-width box covers no pixels at an integral origin.
            const origin = zoom ? Math.round((edge * zoom.scale + zoom.x) * layoutScale * 64) / 64 : edge * layoutScale;
            if (Number.isInteger(origin)) return;
            edge += symbolSide;
        }
    } else if (anchor && markerAdvance) {
        const start = rtl ? anchor.left + anchor.width + markerAdvance : anchor.left - markerAdvance;
        if (start >= box.left && start <= box.left + box.width) {
            edge = start;
            // The legacy WebKit control truncates its page origin to a layout unit.
            if (summary)
                edge = zoom
                    ? (Math.floor(Math.fround((start * zoom.scale + zoom.x) * 64)) / 64 - zoom.x) / zoom.scale
                    : Math.floor(start * 64) / 64;
        }
    }
    const leading = (line - metrics.height) / 2;
    const top =
        run?.top ??
        content.top +
            (measured?.ascent !== undefined
                ? measured.baseline - measured.ascent
                : FEATURES.SNAPS_LINE_BOXES
                  ? Math.floor(leading)
                  : leading);
    const ascent =
        measured?.ascent ??
        (run && metrics.ascentRatio && Math.abs(run.height - metrics.height) <= 1
            ? run.height * metrics.ascentRatio
            : metrics.baseline);
    const gecko = model === 'gecko';

    if (image || (marker && isGradient(marker))) {
        const gap = gecko ? size * 0.4 : 7 / layoutScale;
        // Blink halves the ascent in layout pixels. Rounding to CSS
        // pixels first can add a whole row or column to the gradient.
        const side = gecko ? size * 0.4 : Math.round(ascent * layoutScale) / (2 * layoutScale);
        const full = !image && inside && model === 'webkit' && !FEATURES.FONT_SIZED_MARKERS;
        const width = image
            ? (('naturalWidth' in image && image.naturalWidth) || image.width) / density
            : full
              ? content.width
              : side;
        // A generated inside marker can occupy the whole first line.
        // The next text run then reveals the marker's used height.
        const wrapped = inside && run && (rtl ? run.left + run.width >= edge - 1 : run.left <= edge + 1);
        // CSS pixels are used to snap generated images in Blink. In
        // Gecko snap both edges independently from the unsnapped line.
        const grid = model === 'blink' ? layoutScale : scale;
        const firstBaseline = top + ascent - (wrapped ? line : 0);
        const height = image
            ? (('naturalHeight' in image && image.naturalHeight) || image.height) / density
            : full
              ? firstBaseline - content.top
              : side;
        if (width <= 0 || height <= 0) return;
        const left = inside ? edge - (rtl ? width : 0) : edge + (rtl ? gap : -gap - width);
        const bottom = Math.max(firstBaseline, content.top + height);
        // Restore half-pixel ties lost in fractional client coordinates.
        // The error bound is half a Blink layout unit (1/64 of a pixel).
        const error = model === 'blink' && !image ? 1 / 128 : 0;
        const x = Math.round(left * grid + error) / grid;
        const y = Math.round((bottom - height) * grid + error) / grid;
        const w = Math.round((left + width) * grid + error) / grid - x;
        const h = Math.round(bottom * grid + error) / grid - y;
        if (w <= 0 || h <= 0) return;
        const ink = new Bounds(x, y, w, h);
        if (image) {
            // Blink clips the SVG viewport on the output grid while the
            // image itself stays on the layout grid. Moving the image or
            // applying this clip to a bitmap changes its edge samples.
            if (model === 'blink' && !Number.isInteger(scale / grid) && 'src' in image && isSVG(image.src)) {
                const clip = snapBox(ink, scale);
                if (clip !== ink) return { kind: 'image', ink, image, clip };
            }
            return { kind: 'image', ink, image };
        }
        if (marker && isGradient(marker)) return { kind: 'gradient', ink, gradient: marker };
    }

    if ((!summary && !listValue) || type === LIST_STYLE_TYPE.NONE) return;
    const bullet = type === LIST_STYLE_TYPE.DISC || type === LIST_STYLE_TYPE.CIRCLE || type === LIST_STYLE_TYPE.SQUARE;
    if (triangle) {
        // Blink's ListMarker::RelativeSymbolMarkerRect reserves a square
        // above the baseline. The triangle occupies 86% of the short axis.
        const side = symbolSide;
        const open = type === LIST_STYLE_TYPE.DISCLOSURE_OPEN;
        const width = open ? side : side * 0.86;
        const height = open ? side * 0.86 : side;
        const offset = inside ? 0 : -side - 8 / layoutScale;
        // Restore the layout edge after CSSOM divided it by zoom.
        if (zoom && !summary) edge = snapPosition(edge, zoom.scale, zoom.x, layoutScale * 64);
        const x = rtl ? edge - offset - width : edge + offset;
        let y: number;
        if (summary) {
            // The legacy control rounds its line and square separately
            // within the content box. Its origin can remain fractional.
            const origin = zoom
                ? content.top +
                  (Math.round(Math.fround((top + ascent - content.top) * zoom.scale)) -
                      Math.round(Math.fround(side * zoom.scale))) /
                      zoom.scale
                : Math.round(top + ascent - side);
            y = origin + (side - height) / 2;
        } else {
            const baseline = zoom ? snapPosition(top + ascent, zoom.scale, zoom.y, layoutScale) : top + ascent;
            y = baseline - (side + height) / 2;
        }
        const shape = new Bounds(x, y, width, height);
        return { kind: 'shape', box: shape, ink: shape, type, zoomedTriangle: !!zoom && !summary };
    }
    if (!listValue) return;
    if (bullet && !gecko) {
        // WebKit uses fractional font metrics for the same inline margins.
        const offset = Math.floor((Math.round(ascent) * 2) / 3);
        const width = model === 'webkit' ? ascent / 3 + 0.5 : Math.floor((offset + 1) / 2);
        const distance = width / 2 - (inside ? 0 : offset + 7);
        const x = edge + (rtl ? -distance : distance) - width / 2;
        const y = model === 'webkit' ? top + ascent / 2 : top + Math.floor((3 * (Math.round(ascent) - offset)) / 2);
        const shape = new Bounds(x, y, width, width);
        return { kind: 'shape', box: shape, ink: type === LIST_STYLE_TYPE.CIRCLE ? shape.add(-1, -1, 2, 2) : shape };
    }

    const layout = disclosure && model === 'webkit' ? FEATURES.WEBKIT_DISCLOSURE : undefined;
    const small = layout && layout.symbols !== 'system';
    const inheritedRTL = rtl && layout?.rtlInheritsFont;
    const gap = layout?.outsideGap && !inside ? Math.floor(Math.round(ascent) / 3) : 0;
    // A system glyph's advance and outline can depend on its optical size.
    // Shape in page pixels and keep the marker's geometry in local units.
    const fontZoom = zoom && !small && !inheritedRTL ? zoom.scale : 1;
    const font =
        bullet || (disclosure && !small && !inheritedRTL)
            ? size * fontZoom + (gecko ? 'px -moz-bullet-font' : 'px system-ui')
            : container.markerFont;
    if (font) ctx.font = font;

    if (layout && isVerticalWritingMode(styles.writingMode)) {
        const mode = styles.writingMode;
        const right = mode === WRITING_MODE.VERTICAL_RL || mode === WRITING_MODE.SIDEWAYS_RL;
        const reverse = mode === WRITING_MODE.SIDEWAYS_LR;
        const fromBottom = rtl !== reverse;
        // A separate marker box can turn clockwise even on a reversed
        // line. Its suffix then occupies the opposite side of the glyph.
        const clockwise = reverse && layout.clockwise && !inheritedRTL;
        const glyph = layout.symbols === 'fixed' ? listValue[0]! : disclosureGlyph(type, rtl, mode);
        const suffix =
            inside === clockwise && listValue.endsWith(' ') ? measureLine(ctx, ' ', styles.letterSpacing) : 0;
        const suffixBefore = clockwise ? rtl : fromBottom;
        const inset = (clockwise || rtl ? gap : -gap) + (suffixBefore ? suffix : -suffix);
        // The system face can have a different line height and baseline
        // from the item. A single symbol needs only one width measurement.
        const measuredGlyph = font ? ctx.measureText(glyph) : undefined;
        const height = measuredGlyph
            ? measuredGlyph.fontBoundingBoxAscent + measuredGlyph.fontBoundingBoxDescent
            : metrics.height;
        let advance: number;
        if (small && !isSidewaysWritingMode(mode)) {
            advance = /^(system-ui|-apple-system)$/i.test(styles.fontFamily[0] ?? '') ? height : size;
        } else {
            advance = (measuredGlyph ?? ctx.measureText(glyph)).width;
        }
        advance += styles.letterSpacing;
        const y = box.top + (fromBottom ? box.height : 0) + inset - (inside === fromBottom ? advance : 0);
        const x = content.left + (right ? content.width - line : 0) + Math.ceil((line - height) / 2);
        const bounds = new Bounds(x, y, height, advance);
        return {
            kind: 'text',
            font,
            run: new TextBounds(glyph, bounds),
            mode: clockwise ? WRITING_MODE.SIDEWAYS_RL : mode,
            baseline: measuredGlyph?.fontBoundingBoxAscent ?? ascent,
            ink: bounds.add(-size, -size, 2 * size, 2 * size)
        };
    }
    const width = measureLine(ctx, listValue, styles.letterSpacing) / fontZoom;
    // WebKit computes the margin box in 1/64 CSS px. Snap only
    // the origin, with ties towards the inline end, before painting.
    const advance = small ? Math.trunc(width * 64) / 64 : width;
    let left = edge + (rtl ? gap : -gap) - (inside === rtl ? advance : 0);
    if (small) {
        const grid = rtl ? -scale : scale;
        if (rtl && container.markerRun) left = Math.floor(left * 64) / 64;
        left = zoom ? snapPosition(left, zoom.scale, zoom.x, grid) : Math.round(left * grid) / grid;
    }
    const y = top + ascent;
    const baseline = zoom ? snapPosition(y, zoom.scale, zoom.y, scale) : Math.round(y * scale) / scale;
    const runBox = new Bounds(left, top, width, metrics.height);
    return {
        kind: 'text',
        font,
        fontScale: 1 / fontZoom,
        run: new TextBounds(listValue, runBox),
        baseline: baseline - top,
        ink: runBox.add(-size, -size, 2 * size, 2 * size)
    };
}

export function renderListMarker(
    ctx: CanvasRenderingContext2D,
    text: TextRenderer,
    styles: CSSParsedDeclaration,
    marker: ListMarker
): void {
    ctx.save();
    try {
        switch (marker.kind) {
            case 'image': {
                const { left, top, width, height } = marker.ink;
                const clip = marker.clip;
                if (clip) {
                    ctx.beginPath();
                    ctx.rect(clip.left, clip.top, clip.width, clip.height);
                    ctx.clip();
                }
                ctx.drawImage(marker.image, left, top, width, height);
                break;
            }
            case 'gradient':
                paintGradient(ctx, marker.gradient, marker.ink);
                break;
            case 'text':
                text.applyFont(styles);
                if (marker.font) ctx.font = marker.font;
                ctx.fillStyle = asString(styles.markerColor ?? styles.color);
                text.renderTextWithLetterSpacing(
                    marker.run,
                    styles.letterSpacing,
                    marker.baseline,
                    marker.mode ?? styles.writingMode,
                    marker.fontScale
                );
                break;
            case 'shape': {
                let { left: x, top: y, width, height } = marker.box;
                const type = marker.type ?? styles.listStyleType;
                ctx.fillStyle = asString(styles.markerColor ?? styles.color);
                if (type === LIST_STYLE_TYPE.SQUARE) {
                    ctx.fillRect(x, y, width, width);
                    break;
                }
                ctx.beginPath();
                if (type === LIST_STYLE_TYPE.DISCLOSURE_OPEN || type === LIST_STYLE_TYPE.DISCLOSURE_CLOSED) {
                    // A local vertex can lose precision before Canvas
                    // applies CSS zoom. Project once in double precision
                    // when both axes are independent. Keep the device clip.
                    if (marker.zoomedTriangle) {
                        const m = ctx.getTransform();
                        if (!m.b && !m.c && m.a > 0 && m.d > 0) {
                            ctx.resetTransform();
                            x = x * m.a + m.e;
                            y = y * m.d + m.f;
                            width *= m.a;
                            height *= m.d;
                        }
                    }
                    if (type === LIST_STYLE_TYPE.DISCLOSURE_OPEN) {
                        ctx.moveTo(x, y);
                        ctx.lineTo(x + width, y);
                        ctx.lineTo(x + width / 2, y + height);
                    } else {
                        const rtl = styles.direction === DIRECTION.RTL;
                        const from = rtl ? x + width : x;
                        ctx.moveTo(from, y);
                        ctx.lineTo(from, y + height);
                        ctx.lineTo(rtl ? x : x + width, y + height / 2);
                    }
                    ctx.closePath();
                    ctx.fill();
                    break;
                }
                ctx.arc(x + width / 2, y + width / 2, width / 2, 0, 2 * Math.PI);
                if (type === LIST_STYLE_TYPE.CIRCLE) {
                    ctx.strokeStyle = ctx.fillStyle;
                    ctx.lineWidth = 1;
                    ctx.stroke();
                } else ctx.fill();
                break;
            }
        }
    } finally {
        ctx.restore();
    }
}
