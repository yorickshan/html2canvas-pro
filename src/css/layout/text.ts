import { CSSParsedDeclaration } from '../index';
import { Bounds, parseBounds } from './bounds';
import { FEATURES } from '../../core/features';
import { Context } from '../../core/context';
import { isVerticalWritingMode } from '../property-descriptors/writing-mode';

/**
 * Scripts whose letters join into connected forms (Arabic and its extensions,
 * Syriac, Presentation Forms). Drawing these one grapheme at a time loses the
 * contextual shapes and, because graphemes are in logical order, paints
 * right-to-left words reversed.
 */
const CURSIVE_CHAR_REGEX = /[\u0600-\u06FF\u0700-\u074F\u0750-\u077F\u08A0-\u08FF\uFB50-\uFDFF\uFE70-\uFEFF]/;

export const hasCursiveCharacters = (text: string): boolean => CURSIVE_CHAR_REGEX.test(text);

export class TextBounds {
    readonly text: string;
    readonly bounds: Bounds;

    constructor(text: string, bounds: Bounds) {
        this.text = text;
        this.bounds = bounds;
    }
}

export const parseTextBounds = (
    context: Context,
    value: string,
    styles: CSSParsedDeclaration,
    node: Text
): TextBounds[] => {
    const textBounds: TextBounds[] = [];
    const decorated = styles.textDecorationLine.length > 0;
    // Indentation and whitespace-only nodes are very common in HTML.
    if (!value || (!decorated && !value.trim())) return textBounds;
    // Preserve joining forms in horizontal cursive words. In mixed text,
    // split the non-cursive words below for exact letter positions.
    const spaced = styles.letterSpacing !== 0;
    const vertical = isVerticalWritingMode(styles.writingMode);
    const granularity = vertical || (spaced && !hasCursiveCharacters(value)) ? 'grapheme' : 'word';
    const segments = getSegmenter(granularity).segment(value);
    if (!FEATURES.SUPPORT_RANGE_BOUNDS) return measureWithWrappers(context, node, segments, decorated);
    let range: Range | undefined;
    for (const { segment: text, index: offset } of segments) {
        if (!decorated && !text.trim()) continue;

        // Range endpoints and Segmenter indices are both UTF-16 offsets.
        // getClientRects() returns a snapshot, so the range can be moved
        // immediately after each measurement without retaining the DOM.
        range ??= node.ownerDocument.createRange();
        range.setStart(node, offset);
        range.setEnd(node, offset + text.length);
        const rects = range.getClientRects();
        if (granularity === 'grapheme' || (rects.length <= 1 && (!spaced || hasCursiveCharacters(text)))) {
            textBounds.push(new TextBounds(text, Bounds.fromDOMRectList(context, rects)));
        } else {
            for (const { segment, index } of getSegmenter('grapheme').segment(text)) {
                range.setStart(node, offset + index);
                range.setEnd(node, offset + index + segment.length);
                textBounds.push(new TextBounds(segment, Bounds.fromDOMRectList(context, range.getClientRects())));
            }
        }
    }
    return textBounds;
};

// Fallback for environments without range geometry. Insert every fragment
// in one write before reading layout, then restore the original Text node.
const measureWithWrappers = (
    context: Context,
    node: Text,
    segments: Iterable<{ segment: string }>,
    decorated: boolean
): TextBounds[] => {
    const doc = node.ownerDocument;
    const parent = node.parentNode;
    const replacement = doc.createElement('html2canvaswrapper');
    const fragments: HTMLElement[] = [];
    for (const { segment } of segments) {
        if (!decorated && !segment.trim()) {
            replacement.appendChild(doc.createTextNode(segment));
            continue;
        }
        const wrapper = doc.createElement('html2canvaswrapper');
        wrapper.textContent = segment;
        fragments.push(wrapper);
        replacement.appendChild(wrapper);
    }

    parent?.replaceChild(replacement, node);
    try {
        return fragments.map(
            (element) =>
                new TextBounds(element.textContent ?? '', parent ? parseBounds(context, element) : Bounds.EMPTY)
        );
    } finally {
        parent?.replaceChild(node, replacement);
    }
};

// Segmenter construction is expensive and segmentation is locale-independent
// for our use, so one instance per granularity is created and reused for
// every text node of every render. Intl.Segmenter (Baseline since 2022)
// replaced the css-line-break / text-segmentation fallbacks.
const segmenterCache = new Map<'grapheme' | 'word', Intl.Segmenter>();

const getSegmenter = (granularity: 'grapheme' | 'word'): Intl.Segmenter => {
    let segmenter = segmenterCache.get(granularity);
    if (!segmenter) {
        segmenter = new Intl.Segmenter(undefined, { granularity });
        segmenterCache.set(granularity, segmenter);
    }
    return segmenter;
};

export const segmentGraphemes = (value: string): string[] =>
    value.length === 1 ? [value] : Array.from(getSegmenter('grapheme').segment(value), (s) => s.segment);
