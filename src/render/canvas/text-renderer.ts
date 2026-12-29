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
import { at } from '../../core/util';
import { CSSParsedDeclaration } from '../../css';
import { Bounds } from '../../css/layout/bounds';
import { TextBounds, hasCursiveCharacters, segmentGraphemes } from '../../css/layout/text';
import { asString } from '../../css/types/color-utilities';
import { PAINT_ORDER_LAYER } from '../../css/property-descriptors/paint-order';
import { DIRECTION } from '../../css/property-descriptors/direction';
import { DISPLAY } from '../../css/property-descriptors/display';
import { TEXT_OVERFLOW } from '../../css/property-descriptors/text-overflow';
import { OVERFLOW } from '../../css/property-descriptors/overflow';
import { isDimensionToken } from '../../css/syntax/parser';
import { TextShadow } from '../../css/property-descriptors/text-shadow';
import {
    isSidewaysWritingMode,
    isVerticalWritingMode,
    WRITING_MODE
} from '../../css/property-descriptors/writing-mode';
import { TextDecorationRenderer } from './text/text-decoration-renderer';
import { measureBaseline } from './font-utils';
import { computeLineHeight } from '../../css/property-descriptors/line-height';

/**
 * Dependencies required for TextRenderer
 */
export interface TextRendererDependencies {
    ctx: CanvasRenderingContext2D;
    options: {
        scale: number;
        textOverflow?: 'auto' | 'clip';
    };
}

// Tolerance (px) for text-overflow: ellipsis detection. Canvas measureText can
// report a width a fraction of a pixel wider than the browser's layout box, so
// text that fits exactly must not be truncated (issue #226).
const TEXT_OVERFLOW_EPSILON = 1;

/**
 * Detect CJK (Chinese, Japanese, Korean) characters in a string.
 * Vertical writing modes use it to keep CJK glyphs upright and on the
 * ideographic baseline while other scripts are rotated.
 *
 * Covers:
 *   U+2E80–U+2FFF  CJK Radicals Supplement, Kangxi Radicals
 *   U+3000–U+30FF  CJK Symbols & Punctuation (。、「」…), Hiragana, Katakana
 *   U+3400–U+4DBF  CJK Extension A
 *   U+4E00–U+9FFF  CJK Unified Ideographs (most common Chinese/Japanese/Korean)
 *   U+AC00–U+D7AF  Hangul Syllables
 *   U+F900–U+FAFF  CJK Compatibility Ideographs
 *   U+FF01–U+FFEF  Halfwidth and Fullwidth Forms (Ａ Ｂ １ ２ ！ ？ etc.)
 */
const CJK_CHAR_REGEX = /[\u2E80-\u2FFF\u3000-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFF01-\uFFEF]/;

export const hasCJKCharacters = (text: string): boolean => CJK_CHAR_REGEX.test(text);

/**
 * Chromium-based engines render stroked text with visibly sharper joins when
 * `miter` is requested, closely matching their own -webkit-text-stroke
 * output; other engines need `round` joins to avoid glyph spikes. No CSS or
 * platform API expresses this behavioural difference, so engine detection is
 * the only reliable signal: `navigator.userAgentData` is Chromium-only, with
 * the legacy `window.chrome` marker as a fallback for older webviews.
 */
const isChromiumEngine = (): boolean => {
    if (typeof navigator === 'undefined') {
        return false;
    }
    const nav = navigator as Navigator & { userAgentData?: unknown };
    if (nav.userAgentData !== undefined) {
        return true;
    }
    const currentWindow = typeof window !== 'undefined' ? (window as Window & { chrome?: unknown }) : undefined;
    return currentWindow?.chrome !== undefined;
};

export const getTextStrokeLineJoin = (): CanvasLineJoin => (isChromiumEngine() ? 'miter' : 'round');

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
     * Baseline ascent per font string. Consecutive text nodes overwhelmingly
     * share a font, and each measureBaseline call issues a canvas measureText,
     * so repeated fonts are memoised (bounded; cleared if the working set
     * exceeds the cap).
     */
    private readonly baselineCache: Map<string, number> = new Map();
    /**
     * Per-render glyph width cache. Keyed by glyph + font string,
     * avoids redundant `measureText` calls when letter-spacing is non-zero.
     * Cleared at the start of each renderTextNode call.
     */
    private glyphWidthCache: Map<string, number> | null = null;

    constructor(deps: TextRendererDependencies) {
        this.ctx = deps.ctx;
        this.options = deps.options;
        this.decorationRenderer = new TextDecorationRenderer(deps.ctx);
    }

    /**
     * Returns the cached width for a glyph+font pair, measuring via
     * measureText if not yet cached. Only used when letterSpacing !== 0
     * (the zero-spacing path handles whole words directly).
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
        const fontString = this.ctx.font;
        const rotationAngle = writingMode === WRITING_MODE.SIDEWAYS_LR ? -Math.PI / 2 : Math.PI / 2;
        let top = text.bounds.top;

        for (let i = 0; i < letters.length;) {
            const letter = letters[i] as string;
            const isSideways =
                isSidewaysWritingMode(writingMode) || (!hasCJKCharacters(letter) && letter.trim().length > 0);

            if (!isSideways) {
                // CJK glyph in vertical writing mode — render upright
                const savedBaseline = this.ctx.textBaseline;
                if (hasCJKCharacters(letter)) {
                    this.ctx.textBaseline = 'ideographic';
                }
                renderFn(letter, text.bounds.left, top + baseline);
                this.ctx.textBaseline = savedBaseline;
                i++;
                if (i < letters.length) top += this.cachedMeasureText(letter, fontString) + letterSpacing;
                continue;
            }

            // ── Batch consecutive sideways glyphs into one save/restore ──
            const runStart = i;
            while (i < letters.length) {
                const ch = letters[i] as string;
                if (!isSidewaysWritingMode(writingMode) && !hasCJKCharacters(ch) && ch.trim().length === 0) break;
                if (isSidewaysWritingMode(writingMode) || (!hasCJKCharacters(ch) && ch.trim().length > 0)) {
                    i++;
                } else {
                    break;
                }
            }

            // Render entire sideways run in one save/restore
            this.ctx.save();
            this.ctx.translate(text.bounds.left + baseline, top);
            this.ctx.rotate(rotationAngle);
            let runOffset = 0;
            for (let j = runStart; j < i; j++) {
                const glyph = letters[j] as string;
                renderFn(glyph, 0, runOffset);
                if (j + 1 < letters.length) runOffset += this.cachedMeasureText(glyph, fontString) + letterSpacing;
            }
            this.ctx.restore();
            top += runOffset;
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
        writingMode: WRITING_MODE = WRITING_MODE.HORIZONTAL_TB
    ): void {
        this.paintText('fillText', text, letterSpacing, baseline, writingMode);
    }

    private paintText(
        operation: 'fillText' | 'strokeText',
        text: TextBounds,
        letterSpacing: number,
        baseline: number,
        writingMode: WRITING_MODE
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
            ctx[operation](text.text, left, top + baseline);
            return;
        }
        drawCursiveRun(ctx, text, letterSpacing, left, top + baseline, (target, run, x, y) => {
            target[operation](run, x, y);
        });
    }

    private renderTextStrokeWithStyle(text: TextBounds, styles: CSSParsedDeclaration, baseline: number): void {
        if (!styles.webkitTextStrokeWidth || !text.text.trim().length) {
            return;
        }

        this.ctx.strokeStyle = asString(styles.webkitTextStrokeColor);
        this.ctx.lineWidth = styles.webkitTextStrokeWidth;
        this.ctx.lineJoin = getTextStrokeLineJoin();
        this.paintText('strokeText', text, styles.letterSpacing, baseline, styles.writingMode);
        this.ctx.strokeStyle = '';
        this.ctx.lineWidth = 0;
        this.ctx.lineJoin = 'miter';
    }

    private renderTextFillWithShadows(text: TextBounds, styles: CSSParsedDeclaration, baseline: number): void {
        this.ctx.fillStyle = this.resolveFillColor(styles);
        this.renderTextWithLetterSpacing(text, styles.letterSpacing, baseline, styles.writingMode);

        const textShadows: TextShadow = styles.textShadow;
        if (textShadows.length && text.text.trim().length) {
            textShadows
                .slice(0)
                .reverse()
                .forEach((textShadow) => {
                    this.ctx.shadowColor = asString(textShadow.color);
                    this.ctx.shadowOffsetX = textShadow.offsetX.number * this.options.scale;
                    this.ctx.shadowOffsetY = textShadow.offsetY.number * this.options.scale;
                    // Canvas shadow metrics live in device space (unaffected
                    // by the context transform), so blur scales like the
                    // offsets above.
                    this.ctx.shadowBlur = textShadow.blur.number * this.options.scale;

                    this.renderTextWithLetterSpacing(text, styles.letterSpacing, baseline, styles.writingMode);
                });

            this.ctx.shadowColor = '';
            this.ctx.shadowOffsetX = 0;
            this.ctx.shadowOffsetY = 0;
            this.ctx.shadowBlur = 0;
        }
    }

    /**
     * Helper method to render text with paint order support
     * Reduces code duplication in line-clamp and normal rendering
     */
    private renderTextBoundWithPaintOrder(
        textBound: TextBounds,
        styles: CSSParsedDeclaration,
        paintOrderLayers: number[],
        baseline: number
    ): void {
        paintOrderLayers.forEach((paintOrderLayer: number) => {
            switch (paintOrderLayer) {
                case PAINT_ORDER_LAYER.FILL:
                    this.ctx.fillStyle = this.resolveFillColor(styles);
                    this.renderTextWithLetterSpacing(textBound, styles.letterSpacing, baseline, styles.writingMode);
                    break;
                case PAINT_ORDER_LAYER.STROKE:
                    this.renderTextStrokeWithStyle(textBound, styles, baseline);
                    break;
            }
        });
    }

    private renderTextDecoration(bounds: Bounds, styles: CSSParsedDeclaration): void {
        this.decorationRenderer.render(bounds, styles);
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
    createFontStyle(styles: CSSParsedDeclaration): string[] {
        const fontVariant = styles.fontVariant
            .filter((variant) => variant === 'normal' || variant === 'small-caps')
            .join('');
        const fontFamily = styles.fontFamily.join(', ');
        const fontSize = isDimensionToken(styles.fontSize)
            ? `${styles.fontSize.number}${styles.fontSize.unit}`
            : `${styles.fontSize.number}px`;

        return [
            [styles.fontStyle, fontVariant, styles.fontWeight, fontSize, fontFamily].join(' '),
            fontFamily,
            fontSize
        ];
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
        paintOrder: number[],
        baseline: number,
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
            at(lines, i).forEach((tb) => this.renderTextBoundWithPaintOrder(tb, styles, paintOrder, baseline));
        }

        // Nth line: truncated with ellipsis
        const lastLine = lines[maxLines - 1];
        if (lastLine?.length && containerBounds) {
            const textStr = lastLine.map((tb) => tb.text).join('');
            const first = at(lastLine, 0);
            const avail = containerBounds.width - (first.bounds.left - containerBounds.left);
            const truncated = this.truncateTextWithEllipsis(textStr, avail, styles.letterSpacing);
            const bounds = new TextBounds(truncated, first.bounds);
            for (const layer of paintOrder) {
                if (layer === PAINT_ORDER_LAYER.FILL) {
                    this.ctx.fillStyle = this.resolveFillColor(styles);
                    this.renderTextWithLetterSpacing(bounds, styles.letterSpacing, baseline, styles.writingMode);
                } else if (layer === PAINT_ORDER_LAYER.STROKE) {
                    this.renderTextStrokeWithStyle(bounds, styles, baseline);
                }
            }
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
        paintOrder: number[],
        baseline: number,
        containerBounds: Bounds
    ): boolean {
        const lineHeight = computeLineHeight(styles.lineHeight, styles.fontSize.number);
        const firstTop = at(text.textBounds, 0).bounds.top;
        const isSingleLine = text.textBounds.every((tb) => Math.abs(tb.bounds.top - firstTop) < lineHeight * 0.5);
        if (!isSingleLine) return false;

        let fullText = text.textBounds
            .map((tb) => tb.text)
            .join('')
            .replace(/\s+/g, ' ')
            .trim();
        const fullWidth = this.ctx.measureText(fullText).width;
        // Small tolerance: canvas measurement can differ from the browser's text
        // layout by a fraction of a pixel (kerning/font rounding), so text that
        // exactly fits the container must not be falsely truncated (issue #226).
        if (fullWidth <= containerBounds.width + TEXT_OVERFLOW_EPSILON) return false;

        const truncated = this.truncateTextWithEllipsis(fullText, containerBounds.width, styles.letterSpacing);
        const bounds = new TextBounds(truncated, at(text.textBounds, 0).bounds);
        for (const layer of paintOrder) {
            if (layer === PAINT_ORDER_LAYER.FILL) this.renderTextFillWithShadows(bounds, styles, baseline);
            else if (layer === PAINT_ORDER_LAYER.STROKE) this.renderTextStrokeWithStyle(bounds, styles, baseline);
        }
        return true;
    }

    private measureBaselineCached(fontString: string, fallback: number): number {
        let baseline = this.baselineCache.get(fontString);
        if (baseline === undefined) {
            baseline = measureBaseline(this.ctx, fallback);
            if (this.baselineCache.size >= 64) {
                this.baselineCache.clear();
            }
            this.baselineCache.set(fontString, baseline);
        }
        return baseline;
    }

    renderTextNode(
        text: TextContainer,
        styles: CSSParsedDeclaration,
        containerBounds?: Bounds,
        decorations: readonly CSSParsedDeclaration[] = [styles]
    ): void {
        if (!text.textBounds.length) return;
        // Reset glyph width cache at the start of each text node render —
        // the font may change between nodes.
        this.glyphWidthCache = null;
        const [fontString] = this.createFontStyle(styles);
        this.ctx.font = fontString ?? '';
        this.ctx.direction = styles.direction === DIRECTION.RTL ? 'rtl' : 'ltr';
        this.ctx.textAlign = 'left';
        this.ctx.textBaseline = 'alphabetic';
        const paintOrder = styles.paintOrder;

        // Compute baseline using the actual rendered font via Canvas API.
        // This ensures correct positioning whether using webfonts (which may not
        // be loaded in the original document but are active in the Canvas) or
        // system fonts.
        const baseline = this.measureBaselineCached(fontString ?? '', styles.fontSize.number);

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
            if (this.renderLineClampedText(text, styles, paintOrder, baseline, containerBounds)) return;
        }

        // text-overflow: ellipsis (single-line only)
        const ellipsis =
            this.options.textOverflow !== 'clip' &&
            styles.textOverflow === TEXT_OVERFLOW.ELLIPSIS &&
            containerBounds &&
            styles.overflowX === OVERFLOW.HIDDEN &&
            text.textBounds.length > 0;
        if (ellipsis && this.renderEllipsisText(text, styles, paintOrder, baseline, containerBounds)) return;

        // Normal rendering: fill + stroke + decorations per text bound
        text.textBounds.forEach((tb) => {
            paintOrder.forEach((layer) => {
                if (layer === PAINT_ORDER_LAYER.FILL) {
                    this.renderTextFillWithShadows(tb, styles, baseline);
                    for (const decoration of decorations) this.renderTextDecoration(tb.bounds, decoration);
                } else if (layer === PAINT_ORDER_LAYER.STROKE) {
                    this.renderTextStrokeWithStyle(tb, styles, baseline);
                }
            });
        });

        if (styles.textEmphasisStyle) {
            this.renderTextEmphasis(text, styles, baseline);
        }
    }

    /**
     * Draw text-emphasis marks over (or under) each grapheme cluster.
     *
     * Vertical writing modes are skipped in the current scope: marks would
     * need to sit beside vertical glyph runs rather than above them.
     */
    private renderTextEmphasis(text: TextContainer, styles: CSSParsedDeclaration, baseline: number): void {
        if (isVerticalWritingMode(styles.writingMode)) {
            return;
        }
        const style = styles.textEmphasisStyle;
        if (!style) {
            return;
        }
        const fontSize = styles.fontSize.number;
        const markDiameter = fontSize * 0.5;
        const color = asString(styles.textEmphasisColor ?? styles.color);
        const position = styles.textEmphasisPosition;

        const drawShapeMark = (centerX: number, centerY: number): void => {
            if (typeof style === 'string') {
                // Custom string: draw the character itself at the mark size.
                const savedFont = this.ctx.font;
                this.ctx.font = savedFont.replace(/^\S+/, `${markDiameter}px`);
                this.ctx.textAlign = 'center';
                this.ctx.fillText(style, centerX, centerY + markDiameter / 3);
                this.ctx.font = savedFont;
                this.ctx.textAlign = 'left';
                return;
            }
            const { fill, shape } = style;
            const radius = markDiameter * (shape === 'dot' ? 0.3 : shape === 'sesame' ? 0.26 : 0.34);
            this.ctx.beginPath();
            if (shape === 'sesame') {
                // Sesame seeds are teardrop shaped; a rotated ellipse is the
                // accepted canvas approximation.
                this.ctx.ellipse(centerX, centerY, radius * 1.3, radius * 0.8, Math.PI / 4, 0, Math.PI * 2);
            } else if (shape === 'triangle') {
                this.ctx.moveTo(centerX, centerY - radius);
                this.ctx.lineTo(centerX + radius * 1.1, centerY + radius * 0.8);
                this.ctx.lineTo(centerX - radius * 1.1, centerY + radius * 0.8);
                this.ctx.closePath();
            } else {
                this.ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
            }
            if (fill) {
                if (shape === 'double-circle') {
                    // Two concentric rings, drawn as strokes of different widths.
                    this.ctx.lineWidth = radius * 0.7;
                    this.ctx.stroke();
                    this.ctx.beginPath();
                    this.ctx.arc(centerX, centerY, radius * 0.4, 0, Math.PI * 2);
                    this.ctx.lineWidth = radius * 0.35;
                    this.ctx.stroke();
                } else {
                    this.ctx.fill();
                }
            } else {
                this.ctx.lineWidth = Math.max(1, radius * 0.35);
                this.ctx.stroke();
                if (shape === 'double-circle') {
                    this.ctx.beginPath();
                    this.ctx.arc(centerX, centerY, radius * 0.5, 0, Math.PI * 2);
                    this.ctx.stroke();
                }
            }
        };

        const fontString = this.ctx.font;
        for (const tb of text.textBounds) {
            // Walk grapheme clusters with their advance widths — the same walk
            // the letter-spacing renderer uses — and centre a mark per glyph.
            const baselineY = tb.bounds.top + baseline;
            const centerY = position.over ? baselineY - fontSize - markDiameter * 0.4 : baselineY + markDiameter * 0.9;
            let left = tb.bounds.left;
            for (const letter of segmentGraphemes(tb.text)) {
                const width = this.cachedMeasureText(letter, fontString);
                this.ctx.save();
                try {
                    this.ctx.fillStyle = color;
                    this.ctx.strokeStyle = color;
                    this.ctx.lineWidth = 1;
                    drawShapeMark(left + width / 2 + styles.letterSpacing / 2, centerY);
                } finally {
                    this.ctx.restore();
                }
                left += width + styles.letterSpacing;
            }
        }
    }
}
