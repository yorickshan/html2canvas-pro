import { FEATURES } from '../../../core/features';
import { isBlink, isGecko, isWebKit } from '../../../core/paint-model';
import { isSidewaysWritingMode, WRITING_MODE } from '../../../css/property-descriptors/writing-mode';
import { Bounds } from '../../../css/layout/bounds';
import { TextBounds } from '../../../css/layout/text';
import { isDimensionToken } from '../../../css/syntax/parser';
import type { CSSParsedDeclaration } from '../../../css';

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

export const isUpright = (text: string): boolean =>
    hasCJKCharacters(text) || /[\p{Emoji_Presentation}\uFE0F]/u.test(text);

// Both disclosure symbol sets have Unicode Vertical_Orientation=U.
// Leave sequences with an emoji variation selector on the emoji path.
export const isUprightTriangle = (text: string): boolean => text.length === 1 && '▴▸▾◂▲▶▼◀'.includes(text);

export const uprightGlyph = (mode: WRITING_MODE, text: string): boolean =>
    !isSidewaysWritingMode(mode) && (isUpright(text) || isUprightTriangle(text));

// A proportional symbol can be narrower than its vertical cell.
// Use the Range for the advance and Canvas for horizontal bearings.
export function drawVerticalTriangle(
    ctx: CanvasRenderingContext2D,
    text: string,
    { left, top, width }: Bounds,
    advance: number,
    draw: (letter: string, x: number, y: number) => void
): void {
    ctx.textBaseline = 'alphabetic';
    const metrics = ctx.measureText(text);
    if (isWebKit() && FEATURES.WEBKIT_SKIA) {
        // Skia rotates at the alphabetic origin. The inline advance
        // becomes the baseline and the descent sets the cross-axis inset.
        const offset = (width - metrics.fontBoundingBoxAscent + metrics.fontBoundingBoxDescent) / 2;
        draw(text, left + offset, top + advance);
        return;
    }
    const x = left + (width - metrics.width) / 2;
    const small = '▴▸▾◂'.includes(text);
    // WebKit uses the full system line box even for a short advance.
    const system = !small && isWebKit() && /\b(system-ui|apple-system)\b/i.test(ctx.font);
    if (small || system || (isWebKit() && (text === '▲' || text === '▼'))) {
        ctx.textBaseline = 'ideographic';
        draw(text, x, top + (system ? width : advance));
    } else if (isGecko()) {
        ctx.textBaseline = 'middle';
        draw(text, x, top + advance / 2);
    } else {
        // Blink and WebKit's fallback arrow face centre the ink box.
        draw(
            text,
            left + (width + metrics.actualBoundingBoxLeft - metrics.actualBoundingBoxRight) / 2,
            top + (advance + metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2
        );
    }
}

// Blink paints the shadow in the coordinate system of each glyph or
// decoration. Other engines keep its offset in physical CSS pixels.
export const shadowTurn = (mode: WRITING_MODE): number =>
    !mode || !isBlink() ? 0 : mode === WRITING_MODE.SIDEWAYS_LR ? -1 : 1;

// A sideways Gecko range includes a fallback face's extra leading.
// For an explicit single line, its primary font box is centred in the
// content box. Retain the original ranges for other paint passes.
export function sidewaysColumn(
    runs: TextBounds[],
    styles: CSSParsedDeclaration,
    box: Bounds | undefined,
    height: number
): TextBounds[] {
    if (
        !box ||
        !isDimensionToken(styles.lineHeight) ||
        styles.lineHeight.unit !== 'px' ||
        box.width !== styles.lineHeight.number ||
        !(height > 0) ||
        !isGecko()
    )
        return runs;
    const center = box.left + box.width / 2;
    let fitted = runs;
    for (let i = 0; i < runs.length; i++) {
        const { bounds, text } = runs[i]!;
        if (bounds.width <= height || Math.abs(bounds.left + bounds.width / 2 - center) > styles.fontSize.number / 2)
            continue;
        if (fitted === runs) fitted = runs.slice();
        fitted[i] = new TextBounds(text, new Bounds(center - height / 2, bounds.top, height, bounds.height));
    }
    return fitted;
}
