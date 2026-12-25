import { ElementPaint } from '../stacking-context';
import { asString } from '../../css/types/color-utilities';
import { ImageElementContainer } from '../../dom/replaced-elements/image-element-container';
import { CanvasElementContainer } from '../../dom/replaced-elements/canvas-element-container';
import { SVGElementContainer } from '../../dom/replaced-elements/svg-element-container';
import { IFrameElementContainer } from '../../dom/replaced-elements/iframe-element-container';
import { ReplacedElementContainer } from '../../dom/replaced-elements';
import {
    InputElementContainer,
    CHECKBOX,
    RADIO,
    RANGE,
    COLOR,
    INPUT_COLOR,
    PLACEHOLDER_COLOR
} from '../../dom/replaced-elements/input-element-container';
import { TextareaElementContainer } from '../../dom/elements/textarea-element-container';
import { SelectElementContainer } from '../../dom/elements/select-element-container';
import { ElementContainer } from '../../dom/element-container';
import { Bounds } from '../../css/layout/bounds';
import { BoundCurves } from '../bound-curves';
import { TextBounds } from '../../css/layout/text';
import { Vector } from '../vector';
import { contentBox, paddingBox } from '../box-sizing';
import { Context } from '../../core/context';
import { TextRenderer } from './text-renderer';
import { measureFontMetrics } from './font-utils';
import { IMAGE_RENDERING } from '../../css/property-descriptors/image-rendering';
import { TEXT_ALIGN } from '../../css/property-descriptors/text-align';
import { DIRECTION } from '../../css/property-descriptors/direction';
import { LIST_STYLE_POSITION } from '../../css/property-descriptors/list-style-position';
import { LIST_STYLE_TYPE } from '../../css/property-descriptors/list-style-type';
import { CSSImageType, CSSURLImage } from '../../css/types/image';
import { getAbsoluteValue } from '../../css/types/length-percentage';
import { isIdentToken } from '../../css/syntax/parser';
import { computeLineHeight } from '../../css/property-descriptors/line-height';
import { WHITE_SPACE } from '../../css/property-descriptors/white-space';
import type { RenderConfigurations } from './canvas-renderer';
import { releaseSurface } from './filter-surface';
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
    ) => void
): Promise<void> {
    if (container instanceof ImageElementContainer) {
        const prevSmoothing = ctx.imageSmoothingEnabled;
        try {
            const image = await context.cache.match(container.src);
            if (!image) return;

            if (
                styles.imageRendering === IMAGE_RENDERING.PIXELATED ||
                styles.imageRendering === IMAGE_RENDERING.CRISP_EDGES
            ) {
                ctx.imageSmoothingEnabled = false;
            } else if (styles.imageRendering === IMAGE_RENDERING.SMOOTH) {
                ctx.imageSmoothingEnabled = true;
            }

            renderReplacedElementFn(container, curves, image);
        } catch (e) {
            // Load failures are reported to onError once, by the cache.
            context.logger.error(`Error rendering image ${container.src.slice(0, 255)}`);
        } finally {
            ctx.imageSmoothingEnabled = prevSmoothing;
        }
    }

    if (container instanceof CanvasElementContainer) {
        renderReplacedElementFn(container, curves, container.canvas);
    }

    if (container instanceof SVGElementContainer) {
        try {
            const image = await context.cache.match(container.svg);
            if (image) renderReplacedElementFn(container, curves, image);
        } catch (e) {
            // Load failures are reported to onError once, by the cache.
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

/**
 * Native widgets that never display their value as text. Checkbox and radio
 * are drawn as controls; range and color must not be painted as their raw
 * value over the widget (issue #260).
 */
const INPUT_TYPES_WITHOUT_VALUE_TEXT: ReadonlySet<string> = new Set([CHECKBOX, RADIO, RANGE, COLOR]);

/**
 * Render form element content: checkbox, radio, text input.
 */
export function renderFormElements(
    ctx: CanvasRenderingContext2D,
    textRenderer: TextRenderer,
    pathFn: (paths: Vector[]) => void,
    container: ElementContainer,
    styles: CSSParsedDeclaration
): void {
    if (container instanceof InputElementContainer) {
        const size = Math.min(container.bounds.width, container.bounds.height);

        if (container.type === CHECKBOX && container.checked) {
            ctx.save();
            pathFn([
                new Vector(container.bounds.left + size * 0.39363, container.bounds.top + size * 0.79),
                new Vector(container.bounds.left + size * 0.16, container.bounds.top + size * 0.5549),
                new Vector(container.bounds.left + size * 0.27347, container.bounds.top + size * 0.44071),
                new Vector(container.bounds.left + size * 0.39694, container.bounds.top + size * 0.5649),
                new Vector(container.bounds.left + size * 0.72983, container.bounds.top + size * 0.23),
                new Vector(container.bounds.left + size * 0.84, container.bounds.top + size * 0.34085),
                new Vector(container.bounds.left + size * 0.39363, container.bounds.top + size * 0.79)
            ]);
            ctx.fillStyle = asString(container.styles.accentColor ?? INPUT_COLOR);
            ctx.fill();
            ctx.restore();
        } else if (container.type === RADIO && container.checked) {
            ctx.save();
            ctx.beginPath();
            ctx.arc(container.bounds.left + size / 2, container.bounds.top + size / 2, size / 4, 0, Math.PI * 2, true);
            ctx.fillStyle = asString(container.styles.accentColor ?? INPUT_COLOR);
            ctx.fill();
            ctx.restore();
        }
    }

    if (isTextInputElement(container) && container.value.length) {
        const [font] = textRenderer.createFontStyle(styles);
        // Use Canvas API to measure baseline from the actual rendered font
        ctx.font = font ?? '';
        const fontSizeValue = getAbsoluteValue(styles.fontSize, 0);
        // Font metrics are relative to the current textBaseline (issue #264)
        ctx.textBaseline = 'alphabetic';
        const { baseline, height: fontHeight } = measureFontMetrics(ctx, fontSizeValue);
        const isPlaceholder = container instanceof InputElementContainer && container.isPlaceholder;
        ctx.fillStyle = isPlaceholder ? asString(PLACEHOLDER_COLOR) : asString(styles.color);
        ctx.textAlign = 'left';

        const bounds = contentBox(container);
        const clipBounds =
            container instanceof InputElementContainer
                ? inputTextClipBounds(bounds, paddingBox(container), fontHeight)
                : bounds;

        let verticalOffset = 0;
        if (container instanceof InputElementContainer) {
            verticalOffset = (bounds.height - fontHeight) / 2;
        }

        const textBounds = bounds.add(0, verticalOffset, 0, 0);

        ctx.save();
        pathFn([
            new Vector(clipBounds.left, clipBounds.top),
            new Vector(clipBounds.left + clipBounds.width, clipBounds.top),
            new Vector(clipBounds.left + clipBounds.width, clipBounds.top + clipBounds.height),
            new Vector(clipBounds.left, clipBounds.top + clipBounds.height)
        ]);
        ctx.clip();

        // A <textarea> soft-wraps its value at the element width (unless
        // white-space is `pre`/`nowrap`, e.g. wrap="off"); text inputs are
        // single-line. Render textareas line-by-line so long values wrap
        // instead of being clipped on one line (issue #228).
        const lines = wrapTextToWidth(
            ctx,
            container.value,
            bounds.width,
            styles.whiteSpace === WHITE_SPACE.PRE || styles.whiteSpace === WHITE_SPACE.NOWRAP
        );
        const lineHeight = computeLineHeight(styles.lineHeight, fontSizeValue);

        lines.forEach((line, index) => {
            let lineX = textBounds.left;
            const lineWidth = ctx.measureText(line).width;
            switch (styles.textAlign) {
                case TEXT_ALIGN.CENTER:
                    lineX += (bounds.width - lineWidth) / 2;
                    break;
                case TEXT_ALIGN.RIGHT:
                    lineX += bounds.width - lineWidth;
                    break;
            }
            const lineBounds = new Bounds(lineX, textBounds.top + index * lineHeight, 0, 0);
            textRenderer.renderTextWithLetterSpacing(
                new TextBounds(line, lineBounds),
                styles.letterSpacing,
                baseline,
                styles.writingMode
            );
        });
        ctx.restore();
        ctx.textBaseline = 'alphabetic';
        ctx.textAlign = 'left';
    }
}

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
    noWrap: boolean
): string[] => {
    const lines: string[] = [];
    const paragraphs = text.split('\n');
    for (const paragraph of paragraphs) {
        if (noWrap) {
            lines.push(paragraph);
            continue;
        }
        const words = paragraph.split(/(\s+)/);
        let line = '';
        for (const word of words) {
            const candidate = line + word;
            if (ctx.measureText(candidate).width <= maxWidth || line === '') {
                line = candidate;
            } else {
                lines.push(line);
                line = word;
            }
        }
        lines.push(line);
    }
    return lines;
};

/**
 * Draw the triangle of `disclosure-open` and `disclosure-closed`, the default
 * markers of `<summary>`. The size and the 8px gap of an outside marker follow
 * Chromium.
 */
const renderDisclosureMarker = (
    ctx: CanvasRenderingContext2D,
    textRenderer: TextRenderer,
    container: ElementContainer,
    styles: CSSParsedDeclaration,
    open: boolean
): void => {
    const fontSize = styles.fontSize.number;
    const size = fontSize * 0.66;
    const inside = styles.listStylePosition === LIST_STYLE_POSITION.INSIDE;
    const rtl = styles.direction === DIRECTION.RTL;
    const content = contentBox(container);

    ctx.save();
    ctx.font = textRenderer.createFontStyle(styles)[0] ?? '';
    ctx.textBaseline = 'alphabetic';
    const { baseline, height } = measureFontMetrics(ctx, fontSize);
    const lineHeight =
        isIdentToken(styles.lineHeight) && styles.lineHeight.value === 'normal'
            ? height
            : computeLineHeight(styles.lineHeight, fontSize);

    // The triangle stands on the baseline of the first line.
    const bottom = content.top + (lineHeight - height) / 2 + baseline;
    const y = bottom - size;
    const start = inside ? 0 : -(size + 8);
    // An outside marker is placed from the border box, an inside one from the content box.
    const { left, width } = inside ? content : container.bounds;
    const x = rtl ? left + width - start - size : left + start;

    ctx.fillStyle = asString(styles.color);
    if (container.markerText !== undefined) {
        ctx.direction = rtl ? 'rtl' : 'ltr';
        ctx.textAlign = inside === rtl ? 'right' : 'left';
        ctx.fillText(container.markerText, rtl ? left + width : left, bottom);
        ctx.restore();
        return;
    }
    ctx.beginPath();
    if (open) {
        ctx.moveTo(x, y + size * 0.07);
        ctx.lineTo(x + size, y + size * 0.07);
        ctx.lineTo(x + size / 2, y + size * 0.93);
    } else {
        ctx.moveTo(rtl ? x + size : x, y);
        ctx.lineTo(rtl ? x + size * 0.14 : x + size * 0.86, y + size / 2);
        ctx.lineTo(rtl ? x + size : x, y + size);
    }
    ctx.closePath();
    ctx.fill();
    ctx.restore();
};

/**
 * Render list-item marker (image or text).
 */
export async function renderListMarker(
    ctx: CanvasRenderingContext2D,
    context: Context,
    textRenderer: TextRenderer,
    paint: ElementPaint,
    container: ElementContainer,
    styles: CSSParsedDeclaration
): Promise<void> {
    if (container.styles.listStyleImage !== null) {
        const img = container.styles.listStyleImage;
        if (img.type === CSSImageType.URL) {
            const url = (img as CSSURLImage).url;
            try {
                const image = await context.cache.match(url);
                if (!image) return;
                // Browsers contain the image inside a 1em marker box and
                // centre it on the first line's midline — matching the
                // geometric markers below.
                const fontSize = getAbsoluteValue(styles.fontSize, 0);
                const naturalWidth = (image as HTMLImageElement).naturalWidth || image.width;
                const naturalHeight = (image as HTMLImageElement).naturalHeight || image.height;
                if (naturalWidth <= 0 || naturalHeight <= 0) {
                    return;
                }
                const markerScale = Math.min(fontSize / naturalWidth, fontSize / naturalHeight);
                const markerWidth = naturalWidth * markerScale;
                const markerHeight = naturalHeight * markerScale;
                const markerCenterY =
                    container.bounds.top +
                    getAbsoluteValue(container.styles.paddingTop, container.bounds.width) +
                    computeLineHeight(styles.lineHeight, styles.fontSize.number) / 2;
                ctx.drawImage(
                    image,
                    container.bounds.left - (markerWidth + 10),
                    markerCenterY - markerHeight / 2,
                    markerWidth,
                    markerHeight
                );
            } catch (e) {
                // Load failures are reported to onError once, by the cache.
                context.logger.error(`Error loading list-style-image ${url}`);
            }
        }
    } else if (paint.listValue && container.styles.listStyleType !== LIST_STYLE_TYPE.NONE) {
        // Geometric markers (disc / circle / square) are drawn as shapes:
        // rendering them as text glyphs relies on the font's bullet glyph,
        // which is far smaller than the browser's marker (~0.36em circle).
        const type = container.styles.listStyleType;
        if (type === LIST_STYLE_TYPE.DISCLOSURE_OPEN || type === LIST_STYLE_TYPE.DISCLOSURE_CLOSED) {
            renderDisclosureMarker(ctx, textRenderer, container, styles, type === LIST_STYLE_TYPE.DISCLOSURE_OPEN);
        } else if (
            type === LIST_STYLE_TYPE.DISC ||
            type === LIST_STYLE_TYPE.CIRCLE ||
            type === LIST_STYLE_TYPE.SQUARE
        ) {
            const size = styles.fontSize.number * 0.45;
            const cx = container.bounds.left - size * 0.9;
            const cy =
                container.bounds.top +
                getAbsoluteValue(container.styles.paddingTop, container.bounds.width) +
                computeLineHeight(styles.lineHeight, styles.fontSize.number) / 2;
            ctx.save();
            ctx.fillStyle = asString(styles.color);
            ctx.beginPath();
            if (type === LIST_STYLE_TYPE.SQUARE) {
                ctx.rect(cx - size / 2, cy - size / 2, size, size);
            } else {
                ctx.arc(cx, cy, size / 2, 0, Math.PI * 2);
                if (type === LIST_STYLE_TYPE.CIRCLE) {
                    ctx.strokeStyle = asString(styles.color);
                    ctx.lineWidth = size * 0.18;
                }
            }
            if (type === LIST_STYLE_TYPE.CIRCLE) {
                ctx.stroke();
            } else {
                ctx.fill();
            }
            ctx.restore();
        } else {
            const [font] = textRenderer.createFontStyle(styles);
            ctx.font = font ?? '';
            ctx.fillStyle = asString(styles.color);
            ctx.textBaseline = 'middle';
            ctx.textAlign = 'right';

            const bounds = new Bounds(
                container.bounds.left,
                container.bounds.top + getAbsoluteValue(container.styles.paddingTop, container.bounds.width),
                container.bounds.width,
                computeLineHeight(styles.lineHeight, styles.fontSize.number) / 2 + 1
            );

            textRenderer.renderTextWithLetterSpacing(
                new TextBounds(paint.listValue, bounds),
                styles.letterSpacing,
                computeLineHeight(styles.lineHeight, styles.fontSize.number) / 2 + 2,
                styles.writingMode
            );
            ctx.textBaseline = 'bottom';
            ctx.textAlign = 'left';
        }
    }
}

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
    } else if (container instanceof InputElementContainer && !INPUT_TYPES_WITHOUT_VALUE_TEXT.has(container.type)) {
        return true;
    }
    return false;
};
