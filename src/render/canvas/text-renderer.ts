/**
 * Text Renderer
 *
 * Handles rendering of text content including:
 * - Text with letter spacing
 * - Text decorations (underline, overline, line-through)
 * - Text shadows
 * - Webkit line clamp
 * - Text overflow ellipsis
 * - Paint order (fill/stroke)
 * - Font styles
 */

import { TextContainer } from '../../dom/text-container';
import type { ElementContainer } from '../../dom/element-container';
import { layoutBounds } from '../../dom/layout-zoom';
import { at } from '../../core/util';
import { LRUMap } from '../../core/lru-map';
import { isBlink, isWebKit, isGecko } from '../../core/paint-model';
import { CSSParsedDeclaration } from '../../css';
import { Bounds } from '../../css/layout/bounds';
import { TextBounds, hasCursiveCharacters, hasTextDecoration, segmentGraphemes } from '../../css/layout/text';
import { asString } from '../../css/types/color-utilities';
import { PAINT_ORDER_LAYER } from '../../css/property-descriptors/paint-order';
import { TEXT_DECORATION_LINE } from '../../css/property-descriptors/text-decoration-line';
import { DIRECTION } from '../../css/property-descriptors/direction';
import { DISPLAY } from '../../css/property-descriptors/display';
import { TEXT_ALIGN } from '../../css/property-descriptors/text-align';
import { TEXT_OVERFLOW } from '../../css/property-descriptors/text-overflow';
import { OVERFLOW } from '../../css/property-descriptors/overflow';
import {
    type CanvasFontStyle,
    type CanvasLanguage,
    fontComponents,
    setCanvasFont
} from '../../css/grouped/font-styles';
import { maximumScale } from '../matrix';
import { contentBox } from '../box-sizing';
import {
    isSidewaysWritingMode,
    isVerticalWritingMode,
    WRITING_MODE
} from '../../css/property-descriptors/writing-mode';
import { renderEmphasis } from './text/emphasis';
import { decorationOutset, TextDecorationRenderer } from './text/text-decoration-renderer';
import { preferOriginalSize, zoomTextStyle } from './text/zoom';
import { CanvasFontMetrics, fontKey, geckoBaseline, measureFontMetrics } from './font-utils';
import { computeLineHeight } from '../../css/property-descriptors/line-height';
import {
    drawVerticalTriangle,
    hasCJKCharacters,
    isUprightTriangle,
    isUpright,
    shadowTurn,
    sidewaysColumn,
    uprightGlyph
} from './text/vertical';
export { hasCJKCharacters } from './text/vertical';

/** Keep fills, strokes and background-clip masks on the same shaped run. */
export const drawCursiveRun = (
    ctx: CanvasRenderingContext2D,
    text: TextBounds,
    letterSpacing: number,
    x: number,
    y: number,
    draw: (target: CanvasRenderingContext2D, run: string, left: number, top: number) => void
): void => {
    if (typeof ctx.letterSpacing !== 'string') {
        draw(ctx, text.text, x, y);
        return;
    }
    // Joining scripts need shaping as one word. Some engines suppress
    // letter spacing for these runs in CSS but still apply it in Canvas.
    // Match the measured DOM advance without splitting the word.
    const previous = ctx.letterSpacing;
    try {
        ctx.letterSpacing = '0px';
        const plain = text.bounds.width - ctx.measureText(text.text).width;
        ctx.letterSpacing = `${letterSpacing}px`;
        const spaced = text.bounds.width - ctx.measureText(text.text).width;
        const usePlain = Math.abs(plain) <= Math.abs(spaced);
        if (usePlain) ctx.letterSpacing = '0px';
        const delta = usePlain ? plain : spaced;
        // Keep the right edge fixed for RTL rounding differences. Larger
        // gaps may be a clipped or ellipsized run with a shorter box.
        const dx = ctx.direction === 'rtl' && Math.abs(delta) <= Math.max(1, Math.abs(letterSpacing)) ? delta : 0;
        draw(ctx, text.text, x + dx, y);
    } finally {
        ctx.letterSpacing = previous;
    }
};

export const measureLine = (ctx: CanvasRenderingContext2D, text: string, spacing: number): number =>
    ctx.measureText(text).width + (spacing ? segmentGraphemes(text).length * spacing : 0);

// Caller scopes the canvas state to the field or list row. Text that
// cannot expand (including a single word) stays at inline-start.
// Blink can report an empty initial wordSpacing but ignores that value
// on assignment. Restore it as 0px before the next line or row.
export const positionControlLine = (
    ctx: CanvasRenderingContext2D,
    text: string,
    width: number,
    spacing: number,
    align: TEXT_ALIGN,
    rtl: boolean,
    clipOverflow = false
): number => {
    const center = align === TEXT_ALIGN.CENTER;
    const justify = align === TEXT_ALIGN.JUSTIFY;
    const right = align === TEXT_ALIGN.RIGHT || align === (rtl ? TEXT_ALIGN.START : TEXT_ALIGN.END);
    if (!center && !justify && !right && !(clipOverflow && rtl)) return 0;
    const spare = width - measureLine(ctx, text, spacing);
    // Unwrapped fields scroll from inline-start regardless of alignment.
    if (clipOverflow && spare < 0) return rtl ? spare : 0;
    if (justify) {
        if (spare > 0 && !spacing && typeof ctx.wordSpacing === 'string' && /^[!-~]+(?: [!-~]+)+$/.test(text)) {
            // Keep a single shaped run, including for RTL controls.
            const gaps = text.split(' ').length - 1;
            ctx.wordSpacing = (parseFloat(ctx.wordSpacing) || 0) + spare / gaps + 'px';
            return 0;
        }
        return rtl ? spare : 0;
    }
    return center ? spare / 2 : right ? spare : 0;
};

/**
 * Dependencies required for TextRenderer
 */
export interface TextRendererDependencies {
    ctx: CanvasRenderingContext2D;
    options: {
        scale: number;
        languages?: CanvasLanguage;
        textOverflow?: 'auto' | 'clip';
    };
}

// Tolerance (px) for text-overflow: ellipsis detection. Canvas measureText can
// report a width a fraction of a pixel wider than the browser's layout box, so
// text that fits exactly must not be truncated (issue #226).
const TEXT_OVERFLOW_EPSILON = 1;

// Vertical DOM ranges are measured per grapheme. Use the same anchor for
// fills, strokes and background-clip glyph masks. A clockwise rotation puts
// the ascent to the right of the baseline, a counter-clockwise one to its left.
function drawVerticalGlyph(
    ctx: CanvasRenderingContext2D,
    { text, bounds }: TextBounds,
    letterSpacing: number,
    baseline: number,
    writingMode: WRITING_MODE,
    draw: (letter: string, x: number, y: number) => void
): void {
    const { left, top, width, height } = bounds;
    ctx.save();
    try {
        if (uprightGlyph(writingMode, text)) {
            const advance = height - letterSpacing;
            if (isUprightTriangle(text)) {
                drawVerticalTriangle(ctx, text, bounds, advance, draw);
                return;
            }
            let line = width;
            if (hasCJKCharacters(text)) {
                // A fallback CJK face can expand the range beyond the primary
                // font box. Its extra leading already surrounds the em square.
                const metrics = ctx.measureText(text);
                if (width > metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent + 1) line = advance;
            }
            ctx.textBaseline = 'ideographic';
            draw(text, left + (width - advance) / 2, top + (advance + line) / 2);
        } else {
            const reverse = writingMode === WRITING_MODE.SIDEWAYS_LR;
            ctx.translate(left + (reverse ? baseline : width - baseline), top + (reverse ? height : 0));
            ctx.rotate(reverse ? -Math.PI / 2 : Math.PI / 2);
            draw(text, 0, 0);
        }
    } finally {
        ctx.restore();
    }
}

// Use the same paint model in secure and non-secure documents.
// Gecko rounds glyph corners. Blink and WebKit use a limited miter.
export const getTextStrokeLineJoin = (): CanvasLineJoin => (isGecko() ? 'round' : 'miter');

/**
 * Text Renderer
 *
 * Specialized renderer for text content.
 * Extracted from CanvasRenderer to improve code organization and maintainability.
 */
export class TextRenderer {
    private readonly ctx: CanvasRenderingContext2D;
    private readonly options: TextRendererDependencies['options'];
    private readonly decorationRenderer: TextDecorationRenderer;
    /**
     * Font metrics per font string. Consecutive text nodes overwhelmingly
     * share a font, and each measureFontMetrics call issues a canvas measureText,
     * so repeated fonts are memoised (bounded; cleared if the working set
     * exceeds the cap).
     */
    private readonly fontMetricsCache: Map<string, CanvasFontMetrics> = new Map();
    private geckoFaces?: LRUMap<string, TextMetrics>;
    /**
     * Per-render glyph width cache. Keyed by glyph + font string,
     * avoids redundant `measureText` calls when letter-spacing is non-zero.
     * Cleared at the start of each renderTextNode call.
     */
    private glyphWidthCache: Map<string, number> | null = null;

    constructor(deps: TextRendererDependencies) {
        this.ctx = deps.ctx;
        this.options = deps.options;
        this.decorationRenderer = new TextDecorationRenderer(
            deps.ctx,
            deps.options.scale,
            (style) => this.applyFont(style).baseline
        );
    }

    /**
     * Returns the cached width for a glyph+font pair, measuring via
     * measureText if not yet cached. Used for tracking, truncation
     * and emphasis within a word.
     */
    private cachedMeasureText(glyph: string, fontString: string): number {
        let cache = this.glyphWidthCache;
        if (!cache) {
            cache = new Map();
            this.glyphWidthCache = cache;
        }
        const key = glyph + fontString;
        let w = cache.get(key);
        if (w === undefined) {
            w = this.ctx.measureText(glyph).width;
            cache.set(key, w);
        }
        return w;
    }

    /**
     * Iterate grapheme clusters one-by-one, applying correct letter-spacing.
     *
     * Issue #73: When letter-spacing is non-zero, text must be rendered character by
     * character, adding `letterSpacing` to each character's advance width.
     *
     * In horizontal text every glyph keeps the alphabetic baseline, CJK included:
     * inline layout aligns a whole line on its alphabetic baseline regardless of
     * script, and `baseline` was measured for that. Drawing CJK graphemes at the
     * same y with `textBaseline = 'ideographic'` lifts them above the Latin text
     * next to them, and away from where the `letterSpacing === 0` whole-string
     * path draws them.
     *
     * The `renderFn` callback receives (letter, x, y) and performs the actual draw
     * call (fillText or strokeText), allowing fill and stroke paths to share one
     * implementation.
     */
    private iterateLettersWithLetterSpacing(
        text: TextBounds,
        letterSpacing: number,
        baseline: number,
        writingMode: WRITING_MODE,
        renderFn: (letter: string, x: number, y: number) => void
    ): void {
        if (isVerticalWritingMode(writingMode)) {
            this.iterateVerticalGlyphs(text, letterSpacing, baseline, writingMode, renderFn);
            return;
        }

        const letters = segmentGraphemes(text.text);
        const y = text.bounds.top + baseline;
        const fontString = this.ctx.font;
        let left = text.bounds.left;
        for (let i = 0; i < letters.length; i++) {
            const letter = at(letters, i);
            renderFn(letter, left, y);
            if (i + 1 < letters.length) left += this.cachedMeasureText(letter, fontString) + letterSpacing;
        }
    }

    private iterateVerticalGlyphs(
        text: TextBounds,
        letterSpacing: number,
        baseline: number,
        writingMode: WRITING_MODE,
        renderFn: (letter: string, x: number, y: number) => void
    ): void {
        const letters = segmentGraphemes(text.text);
        if (letters.length === 1 && text.bounds.height > 0) {
            drawVerticalGlyph(this.ctx, text, letterSpacing, baseline, writingMode, renderFn);
            return;
        }
        const fontString = this.ctx.font;
        const rotationAngle = writingMode === WRITING_MODE.SIDEWAYS_LR ? -Math.PI / 2 : Math.PI / 2;
        let top = text.bounds.top;

        for (let i = 0; i < letters.length;) {
            const letter = letters[i] as string;
            const isSideways = isSidewaysWritingMode(writingMode) || (!isUpright(letter) && letter.trim().length > 0);

            if (!isSideways) {
                // CJK glyph in vertical writing mode — render upright
                const savedBaseline = this.ctx.textBaseline;
                if (isUpright(letter)) {
                    this.ctx.textBaseline = 'ideographic';
                }
                try {
                    renderFn(letter, text.bounds.left, top + baseline);
                } finally {
                    this.ctx.textBaseline = savedBaseline;
                }
                i++;
                if (i < letters.length) top += this.cachedMeasureText(letter, fontString) + letterSpacing;
                continue;
            }

            // ── Batch consecutive sideways glyphs into one save/restore ──
            const runStart = i;
            while (i < letters.length) {
                const ch = letters[i] as string;
                if (isSidewaysWritingMode(writingMode) || (!isUpright(ch) && ch.trim().length > 0)) {
                    i++;
                } else {
                    break;
                }
            }

            // Render entire sideways run in one save/restore
            this.ctx.save();
            try {
                this.ctx.translate(text.bounds.left + baseline, top);
                this.ctx.rotate(rotationAngle);
                let runOffset = 0;
                for (let j = runStart; j < i; j++) {
                    const glyph = letters[j] as string;
                    renderFn(glyph, 0, runOffset);
                    if (j + 1 < letters.length) runOffset += this.cachedMeasureText(glyph, fontString) + letterSpacing;
                }
                top += runOffset;
            } finally {
                this.ctx.restore();
            }
        }
    }

    /**
     * Render text with letter-spacing applied (fill pass).
     * When letterSpacing is 0 the whole string is drawn in one call; otherwise each
     * grapheme is drawn individually so spacing is applied correctly.
     */
    renderTextWithLetterSpacing(
        text: TextBounds,
        letterSpacing: number,
        baseline: number,
        writingMode: WRITING_MODE = WRITING_MODE.HORIZONTAL_TB,
        fontScale = 1
    ): void {
        this.paintText('fillText', text, letterSpacing, baseline, writingMode, fontScale);
    }

    private paintText(
        operation: 'fillText' | 'strokeText',
        text: TextBounds,
        letterSpacing: number,
        baseline: number,
        writingMode: WRITING_MODE,
        fontScale: number
    ): void {
        const { ctx } = this;
        const { left, top } = text.bounds;
        if (
            isVerticalWritingMode(writingMode) ||
            (letterSpacing !== 0 && text.text.length > 1 && !hasCursiveCharacters(text.text))
        ) {
            this.iterateLettersWithLetterSpacing(text, letterSpacing, baseline, writingMode, (letter, x, y) => {
                ctx[operation](letter, x, y);
            });
            return;
        }
        if (letterSpacing === 0 || text.text.length <= 1) {
            if (fontScale === 1) {
                ctx[operation](text.text, left, top + baseline);
                return;
            }
            // Fit the glyphs around the measured origin. Strokes use CSS
            // units, and the shadow and decoration origins must not move.
            ctx.save();
            try {
                ctx.transform(fontScale, 0, 0, fontScale, left, top + baseline);
                if (operation === 'strokeText') ctx.lineWidth /= fontScale;
                ctx[operation](text.text, 0, 0);
            } finally {
                ctx.restore();
            }
            return;
        }
        drawCursiveRun(ctx, text, letterSpacing, left, top + baseline, (target, run, x, y) => {
            target[operation](run, x, y);
        });
    }

    private renderTextStrokeWithStyle(
        text: TextBounds,
        styles: CSSParsedDeclaration,
        baseline: number,
        fontScale = 1
    ): void {
        if (!styles.webkitTextStrokeWidth || !text.text.trim().length) {
            return;
        }

        const { ctx } = this;
        const { strokeStyle, lineWidth, lineJoin, miterLimit } = ctx;
        const join = getTextStrokeLineJoin();
        try {
            ctx.strokeStyle = asString(styles.webkitTextStrokeColor);
            ctx.lineWidth = styles.webkitTextStrokeWidth;
            ctx.lineJoin = join;
            // Canvas defaults to 10, which creates long spikes on acute
            // angles such as the bottom of a bold W.
            if (join === 'miter') ctx.miterLimit = 4;
            this.paintText('strokeText', text, styles.letterSpacing, baseline, styles.writingMode, fontScale);
        } finally {
            ctx.strokeStyle = strokeStyle;
            ctx.lineWidth = lineWidth;
            ctx.lineJoin = lineJoin;
            if (join === 'miter') ctx.miterLimit = miterLimit;
        }
    }

    private renderShadows(
        text: TextBounds,
        styles: CSSParsedDeclaration,
        baseline: number,
        ascent: number,
        rules?: Bounds,
        fontScale = 1
    ): void {
        const { ctx } = this;
        const shadows = styles.textShadow;
        const decorated = rules && hasTextDecoration(styles);
        const glyphs = text.text.trim().length > 0;
        if (!glyphs && !decorated) return;
        // A shadow takes the glyph's coverage, not its fill opacity. Move
        // the opaque source off the bitmap and cast only its shadow back.
        const { a, b, c, d, e, f } = ctx.getTransform();
        const scale = maximumScale(a, b, c, d);
        const { left, top, width, height } = rules ?? text.bounds;
        const right = e + a * left + c * top + Math.max(a * width, 0) + Math.max(c * height, 0);
        const margin = (2 * styles.fontSize.number + styles.webkitTextStrokeWidth) * scale;
        const axis = styles.writingMode ? a : c;
        const extra = axis && decorated ? Math.abs(axis) * decorationOutset(styles, axis < 0) : 0;
        const shift = Math.max(1, Math.ceil(right + margin + extra));
        const turn = shadowTurn(styles.writingMode);
        const upright = turn && glyphs && uprightGlyph(styles.writingMode, text.text);
        const rotate = turn && (decorated || !upright);
        ctx.save();
        try {
            ctx.setTransform(a, b, c, d, e - shift, f);
            for (let i = shadows.length - 1; i >= 0; i--) {
                const shadow = at(shadows, i);
                const x = shadow.offsetX.number;
                const y = shadow.offsetY.number;
                const dx = rotate ? -turn * y : x;
                const dy = rotate ? turn * x : y;
                ctx.shadowOffsetX = shift + a * dx + c * dy;
                ctx.shadowOffsetY = b * dx + d * dy;
                ctx.shadowBlur = shadow.blur.number * scale;
                ctx.shadowColor = asString(shadow.color);
                if (decorated) this.decorationRenderer.render(rules, styles, ascent, 'shadow', shift);
                if (!glyphs) continue;
                if (rotate && upright) {
                    ctx.shadowOffsetX = shift + a * x + c * y;
                    ctx.shadowOffsetY = b * x + d * y;
                }
                // Only WebKit includes the painted outline in the shadow.
                if (styles.webkitTextStrokeWidth && isWebKit()) this.renderTextStrokeWithStyle(text, styles, baseline);
                ctx.fillStyle = '#000';
                this.renderTextWithLetterSpacing(text, styles.letterSpacing, baseline, styles.writingMode, fontScale);
            }
        } finally {
            ctx.restore();
        }
    }

    /**
     * Helper method to render text with paint order support
     * Reduces code duplication in line-clamp and normal rendering
     */
    private renderTextBoundWithPaintOrder(
        textBound: TextBounds,
        styles: CSSParsedDeclaration,
        metrics: CanvasFontMetrics,
        column?: { glyphs: readonly TextBounds[]; start: number; end: number; bounds: Bounds },
        snapBaseline = false
    ): void {
        const bounds = column?.bounds ?? textBound.bounds;
        const { height, top } = bounds;
        const start = column?.start ?? 0;
        const end = column?.end ?? 1;
        let baseline =
            height !== metrics.height && !styles.writingMode && isGecko()
                ? geckoBaseline(
                      this.ctx,
                      metrics,
                      styles.fontSize.number,
                      height,
                      styles.language,
                      (this.geckoFaces ??= new LRUMap(8))
                  )
                : metrics.baseline;
        let fontScale = baseline !== metrics.baseline && !styles.letterSpacing ? (metrics.layout?.scale ?? 1) : 1;
        if (metrics.glyphScale && fontScale === 1) {
            // Emoji and fallback glyphs can use a fixed strike. Only fit a
            // run when the corrected advance is closer to its DOM range.
            const advance = this.cachedMeasureText(textBound.text, this.ctx.font);
            if (Math.abs(bounds.width - advance * metrics.glyphScale) < Math.abs(bounds.width - advance))
                fontScale = metrics.glyphScale;
        }
        let ascent = baseline;
        // WebKit/Skia also snaps the origin of an unadorned glyph run
        // before mapping a transformed layer to the viewport.
        let snap = snapBaseline && !metrics.ascentRatio && height === metrics.height;
        // Only reconstruct an ascent for a matching primary font box.
        // Vertical decoration coordinates use the unrounded ascent, while
        // the glyphs keep their own baseline and per-grapheme origins.
        if (metrics.ascentRatio) {
            const vertical = isVerticalWritingMode(styles.writingMode);
            const extent = vertical ? bounds.width : height;
            // The em metrics are single precision. Reconstruct the ascent at
            // that precision so an exact half-pixel tie survives the division.
            if (Math.abs(extent - metrics.height) <= 1 && (!vertical || isWebKit())) {
                ascent = Math.fround(extent * metrics.ascentRatio);
                snap = !vertical;
            }
        }
        if (snap) {
            const scale = this.options.scale;
            baseline = Math.round((top + ascent) * scale) / scale - top;
        }
        // Blink casts glyph shadows as part of the fill pass, even with
        // paint-order:stroke fill. Other engines place them behind both.
        const earlyStroke =
            styles.textShadow.length &&
            styles.webkitTextStrokeWidth &&
            styles.paintOrder[styles.paintOrder[0] === PAINT_ORDER_LAYER.MARKERS ? 1 : 0] ===
                PAINT_ORDER_LAYER.STROKE &&
            isBlink();
        if (styles.textShadow.length) {
            for (let i = start; i < end; i++) {
                const glyph = column ? column.glyphs[i]! : textBound;
                if (earlyStroke) this.renderTextStrokeWithStyle(glyph, styles, baseline);
                this.renderShadows(glyph, styles, baseline, ascent, i === start ? bounds : undefined, fontScale);
            }
        }
        const lines = styles.textDecorationLine;
        const strike = lines.length && lines.includes(TEXT_DECORATION_LINE.LINE_THROUGH);
        if (styles.decorationParent || (lines.length && (!strike || lines.length > 1)))
            this.decorationRenderer.render(bounds, styles, ascent, 'below');
        for (let i = start; i < end; i++) {
            const glyph = column ? column.glyphs[i]! : textBound;
            for (const layer of styles.paintOrder) {
                switch (layer) {
                    case PAINT_ORDER_LAYER.FILL:
                        this.ctx.fillStyle = this.resolveFillColor(styles);
                        this.renderTextWithLetterSpacing(
                            glyph,
                            styles.letterSpacing,
                            baseline,
                            styles.writingMode,
                            fontScale
                        );
                        break;
                    case PAINT_ORDER_LAYER.STROKE:
                        if (!earlyStroke) this.renderTextStrokeWithStyle(glyph, styles, baseline, fontScale);
                        break;
                }
            }
        }
        if (strike || styles.decorationParent) this.decorationRenderer.render(bounds, styles, ascent, 'above');
    }

    // Ranges retain each glyph's native origin. A rule spans the touching
    // ranges in one column, including spaces, even in bottom-to-top text.
    private renderColumns(
        glyphs: readonly TextBounds[],
        styles: CSSParsedDeclaration,
        metrics: CanvasFontMetrics
    ): void {
        for (let start = 0; start < glyphs.length;) {
            const first = glyphs[start]!;
            const { left, width } = first.bounds;
            let top = first.bounds.top;
            let bottom = top + first.bounds.height;
            let end = start + 1;
            for (; end < glyphs.length; end++) {
                const box = glyphs[end]!.bounds;
                // The sum of two floated range metrics can miss the next
                // edge. Allow less than one layout unit, never a real space.
                if (
                    box.left !== left ||
                    box.width !== width ||
                    box.top > bottom + 1 / 128 ||
                    box.top + box.height < top - 1 / 128
                )
                    break;
                top = Math.min(top, box.top);
                bottom = Math.max(bottom, box.top + box.height);
            }
            // Never let a whole-line measurement bridge separate bidi
            // fragments, an actual gap or a clipped run.
            const box = first.column;
            const bounds =
                box &&
                Math.abs(box.width - width) <= 1 / 32 &&
                Math.abs(box.top - top) <= 1 / 32 &&
                Math.abs(box.top + box.height - bottom) <= 1 / 32
                    ? box
                    : new Bounds(left, top, width, bottom - top);
            this.renderTextBoundWithPaintOrder(first, styles, metrics, { glyphs, start, end, bounds });
            start = end;
        }
    }

    // Helper method to truncate text and add ellipsis if needed
    private truncateTextWithEllipsis(text: string, maxWidth: number, letterSpacing: number): string {
        // Use the Unicode ellipsis character (U+2026) whose width the browser measures
        // as a single glyph, matching native text-overflow behaviour more closely.
        const ellipsis = '\u2026';
        const ellipsisWidth = this.ctx.measureText(ellipsis).width;
        // Segment into grapheme clusters so multi-byte characters (emoji, composed
        // sequences) are never split mid-character.
        const graphemes = segmentGraphemes(text);

        if (letterSpacing === 0) {
            // Measure the whole candidate string for accuracy: the browser applies
            // kerning and ligatures when rendering multiple glyphs together, so
            // measuring them as one string is more precise than summing individual widths.
            // Binary search reduces measurements from O(n) to O(log n).
            // NOTE: can't use cachedMeasureText here — the binary search measures
            // concatenated substrings, and kerning/ligatures depend on the full string.
            const fits = (n: number) =>
                this.ctx.measureText(graphemes.slice(0, n).join('')).width + ellipsisWidth <= maxWidth;
            let lo = 0;
            let hi = graphemes.length;
            while (lo < hi) {
                const mid = (lo + hi + 1) >> 1;
                if (fits(mid)) {
                    lo = mid;
                } else {
                    hi = mid - 1;
                }
            }
            return graphemes.slice(0, lo).join('') + ellipsis;
        } else {
            const fontString = this.ctx.font;
            let width = ellipsisWidth;
            const result: string[] = [];

            for (const letter of graphemes) {
                const glyphWidth = this.cachedMeasureText(letter, fontString);
                // Check against glyph width only (no trailing spacing): letter-spacing
                // is applied *between* characters, not after the final glyph. Using
                // `glyphWidth + letterSpacing` would incorrectly discard letters that
                // fit as the last character before the ellipsis.
                if (width + glyphWidth > maxWidth) {
                    break;
                }
                result.push(letter);
                // Accumulate glyph + inter-character spacing for the *next* iteration.
                width += glyphWidth + letterSpacing;
            }

            return result.join('') + ellipsis;
        }
    }

    /**
     * Create font style array
     * Public method used by list rendering
     */
    createFontStyle(styles: CanvasFontStyle): string[] {
        return fontComponents(styles);
    }

    /**
     * -webkit-text-fill-color overrides the fill colour while leaving
     * decorations and strokes on `color` (e.g. the classic transparent-fill
     * gradient text). Falls back to `color` when the computed value could not
     * be resolved (currentcolor).
     */
    private resolveFillColor(styles: CSSParsedDeclaration): string {
        return asString(styles.webkitTextFillColor ?? styles.color);
    }

    /**
     * Render text with -webkit-line-clamp truncation.
     * Groups text bounds by their Y position into visual lines, then renders
     * only the first N-1 complete lines followed by an ellipsis on the Nth line.
     */
    private renderLineClampedText(
        text: TextContainer,
        styles: CSSParsedDeclaration,
        metrics: CanvasFontMetrics,
        containerBounds?: Bounds
    ): boolean {
        const lineHeight = computeLineHeight(styles.lineHeight, styles.fontSize.number);
        const lines: TextBounds[][] = [];
        let currentLine: TextBounds[] = [];
        let currentLineTop = at(text.textBounds, 0).bounds.top;

        text.textBounds.forEach((tb) => {
            if (Math.abs(tb.bounds.top - currentLineTop) >= lineHeight * 0.5) {
                if (currentLine.length > 0) lines.push(currentLine);
                currentLine = [tb];
                currentLineTop = tb.bounds.top;
            } else {
                currentLine.push(tb);
            }
        });
        if (currentLine.length > 0) lines.push(currentLine);

        const maxLines = styles.webkitLineClamp;
        if (lines.length <= maxLines) return false; // fall through to normal rendering

        // Render full lines (0..N-2)
        for (let i = 0; i < maxLines - 1; i++) {
            at(lines, i).forEach((tb) => this.renderTextBoundWithPaintOrder(tb, styles, metrics));
        }

        // Nth line: truncated with ellipsis
        const lastLine = lines[maxLines - 1];
        if (lastLine?.length && containerBounds) {
            const textStr = lastLine.map((tb) => tb.text).join('');
            const first = at(lastLine, 0);
            const avail = containerBounds.width - (first.bounds.left - containerBounds.left);
            this.paintTruncatedLine(textStr, first.bounds, avail, styles, metrics);
        }
        return true;
    }

    /**
     * Render single-line text with text-overflow: ellipsis.
     * Returns true if ellipsis was applied (caller should skip normal rendering).
     */
    private renderEllipsisText(
        text: TextContainer,
        styles: CSSParsedDeclaration,
        metrics: CanvasFontMetrics,
        containerBounds: Bounds
    ): boolean {
        const lineHeight = computeLineHeight(styles.lineHeight, styles.fontSize.number);
        const firstTop = at(text.textBounds, 0).bounds.top;
        const isSingleLine = text.textBounds.every((tb) => Math.abs(tb.bounds.top - firstTop) < lineHeight * 0.5);
        if (!isSingleLine) return false;

        const fullText = text.textBounds
            .map((tb) => tb.text)
            .join('')
            .replace(/\s+/g, ' ')
            .trim();
        const fullWidth = measureLine(this.ctx, fullText, styles.letterSpacing);
        // Small tolerance: canvas measurement can differ from the browser's text
        // layout by a fraction of a pixel (kerning/font rounding), so text that
        // exactly fits the container must not be falsely truncated (issue #226).
        if (fullWidth <= containerBounds.width + TEXT_OVERFLOW_EPSILON) return false;

        this.paintTruncatedLine(fullText, at(text.textBounds, 0).bounds, containerBounds.width, styles, metrics);
        return true;
    }

    private paintTruncatedLine(
        text: string,
        first: Bounds,
        available: number,
        styles: CSSParsedDeclaration,
        metrics: CanvasFontMetrics
    ): void {
        const run = this.truncateTextWithEllipsis(text, available, styles.letterSpacing);
        // The first word's box alone is too small for decorations and the
        // opaque source of a shadow cast by the whole truncated line.
        const width = hasTextDecoration(styles) ? measureLine(this.ctx, run, styles.letterSpacing) : available;
        const bounds = new Bounds(first.left, first.top, width, first.height);
        this.renderTextBoundWithPaintOrder(new TextBounds(run, bounds), styles, metrics);
    }

    private measureFontMetricsCached(fontString: string, fallback: number): CanvasFontMetrics {
        let metrics = this.fontMetricsCache.get(fontString);
        if (metrics === undefined) {
            metrics = measureFontMetrics(this.ctx, fallback);
            if (this.fontMetricsCache.size >= 64) {
                this.fontMetricsCache.clear();
            }
            this.fontMetricsCache.set(fontString, metrics);
        }
        return metrics;
    }

    // Markers and the first line of an item share the same font metrics.
    applyFont(styles: CanvasFontStyle): CanvasFontMetrics {
        const [fontString] = this.createFontStyle(styles);
        setCanvasFont(this.ctx, fontString ?? '', styles.fontKerning, styles.language, this.options.languages);
        this.ctx.direction = styles.direction === DIRECTION.RTL ? 'rtl' : 'ltr';
        this.ctx.textAlign = 'left';
        this.ctx.textBaseline = 'alphabetic';

        // Compute baseline using the actual rendered font via Canvas API.
        // This ensures correct positioning whether using webfonts (which may not
        // be loaded in the original document but are active in the Canvas) or
        // system fonts.
        return this.measureFontMetricsCached(fontKey(fontString ?? '', styles.language), styles.fontSize.number);
    }

    // The input renderer has already saved the context, set the font and
    // clipped to the editable area. Share the normal baseline and paint order.
    renderControlRuns(
        runs: TextBounds[],
        styles: CSSParsedDeclaration,
        metrics: CanvasFontMetrics,
        bidi: boolean
    ): void {
        this.glyphWidthCache = null;
        const spacing = styles.letterSpacing;
        const native = spacing !== 0 && typeof this.ctx.letterSpacing === 'string';
        const paint = native
            ? Object.assign(Object.create(styles) as CSSParsedDeclaration, { letterSpacing: 0 })
            : styles;
        if (native && !bidi) this.ctx.letterSpacing = spacing + 'px';
        for (const run of runs) {
            if (!native || !bidi) {
                this.renderTextBoundWithPaintOrder(run, paint, metrics);
                continue;
            }
            // Joining scripts may suppress spacing in adjacent number runs
            // too. Match each shaped word to its own measured advance.
            drawCursiveRun(this.ctx, run, spacing, 0, 0, (_ctx, value, dx) => {
                // Gecko leaves the Hebrew spacing at the opposite edge in Canvas.
                if (isGecko() && /[\u0590-\u05ff]/.test(value)) dx += spacing;
                const fitted = dx ? new TextBounds(value, run.bounds.add(dx, 0, 0, 0)) : run;
                this.renderTextBoundWithPaintOrder(fitted, paint, metrics);
            });
        }
    }

    renderTextNodes(container: ElementContainer, styles = container.styles, snapBaseline = false): void {
        const { layoutZoom, textNodes } = container;
        const box = contentBox(container);
        if (!layoutZoom) {
            const snap =
                snapBaseline &&
                !styles.writingMode &&
                !styles.filter &&
                !styles.textShadow.length &&
                !styles.letterSpacing &&
                !styles.textEmphasisStyle &&
                !hasTextDecoration(styles);
            for (const text of textNodes) this.renderTextNode(text, styles, box, undefined, snap);
            return;
        }
        const { scale, x, y } = layoutZoom;
        const displayed = zoomTextStyle(styles, scale);
        const page = new Bounds(box.left * scale + x, box.top * scale + y, box.width * scale, box.height * scale);
        const compare = scale !== 1 && isBlink() && !styles.letterSpacing && !isVerticalWritingMode(styles.writingMode);
        const { ctx } = this;
        for (const text of textNodes) {
            const first = text.textBounds[0];
            if (!first) continue;
            ctx.save();
            try {
                const metrics = this.applyFont(displayed);
                if (compare && preferOriginalSize(ctx, first, styles, scale)) {
                    const textBounds = text.textBounds.map(
                        (run) => new TextBounds(run.text, layoutBounds(run.bounds, layoutZoom))
                    );
                    this.renderTextNode({ text: text.text, textBounds }, styles, box, {
                        baseline: metrics.baseline / scale,
                        height: metrics.height / scale
                    });
                } else {
                    // Only undo the layout zoom. Preserve output density,
                    // CSS transforms, offscreen origins and the caller's CTM.
                    ctx.transform(1 / scale, 0, 0, 1 / scale, -x / scale, -y / scale);
                    this.renderTextNode(text, displayed, page, metrics);
                }
            } finally {
                ctx.restore();
            }
        }
    }

    renderTextNode(
        text: TextContainer,
        styles: CSSParsedDeclaration,
        containerBounds?: Bounds,
        applied?: CanvasFontMetrics,
        snapBaseline = false
    ): void {
        if (!text.textBounds.length) return;
        // Reset glyph width cache at the start of each text node render —
        // the font may change between nodes.
        this.glyphWidthCache = null;
        const metrics = applied ?? this.applyFont(styles);

        // -webkit-line-clamp
        // Chrome reports `display: -webkit-box` as `flow-root` in computed
        // styles, so accept FLOW_ROOT as well as BLOCK here — otherwise the
        // clamp branch is skipped and the text renders without truncation.
        const clamp =
            styles.webkitLineClamp > 0 &&
            (styles.display & (DISPLAY.BLOCK | DISPLAY.FLOW_ROOT)) !== 0 &&
            styles.overflowY === OVERFLOW.HIDDEN &&
            text.textBounds.length > 0;
        if (clamp) {
            if (this.renderLineClampedText(text, styles, metrics, containerBounds)) return;
        }

        // text-overflow: ellipsis (single-line only)
        const ellipsis =
            this.options.textOverflow !== 'clip' &&
            styles.textOverflow === TEXT_OVERFLOW.ELLIPSIS &&
            containerBounds &&
            styles.overflowX === OVERFLOW.HIDDEN &&
            text.textBounds.length > 0;
        if (ellipsis && this.renderEllipsisText(text, styles, metrics, containerBounds)) return;

        // Normal rendering: fill + stroke + decorations per text bound
        const runs = isSidewaysWritingMode(styles.writingMode)
            ? sidewaysColumn(text.textBounds, styles, containerBounds, metrics.height)
            : text.textBounds;
        if (styles.writingMode && runs.length > 1 && hasTextDecoration(styles))
            this.renderColumns(runs, styles, metrics);
        else runs.forEach((tb) => this.renderTextBoundWithPaintOrder(tb, styles, metrics, undefined, snapBaseline));

        if (styles.textEmphasisStyle) {
            renderEmphasis(this.ctx, runs, styles, metrics.baseline, (letter, font) =>
                this.cachedMeasureText(letter, font)
            );
        }
    }
}
