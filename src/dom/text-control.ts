import { Context } from '../core/context';
import { isBlink } from '../core/paint-model';
import type { CSSParsedDeclaration } from '../css';
import { canvasTextRendering, parse } from '../css/parse';
import { color } from '../css/property-descriptors/color';
import { fontFamily } from '../css/property-descriptors/font-family';
import { fontSize } from '../css/property-descriptors/font-size';
import { fontStyle } from '../css/property-descriptors/font-style';
import { fontVariant } from '../css/property-descriptors/font-variant';
import { fontWeight } from '../css/property-descriptors/font-weight';
import { letterSpacing } from '../css/property-descriptors/letter-spacing';
import { lineHeight } from '../css/property-descriptors/line-height';
import { textAlign, TEXT_ALIGN } from '../css/property-descriptors/text-align';
import { textTransform } from '../css/property-descriptors/text-transform';
import { ElementContainer, ElementContainerOptions, computedStyle } from './element-container';
import { displayText, maskText } from './text-container';

export const MAX_PROBE_LENGTH = 4096;
export const PASSWORD = 'password';
export const PLACEHOLDER_COLOR = 0x757575ff;

// Single-line controls paint a last line. A justified paragraph with
// automatic last-line alignment starts at its logical inline edge.
export const controlLastAlign = (
    context: Context,
    computed: CSSStyleDeclaration,
    align: TEXT_ALIGN,
    last = computed.textAlignLast
): TEXT_ALIGN => {
    if (computed.writingMode && computed.writingMode !== 'horizontal-tb') return align;
    if (last && last !== 'auto') {
        return last === 'justify' ? TEXT_ALIGN.JUSTIFY : parse(context, textAlign, last);
    }
    return align === TEXT_ALIGN.JUSTIFY || computed.textAlign === 'justify' ? TEXT_ALIGN.START : align;
};

// Only text properties belong to ::placeholder. In particular its opacity
// must not fade the control's background or create a stacking context.
const applyPlaceholder = (context: Context, field: Element, styles: CSSParsedDeclaration): void => {
    styles.webkitTextFillColor = PLACEHOLDER_COLOR;
    if (typeof CSS === 'undefined' || !CSS.supports?.('selector(::placeholder)')) return;
    try {
        const hint = context.config.window.getComputedStyle(field, '::placeholder');
        if (!hint?.color) return;
        const fill = parse<number>(context, color, hint.webkitTextFillColor || hint.color);
        const opacity = hint.visibility === 'hidden' ? 0 : Number(hint.opacity || '1');
        styles.webkitTextFillColor = ((fill & 0xffffff00) | Math.round((fill & 255) * opacity)) >>> 0;
        styles.fontFamily = parse(context, fontFamily, hint.fontFamily);
        styles.fontKerning = hint.fontKerning || styles.fontKerning;
        styles.canvasTextRendering = canvasTextRendering(hint);
        styles.wordSpacing = hint.wordSpacing || styles.wordSpacing;
        styles.fontSize = parse(context, fontSize, hint.fontSize);
        styles.fontStyle = parse(context, fontStyle, hint.fontStyle);
        styles.fontVariant = parse(context, fontVariant, hint.fontVariant);
        styles.fontWeight = parse(context, fontWeight, hint.fontWeight);
        styles.letterSpacing = parse(context, letterSpacing, hint.letterSpacing);
        styles.lineHeight = parse(context, lineHeight, hint.lineHeight);
        styles.textTransform = parse(context, textTransform, hint.textTransform);
    } catch {
        // A host can support the selector but deny pseudo-element style reads.
    }
};

export abstract class TextControlContainer extends ElementContainer {
    readonly value: string;
    readonly isPlaceholder: boolean;
    readonly scrollLeft: number;
    readonly textIndent: string;

    constructor(
        context: Context,
        field: HTMLInputElement | HTMLTextAreaElement,
        options: ElementContainerOptions,
        computed = computedStyle(context, field, options)
    ) {
        super(context, field, options, computed);
        this.scrollLeft = field.scrollLeft;
        const value = field.value;
        // A placeholder is never a fallback label for a button.
        this.isPlaceholder =
            !value &&
            !!field.placeholder &&
            /^(?:textarea|text|search|password|email|tel|url|number)$/.test(field.type);
        this.textIndent = computed.textIndent;
        if (field.type !== 'textarea')
            this.styles.textAlign = controlLastAlign(context, computed, this.styles.textAlign);
        if (this.isPlaceholder) {
            applyPlaceholder(context, field, this.styles);
            this.value = displayText(field.placeholder, this.styles, '');
        } else if (field.type === PASSWORD) {
            this.value = maskText(value, '•');
        } else if (this.styles.textMask && field.type === 'textarea' && isBlink()) {
            // Blink preserves the editable's paragraph boundaries.
            this.value = value
                .split('\n')
                .map((line) => displayText(line, this.styles))
                .join('\n');
        } else {
            this.value = displayText(value, this.styles);
        }
    }
}
