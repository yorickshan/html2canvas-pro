import { CSSParsedDeclaration } from '../css/index';
import { TEXT_TRANSFORM } from '../css/property-descriptors/text-transform';
import { getSegmenter, parseTextBounds, TextBounds, type TextMeasurement } from '../css/layout/text';
import { Context } from '../core/context';
import { isBlink, isGecko } from '../core/paint-model';
import { containingShadowRoot } from './node-type-guards';

// closest() stops at a shadow boundary. Captures and listbox rows can
// start below the element that supplies the inherited language.
export const elementLanguage = (element: Element): string | undefined => {
    let current: Element | undefined = element;
    while (current) {
        const language = current.closest('[lang]')?.getAttribute('lang');
        if (language != null) return language;
        current = containingShadowRoot(current)?.host;
    }
    return undefined;
};

export class TextContainer {
    text: string;
    // Preserve the measured page coordinates, including CSS zoom. Font
    // selection and baseline rounding happen at the displayed font size.
    textBounds: TextBounds[];

    constructor(context: Context, node: Text, styles: CSSParsedDeclaration, measurement?: TextMeasurement, scale = 1) {
        const original = node.data;
        this.text = displayText(original, styles);
        if (this.text.length === original.length) {
            this.textBounds = parseTextBounds(context, this.text, styles, node, measurement, scale);
            return;
        }
        // Range offsets are in the transformed string (e.g. ß becomes SS).
        // Keep the change local to measurement, including on retained clones.
        try {
            node.data = this.text;
            this.textBounds = parseTextBounds(context, this.text, styles, node, measurement, scale);
        } finally {
            node.data = original;
        }
    }
}

// Never pass masked input to the layout probes, renderer or text shadows
// as cleartext. Blink paints one mark per grapheme. Other desktop engines
// paint one per UTF-16 code unit, including surrogate pairs.
export const maskText = (text: string, mark: string): string => {
    if (!isBlink() || !/[^\x00-\x7f]/.test(text)) return mark.repeat(text.length);
    let count = 0;
    for (const _ of getSegmenter('grapheme').segment(text)) count++;
    return mark.repeat(count);
};

export const displayText = (
    text: string,
    styles: Pick<CSSParsedDeclaration, 'textTransform' | 'textMask'>,
    mask = styles.textMask
): string => {
    if (mask && isGecko()) return maskText(text, mask);
    const value = transformText(text, styles.textTransform);
    return mask ? maskText(value, mask) : value;
};

const transformText = (text: string, transform: TEXT_TRANSFORM): string => {
    switch (transform) {
        case TEXT_TRANSFORM.LOWERCASE:
            return text.toLowerCase();
        case TEXT_TRANSFORM.CAPITALIZE:
            return text.replace(CAPITALIZE, capitalize);
        case TEXT_TRANSFORM.UPPERCASE:
            return text.toUpperCase();
        default:
            return text;
    }
};

const CAPITALIZE = /(^|\s|:|-|\(|\))([a-z])/g;

const capitalize = (m: string, p1: string, p2: string) => {
    if (m.length > 0) {
        return p1 + p2.toUpperCase();
    }

    return m;
};
