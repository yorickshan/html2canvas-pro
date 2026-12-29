import { fontComponents } from '../css/grouped/font-styles';
import type { CSSParsedDeclaration } from '../css';
import { TextBounds } from '../css/layout/text';
import { DIRECTION } from '../css/property-descriptors/direction';
import { DISPLAY } from '../css/property-descriptors/display';
import { computeLineHeight } from '../css/property-descriptors/line-height';
import { LIST_STYLE_TYPE } from '../css/property-descriptors/list-style-type';
import { isIdentWithValue } from '../css/syntax/parser';
import { contentBox } from '../render/box-sizing';
import { TextareaElementContainer } from './elements/textarea-element-container';
import { SelectElementContainer } from './elements/select-element-container';
import { FEATURES } from '../core/features';
import { isVerticalWritingMode } from '../css/property-descriptors/writing-mode';
import { MAX_PROBE_LENGTH } from './text-control';
import { isBlink, isWebKit } from '../core/paint-model';
import { disclosureZoom, hasInsideDisclosure, type ElementContainer } from './element-container';
import { effectiveZoom, layoutBounds, textRectScale } from './layout-zoom';
import { InputElementContainer } from './replaced-elements/input-element-container';
import {
    createTextareaProbe,
    readTextarea,
    resolveTabSizes,
    textareaKey,
    TextareaProbe,
    refineTextareaWords,
    type TextareaWords
} from './textarea-layout';

export interface LineMetrics {
    baseline: number;
    lineHeight: number;
    ascent?: number;
    /** Width reserved before the first text fragment, including the marker gap. */
    markerAdvance?: number;
    /** Center a natural line within each single-line editor at paint time. */
    centered?: boolean;
}

export type LineTarget = ElementContainer | { styles: CSSParsedDeclaration; runs: TextBounds[]; zoom?: number };

interface FieldProbe {
    box: HTMLElement;
    marker: HTMLElement;
    sample?: HTMLElement;
    rectScale: number;
    inset: number;
    centered: boolean;
    fields: ElementContainer[];
}

interface TextProbe {
    sample: HTMLElement;
    lines: { runs: TextBounds[]; from: number; to: number; emphasis: boolean }[];
}

interface EmphasisProbe {
    box: HTMLElement;
    sample: HTMLElement;
    targets: CSSParsedDeclaration[];
}

// Gecko can report "auto" even if the document language is implicit.
// A short line expands on the side with the mark, moving its centre
// away from the text. Never mutate the shared parsed position.
const readEmphasis = ({ box, sample, targets }: EmphasisProbe): void => {
    const line = box.getBoundingClientRect();
    const text = sample.getBoundingClientRect();
    if (!(text.height > 0 && line.height > text.height)) return;
    const over = text.top + text.height / 2 > line.top + line.height / 2;
    for (const styles of targets) styles.textEmphasisPosition = { over, right: true };
};

const MAX_PROBES = 128;

const probeLineHeight = (styles: CSSParsedDeclaration) =>
    isIdentWithValue(styles.lineHeight, 'normal')
        ? 'normal'
        : computeLineHeight(styles.lineHeight, styles.fontSize.number) + 'px';

// A larger first inline can move the baseline without changing the
// marker's own ascent. Include its strut in the shared row, keeping the
// original sample in the marker font. Never copy the child's content.
const leadingInline = (item: ElementContainer): CSSParsedDeclaration | undefined => {
    const child = item.elements[0];
    const { styles } = item;
    if (
        child?.styles.display !== DISPLAY.INLINE ||
        child.styles.fontSize.number <= styles.fontSize.number ||
        !child.textNodes.length ||
        item.textNodes.some((node) => node.textBounds.length) ||
        isVerticalWritingMode(styles.writingMode)
    )
        return;

    if (hasInsideDisclosure(item)) {
        // A wide marker can push the whole inline onto line two. Compare
        // the first fragment's line top with the parent strut's midpoint.
        // Explicit line heights can put the font box above its line.
        const first = child.textNodes[0]?.textBounds[0]?.bounds;
        const rect = first && item.layoutZoom ? layoutBounds(first, item.layoutZoom) : (first ?? child.bounds);
        const { lineHeight, fontSize } = child.styles;
        const leading = isIdentWithValue(lineHeight, 'normal')
            ? 0
            : (computeLineHeight(lineHeight, fontSize.number) - rect.height) / 2;
        const height = computeLineHeight(styles.lineHeight, styles.fontSize.number);
        if (height > 0 && rect.top - leading > contentBox(item).top + height / 2) {
            item.markerOnOwnLine = true;
            return;
        }
    }
    return child.styles;
};

const readMetrics = ({ box, marker, sample, rectScale, inset, centered, fields }: FieldProbe): void => {
    const rect = box.getBoundingClientRect();
    const anchor = marker.getBoundingClientRect().top;
    const baseline = anchor - rect.top - inset;
    if (!(rect.height > 0) || !Number.isFinite(baseline)) return;
    const metrics: LineMetrics = { baseline: baseline / rectScale, lineHeight: rect.height / rectScale };
    if (centered) metrics.centered = true;
    if (sample) {
        const text = sample.getBoundingClientRect();
        const ascent = anchor - text.top;
        if (ascent > 0 && ascent <= text.height) metrics.ascent = ascent / rectScale;
        const first = fields[0];
        if (first?.markerRun) {
            const advance = first.styles.direction === DIRECTION.RTL ? rect.right - text.right : text.left - rect.left;
            if (advance > 0 && advance < rect.width) metrics.markerAdvance = advance / rectScale;
        }
    }
    for (const field of fields) field.lineMetrics = metrics;
};

// An inline box keeps the primary metrics even when a DOM Range around
// its text expands. Only apply the measured difference to a matching line.
const alignText = ({ sample, lines }: TextProbe, range: Range): void => {
    range.selectNodeContents(sample);
    const text = range.getBoundingClientRect();
    const box = sample.getBoundingClientRect();
    const dy = box.top - text.top;
    if (!(dy >= 0 && box.height > 0 && box.height < text.height)) return;
    for (const { runs, from, to, emphasis } of lines) {
        // A deeper fallback can move the centre of the line without
        // moving its top. Only the emphasis marks need that centre.
        if (!dy && !emphasis) continue;
        for (let i = from; i < to; i++) {
            const run = runs[i]!;
            if (Math.abs(run.bounds.height - text.height) < 0.1) {
                const aligned = new TextBounds(run.text, run.bounds.add(0, dy, 0, box.height - text.height));
                if (run.emphasis) aligned.emphasis = run.emphasis;
                runs[i] = aligned;
            }
        }
    }
};

// Canvas font bounds can miss native control leading and differ from the
// DOM ascent by an entire CSS pixel on high-density screens.
// A zero-height inline block sits exactly on the line's alphabetic baseline.
// Batch reads in the cloned document, with one probe per distinct geometry.
// Passwords always use a fixed sample. Measure multiline text and
// fallback glyphs as inert text nodes.
export const measureLineBoxes = (doc: Document, fields: readonly LineTarget[]): void => {
    if (!doc.body) return;
    const host = doc.createElement('div');
    if (!host.attachShadow) return;
    host.style.cssText =
        'position:fixed!important;top:0!important;left:0!important;visibility:hidden!important;' +
        'width:0!important;height:0!important;contain:strict!important;pointer-events:none!important';
    // Body zoom already contributes to each measured run's effective zoom.
    const inherited = effectiveZoom(doc.body);
    if (inherited > 0 && inherited !== 1) host.style.setProperty('zoom', String(1 / inherited), 'important');
    let root: ShadowRoot;
    try {
        root = host.attachShadow({ mode: 'closed' });
    } catch {
        return;
    }
    const probes = new Map<string, FieldProbe | TextProbe | TextareaProbe | EmphasisProbe>();
    let range: Range | null | undefined;
    let textareaRoot: HTMLDivElement | undefined;
    let pixelTabs: HTMLElement[] | undefined;
    const measure = () => {
        let words: TextareaWords[] | undefined;
        let lineLengths: Map<number, number> | undefined;
        try {
            doc.body.appendChild(host);
            if (pixelTabs) resolveTabSizes(doc, pixelTabs);
            for (const probe of probes.values()) {
                try {
                    if ('targets' in probe) readEmphasis(probe);
                    else if ('fields' in probe) readMetrics(probe);
                    else if (range !== null) {
                        range ??= doc.createRange();
                        if ('textarea' in probe) {
                            const visible = readTextarea(probe, range, (lineLengths ??= new Map()));
                            if (visible) (words ??= []).push(visible);
                        } else alignText(probe, range);
                    }
                } catch {
                    // Range may be unavailable independently of element
                    // geometry. Other fields can still use their own probes.
                    if (!('fields' in probe) && !range) range = null;
                }
            }
            if (words && range) refineTextareaWords(words, range);
        } catch {
            // Native metrics are optional. Fields without them use the
            // canvas metrics available at draw time.
        } finally {
            host.remove();
            root.textContent = '';
            textareaRoot = undefined;
            pixelTabs = undefined;
            probes.clear();
        }
    };

    const queueEmphasis = (styles: CSSParsedDeclaration) => {
        const key = JSON.stringify(['emphasis', styles.language]);
        const existing = probes.get(key);
        if (existing && 'targets' in existing) {
            existing.targets.push(styles);
            return;
        }
        if (probes.size === MAX_PROBES) measure();
        const box = doc.createElement('div');
        if (styles.language !== undefined) box.lang = styles.language;
        box.style.cssText = 'position:absolute;top:0;left:0;width:64px;font:32px/1px serif';
        const sample = box.appendChild(doc.createElement('span'));
        sample.style.cssText = 'text-emphasis:dot;text-emphasis-position:auto';
        sample.textContent = 'T';
        root.appendChild(box);
        probes.set(key, { box, sample, targets: [styles] });
    };

    const queueText = (
        font: string,
        runs: TextBounds[],
        { language, textEmphasisStyle }: CSSParsedDeclaration,
        zoom = 1
    ) => {
        for (let from = 0, to = 0; from < runs.length; from = to) {
            const { top, height } = runs[from]!.bounds;
            let value = runs[to++]!.text;
            while (to < runs.length && runs[to]!.bounds.top === top && runs[to]!.bounds.height === height) {
                value += runs[to++]!.text;
            }
            if (!/[\u0100-\uffff]/.test(value)) continue;
            const line = { runs, from, to, emphasis: !!textEmphasisStyle };
            const key = JSON.stringify(['text', zoom, language, font, value]);
            const existing = probes.get(key);
            if (existing && 'lines' in existing) {
                existing.lines.push(line);
                continue;
            }
            if (probes.size === MAX_PROBES) measure();
            const row = doc.createElement('div');
            if (language !== undefined) row.lang = language;
            row.style.cssText = 'position:absolute;top:0;left:0;white-space:nowrap';
            row.style.font = font;
            if (zoom !== 1) row.style.zoom = String(zoom);
            const sample = row.appendChild(doc.createElement('span'));
            sample.textContent = value;
            root.appendChild(row);
            probes.set(key, { sample, lines: [line] });
        }
    };
    for (const field of fields) {
        const { styles } = field;
        const font = 'markerFont' in field && field.markerFont ? field.markerFont : fontComponents(styles)[0];
        if ('runs' in field) {
            if (styles.textEmphasisStyle && styles.textEmphasisPosition?.auto) queueEmphasis(styles);
            queueText(font, field.runs, styles, field.zoom);
            continue;
        }
        const { bounds } = field;
        const select = field instanceof SelectElementContainer;
        const inputBox = select || field instanceof InputElementContainer;
        const list = !inputBox && !(field instanceof TextareaElementContainer);
        // With snapped line boxes WebKit rounds the external input
        // baseline down, but centers the editor on the device grid.
        // Measure its natural line once, independently of control size.
        const centered =
            field instanceof InputElementContainer &&
            isWebKit() &&
            field.value.length <= MAX_PROBE_LENGTH &&
            /^(?:text|email|number|search|url|tel)$/.test(field.type) &&
            !isVerticalWritingMode(styles.writingMode) &&
            FEATURES.SNAPS_LINE_BOXES;
        const editorText = centered && /[\u0100-\uffff]/.test(field.value) ? field.value : 'Mg';
        const lineHeight = centered ? 'normal' : probeLineHeight(styles);
        if (field instanceof TextareaElementContainer && field.layout && range !== null) {
            const key = textareaKey(field, font, lineHeight);
            const shared = probes.get(key);
            if (shared && 'textarea' in shared) (shared.matches ??= []).push(field);
            else {
                if (probes.size === MAX_PROBES) measure();
                const probe = createTextareaProbe(doc, field, font, lineHeight);
                // The closed shadow tree keeps page rules out. Reset inherited
                // styles once per batch. Expanding 'all' for every row is
                // expensive in WebKit, even before measuring any text.
                if (!textareaRoot) {
                    textareaRoot = root.appendChild(doc.createElement('div'));
                    textareaRoot.style.cssText = 'all:initial;position:absolute;visibility:hidden;top:0;left:0';
                }
                textareaRoot.appendChild(probe.row);
                const tab = probe.row.style.tabSize;
                if (tab?.endsWith('px') && parseFloat(tab) > 0 && probe.text.data.includes('\t'))
                    (pixelTabs ??= []).push(probe.row);
                probes.set(key, probe);
            }
        }
        const content = inputBox && !centered ? contentBox(field) : null;
        const top = content ? content.top - bounds.top : 0;
        const height = content ? bounds.height : 0;
        const bottom = content ? height - content.height - top : 0;
        // Gecko and WebKit can give the disclosure glyph a different
        // ascent from the item's text. Include it in the shared line
        // probe without changing the text font or measuring each item.
        const aligned = !!field.markerRun;
        const legacy = aligned && field.summaryMarker !== undefined;
        const disclosure = aligned
            ? !legacy
            : list &&
              (styles.listStyleType === LIST_STYLE_TYPE.DISCLOSURE_OPEN ||
                  styles.listStyleType === LIST_STYLE_TYPE.DISCLOSURE_CLOSED) &&
              field.markerText === undefined &&
              !isBlink() &&
              !isVerticalWritingMode(styles.writingMode);
        let kind: string;
        if (select) kind = field.nativeMenu ? 'menu' : 'select';
        else if (inputBox) kind = 'input';
        else if (!list) kind = 'textarea';
        else if (aligned)
            kind = `${legacy ? 'summary' : 'inside'}-${field.summaryMarker ?? styles.listStyleType}-${styles.direction}`;
        else kind = disclosure ? 'disclosure' : 'marker';
        // Measure disclosure ascents at the displayed size. Dividing
        // the result back to layout units preserves fractional ascents.
        // Textareas only need this probe on Blink with unscaled rects.
        const probeZoom =
            field instanceof TextareaElementContainer && field.layout && field.layoutZoom && isBlink()
                ? textRectScale(field.layoutZoom)
                : (list && disclosureZoom(field)?.scale) || 1;
        const inline = list ? leadingInline(field) : undefined;
        const strut = inline && ([fontComponents(inline)[0], probeLineHeight(inline)] as const);
        const key = centered
            ? JSON.stringify(['editor', styles.language, font, editorText])
            : JSON.stringify([kind, height, top, bottom, lineHeight, styles.language, font, probeZoom, strut]);
        const existing = probes.get(key);
        if (existing && 'fields' in existing) {
            existing.fields.push(field);
            continue;
        }
        if (probes.size === MAX_PROBES) measure();

        const row = doc.createElement(legacy ? 'summary' : 'div');
        if (styles.language !== undefined) row.lang = styles.language;
        row.style.cssText = 'position:absolute;top:0;left:0;width:400px;font-size:0;line-height:0;white-space:nowrap';
        const marker = doc.createElement('span');
        marker.style.cssText = 'display:inline-block;vertical-align:baseline;width:0;height:0;line-height:0';
        let box: HTMLElement = row;
        let sample: HTMLElement | undefined;
        if (probeZoom !== 1) row.style.zoom = String(probeZoom);
        if (list || probeZoom !== 1) {
            sample = doc.createElement('span');
            sample.textContent = 'Mg';
            row.appendChild(sample);
            if (strut) {
                const span = row.appendChild(doc.createElement('span'));
                span.style.font = strut[0];
                span.style.lineHeight = strut[1];
                // Two adjacent Latin samples form one LTR run even in an
                // RTL list. Keep the strut out of the measured marker gap.
                span.textContent = aligned ? '\u00a0' : 'Mg';
            }
        } else if (centered || !inputBox) {
            row.textContent = editorText;
        } else {
            // A select has its own internal line box, even with
            // appearance:none. Empty controls can use a different baseline.
            if (select) {
                box = doc.createElement('select');
                box.appendChild(doc.createElement('option')).text = 'Mg';
            } else {
                const input = doc.createElement('input');
                input.value = 'Mg';
                box = input;
            }
            box.style.cssText = `display:inline-block;vertical-align:baseline;box-sizing:border-box;border:0;
                width:100px;height:${height}px;padding:${top}px 0 ${bottom}px`;
            if (select && !field.nativeMenu) box.style.appearance = 'none';
            if (select && field.nativeMenu && isWebKit()) {
                // WebKit resets padding on a themed menu. Preserve the
                // measured vertical insets as borders on the probe.
                box.style.padding = '0';
                box.style.borderTop = top + 'px solid';
                box.style.borderBottom = bottom + 'px solid';
            }
            row.appendChild(box);
        }
        box.style.font = font;
        box.style.lineHeight = lineHeight;
        if (disclosure) {
            box.style.display = 'list-item';
            box.style.listStyle =
                aligned && styles.listStyleType === LIST_STYLE_TYPE.DISCLOSURE_OPEN
                    ? 'inside disclosure-open'
                    : 'inside disclosure-closed';
        }
        if (aligned) {
            // Measure at inline-start. The item's own alignment is already
            // reflected in its text rectangle. Early WebKit needs a real
            // details host for the private triangle to occupy any space.
            box.style.direction = styles.direction === DIRECTION.RTL ? 'rtl' : 'ltr';
            box.style.textAlign = 'start';
        }
        row.appendChild(marker);
        if (legacy) root.appendChild(doc.createElement('details')).appendChild(row);
        else root.appendChild(row);
        const rectScale = probeZoom !== 1 && !FEATURES.UNSCALED_ZOOM_RECTS ? probeZoom : 1;
        probes.set(key, { box, marker, sample, rectScale, centered, inset: top, fields: [field] });
    }
    if (probes.size) measure();
};
