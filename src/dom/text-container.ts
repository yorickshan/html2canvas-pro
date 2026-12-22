import { CSSParsedDeclaration } from '../css/index';
import { TEXT_TRANSFORM } from '../css/property-descriptors/text-transform';
import { parseTextBounds, TextBounds } from '../css/layout/text';
import { Context } from '../core/context';

export class TextContainer {
    text: string;
    textBounds: TextBounds[];

    constructor(context: Context, node: Text, styles: CSSParsedDeclaration) {
        const original = node.data;
        this.text = transform(original, styles.textTransform);
        if (this.text.length === original.length) {
            this.textBounds = parseTextBounds(context, this.text, styles, node);
            return;
        }
        // Range offsets are in the transformed string (e.g. ß becomes SS).
        // Keep the change local to measurement, including on retained clones.
        try {
            node.data = this.text;
            this.textBounds = parseTextBounds(context, this.text, styles, node);
        } finally {
            node.data = original;
        }
    }
}

const transform = (text: string, transform: TEXT_TRANSFORM) => {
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
