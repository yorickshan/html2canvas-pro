import { ElementContainerOptions, computedStyle } from '../element-container';
import { controlLastAlign, MAX_PROBE_LENGTH, TextControlContainer } from '../text-control';
import { Context } from '../../core/context';
import { parse } from '../../css/parse';
import { textAlign, TEXT_ALIGN } from '../../css/property-descriptors/text-align';
import { TextBounds } from '../../css/layout/text';
import { isVerticalWritingMode } from '../../css/property-descriptors/writing-mode';
import { computeLineHeight } from '../../css/property-descriptors/line-height';
import { WHITE_SPACE } from '../../css/property-descriptors/white-space';
import { isWebKit } from '../../core/paint-model';
import { usedBorderWidth } from '../../render/box-sizing';

interface ParagraphSample {
    text: string;
    scrollTop: number;
    more: boolean;
}

// A fixed line height and the editable's scroll extent can establish
// a one-to-one mapping of hard breaks to lines. A single soft wrap
// invalidates it. Count offsets without allocating an array of lines.
const paragraphStart = (value: string, first: number, height: number, extent: number): number => {
    let start = 0;
    let lines = 1;
    for (let i = value.indexOf('\n'); i !== -1; i = value.indexOf('\n', i + 1)) {
        if (lines === first) start = i + 1;
        lines++;
    }
    return Math.abs(extent - lines * height) <= 0.5 ? start : 0;
};

const sampleParagraphs = (
    area: TextareaElementContainer,
    element: HTMLTextAreaElement,
    computed: CSSStyleDeclaration
): ParagraphSample | undefined => {
    const { styles, value } = area;
    if (styles.whiteSpace !== WHITE_SPACE.PRE && styles.whiteSpace !== WHITE_SPACE.PRE_WRAP) return;
    const size = styles.fontSize.number;
    const height = computeLineHeight(styles.lineHeight, size);
    let { scrollTop } = area;
    let start = 0;
    const first = Math.floor((scrollTop - 4 * size) / height) - 6;
    if (
        first > 0 &&
        height >= 1 &&
        Number.isInteger(height) &&
        computed.lineHeight !== 'normal' &&
        !parseFloat(area.textIndent)
    ) {
        if (!value.includes('\t')) return;
        const extent = element.scrollHeight - parseFloat(computed.paddingTop) - parseFloat(computed.paddingBottom);
        start = paragraphStart(value, first, height, extent);
        if (start) scrollTop -= first * height;
    }
    const window = value.slice(start, start + MAX_PROBE_LENGTH);
    if (!window.includes('\t')) return;
    // Only the end of a complete paragraph can safely bound the probe.
    // Recheck the actual window and glyph margins after layout.
    const bottom = area.bounds.height + scrollTop + 4 * size;
    const lines = Math.ceil(bottom / Math.max(1, height)) + 6;
    let end = 0;
    for (let i = 0; i < lines; i++) {
        const next = window.indexOf('\n', end);
        if (next < 0) {
            if (start + window.length === value.length) end = window.length;
            break;
        }
        end = next + 1;
    }
    const text = window.slice(0, end);
    if (text.includes('\t')) return { text, scrollTop, more: start + end < value.length };
};

export class TextareaElementContainer extends TextControlContainer {
    readonly scrollTop: number;
    declare readonly layout?: { align: string; alignLast?: string; tabSize: string; lineBreak: string; bidi: boolean };
    declare readonly sample?: ParagraphSample;
    declare readonly lastAlign?: TEXT_ALIGN;
    declare textBounds?: TextBounds[];

    constructor(context: Context, element: HTMLTextAreaElement, options: ElementContainerOptions = {}) {
        const computed = computedStyle(context, element, options);
        super(context, element, options, computed);
        this.scrollTop = element.scrollTop;
        if (isVerticalWritingMode(this.styles.writingMode)) return;
        // An explicit last line can make the shorthand unserializable.
        const align = computed.textAlign || computed.getPropertyValue?.('text-align-all');
        if (align === 'justify') this.styles.textAlign = TEXT_ALIGN.JUSTIFY;
        else if (!computed.textAlign && align) this.styles.textAlign = parse(context, textAlign, align);
        const last = computed.textAlignLast;
        const alignLast = last && last !== 'auto' ? last : undefined;
        if (alignLast || align === 'justify')
            this.lastAlign = controlLastAlign(context, computed, this.styles.textAlign, last);
        if (this.value.length > MAX_PROBE_LENGTH) {
            const sample = sampleParagraphs(this, element, computed);
            if (!sample) return;
            this.sample = sample;
        }
        const value = this.sample?.text ?? this.value;
        // Short, plain left-aligned lines can use the same streaming layout
        // as large editors. Limit the amount of text held by each DOM probe.
        if (
            alignLast ||
            this.styles.letterSpacing ||
            !/^[\w \n]+$/.test(value) ||
            !['start', 'left'].includes(align) ||
            computed.direction === 'rtl'
        ) {
            this.layout = {
                align,
                alignLast,
                tabSize: computed.tabSize,
                lineBreak: computed.lineBreak,
                bidi: !isWebKit() && /[\u0590-\u08ff]/.test(value)
            };
        }
    }

    // Measure wrapping and the padding clip against the same inset as
    // the border. The editor uses the view's density even if the capture
    // will later be rendered at a different resolution.
    adjustZoomedBorder(scale: number): void {
        if (!this.layout || !isWebKit()) return;
        const grid = (this.context.config.window.devicePixelRatio || 1) * scale;
        const { styles } = this;
        styles.borderTopWidth = usedBorderWidth(styles.borderTopWidth, grid);
        styles.borderRightWidth = usedBorderWidth(styles.borderRightWidth, grid);
        styles.borderBottomWidth = usedBorderWidth(styles.borderBottomWidth, grid);
        styles.borderLeftWidth = usedBorderWidth(styles.borderLeftWidth, grid);
    }
}
