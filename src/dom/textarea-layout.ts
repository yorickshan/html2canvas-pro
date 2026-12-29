import { isGecko, isWebKit } from '../core/paint-model';
import { Bounds } from '../css/layout/bounds';
import { getSegmenter, hasEmojiPresentation, hasTextDecoration, TextBounds } from '../css/layout/text';
import { DIRECTION } from '../css/property-descriptors/direction';
import { WHITE_SPACE } from '../css/property-descriptors/white-space';
import { contentBox } from '../render/box-sizing';
import { scrollDistance, textRectScale } from './layout-zoom';
import type { TextareaElementContainer } from './elements/textarea-element-container';

export interface TextareaProbe {
    textarea: TextareaElementContainer;
    matches?: TextareaElementContainer[];
    row: HTMLElement;
    span: HTMLElement;
    text: Text;
    space?: HTMLElement;
    mixedTabs?: boolean;
    natural?: Text;
}

// Only the line layout is shared. Each control has its own clip, page
// position and scroll offset. Keep this key in sync with the probe styles.
export const textareaKey = (field: TextareaElementContainer, font: string, lineHeight: string): string => {
    const { styles } = field;
    return JSON.stringify([
        'editable',
        font,
        lineHeight,
        styles.language,
        field.layoutZoom?.scale ?? 1,
        contentBox(field).width,
        styles.whiteSpace,
        styles.wordBreak,
        styles.overflowWrap,
        styles.letterSpacing,
        styles.wordSpacing,
        styles.fontKerning,
        styles.direction,
        field.textIndent,
        field.layout,
        field.sample ? [field.sample, field.bounds.height] : field.value
    ]);
};

// Editable lines can have different heights and dictionary-based break
// opportunities. Let the same engine lay them out inside the isolated batch.
export const createTextareaProbe = (
    doc: Document,
    textarea: TextareaElementContainer,
    font: string,
    lineHeight: string
): TextareaProbe => {
    const { styles, layout } = textarea;
    const value = textarea.sample?.text ?? textarea.value;
    const row = doc.createElement('div');
    if (styles.language !== undefined) row.lang = styles.language;
    const style = row.style;
    // Match the language and effective zoom of the native editor. A
    // different generic face or optical size can move entire lines.
    style.cssText = 'text-emphasis-position:initial;text-underline-position:initial;position:absolute;top:0;left:0';
    if (textarea.layoutZoom) style.zoom = String(textarea.layoutZoom.scale);
    style.width = contentBox(textarea).width + 'px';
    style.font = font;
    style.lineHeight = lineHeight;
    style.whiteSpace = styles.whiteSpace;
    style.wordBreak = styles.wordBreak;
    style.overflowWrap = styles.overflowWrap;
    style.letterSpacing = styles.letterSpacing + 'px';
    style.wordSpacing = styles.wordSpacing;
    style.textIndent = textarea.textIndent;
    style.fontKerning = styles.fontKerning;
    style.direction = styles.direction === DIRECTION.RTL ? 'rtl' : 'ltr';
    if (layout) {
        style.textAlign = layout.align;
        if (layout.alignLast) style.textAlignLast = layout.alignLast;
        style.tabSize = layout.tabSize;
        style.lineBreak = layout.lineBreak;
    }
    const span = row.appendChild(doc.createElement('span'));
    const text = span.appendChild(doc.createTextNode(value));
    let space: HTMLElement | undefined;
    let mixedTabs = false;
    // WebKit rounds partial ranges to CSS pixels. Measure the unspaced
    // advance in the same font, outside the line boxes used for wrapping.
    if (
        layout?.tabSize &&
        isWebKit() &&
        value.includes('\t') &&
        styles.direction === DIRECTION.LTR &&
        (styles.whiteSpace === WHITE_SPACE.PRE || styles.whiteSpace === WHITE_SPACE.PRE_WRAP) &&
        (styles.wordSpacing === 'normal' || styles.wordSpacing === '0px')
    ) {
        mixedTabs = /[^\t\n -~]/.test(value);
        // Numeric stops use the measured space in the displayed font.
        // Mixed-script lengths do not need a separate space probe. Only
        // recover a zoomed pixel stop if the range confirms its position.
        if (
            !mixedTabs ||
            ((!textarea.layoutZoom || !layout.tabSize.endsWith('px')) &&
                !/[^\t\n -~\p{Script=Latin}\p{Script=Devanagari}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60]/u.test(
                    value
                ))
        ) {
            const sample = row.appendChild(doc.createElement('div'));
            sample.style.cssText = 'position:absolute;white-space:pre;letter-spacing:normal';
            space = sample.appendChild(doc.createElement('span'));
            space.textContent = ' ';
        }
    }
    const justified = layout?.align === 'justify' || layout?.alignLast === 'justify';
    let natural: Text | undefined;
    if (isGecko() && justified && ideograph.test(value)) {
        // Gecko includes the justification gap in the glyph's DOM range.
        // Read the natural advance in the same isolated font/layout batch.
        const sample = row.appendChild(doc.createElement('div'));
        sample.style.cssText = 'position:absolute;white-space:pre;text-align:left;text-align-last:left';
        natural = sample.appendChild(doc.createTextNode(value));
    }
    return { textarea, row, span, text, space, mixedTabs, natural };
};

// Older Blink and WebKit can return a zoomed length for tab-size even
// when other computed lengths are local. A second application would scale
// the tab again. Compare a round trip at the actual zoom, batching all reads
// before the first write. Numeric stops (space counts) need no conversion.
export const resolveTabSizes = (doc: Document, rows: HTMLElement[]): void => {
    const view = doc.defaultView;
    if (!view) return;
    const sizes = rows.map((row) => {
        const declared = parseFloat(row.style.tabSize);
        try {
            const used = parseFloat(view.getComputedStyle(row).tabSize);
            return used > 0 && used !== declared ? declared * (declared / used) : 0;
        } catch {
            // A failed read must not discard the other controls in this batch.
            return 0;
        }
    });
    for (let i = 0; i < rows.length; i++) {
        const value = sizes[i]!;
        if (value > 0) rows[i]!.style.tabSize = value + 'px';
    }
};

// Restore float32 viewport precision before adding the editor origin.
// The normal (already scaled) path keeps the browser's original rectangle.
const pageRect = (rect: DOMRect, scale: number): DOMRect =>
    scale === 1
        ? rect
        : new DOMRect(
              Math.fround(rect.left * scale),
              Math.fround(rect.top * scale),
              Math.fround(rect.width * scale),
              Math.fround(rect.height * scale)
          );

// The inline span keeps the primary font's box even where Gecko expands
// a text range for fallback glyphs. Bidi fragments share one line top.
const lineBoxes = (span: HTMLElement, scale: number): Bounds[] => {
    const boxes: Bounds[] = [];
    for (const source of span.getClientRects()) {
        const rect = pageRect(source, scale);
        const last = boxes[boxes.length - 1];
        if (last && Math.abs(last.top - rect.top) < 0.1) {
            const left = Math.min(last.left, rect.left);
            boxes[boxes.length - 1] = new Bounds(
                left,
                last.top,
                Math.max(last.left + last.width, rect.right) - left,
                last.height
            );
        } else {
            boxes.push(new Bounds(rect.left, rect.top, rect.width, rect.height));
        }
    }
    return boxes;
};

// Range offsets are UTF-16. Find the first character on the next line
// without walking every grapheme or splitting painted clusters.
const findBreak = (range: Range, text: Text, start: number, boundary: number, remaining = 1, length = 0): number => {
    let low = start + 1;
    let high = text.length;
    const step = Math.ceil((high - start) / remaining);
    const hint = start + length;
    let candidate = hint;
    while (low < high) {
        // Try the previous length for this measured line width, then
        // the preceding character. Both still go through the same Range
        // check. A miss only narrows the ordinary search interval.
        // Don't repeatedly visit the end of a long editor. Advance by
        // at most one average line before bisecting the remaining gap.
        const mid = candidate >= low && candidate < high ? candidate : Math.min(low + step, (low + high) >>> 1);
        candidate = mid === hint ? hint - 1 : 0;
        range.setStart(text, mid);
        range.setEnd(text, mid + 1);
        const rect = Bounds.firstRect(range.getClientRects());
        if (!rect) return -1;
        if (rect.top + rect.height / 2 < boundary) low = mid + 1;
        else high = mid;
    }
    return low;
};

const probeScroll = (field: TextareaElementContainer) => field.sample?.scrollTop ?? field.scrollTop;

// Ranges stay in page coordinates, like ordinary text runs. Two fields
// sharing the same measurement can have different origins and scrolling.
const textViewport = (field: TextareaElementContainer): Bounds => {
    const box = contentBox(field);
    const zoom = field.layoutZoom;
    let left = field.scrollLeft;
    let top = probeScroll(field);
    if (!zoom) return left || top ? box.add(-left, -top, 0, 0) : box;
    const { scale, x, y } = zoom;
    if (isWebKit()) {
        left = scrollDistance(left, scale);
        top = scrollDistance(top, scale);
    }
    return new Bounds(
        (box.left - left) * scale + x,
        (box.top - top) * scale + y,
        box.width * scale,
        box.height * scale
    );
};

// Cover the union of the scroll windows of controls sharing this probe.
// Keep the entire padding and extra space for glyphs overhanging a line.
// Strokes, shadows and decorations can extend much further in either direction.
const visibleLines = (probe: TextareaProbe, boxes: Bounds[], origin: number): [number, number] => {
    const { textarea, matches } = probe;
    const scale = textarea.layoutZoom?.scale ?? 1;
    const all: [number, number] = [0, boxes.length];
    if (boxes.length <= 5) return all;
    let top = Infinity;
    let bottom = -Infinity;
    for (const field of matches ? [textarea, ...matches] : [textarea]) {
        const { bounds, styles } = field;
        if (styles.textShadow.length || styles.webkitTextStrokeWidth || hasTextDecoration(styles)) return all;
        const y = origin + bounds.top * scale + (field.layoutZoom?.y ?? 0) - textViewport(field).top;
        top = Math.min(top, y);
        bottom = Math.max(bottom, y + bounds.height * scale);
    }
    const guard = 2 * Math.max(textarea.styles.fontSize.number * scale, boxes[0]!.height) + 1;
    let first = 0;
    let end = boxes.length;
    while (first + 1 < end && boxes[first]!.top + boxes[first]!.height < top - guard) first++;
    while (end > first + 1 && boxes[end - 1]!.top > bottom + guard) end--;
    return [first, end];
};

const boundary = (a: Bounds, b: Bounds): number => (a.top + a.height + b.top) / 2;

// Justification can introduce advances around an ideograph, a kana or
// an emoji. Split only at whole graphemes, keeping other scripts shaped.
const ideograph = /[\p{Ideographic}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\u3000-\u303F]/u;
const distributed = (text: string) => ideograph.test(text) || hasEmojiPresentation(text);

// A gap shared with another justified glyph (or a space) contributes
// half its width to each range. A non-expanding neighbour leaves the
// entire gap in this range. Hard newlines also get a boundary in Gecko.
const gapWeight = (segment?: Intl.SegmentData) =>
    !segment ? 0 : segment.segment === ' ' || ideograph.test(segment.segment) ? 1 : 2;

function* textareaRuns(part: string, words: boolean, split?: (text: string) => boolean) {
    for (const { 0: text, index } of part.matchAll(words ? /[^ \t\n]+/g : /[^\t]+/g)) {
        if (!split || !split(text)) {
            yield { text, index };
            continue;
        }
        let start = 0;
        for (const { segment, index: offset } of getSegmenter('grapheme').segment(text)) {
            if (!split(segment)) continue;
            if (start < offset) yield { text: text.slice(start, offset), index: index + start };
            yield { text: segment, index: index + offset };
            start = offset + segment.length;
        }
        if (start < text.length) yield { text: text.slice(start), index: index + start };
    }
}

interface VisibleWord {
    offset: number;
    run: number;
    left: number;
    top: number;
    node?: Text;
}

export interface TextareaWords {
    probe: TextareaProbe;
    runs: TextBounds[];
    words: VisibleWord[];
}

export const readTextarea = (
    probe: TextareaProbe,
    range: Range,
    lineLengths: Map<number, number>
): TextareaWords | undefined => {
    const { textarea, row, span, text, space, natural } = probe;
    const { layout } = textarea;
    const value = textarea.sample?.text ?? textarea.value;
    const units = textRectScale(textarea.layoutZoom);
    const boxes = lineBoxes(span, units);
    const box = textViewport(textarea);
    const scale = textarea.layoutZoom?.scale ?? 1;
    const origin = pageRect(row.getBoundingClientRect(), units);
    const dx = box.left - origin.left;
    const dy = box.top - origin.top;
    let step = 0;
    if (layout?.tabSize && (space || (probe.mixedTabs && textarea.layoutZoom))) {
        const tabSize = row.style.tabSize || layout.tabSize;
        if (tabSize.endsWith('px')) step = parseFloat(tabSize) * scale;
        else if (space) {
            const width = space.getClientRects()[0]?.width ?? 0;
            step = parseFloat(tabSize) * (units === 1 ? width : Math.fround(width * units));
        }
    }
    const runs: TextBounds[] = [];
    let visible: VisibleWord[] | undefined;
    // Gecko places a hanging space at the physical right of an LTR
    // run even in an RTL paragraph. Canvas would put it at the left.
    const webkit = isWebKit();
    const hang =
        isGecko() && textarea.styles.whiteSpace === WHITE_SPACE.PRE_WRAP && textarea.styles.direction === DIRECTION.RTL;
    const [first, limit] = visibleLines(probe, boxes, origin.top);
    // Keep the streaming fallback if an unmeasured row could be visible.
    if (textarea.sample?.more && limit === boxes.length) return;
    // Collapsed white space and bidi carets can belong to either line.
    // Keep the original search order for those ambiguous boundaries.
    const hints =
        textarea.styles.whiteSpace === WHITE_SPACE.PRE_WRAP &&
        textarea.styles.direction === DIRECTION.LTR &&
        !layout?.bidi
            ? lineLengths
            : undefined;
    let start = first ? findBreak(range, text, 0, boundary(boxes[first - 1]!, boxes[first]!) / units) : 0;
    if (start < 0) return;
    for (let i = first; i < limit && start < value.length; i++) {
        const line = boxes[i]!;
        const next = boxes[i + 1];
        const end = next
            ? findBreak(range, text, start, boundary(line, next) / units, boxes.length - i, hints?.get(line.width))
            : value.length;
        if (end < 0) return;
        if (next) hints?.set(line.width, end - start);
        const newline = value[end - 1] === '\n';
        const last = !next || newline;
        let inkEnd = newline ? end - 1 : end;
        if (hang && !last) {
            while (inkEnd > start && value[inkEnd - 1] === ' ') inkEnd--;
        }
        const part = value.slice(start, inkEnd);
        const align = last ? layout?.alignLast : layout?.align;
        // Bidi, tabs and justification can move individual words. WebKit
        // rounds partial ranges to CSS pixels. Keep other lines intact.
        // Without an expansion opportunity a short line stays shaped.
        const justify = align === 'justify' && (line.width >= box.width - 1 / 64 || !!parseFloat(textarea.textIndent));
        const words =
            !!layout?.bidi ||
            (justify && (/ +[^ \t]/.test(part) || distributed(part))) ||
            (!webkit && part.startsWith(' '));
        if (words || part.includes('\t')) {
            const gaps = justify && natural ? getSegmenter('grapheme').segment(part) : undefined;
            // Removing the following tab can change which side of an RTL
            // run a neutral emoji belongs to. Keep its measured origin.
            const split = justify
                ? distributed
                : textarea.styles.direction === DIRECTION.RTL
                  ? hasEmojiPresentation
                  : undefined;
            for (const match of textareaRuns(part, words, split)) {
                const offset = start + match.index;
                range.setStart(text, offset);
                range.setEnd(text, offset + match.text.length);
                const rects = range.getClientRects();
                // A logical word can have several visual fragments. The
                // first fragment need not start at the leftmost glyph.
                const fragment =
                    layout?.bidi && rects.length > 1 ? range.getBoundingClientRect() : Bounds.firstRect(rects);
                if (!fragment) return;
                const rect = pageRect(fragment, units);
                let left = rect.left;
                if (justify && webkit) (visible ??= []).push({ run: runs.length, offset, left, top: rect.top });
                if (gaps && natural && match.index && ideograph.test(match.text)) {
                    const before = gapWeight(gaps.containing(match.index - 1));
                    const after = gapWeight(gaps.containing(match.index + match.text.length)) || (newline ? 2 : 0);
                    range.setStart(natural, offset);
                    range.setEnd(natural, offset + match.text.length);
                    const width = Bounds.firstRect(range.getClientRects())?.width;
                    if (width !== undefined && width < rect.width)
                        left += ((rect.width - width) * before) / (before + after);
                }
                // Recover only the unique tab stop inside the measured pixel.
                // A fallback face can have a slightly different advance.
                // Keep Range when the nearest CSS pixel would not change.
                // For mixed runs with only the explicit length, recover a
                // stop only after a tab measured from the line's left edge.
                const resolved = align ?? layout?.align;
                const fromLeft = resolved === 'left' || resolved === 'start';
                if (!justify && step > 1 && (space || (match.index && fromLeft))) {
                    const base = (fromLeft ? origin.left : line.left) + textarea.styles.letterSpacing * scale;
                    const stop = match.index ? base + Math.ceil((left - base) / step) * step : line.left;
                    if (Math.floor(stop) === left && (!probe.mixedTabs || Math.round(stop) !== left)) left = stop;
                }
                runs.push(new TextBounds(match.text, new Bounds(left + dx, line.top + dy, rect.width, line.height)));
            }
        } else if (part.trim()) {
            runs.push(new TextBounds(part, line.add(dx, dy, 0, 0)));
        }
        start = end;
    }
    // A scrolled window can legitimately contain only blank lines.
    if (limit === boxes.length && (start !== value.length || (!first && !runs.length))) return;
    if (visible) return { probe, runs, words: visible };
    applyTextarea(probe, runs);
};

const applyTextarea = ({ textarea, matches }: TextareaProbe, runs: TextBounds[]) => {
    textarea.textBounds = runs;
    if (!matches) return;
    const box = textViewport(textarea);
    for (const other of matches) {
        const target = textViewport(other);
        const x = target.left - box.left;
        const y = target.top - box.top;
        other.textBounds = runs.map((run) => new TextBounds(run.text, run.bounds.add(x, y, 0, 0)));
    }
};

// WebKit preserves fractional positions for a whole text node, and
// rounds partial ranges. Split just the visible justified words after
// line finding. Keep every other piece of the paragraph in place.
const splitWords = ({ probe: { text: source, span }, runs, words }: TextareaWords) => {
    const value = source.data;
    let end = 0;
    const fragment = span.ownerDocument.createDocumentFragment();
    for (const word of words) {
        if (word.offset > end) fragment.append(value.slice(end, word.offset));
        const text = runs[word.run]!.text;
        word.node = fragment.appendChild(span.ownerDocument.createTextNode(text));
        end = word.offset + text.length;
    }
    if (end < value.length) fragment.append(value.slice(end));
    span.replaceChildren(fragment);
};

export const refineTextareaWords = (batch: TextareaWords[], range: Range): void => {
    try {
        measureWords(batch, range);
    } finally {
        for (const { probe, runs } of batch) applyTextarea(probe, runs);
    }
};

const MAX_WORDS_PER_BATCH = 4096;

const measureWords = (batch: TextareaWords[], range: Range): void => {
    for (let start = 0, end = 0; start < batch.length; start = end) {
        // Bound each write/read pass to one full editor's worth of
        // separately positioned glyphs. Keep the original range on failure.
        let count = 0;
        do {
            const next = batch[end++]!;
            count += next.words.length;
            splitWords(next);
        } while (end < batch.length && count + batch[end]!.words.length <= MAX_WORDS_PER_BATCH);
        for (let i = start; i < end; i++) {
            const { runs, words, probe } = batch[i]!;
            const units = textRectScale(probe.textarea.layoutZoom);
            for (const { node, run, left, top } of words) {
                if (!node) continue;
                range.setStart(node, 0);
                range.setEnd(node, node.length);
                const rect = Bounds.firstRect(range.getClientRects());
                const full = rect && pageRect(rect, units);
                if (full && Math.floor(full.left) === left && Math.abs(full.top - top) < 1) {
                    const { text, bounds } = runs[run]!;
                    runs[run] = new TextBounds(text, bounds.add(full.left - left, 0, 0, 0));
                }
            }
        }
        for (let i = start; i < end; i++) {
            const entry = batch[i]!;
            entry.probe.span.textContent = '';
            entry.words.length = 0;
        }
    }
};
