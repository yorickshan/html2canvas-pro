import type { CSSParsedDeclaration } from '../index';
import { isDimensionToken } from '../syntax/parser';
import { isBlink, isWebKit } from '../../core/paint-model';

/**
 * Read-only grouped accessor for font/text-related CSS properties.
 *
 * Convenience accessors only — the render pipeline reads the top-level
 * parsed fields directly. Some underlying properties are parsed but not
 * rendered; see docs/features.md "Known unsupported CSS features".
 */
export class FontStyles {
    constructor(private readonly styles: CSSParsedDeclaration) {}

    get family() {
        return this.styles.fontFamily;
    }
    get size() {
        return this.styles.fontSize;
    }
    get style() {
        return this.styles.fontStyle;
    }
    get variant() {
        return this.styles.fontVariant;
    }
    get weight() {
        return this.styles.fontWeight;
    }
    get ligatures() {
        return this.styles.fontVariantLigatures;
    }

    get color() {
        return this.styles.color;
    }
    get letterSpacing() {
        return this.styles.letterSpacing;
    }
    get lineHeight() {
        return this.styles.lineHeight;
    }
    get textAlign() {
        return this.styles.textAlign;
    }
    get textTransform() {
        return this.styles.textTransform;
    }
    get textOverflow() {
        return this.styles.textOverflow;
    }
    get textShadow() {
        return this.styles.textShadow;
    }
    get textDecorationColor() {
        return this.styles.textDecorationColor;
    }
    get textDecorationLine() {
        return this.styles.textDecorationLine;
    }
    get textDecorationStyle() {
        return this.styles.textDecorationStyle;
    }
    get textDecorationThickness() {
        return this.styles.textDecorationThickness;
    }
    get textUnderlineOffset() {
        return this.styles.textUnderlineOffset;
    }
    get wordBreak() {
        return this.styles.wordBreak;
    }
    get lineBreak() {
        return this.styles.lineBreak;
    }
    get overflowWrap() {
        return this.styles.overflowWrap;
    }
    get writingMode() {
        return this.styles.writingMode;
    }
    get direction() {
        return this.styles.direction;
    }

    get webkitTextStrokeColor() {
        return this.styles.webkitTextStrokeColor;
    }
    get webkitTextStrokeWidth() {
        return this.styles.webkitTextStrokeWidth;
    }
    get webkitLineClamp() {
        return this.styles.webkitLineClamp;
    }

    get paintOrder() {
        return this.styles.paintOrder;
    }
}

type FontSettings = Pick<CSSParsedDeclaration, 'fontKerning' | 'language' | 'canvasTextRendering'>;

export type CanvasFontStyle = FontSettings &
    Pick<CSSParsedDeclaration, 'fontFamily' | 'fontWeight' | 'fontSize' | 'fontStyle' | 'fontVariant' | 'direction'>;

// The DOM baseline probe and the canvas must resolve the same typeface.
export const fontComponents = (styles: CanvasFontStyle): [string, string, string] => {
    const fontVariant = styles.fontVariant
        .filter((variant) => variant === 'normal' || variant === 'small-caps')
        .join('');
    const fontFamily = styles.fontFamily.join(', ');
    const fontSize = isDimensionToken(styles.fontSize)
        ? `${styles.fontSize.number}${styles.fontSize.unit}`
        : `${styles.fontSize.number}px`;

    return [[styles.fontStyle, fontVariant, styles.fontWeight, fontSize, fontFamily].join(' '), fontFamily, fontSize];
};

// Earlier Blink and WebKit resolve generic faces from the canvas's computed
// language. Only a private canvas may be bound, and only inside the clone.
// One slot per capture also bounds retention across nested masks and layers.
export class CanvasLanguage {
    private root?: ShadowRoot;
    private bound?: { canvas: HTMLCanvasElement; owner: Document; original: string | null };
    constructor(private readonly doc: Document) {}

    select(canvas: HTMLCanvasElement, language: string): void {
        if (this.bound?.canvas !== canvas || language === 'inherit') this.release();
        if (language === 'inherit' || !this.doc.body) return;
        if (!this.bound) {
            if (canvas.parentNode) return;
            if (!this.root) {
                const host = this.doc.createElement('div');
                host.style.cssText =
                    'all:initial!important;position:fixed!important;inset:0 auto auto 0!important;width:0!important;height:0!important;visibility:hidden!important;contain:strict!important';
                try {
                    this.root = host.attachShadow({ mode: 'closed' });
                } catch {
                    return;
                }
            }
            this.bound = { canvas, owner: canvas.ownerDocument, original: canvas.getAttribute('lang') };
            this.doc.body.appendChild(this.root.host);
            this.root.appendChild(canvas);
        }
        if (canvas.getAttribute('lang') !== language) canvas.lang = language;
    }

    release(): void {
        if (!this.bound) return;
        const { canvas, owner, original } = this.bound;
        this.bound = undefined;
        canvas.remove();
        this.root!.host.remove();
        if (original === null) canvas.removeAttribute('lang');
        else canvas.lang = original;
        if (owner !== canvas.ownerDocument) owner.adoptNode(canvas);
    }
}

// Use the same shaping when checking an advance and painting it. Blink
// can kern across spaces in layout while Canvas "auto" shapes each word.
export const setCanvasFont = (
    ctx: CanvasRenderingContext2D,
    font: string,
    { fontKerning: kerning, language = 'inherit', canvasTextRendering }: FontSettings,
    languages?: CanvasLanguage
): void => {
    // Set the language before resolving the font, including an explicit reset.
    if ('lang' in ctx) {
        if (ctx.lang !== language) ctx.lang = language;
    } else if (languages && (isBlink() || isWebKit()))
        languages.select((ctx as CanvasRenderingContext2D).canvas, language);
    if (canvasTextRendering && ctx.textRendering && ctx.textRendering !== canvasTextRendering)
        ctx.textRendering = canvasTextRendering;
    ctx.font = font;
    if (typeof ctx.fontKerning !== 'string') return;
    const mode = kerning === 'none' || kerning === 'normal' ? kerning : isBlink() ? 'normal' : 'auto';
    if (ctx.fontKerning !== mode) ctx.fontKerning = mode;
};
