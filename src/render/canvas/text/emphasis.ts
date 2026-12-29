import type { CSSParsedDeclaration } from '../../../css';
import { hasTextDecoration, segmentGraphemes, type TextBounds } from '../../../css/layout/text';
import type { TextEmphasisShape } from '../../../css/property-descriptors/text-emphasis';
import { FONT_VARIANT_LIGATURES } from '../../../css/property-descriptors/font-variant-ligatures';
import { asString, isTransparent } from '../../../css/types/color-utilities';
import { isBlink, isGecko, isWebKit } from '../../../core/paint-model';
import { resizedFont } from '../font-utils';

// CSS Text Decoration 3 §3.1 excludes separators and most punctuation.
// Keep its symbol exceptions, including the small and fullwidth forms.
const takesEmphasis = (cluster: string, advance: number): boolean => {
    if (!/^[\p{C}\p{P}\p{Z}\p{M}]/u.test(cluster)) return true;
    if (/^[#%&@§¶؉؊٪‰‱⁊⁋⁓〽﹟﹠﹪﹫＃％＆＠]/u.test(cluster)) return true;
    // Gecko considers combining characters within the same cluster.
    // Blink and WebKit decide from the first code point.
    if (isGecko()) return /[^\p{C}\p{P}\p{Z}]/u.test(cluster) && /[^\p{Cc}\p{Cf}\p{Variation_Selector}]/u.test(cluster);
    // A standalone mark can shape to a spacing glyph in Blink.
    return isBlink() && (/^\p{Co}/u.test(cluster) || (advance > 0 && /^\p{M}/u.test(cluster)));
};

// CSS Text Decoration 3 §3.1 gives each shape a filled and an open glyph.
const marks: Record<TextEmphasisShape, string> = {
    dot: '•◦',
    circle: '●○',
    'double-circle': '◉◎',
    triangle: '▲△',
    sesame: '﹅﹆'
};

// Keep a path fallback for contexts without font-level text metrics.
const drawShape = (
    ctx: CanvasRenderingContext2D,
    style: { fill: boolean; shape: TextEmphasisShape },
    markDiameter: number,
    centerX: number,
    centerY: number
): void => {
    const { fill, shape } = style;
    const radius = markDiameter * (shape === 'dot' ? 0.3 : shape === 'sesame' ? 0.26 : 0.34);
    ctx.beginPath();
    if (shape === 'sesame') {
        // Sesame seeds are teardrop shaped; a rotated ellipse is the
        // accepted canvas approximation.
        ctx.ellipse(centerX, centerY, radius * 1.3, radius * 0.8, Math.PI / 4, 0, Math.PI * 2);
    } else if (shape === 'triangle') {
        ctx.moveTo(centerX, centerY - radius);
        ctx.lineTo(centerX + radius * 1.1, centerY + radius * 0.8);
        ctx.lineTo(centerX - radius * 1.1, centerY + radius * 0.8);
        ctx.closePath();
    } else {
        ctx.arc(centerX, centerY, radius, 0, Math.PI * 2);
    }
    if (fill) {
        if (shape === 'double-circle') {
            // Two concentric rings, drawn as strokes of different widths.
            ctx.lineWidth = radius * 0.7;
            ctx.stroke();
            ctx.beginPath();
            ctx.arc(centerX, centerY, radius * 0.4, 0, Math.PI * 2);
            ctx.lineWidth = radius * 0.35;
            ctx.stroke();
        } else {
            ctx.fill();
        }
    } else {
        ctx.lineWidth = Math.max(1, radius * 0.35);
        ctx.stroke();
        if (shape === 'double-circle') {
            ctx.beginPath();
            ctx.arc(centerX, centerY, radius * 0.5, 0, Math.PI * 2);
            ctx.stroke();
        }
    }
};

type Cluster = NonNullable<TextBounds['emphasis']>[number];

export const renderEmphasis = (
    ctx: CanvasRenderingContext2D,
    runs: readonly TextBounds[],
    styles: CSSParsedDeclaration,
    baseline: number,
    measure: (letter: string, font: string) => number
): void => {
    const style = styles.textEmphasisStyle;
    if (!style || styles.writingMode) return;
    // Gecko discards the entire text item when both paint colours are
    // transparent. A shadow or a decoration keeps the item alive.
    const gecko = isGecko();
    if (
        gecko &&
        isTransparent(styles.webkitTextFillColor ?? styles.color) &&
        isTransparent(styles.webkitTextStrokeColor ?? styles.color) &&
        !styles.textShadow.length &&
        !hasTextDecoration(styles)
    )
        return;
    const size = styles.fontSize.number;
    const diameter = size / 2;
    const color = asString(styles.textEmphasisColor ?? styles.color);
    const over = styles.textEmphasisPosition.over;
    const font = ctx.font;
    const markFont = resizedFont(font, diameter);
    const mark = typeof style === 'string' ? style : marks[style.shape].charAt(style.fill ? 0 : 1);
    const webkit = isWebKit();
    let missing: TextMetrics | undefined;

    // Gecko splits the caret stops evenly but assigns a ligature's
    // entire advance to the first glyph. An odd width can leave a
    // difference of one layout unit (1/60 CSS pixel) between halves.
    const isLigature = (a: Cluster, b: Cluster): boolean => {
        if (a.text !== 'f' && a.text !== 'ل') return false;
        if (Math.abs(Math.round(a.width * 60) - Math.round(b.width * 60)) > 1) return false;
        if (a.text === 'ل') return /^[آأإا]$/.test(b.text);
        if (
            (b.text !== 'i' && b.text !== 'l') ||
            styles.fontVariantLigatures === FONT_VARIANT_LIGATURES.NONE ||
            styles.fontVariantLigatures === FONT_VARIANT_LIGATURES.NO_COMMON_LIGATURES
        )
            return false;

        // Equal advances are normal in a fixed-width face.
        ctx.font = font;
        const difference = measure(a.text, font) - measure(b.text, font);
        ctx.font = markFont;
        return Math.abs(difference) > 1 / 60;
    };

    // A midpoint can land on a half layout unit. Recover it before
    // rasterization, as Range exposes both edges as floats.
    const paintMeasured = (x: number, y: number) => ctx.fillText(mark, Math.round(x * 120) / 120, y);

    ctx.save();
    try {
        ctx.fillStyle = color;
        ctx.strokeStyle = color;
        let glyph: TextMetrics | undefined;
        // Gecko trims half of the internal leading on each side of
        // both fonts. The em centres are then 1/2 + 1/4 em apart.
        if (gecko) {
            ctx.font = markFont;
            const m = ctx.measureText(mark);
            if (m.fontBoundingBoxAscent + m.fontBoundingBoxDescent > 0) glyph = m;
            else ctx.font = font;
        }
        const offset = glyph
            ? (glyph.fontBoundingBoxAscent - glyph.fontBoundingBoxDescent) / 2 + (over ? -0.75 : 0.75) * size
            : 0;
        if (typeof style === 'string' && !glyph) ctx.textAlign = 'center';
        for (const { text, bounds, emphasis } of runs) {
            const y = glyph
                ? bounds.top + bounds.height / 2 + offset
                : bounds.top + baseline + (over ? -size - diameter * 0.4 : diameter * 0.9);
            if (glyph && emphasis) {
                const origin = bounds.left - glyph.width / 2;
                for (let i = 0; i < emphasis.length; i++) {
                    const letter = emphasis[i]!;
                    if (!takesEmphasis(letter.text, letter.width)) continue;
                    const next = emphasis[i + 1];
                    if (next && isLigature(letter, next)) {
                        const dx = ((letter.center < next.center ? 1 : -1) * next.width) / 2;
                        paintMeasured(origin + letter.center + dx, y);
                        paintMeasured(origin + next.center + dx, y);
                        i++;
                    } else {
                        paintMeasured(origin + letter.center, y);
                    }
                }
                continue;
            }
            // Gecko keeps an attached mark at the centre of the full
            // tab stop even though the segmenter splits at the control.
            const tab = gecko && /^\t\p{M}+$/u.test(text) && bounds.width > 0;
            const letters = tab ? [text] : segmentGraphemes(text);
            const single = glyph && letters.length === 1;
            let left = bounds.left;
            for (const letter of letters) {
                if (!single && (glyph || typeof style === 'string')) ctx.font = font;
                const icon = webkit && /^\p{Co}/u.exec(letter)?.[0];
                const ink =
                    icon || (webkit && /\p{Variation_Selector}/u.test(letter))
                        ? ctx.measureText(icon || letter)
                        : undefined;
                const width = single
                    ? bounds.width
                    : ink && (!icon || icon === letter)
                      ? ink.width
                      : measure(letter, font);
                // Restore the mark font even for punctuation. The next
                // single-glyph range needs no body-font measurement.
                if (glyph && !single) ctx.font = markFont;
                const advance = single ? width : width + styles.letterSpacing;
                const x = left + advance / 2;
                left += advance;
                // WebKit skips missing private glyphs and empty variants.
                // Icon fonts often have a fixed advance. Compare both ink
                // edges with an unlikely private code point in this font.
                if (ink && ink.actualBoundingBoxAscent === 0 && ink.actualBoundingBoxDescent === 0) continue;
                if (icon && ink) {
                    missing ??= ctx.measureText('\u{10fffd}');
                    if (
                        ink.width === missing.width &&
                        ink.actualBoundingBoxAscent === missing.actualBoundingBoxAscent &&
                        ink.actualBoundingBoxDescent === missing.actualBoundingBoxDescent
                    )
                        continue;
                } else if (!tab && !takesEmphasis(letter, width)) continue;
                if (glyph) {
                    ctx.fillText(mark, x - glyph.width / 2, y);
                } else if (typeof style === 'string') {
                    ctx.font = markFont;
                    ctx.fillText(style, x, y + diameter / 3);
                } else {
                    drawShape(ctx, style, diameter, x, y);
                }
            }
        }
    } finally {
        ctx.restore();
    }
};
