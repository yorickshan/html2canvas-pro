import type { CSSParsedDeclaration } from '../../../css';
import { fontComponents } from '../../../css/grouped/font-styles';
import { hasEmojiPresentation, type TextBounds } from '../../../css/layout/text';
import { isDimensionToken } from '../../../css/syntax/parser';

// Ranges and the displayed font use page CSS pixels. Keep the parsed
// declaration and its shared tokens intact for the other painting passes.
export const zoomTextStyle = (styles: CSSParsedDeclaration, scale: number): CSSParsedDeclaration => {
    if (scale === 1) return styles;
    const zoomed = scaleText(styles, scale);
    let child = zoomed;
    for (let parent = styles.decorationParent; parent; parent = parent.decorationParent) {
        child = child.decorationParent = scaleText(parent, scale);
    }
    return zoomed;
};

const scaleText = (styles: CSSParsedDeclaration, scale: number): CSSParsedDeclaration => {
    const length = <T extends { number: number }>(value: T): T => ({ ...value, number: value.number * scale });
    const { lineHeight, textDecorationThickness, textUnderlineOffset, textShadow } = styles;
    return Object.assign(Object.create(styles) as CSSParsedDeclaration, {
        fontSize: length(styles.fontSize),
        lineHeight: isDimensionToken(lineHeight) ? length(lineHeight) : lineHeight,
        letterSpacing: styles.letterSpacing * scale,
        webkitTextStrokeWidth: styles.webkitTextStrokeWidth * scale,
        textDecorationThickness:
            typeof textDecorationThickness === 'number' ? textDecorationThickness * scale : textDecorationThickness,
        textUnderlineOffset:
            typeof textUnderlineOffset === 'number' ? textUnderlineOffset * scale : textUnderlineOffset,
        textShadow: textShadow.length
            ? textShadow.map(({ color, offsetX, offsetY, blur }) => ({
                  color,
                  offsetX: length(offsetX),
                  offsetY: length(offsetY),
                  blur: length(blur)
              }))
            : textShadow
    } satisfies Partial<CSSParsedDeclaration>);
};

// Blink can keep the original optical size for a variable face under CSS
// zoom. Compare advances only when the displayed size misses by more than
// one layout unit. Fallback faces in the same family can behave differently.
export function preferOriginalSize(
    ctx: CanvasRenderingContext2D,
    run: TextBounds,
    styles: CSSParsedDeclaration,
    scale: number
): boolean {
    const width = run.bounds.width;
    const error = Math.abs(width - ctx.measureText(run.text).width);
    if (error <= 1 / 64) return false;
    const font = ctx.font;
    ctx.font = fontComponents(styles)[0];
    if (Math.abs(width - ctx.measureText(run.text).width * scale) < error) return true;
    ctx.font = font;
    return false;
}

// With unscaled Blink rectangles a color emoji can use a bitmap strike
// while the primary face retains its original optical size. Only infer a
// second size from one script. Never divide a shaped run into graphemes.
export function matchingLatinFont(
    ctx: CanvasRenderingContext2D,
    runs: TextBounds[],
    styles: CSSParsedDeclaration,
    scale: number
): string | undefined {
    let sample: TextBounds | undefined;
    for (const run of runs) {
        if (hasEmojiPresentation(run.text)) continue;
        if (!/^[\p{Script=Latin}\p{Mark}\p{Number}\p{Punctuation} ]+$/u.test(run.text)) return;
        if (!sample || run.bounds.width > sample.bounds.width) sample = run;
    }
    if (!sample) return;
    const width = sample.bounds.width;
    // Ignore subpixel rounding and small relative differences on long
    // lines. Require the alternative to match within one layout unit.
    if (Math.abs(width - ctx.measureText(sample.text).width) < Math.max(0.5, width / 64)) return;
    const font = fontComponents(styles)[0];
    ctx.save();
    try {
        ctx.font = font;
        if (Math.abs(width - ctx.measureText(sample.text).width * scale) <= 1 / 64) return font;
    } finally {
        ctx.restore();
    }
}
