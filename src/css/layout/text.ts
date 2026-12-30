import { CSSParsedDeclaration } from '../index';
import { Bounds } from './bounds';
import { FEATURES } from '../../core/features';
import { isBlink, isWebKit, isGecko } from '../../core/paint-model';
import { Context } from '../../core/context';
import { isVerticalWritingMode } from '../property-descriptors/writing-mode';
import { TEXT_OVERFLOW } from '../property-descriptors/text-overflow';
import { DIRECTION } from '../property-descriptors/direction';
import { TEXT_ALIGN } from '../property-descriptors/text-align';
import { WHITE_SPACE } from '../property-descriptors/white-space';
import { type CanvasLanguage, fontComponents, setCanvasFont } from '../grouped/font-styles';

const LAYOUT_UNIT = 1 / 64;

/**
 * Scripts whose letters join into connected forms (Arabic and its extensions,
 * Syriac, Presentation Forms). Drawing these one grapheme at a time loses the
 * contextual shapes and, because graphemes are in logical order, paints
 * right-to-left words reversed.
 */
const CURSIVE_CHAR_REGEX = /[\u0600-\u06FF\u0700-\u074F\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

export const hasCursiveCharacters = (text: string): boolean => CURSIVE_CHAR_REGEX.test(text);
export const hasEmojiPresentation = (text: string): boolean => /[\p{Emoji_Presentation}\uFE0F]/u.test(text);

export class TextBounds {
    readonly text: string;
    readonly bounds: Bounds;
    // Only the first glyph of a decorated column needs the full Range.
    declare column?: Bounds;
    // Positions within a shaped word, relative to its measured left edge.
    declare emphasis?: { text: string; center: number; width: number }[];

    constructor(text: string, bounds: Bounds) {
        this.text = text;
        this.bounds = bounds;
    }
}

// Read positions while the range is live. Keep the original paint run
// intact so kerning, ligatures and the order of joining scripts survive.
const measureEmphasis = (context: Context, range: Range, run: TextBounds, size: number): void => {
    const { text, bounds } = run;
    if (text.length < 2 || text.startsWith('\t')) return;
    const letters = segmentGraphemes(text);
    if (letters.length < 2) return;
    // A full-em row of Han characters already gives us every centre.
    if (/^\p{Script=Han}+$/u.test(text) && Math.abs(bounds.width - letters.length * size) < LAYOUT_UNIT) {
        const width = bounds.width / letters.length;
        run.emphasis = letters.map((letter, i) => ({ text: letter, center: (i + 0.5) * width, width }));
        return;
    }
    const node = range.startContainer;
    let offset = range.startOffset;
    const positions = [];
    for (const letter of letters) {
        range.setStart(node, offset);
        offset += letter.length;
        range.setEnd(node, offset);
        const rect = Bounds.firstRect(range.getClientRects());
        if (!rect) return;
        positions.push({
            text: letter,
            center: rect.left + context.windowBounds.left - bounds.left + rect.width / 2,
            width: rect.width
        });
    }
    run.emphasis = positions;
};

// WebKit rounds the left edge of a partial range down and the right
// edge up. Adjacent runs then overlap by a pixel. Shape those together
// from their original left edge so the next glyph retains its fraction.
const joinRoundedRanges = (runs: TextBounds[], text: string, bounds: Bounds): boolean => {
    const previous = runs[runs.length - 1];
    if (!previous) return false;
    const a = previous.bounds;
    const overlap = a.left + a.width - bounds.left;
    if (
        overlap <= 0 ||
        overlap > 1 ||
        a.top !== bounds.top ||
        a.height !== bounds.height ||
        a.left >= bounds.left ||
        bounds.width <= overlap
    )
        return false;
    const combined = new Bounds(a.left, a.top, a.width + bounds.width - overlap, a.height);
    runs[runs.length - 1] = new TextBounds(previous.text + text, combined);
    return true;
};

// In WebKit a partial range can truncate both top and height to layout
// units. The whole line keeps the font's fractions. Match those lines
// in one pass without changing word advances or merging bidi fragments.
const restoreLineMetrics = (runs: TextBounds[], lines: DOMRectList, offset: number, scale: number): void => {
    let line = 0;
    for (let i = 0; i < runs.length; i++) {
        const run = runs[i]!;
        const { left, top, width, height } = run.bounds;
        while (line < lines.length && (lines[line]!.top + offset) * scale < top - LAYOUT_UNIT) line++;
        const box = lines[line];
        if (!box) break;
        const y = (box.top + offset) * scale;
        const h = box.height * scale;
        if (Math.abs(y - top) < LAYOUT_UNIT && Math.abs(h - height) < LAYOUT_UNIT && (top !== y || height !== h)) {
            runs[i] = new TextBounds(run.text, new Bounds(left, y, width, h));
        }
    }
};

// Lazy, zero-area measurement canvases per parsed document. Do not
// retain a document or its loaded fonts across captures.
export interface TextMeasurement {
    textContext?: CanvasRenderingContext2D | null;
    fontDocument?: Document;
    languages?: CanvasLanguage;
    probes?: { font: string; language: string; kerning: string; ctx: CanvasRenderingContext2D }[];
}

const createProbe = (doc: Document) => {
    const canvas = doc.createElement('canvas');
    canvas.width = canvas.height = 0;
    return canvas.getContext('2d');
};

const textProbe = (context: Context, measurement: TextMeasurement, styles: CSSParsedDeclaration) => {
    const { language, fontKerning, canvasTextRendering } = styles;
    const { languages } = measurement;
    const font = fontComponents(styles)[0];
    const doc = measurement.fontDocument ?? context.resourceDocument;
    if (!languages || language === undefined) {
        if (measurement.textContext === undefined) measurement.textContext = createProbe(doc);
        const ctx = measurement.textContext;
        if (ctx) setCanvasFont(ctx, font, styles);
        return ctx;
    }
    // Reconnecting for every word forces style resolution. Retain the last
    // four resolved faces on earlier Blink and WebKit and recycle their zero-area canvases.
    const probes = (measurement.probes ??= []);
    for (const p of probes) {
        if (
            p.font === font &&
            p.language === language &&
            p.kerning === fontKerning &&
            (!canvasTextRendering || p.ctx.textRendering === canvasTextRendering)
        )
            return p.ctx;
    }
    const ctx = probes.length === 4 ? probes.shift()!.ctx : createProbe(doc);
    if (!ctx) return null;
    try {
        setCanvasFont(ctx, font, styles, languages);
        probes.push({ ctx, font, language, kerning: fontKerning });
        return ctx;
    } finally {
        // Never leave an extra child in the clone during DOM traversal.
        languages.release();
    }
};

export const hasTextDecoration = (styles: CSSParsedDeclaration): boolean =>
    styles.textDecorationLine.length > 0 || !!styles.decorationParent;

// A collapsed trailing space can hide a nonzero word-spacing in the
// total width. Keep individual positions for styled and bidi runs.
const canShapeWords = (styles: CSSParsedDeclaration): boolean =>
    // WebKit snaps partial ranges to pixels even for centered and
    // end-aligned text. Use the full line's fractional origin when
    // its measured advance agrees, including for stroked text.
    ((!styles.webkitTextStrokeWidth &&
        (styles.textAlign === TEXT_ALIGN.START || styles.textAlign === TEXT_ALIGN.LEFT)) ||
        isWebKit()) &&
    !styles.bidiOverride &&
    !styles.fontVariantLigatures &&
    !styles.textEmphasisStyle &&
    (styles.wordSpacing === 'normal' || styles.wordSpacing === '0px') &&
    // Drawing a layer at a time prevents the next word's shadow from
    // covering earlier glyphs. In Gecko keep the original positions for
    // single shadows and translucent fills (different blur compositing).
    (!styles.textShadow.length ||
        hasTextDecoration(styles) ||
        !isGecko() ||
        (styles.textShadow.length > 1 && ((styles.webkitTextFillColor ?? styles.color) & 255) === 255));

// A collapsed gap can leave several adjacent WebKit rectangles on one
// line. Keep their count for the range probes at the original offsets.
const joinLineFragments = (source: DOMRectList, counts: number[]): DOMRect[] | undefined => {
    const lines: DOMRect[] = [];
    for (let i = 0; i < source.length; i++) {
        const box = source[i]!;
        const last = lines.length - 1;
        const prev = lines[last];
        if (prev && prev.top === box.top) {
            // Fractional coordinates can differ by a few float bits.
            // A real gap on the same row is not a line break. In that
            // case retain the separate DOM origins for each word.
            if (prev.height !== box.height || Math.abs(prev.right - box.left) >= LAYOUT_UNIT) return;
            lines[last] = new DOMRect(prev.left, prev.top, box.right - prev.left, prev.height);
            counts[last] = counts[last]! + 1;
        } else {
            lines.push(box);
            counts.push(1);
        }
    }
    return lines;
};

// The browser chooses the line breaks. Find the last whole word that
// fits each line, without measuring every word. A break within a word
// or a different font advance falls back to the original DOM positions.
const shapeLines = (
    context: Context,
    measurement: TextMeasurement,
    styles: CSSParsedDeclaration,
    value: string,
    range: Range,
    source: DOMRectList,
    collapse: boolean
): TextBounds[] | undefined => {
    if (!source.length) return;
    const counts = collapse && source.length > 1 && isWebKit() ? ([] as number[]) : null;
    const lines = counts ? joinLineFragments(source, counts) : source;
    if (!lines) return;
    const ends: number[] = [];
    if (lines.length > 1) {
        if (collapse) {
            for (const gap of value.matchAll(/[!-~][ \t\n\r]+(?=[!-~])/g)) ends.push(gap.index! + 1);
        } else {
            for (let i = 0; (i = value.indexOf(' ', i)) >= 0; i++) ends.push(i);
        }
        ends.push(value.length);
        // Even a pair of words can lose a fractional glyph origin when
        // painted separately. Keep probing while a complete line could
        // remove a split. WebKit also rounds single-word origins. Retain
        // the individual advances for short, decorated lines: merging
        // them can move the ends of their rules.
        if (ends.length < lines.length) return;
        if (
            !isWebKit() &&
            (ends.length === lines.length || (ends.length < 3 * lines.length && hasTextDecoration(styles)))
        )
            return;
    }
    const ctx = textProbe(context, measurement, styles);
    if (!ctx) return;
    ctx.direction = styles.direction === DIRECTION.RTL ? 'rtl' : 'ltr';
    const runs: TextBounds[] = [];
    const node = range.startContainer;
    const step = Math.ceil(ends.length / lines.length);
    let first = 0;
    let start = 0;
    for (let i = 0; i < lines.length; i++) {
        const box = lines[i]!;
        let end = value.length;
        if (i + 1 < lines.length) {
            range.setStart(node, start);
            // Leave at least one word for each remaining line, even
            // when the browser actually broke a word in the middle.
            let high = ends.length - (lines.length - i);
            while (first < high) {
                // Cap each probe at one average line. A bisection over
                // the whole paragraph would read all later lines again.
                const mid = Math.min(first + step, (first + high + 1) >>> 1);
                range.setEnd(node, ends[mid]!);
                const fragments = range.getClientRects().length;
                if (fragments > 0 && fragments <= (counts?.[i] ?? 1)) first = mid;
                else high = mid - 1;
            }
            end = ends[first++]!;
        }
        let text = value.slice(start, end);
        if (!text) return;
        if (collapse) text = text.replace(/[ \t\n\r]+/g, ' ');
        // Some faces kern across spaces differently in Canvas. Allow
        // only the rounding of a CSS layout unit.
        if (Math.abs(box.width - ctx.measureText(text).width) > LAYOUT_UNIT) {
            if (!collapse) return;
            // Only ordinary spaces can disappear here. String.trim()
            // would discard non-breaking and typographic spaces too.
            const inner = text.replace(/^ | $/g, '');
            if (!inner || text === inner) return;
            if (Math.abs(box.width - ctx.measureText(inner).width) <= LAYOUT_UNIT) {
                text = inner;
            } else {
                // A sibling can leave just one edge visible. The two
                // advances can be identical, so inspect the leading gap.
                if (text.length - inner.length !== 2 || !isWebKit()) return;
                range.setEnd(node, value.search(/[^ \t\n\r]/));
                text = Bounds.firstRect(range.getClientRects())?.width ? text.slice(0, -1) : text.slice(1);
                if (Math.abs(box.width - ctx.measureText(text).width) > LAYOUT_UNIT) return;
            }
        }
        runs.push(new TextBounds(text, Bounds.fromClientRect(context, box)));
        start = end + 1;
        if (collapse) while (value.charCodeAt(start) <= 32) start++;
    }
    return runs;
};

export const parseTextBounds = (
    context: Context,
    value: string,
    styles: CSSParsedDeclaration,
    node: Text,
    measurement?: TextMeasurement,
    scale = 1
): TextBounds[] => {
    const textBounds: TextBounds[] = [];
    // Decorations span spaces. Truncation rebuilds lines from measured runs
    // and needs their separators. Ordinary words already have absolute positions.
    const truncate = styles.textOverflow === TEXT_OVERFLOW.ELLIPSIS || styles.webkitLineClamp > 0;
    const decorated = hasTextDecoration(styles);
    const keepSpaces = decorated || truncate;
    // Indentation and whitespace-only nodes are very common in HTML.
    if (!value || (!keepSpaces && !value.trim())) return textBounds;
    // Preserve joining forms in horizontal cursive words. In mixed text,
    // split the non-cursive words below for exact letter positions.
    const spaced = styles.letterSpacing !== 0;
    const vertical = isVerticalWritingMode(styles.writingMode);
    const granularity = vertical || (spaced && !hasCursiveCharacters(value)) ? 'grapheme' : 'word';
    let range: Range | undefined;
    let lines: DOMRectList | undefined;
    const marks = styles.textEmphasisStyle && !vertical && !spaced && !truncate && isGecko();
    // Keep punctuation with its neighbours (e.g. "-28.75%"). Splitting
    // a shaped run loses kerning and rounds the glyph origins separately.
    // Let a continuous decoration (and its shadow) span the spaces in
    // a shaped line. Truncation still needs individual word positions.
    if (!spaced && !vertical && !truncate) {
        const single = /^[!-~]+$/.test(value);
        const candidate = !single && measurement && canShapeWords(styles);
        // Preserve fractional advances within a single non-ASCII run.
        // Blink can move fallback words at 2x even with a matching total
        // width. Keep their individual DOM origins in that case.
        const unicode =
            candidate &&
            /[^\x00-\x7f]/.test(value) &&
            !/[\t\r\n]/.test(value) &&
            !(isBlink() && value.includes(' ') && /[^\x00-\xff]/.test(value));
        const collapse =
            !!candidate &&
            !keepSpaces &&
            (styles.whiteSpace === WHITE_SPACE.NORMAL || styles.whiteSpace === WHITE_SPACE.NOWRAP) &&
            /(?:^ | $|  |[\t\n\r])/.test(value);
        const words =
            candidate &&
            styles.direction !== DIRECTION.RTL &&
            (collapse ? /^[\t\n\r -~]+$/ : /^[!-~]+(?: [!-~]+)* ?$/).test(value);
        if (single || unicode || words) {
            range = node.ownerDocument.createRange();
            range.selectNodeContents(node);
            lines = range.getClientRects();
            if (single) {
                if (lines.length === 1) {
                    const run = new TextBounds(value, Bounds.fromDOMRectList(context, lines, scale));
                    if (marks) measureEmphasis(context, range, run, styles.fontSize.number);
                    return [run];
                }
            } else if (measurement && (words || lines.length === 1)) {
                const runs = shapeLines(context, measurement, styles, value, range, lines, collapse);
                if (runs) return runs;
            }
        }
    }
    const join =
        !spaced &&
        !vertical &&
        !keepSpaces &&
        isWebKit() &&
        styles.direction !== DIRECTION.RTL &&
        /[\u0100-\uffff]/.test(value) &&
        !hasCursiveCharacters(value);
    let previousEnd = -1;
    for (const { segment: text, index: offset } of getSegmenter(granularity).segment(value)) {
        if (!keepSpaces && !text.trim()) continue;

        // Range endpoints and Segmenter indices are both UTF-16 offsets.
        // getClientRects() returns a snapshot, so the range can be moved
        // immediately after each measurement without retaining the DOM.
        range ??= node.ownerDocument.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + text.length);
        const rects = range.getClientRects();
        if (granularity === 'grapheme' || (rects.length <= 1 && (!spaced || hasCursiveCharacters(text)))) {
            const bounds = Bounds.fromDOMRectList(context, rects, scale);
            if (!join || previousEnd !== offset || !joinRoundedRanges(textBounds, text, bounds)) {
                const run = new TextBounds(text, bounds);
                if (marks && rects.length === 1) measureEmphasis(context, range, run, styles.fontSize.number);
                textBounds.push(run);
            }
        } else {
            for (const { segment, index } of getSegmenter('grapheme').segment(text)) {
                range.setStart(node, offset + index);
                range.setEnd(node, offset + index + segment.length);
                const bounds = Bounds.fromDOMRectList(context, range.getClientRects(), scale);
                if (!join || previousEnd !== offset + index || !joinRoundedRanges(textBounds, segment, bounds)) {
                    textBounds.push(new TextBounds(segment, bounds));
                }
                previousEnd = offset + index + segment.length;
            }
        }
        previousEnd = offset + text.length;
    }
    if (range && vertical && decorated && textBounds.length > 1 && isWebKit() && !FEATURES.WEBKIT_SKIA) {
        // WebKit truncates both edges of a partial Range to layout units.
        // A two-unit error can move the rotated rule by a device pixel.
        // Keep the original glyph coordinates for fills, masks and shadows.
        range.selectNodeContents(node);
        const columns = range.getClientRects();
        let index = 0;
        for (const run of textBounds) {
            const box = columns[index];
            if (!box) break;
            if (Math.abs((box.left + context.windowBounds.left) * scale - run.bounds.left) <= 1 / 32) {
                run.column = Bounds.fromClientRect(context, box, scale);
                index++;
            }
        }
    } else if (
        range &&
        !vertical &&
        isWebKit() &&
        (range.startOffset !== 0 || range.endOffset !== value.length) &&
        !Number.isInteger(textBounds[0]?.bounds.height ?? 0)
    ) {
        if (!lines) {
            range.selectNodeContents(node);
            lines = range.getClientRects();
        }
        restoreLineMetrics(textBounds, lines, context.windowBounds.top, scale);
    }
    return textBounds;
};

// Reuse one native segmenter per granularity with the runtime's default locale.
const segmenterCache = new Map<'grapheme' | 'word', Intl.Segmenter>();

export const getSegmenter = (granularity: 'grapheme' | 'word'): Intl.Segmenter => {
    let segmenter = segmenterCache.get(granularity);
    if (!segmenter) {
        segmenter = new Intl.Segmenter(undefined, { granularity });
        segmenterCache.set(granularity, segmenter);
    }
    return segmenter;
};

export const segmentGraphemes = (value: string): string[] =>
    value.length === 1 ? [value] : Array.from(getSegmenter('grapheme').segment(value), (s) => s.segment);
