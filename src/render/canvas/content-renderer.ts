import { asString } from '../../css/types/color-utilities';
import { paintInputWidget, paintWebKitMark } from './input-widget';
import { releaseSurface, type SurfaceBudget } from './surface-budget';
import { ImageElementContainer } from '../../dom/replaced-elements/image-element-container';
import { CanvasElementContainer } from '../../dom/replaced-elements/canvas-element-container';
import { SVGElementContainer } from '../../dom/replaced-elements/svg-element-container';
import { IFrameElementContainer } from '../../dom/replaced-elements/iframe-element-container';
import { ReplacedElementContainer } from '../../dom/replaced-elements';
import { InputElementContainer, CHECKBOX, RADIO } from '../../dom/replaced-elements/input-element-container';
import { layoutBounds, type LayoutZoom } from '../../dom/layout-zoom';
import { matchingLatinFont, preferOriginalSize, zoomTextStyle } from './text/zoom';
import { TextareaElementContainer } from '../../dom/elements/textarea-element-container';
import { SelectElementContainer } from '../../dom/elements/select-element-container';
import { ElementContainer } from '../../dom/element-container';
import { Bounds } from '../../css/layout/bounds';
import { BoundCurves } from '../bound-curves';
import { getSegmenter, hasEmojiPresentation, TextBounds } from '../../css/layout/text';
import { Vector } from '../vector';
import { contentBox, paddingBox, snapBox } from '../box-sizing';
import { Context } from '../../core/context';
import { FEATURES } from '../../core/features';
import { isBlink, isWebKit, isGecko } from '../../core/paint-model';
import { throwIfAborted } from '../../core/abort-helper';
import { readCachedImage, type ImageSource } from './image-resource';
import { geckoEditorMetrics, type CanvasFontMetrics } from './font-utils';
import { positionControlLine, hasCJKCharacters, measureLine, TextRenderer } from './text-renderer';
import { IMAGE_RENDERING } from '../../css/property-descriptors/image-rendering';
import { computeLineHeight } from '../../css/property-descriptors/line-height';
import { WHITE_SPACE } from '../../css/property-descriptors/white-space';
import { DIRECTION } from '../../css/property-descriptors/direction';
import { OVERFLOW_WRAP } from '../../css/property-descriptors/overflow-wrap';
import { WORD_BREAK } from '../../css/property-descriptors/word-break';
import { TEXT_ALIGN } from '../../css/property-descriptors/text-align';
import { isVerticalWritingMode } from '../../css/property-descriptors/writing-mode';
import type { RenderConfigurations } from './canvas-renderer';
import { paintListBox, paintMenu } from './select';
import { drawMissingImage } from './replaced-image';
import { CSSParsedDeclaration } from '../../css/index';

/**
 * Factory type for creating an iframe canvas renderer — avoids circular import
 * from canvas-renderer.ts which in turn imports content-renderer.ts.
 */
type IframeRendererFactory = (
    context: Context,
    options: RenderConfigurations
) => { render: (element: ElementContainer) => Promise<HTMLCanvasElement> };

/**
 * Render replaced elements: Image, Canvas, SVG, IFrame.
 */
export async function renderReplacedElements(
    ctx: CanvasRenderingContext2D,
    context: Context,
    options: RenderConfigurations,
    iframeRendererFactory: IframeRendererFactory,
    container: ElementContainer,
    curves: BoundCurves,
    styles: CSSParsedDeclaration,
    renderReplacedElementFn: (
        container: ReplacedElementContainer,
        curves: BoundCurves,
        image: HTMLImageElement | HTMLCanvasElement
    ) => void | Promise<void>
): Promise<void> {
    if (container instanceof ImageElementContainer || container instanceof CanvasElementContainer) {
        const prevSmoothing = ctx.imageSmoothingEnabled;
        let image: ImageSource | undefined;
        try {
            image =
                container instanceof CanvasElementContainer
                    ? container.canvas
                    : await readCachedImage(context, container.src, 'image', options.signal);
            if (image) {
                if (
                    styles.imageRendering === IMAGE_RENDERING.PIXELATED ||
                    styles.imageRendering === IMAGE_RENDERING.CRISP_EDGES
                ) {
                    ctx.imageSmoothingEnabled = false;
                } else if (styles.imageRendering === IMAGE_RENDERING.SMOOTH) {
                    ctx.imageSmoothingEnabled = true;
                }
                await renderReplacedElementFn(container, curves, image);
            }
        } catch (e) {
            throwIfAborted(options.signal);
            if (container instanceof CanvasElementContainer) throw e;
            context.logger.error(`Error rendering image ${container.src.slice(0, 255)}`);
        } finally {
            ctx.imageSmoothingEnabled = prevSmoothing;
        }
        if (!image && container instanceof ImageElementContainer && container.missing)
            drawMissingImage(
                ctx,
                container,
                curves,
                options.scale,
                context.config.window.devicePixelRatio || 1,
                context.windowBounds
            );
        return;
    }

    if (container instanceof SVGElementContainer) {
        try {
            const image = await readCachedImage(context, container.svg, 'svg', options.signal);
            const ink = container.overflowBounds;
            if (image && ink) {
                // The outer viewport already bounds the exposed axes. The
                // replaced-image path would clip the stroke a second time.
                ctx.drawImage(image, ink.left, ink.top, ink.width, ink.height);
            } else if (image) await renderReplacedElementFn(container, curves, image);
        } catch {
            throwIfAborted(options.signal);
            context.logger.error(`Error loading svg ${container.svg.substring(0, 255)}`);
        }
    }

    if (container instanceof IFrameElementContainer && container.tree) {
        // The frame's viewport is the laid-out content box. Width attributes
        // may be absent, percentages, or overridden by CSS.
        const box = contentBox(container);
        if (box.width <= 0 || box.height <= 0) return;
        const iframeRenderer = iframeRendererFactory(context, {
            scale: options.scale,
            signal: options.signal,
            imageSmoothing: options.imageSmoothing,
            imageSmoothingQuality: options.imageSmoothingQuality,
            textOverflow: options.textOverflow,
            backgroundColor: container.backgroundColor,
            // Child rects were measured with the same page offsets as the parent.
            x: context.windowBounds.left,
            y: context.windowBounds.top,
            width: box.width,
            height: box.height
        });

        const canvas = await iframeRenderer.render(container.tree);
        try {
            // Draw the entire backing bitmap, including all device pixels at scale > 1.
            if (canvas.width && canvas.height) ctx.drawImage(canvas, box.left, box.top, box.width, box.height);
        } finally {
            releaseSurface(canvas);
        }
    }
}

/** Render form controls and their current values. */
export function renderFormElements(
    ctx: CanvasRenderingContext2D,
    textRenderer: TextRenderer,
    pathFn: (paths: Vector[]) => void,
    container: ElementContainer,
    styles: CSSParsedDeclaration,
    scale = 1,
    budget?: SurfaceBudget
): void {
    if (
        container instanceof InputElementContainer &&
        (container.toggle || container.slider || container.swatch !== undefined)
    ) {
        return paintInputWidget(ctx, container, budget, scale);
    }
    if (container instanceof InputElementContainer && (container.type === CHECKBOX || container.type === RADIO)) {
        const { mark, controlBounds: bounds = container.bounds } = container;
        if (!mark || bounds.width <= 0) return;
        const { left, top, width: size } = bounds;
        const gecko = isGecko();
        ctx.save();
        try {
            ctx.fillStyle = asString(mark.color);
            if (container.controlFrame?.toggle || FEATURES.WEBKIT_VECTOR_CONTROLS)
                return paintWebKitMark(ctx, bounds, container.type === RADIO, mark);
            if (container.type === RADIO) {
                const radius = gecko ? Math.max(0, size / 2 - 4) : size * (isWebKit() ? 0.17 : 0.3);
                ctx.beginPath();
                ctx.arc(left + size / 2, top + size / 2, radius, 0, Math.PI * 2);
                ctx.fill();
            } else if (mark.mixed) {
                const width = size * (gecko ? 0.83 : 0.64);
                const height = size * (gecko ? 1 / 14 : 0.16);
                ctx.fillRect(left + (size - width) / 2, top + (size - height) / 2, width, height);
            } else {
                ctx.lineWidth = size * (gecko ? 1 / 7 : 0.16);
                ctx.lineJoin = gecko ? 'round' : 'miter';
                ctx.lineCap = gecko ? 'round' : 'butt';
                ctx.strokeStyle = ctx.fillStyle;
                ctx.beginPath();
                ctx.moveTo(left + size * (gecko ? 0.22 : 0.2), top + size / 2);
                ctx.lineTo(left + size * 0.4, top + size * 0.7);
                ctx.lineTo(left + size * (gecko ? 0.75 : 0.8), top + size * (gecko ? 0.28 : 0.2));
                ctx.stroke();
            }
        } finally {
            ctx.restore();
        }
        return;
    }

    if (!isTextInputElement(container)) return;
    const rtl = styles.direction === DIRECTION.RTL;
    const select = container instanceof SelectElementContainer;
    if (select && container.rows) return paintListBox(ctx, textRenderer, container, container.rows, scale);
    const menu = select && container.nativeMenu && !isVerticalWritingMode(styles.writingMode);
    if (!menu && !container.value.length) return;
    let content = contentBox(container);
    if (container instanceof InputElementContainer && (container.endInset || container.startInset)) {
        const { startInset = 0, endInset = 0 } = container;
        content = content.add(rtl ? endInset : startInset, 0, -startInset - endInset, 0);
        if (content.width <= 0) return;
    }
    const bounds = menu ? paintMenu(ctx, container, content, rtl) : content;
    if (select && (!container.value.length || bounds.width <= 0)) return;
    ctx.save();
    try {
        const fontSizeValue = styles.fontSize.number;
        const multiline = container instanceof TextareaElementContainer;
        const horizontal = !isVerticalWritingMode(styles.writingMode);
        const runs = multiline && horizontal ? container.textBounds : undefined;
        const zoom = runs && container.layoutZoom;
        const displayed = zoom ? zoomTextStyle(styles, zoom.scale) : styles;
        const face = textRenderer.applyFont(displayed);
        const ascent = zoom && container.lineMetrics?.ascent;
        // Keep the cached Canvas metrics intact for other fields. On the
        // unscaled client-rect path the inline probe has a more exact baseline.
        const metrics =
            zoom && ascent !== undefined ? { baseline: Math.fround(ascent * zoom.scale), height: face.height } : face;
        const { baseline, height: fontHeight } = metrics;
        ctx.fillStyle = asString(styles.webkitTextFillColor ?? styles.color);

        // A textarea scrolls the entire padding box. Its first and last
        // partially visible rows may extend above or below the content box.
        let clipBounds = bounds;
        if (multiline) clipBounds = paddingBox(container);
        else if (!select || isGecko()) clipBounds = inputTextClipBounds(bounds, paddingBox(container), fontHeight);
        else if (menu && isWebKit() && !container.systemMenu) clipBounds = bounds.add(0, 0, 0, -2);
        if (select && clipBounds.height <= 0) return;
        if (container instanceof InputElementContainer && container.endInset && isBlink()) {
            // Blink clips the editor next to the button on the CSS pixel grid,
            // even at high DPR. The text advance still uses the full precision.
            const { left, width } = snapBox(clipBounds, 1, container.layoutZoom);
            clipBounds = new Bounds(left, clipBounds.top, width, clipBounds.height);
        }
        pathFn([
            new Vector(clipBounds.left, clipBounds.top),
            new Vector(clipBounds.left + clipBounds.width, clipBounds.top),
            new Vector(clipBounds.left + clipBounds.width, clipBounds.top + clipBounds.height),
            new Vector(clipBounds.left, clipBounds.top + clipBounds.height)
        ]);
        ctx.clip();

        let spacing = styles.letterSpacing;
        let indent = 0;
        if (horizontal) {
            if (
                styles.wordSpacing &&
                styles.wordSpacing !== '0px' &&
                styles.wordSpacing !== 'normal' &&
                typeof ctx.wordSpacing === 'string'
            ) {
                ctx.wordSpacing = styles.wordSpacing;
            }
            if (multiline && runs) {
                paintMeasuredEditor(ctx, textRenderer, container, runs, styles, displayed, metrics);
                return;
            }
            // Use the same shaped advances for wrapping, alignment and paint.
            // Older contexts still get per-grapheme spacing from TextRenderer.
            if (spacing && typeof ctx.letterSpacing === 'string') {
                ctx.letterSpacing = spacing + 'px';
                spacing = 0;
            }
            indent = parseFloat(container.textIndent) || 0;
            if (indent && container.textIndent.endsWith('%')) indent *= bounds.width / 100;
        }
        const measured = container.lineMetrics;
        const lineHeight =
            multiline && measured ? measured.lineHeight : computeLineHeight(styles.lineHeight, fontSizeValue);
        const height = multiline ? lineHeight : bounds.height;
        let offset: number;
        if (measured) {
            offset = measured.baseline - baseline;
            if (measured.centered) offset += (height - measured.lineHeight) / 2;
        } else {
            const leading = (height - fontHeight) / 2;
            offset = !Number.isInteger(leading) && FEATURES.SNAPS_LINE_BOXES ? Math.floor(leading) : leading;
        }
        const top = bounds.top + offset - (multiline ? container.scrollTop : 0);
        const snap = measured && (measured.centered || !FEATURES.SNAPS_LINE_BOXES) ? scale : 1;
        const left = bounds.left - ('scrollLeft' in container ? container.scrollLeft : 0);
        // Tall values are common in editors. Preserve overhanging glyphs and
        // partially visible rows. A zero advance can stack every line.
        const windowed = multiline && horizontal && lineHeight > 0;
        const guard = 2 * Math.max(fontHeight, fontSizeValue) + 1;
        const first = windowed ? Math.max(0, Math.floor((clipBounds.top - top - baseline - guard) / lineHeight)) : 0;
        const end = windowed
            ? Math.ceil((clipBounds.top + clipBounds.height - top - baseline + guard) / lineHeight) + 1
            : Infinity;
        const noWrap = styles.whiteSpace === WHITE_SPACE.PRE || styles.whiteSpace === WHITE_SPACE.NOWRAP;
        const lastAlign = multiline ? (container.lastAlign ?? styles.textAlign) : styles.textAlign;
        const paragraphEnds: boolean[] | undefined = lastAlign === styles.textAlign ? undefined : [];
        const lines = multiline
            ? wrapTextToWidth(ctx, container.value, bounds.width, noWrap, {
                  letterSpacing: spacing,
                  wordBreak: styles.wordBreak,
                  overflowWrap: styles.overflowWrap,
                  indent,
                  first,
                  end,
                  paragraphEnds,
                  hangSpaces: styles.whiteSpace === WHITE_SPACE.PRE_WRAP,
                  breakSpaces: styles.whiteSpace === WHITE_SPACE.BREAK_SPACES
              })
            : [container.value];
        lines.forEach((line, i) => {
            const index = i + first;
            const inset = index === 0 ? indent : 0;
            const align = paragraphEnds?.[i] ? lastAlign : styles.textAlign;
            const original = multiline && align === TEXT_ALIGN.JUSTIFY ? ctx.wordSpacing : undefined;
            const offset = positionControlLine(
                ctx,
                line,
                bounds.width - inset,
                spacing,
                align,
                rtl,
                !multiline || (horizontal && noWrap)
            );
            const lineX = left + (rtl ? 0 : inset) + offset;
            const y = top + index * lineHeight;
            const lineTop = measured ? Math.round((y + baseline) * snap) / snap - baseline : y;
            const lineBounds = new Bounds(lineX, lineTop, 0, 0);
            textRenderer.renderTextWithLetterSpacing(
                new TextBounds(line, lineBounds),
                spacing,
                baseline,
                styles.writingMode
            );
            if (original !== undefined) ctx.wordSpacing = original || '0px';
        });
    } finally {
        ctx.restore();
    }
}

// Only a measured editor has page-space ranges. Keep its optical-size
// selection separate from the streaming layout and single-line controls.
const paintMeasuredEditor = (
    ctx: CanvasRenderingContext2D,
    renderer: TextRenderer,
    field: TextareaElementContainer,
    runs: TextBounds[],
    styles: CSSParsedDeclaration,
    displayed: CSSParsedDeclaration,
    metrics: CanvasFontMetrics
): void => {
    const zoom = field.layoutZoom;
    const bidi = !!field.layout?.bidi;
    const compare = zoom && zoom.scale !== 1 && !styles.letterSpacing;
    if (zoom && compare && isBlink() && runs.length) {
        const { scale } = zoom;
        // A short prefix before a tab can hide an optical-size change.
        const widest = runs.reduce((a, b) => (a.bounds.width > b.bounds.width ? a : b));
        const original = preferOriginalSize(ctx, widest, styles, scale);
        const latin =
            !original &&
            scale > 1 &&
            runs.length > 1 &&
            FEATURES.UNSCALED_ZOOM_RECTS &&
            hasEmojiPresentation(widest.text)
                ? matchingLatinFont(ctx, runs, styles, scale)
                : undefined;
        if (original || latin) {
            const local = { baseline: metrics.baseline / scale, height: metrics.height / scale };
            if (!latin) {
                renderer.renderControlRuns(
                    runs.map((run) => localRun(run, zoom)),
                    styles,
                    local,
                    bidi
                );
                return;
            }
            // Keep paint order and avoid round-tripping the display font
            // through ctx.font. Its serialization can lose precision.
            for (const run of runs) {
                ctx.save();
                try {
                    if (hasEmojiPresentation(run.text)) {
                        useDisplayedSize(ctx, zoom, styles.wordSpacing);
                        renderer.renderControlRuns([run], displayed, metrics, bidi);
                    } else {
                        ctx.font = latin;
                        renderer.renderControlRuns([localRun(run, zoom)], styles, local, bidi);
                    }
                } finally {
                    ctx.restore();
                }
            }
            return;
        }
    }
    if (zoom) useDisplayedSize(ctx, zoom, styles.wordSpacing);
    const fitted = compare && isGecko() ? geckoEditorMetrics(metrics, displayed.fontSize.number) : metrics;
    renderer.renderControlRuns(runs, displayed, fitted, bidi);
};

const localRun = (run: TextBounds, zoom: LayoutZoom) => new TextBounds(run.text, layoutBounds(run.bounds, zoom));

// Ranges are in page coordinates. Preserve the clip, output scale and
// other transforms while undoing the layout zoom.
const useDisplayedSize = (ctx: CanvasRenderingContext2D, { scale, x, y }: LayoutZoom, spacing: string): void => {
    ctx.transform(1 / scale, 0, 0, 1 / scale, -x / scale, -y / scale);
    if (spacing?.endsWith('px') && typeof ctx.wordSpacing === 'string') {
        ctx.wordSpacing = parseFloat(spacing) * scale + 'px';
    }
};

/**
 * Native single-line inputs may paint value text into their padding area when
 * fixed height and vertical padding leave a content box shorter than the font.
 * Preserve the content box horizontally, but avoid clipping those glyphs to the
 * collapsed vertical content box.
 * @internal exported for testing
 */
export const inputTextClipBounds = (contentBounds: Bounds, inputPaddingBox: Bounds, fontHeight: number): Bounds =>
    contentBounds.height < fontHeight
        ? new Bounds(contentBounds.left, inputPaddingBox.top, contentBounds.width, inputPaddingBox.height)
        : contentBounds;

/**
 * Split text into lines that fit the given pixel width, preserving hard line
 * breaks and (when wrapping is enabled) breaking at word boundaries — mirroring
 * how a <textarea> lays out its value.
 * @internal exported for testing
 */
export const wrapTextToWidth = (
    ctx: CanvasRenderingContext2D,
    text: string,
    maxWidth: number,
    noWrap: boolean,
    styles?: Pick<CSSParsedDeclaration, 'wordBreak' | 'overflowWrap' | 'letterSpacing'> & {
        indent?: number;
        first?: number;
        end?: number;
        hangSpaces?: boolean;
        breakSpaces?: boolean;
        /** Optional output for the emitted lines, excluding skipped rows. */
        paragraphEnds?: boolean[];
    }
): string[] => {
    const lines: string[] = [];
    const first = styles?.first ?? 0;
    const end = styles?.end ?? Infinity;
    let index = 0;
    let width = maxWidth - (styles?.indent ?? 0);
    const fits = (run: string) => measureLine(ctx, run, styles?.letterSpacing ?? 0) <= width;
    const emit = (run: string, soft: boolean) => {
        if (index >= first) {
            // Pre-wrap spaces hang at soft breaks. They contribute no ink
            // or alignment width.
            let length = run.length;
            if (soft && styles?.hangSpaces) {
                while (length && (run[length - 1] === ' ' || run[length - 1] === '\t')) length--;
            }
            styles?.paragraphEnds?.push(!soft);
            lines.push(length === run.length ? run : run.slice(0, length));
        }
        width = maxWidth;
        return ++index >= end;
    };
    // break-spaces preserves each space at a soft break. Test each
    // one against the remaining width, including a run at line start.
    const tokens = styles?.breakSpaces ? /[ \t]|[^ \t-]+-?|-+/g : /[ \t]+|[^ \t-]+-?|-+/g;
    // Stop scanning when all subsequent lines fall below the clip. Avoid
    // allocating the full list of paragraphs, words or graphemes up front.
    for (let start = 0, next = 0; start <= text.length; start = next + 1) {
        next = text.indexOf('\n', start);
        if (next < 0) next = text.length;
        const paragraph = text.slice(start, next);
        if (noWrap || !paragraph || (paragraph.length <= 256 && fits(paragraph))) {
            if (emit(paragraph, false)) break;
            continue;
        }
        let line = '';
        for (const [word] of paragraph.matchAll(tokens)) {
            const candidate = line + word;
            if ((styles && !styles.breakSpaces && (word[0] === ' ' || word[0] === '\t')) || fits(candidate)) {
                line = candidate;
                continue;
            }
            const withinWord =
                styles?.wordBreak === WORD_BREAK.BREAK_ALL ||
                (styles?.wordBreak !== WORD_BREAK.KEEP_ALL && hasCJKCharacters(word));
            // overflow-wrap is a last resort. Try the normal break before
            // the word first, even when the word cannot fit on a fresh line.
            if (line && !withinWord) {
                if (emit(line, true)) return lines;
                line = '';
            }
            if (withinWord || (styles?.overflowWrap === OVERFLOW_WRAP.BREAK_WORD && !fits(word))) {
                // Range offsets and string indices are UTF-16. Only break at
                // grapheme boundaries, even if a single cluster is too wide.
                for (const { segment: glyph } of getSegmenter('grapheme').segment(word)) {
                    if (line && !fits(line + glyph)) {
                        if (emit(line, true)) return lines;
                        line = '';
                    }
                    line += glyph;
                }
            } else {
                line = word;
            }
        }
        if (emit(line, false)) break;
    }
    return lines;
};

/**
 * Type guard for text input containers.
 */
const isTextInputElement = (
    container: ElementContainer
): container is InputElementContainer | TextareaElementContainer | SelectElementContainer => {
    if (container instanceof TextareaElementContainer) {
        return true;
    } else if (container instanceof SelectElementContainer) {
        return true;
    } else if (container instanceof InputElementContainer && container.paintsText) {
        return true;
    }
    return false;
};
