import { FEATURES } from '../core/features';
import { isBlink, isWebKit, paintModel } from '../core/paint-model';
import type { CSSParsedDeclaration } from '../css';
import { BORDER_STYLE, isReliefStyle } from '../css/property-descriptors/border-style';
import type { Color } from '../css/types/color';
import type { ElementContainer } from './element-container';
import { DOMNormalizer } from './dom-normalizer';
import { isButtonElement, isInputElement, isListBox, isSelectElement, isTextareaElement } from './node-type-guards';

export const darkControlScheme = (computed: CSSStyleDeclaration, view: Window | null): boolean => {
    const scheme = computed.colorScheme || '';
    return (
        scheme.includes('dark') &&
        (!scheme.includes('light') || !!view?.matchMedia?.('(prefers-color-scheme:dark)').matches)
    );
};

export interface ToggleFace {
    shadow?: Color;
    highlight?: Color;
    trimRight: number;
    trimTop: number;
    /** Width of the visible part of the large radio's theme image. */
    limit?: number;
}

export interface ControlFrame {
    border: Color;
    fill: Color;
    radius?: number;
    inset?: number;
    search?: true;
    /** Bottom edge of a vertical gradient across a solid frame. */
    end?: Color;
    toggle?: ToggleFace;
    base?: { color: Color; inset: number };
}

type Theme = { border: Color; fill?: Color; search?: boolean } | { frame: ControlFrame };

const adwaitaBorder = (dark: boolean, disabled: boolean): Color =>
    dark ? (disabled ? 0xffffff19 : 0xffffff32) : disabled ? 0x00000019 : 0x00000032;

export const adwaitaButton = (dark: boolean, disabled: boolean): ControlFrame => ({
    border: adwaitaBorder(dark, disabled),
    fill: dark ? (disabled ? 0x34343480 : 0x343434ff) : disabled ? 0xf4f4f480 : 0xf4f4f4ff
});

const adwaitaTheme = (
    field: HTMLElement,
    styles: CSSParsedDeclaration,
    computed: CSSStyleDeclaration,
    button: boolean
): Theme | undefined => {
    const { backgroundColor: face, borderTopColor: edge } = styles;
    const disabled = field.matches(':disabled');
    const list = isSelectElement(field) && isListBox(field);
    if (button || (isSelectElement(field) && !list)) {
        if (button && (edge !== 0xc0c0c0ff || face !== edge)) return;
        return { frame: adwaitaButton(darkControlScheme(computed, field.ownerDocument.defaultView), disabled) };
    }
    const dark = face === 0x1e1e1eff;
    if (!dark && face !== 0xffffffff) return;
    const area = isTextareaElement(field);
    if (!area && edge !== 0x808080ff) return;
    if (list) return { frame: { fill: dark ? 0x252525ff : face, border: dark ? 0x343434ff : 0xe6e6e6ff } };
    const border = adwaitaBorder(dark, disabled);
    const fill = dark ? 0x2d2d2dff : face;
    if (isInputElement(field) && field.type === 'search')
        return { frame: { fill: disabled ? (dark ? 0x2d2d2d80 : 0xffffff80) : fill, border } };
    // Under a translucent rim the UA background starts one device pixel
    // inside the outer edge. A 1x textarea paints it to the border box.
    const density = field.ownerDocument.defaultView?.devicePixelRatio || 1;
    const base = density > 1 ? { color: face, inset: 1 / density } : area ? { color: face, inset: 0 } : undefined;
    return { frame: { fill: disabled && dark ? 0x252525ff : fill, border, base } };
};

// Theme painting can be suppressed by author CSS even when appearance
// still computes to auto. Only recognise the common UA palettes. Disabled
// fills are effective colours measured over black and white backdrops.
const controlTheme = (field: HTMLElement, styles: CSSParsedDeclaration, button: boolean): Theme | undefined => {
    const { backgroundColor: face, borderTopColor: edge } = styles;
    switch (paintModel()) {
        case 'gecko': {
            const select = isSelectElement(field) && !isListBox(field);
            const background = button || select ? 0xe9e9edff : 0xffffffff;
            if ((edge === 0x817f84ff && face === background) || (edge === 0x949297ff && face === 0x2b2a33ff))
                return { border: edge };
            if ((edge === 0x817f84ff || edge === 0x949297ff) && field.matches(':disabled')) {
                return {
                    border: ((edge & 0xffffff00) | 56) >>> 0,
                    fill: select && face === 0xffffff80 ? 0xe9e9ed80 : face
                };
            }
            return;
        }
        case 'webkit': {
            const dark = face === 0x1e1e1eff;
            if (button || (!dark && face !== 0xffffffff)) return;
            const disabled = field.matches(':disabled');
            if (isInputElement(field) && field.type === 'search' && edge === styles.color) {
                return {
                    border: dark ? 0xffffff0e : 0,
                    fill: dark ? (disabled ? 0xffffff06 : 0xffffff0d) : disabled ? 0xffffff80 : face,
                    search: true
                };
            }
            if (edge !== 0x808080ff) return;
            if (isSelectElement(field) && isListBox(field)) return { border: 0x999999ff };
            if (FEATURES.WEBKIT_VECTOR_CONTROLS && (isInputElement(field) || isTextareaElement(field))) {
                const fill = disabled ? ((face & 0xffffff00) | 128) >>> 0 : face;
                return { frame: { fill, border: dark ? 0xffffff0c : 0x0000000c, radius: 6 } };
            }
            return dark
                ? { border: 0x1e1e1eff, fill: disabled ? 0x232323ff : 0x292929ff }
                : { border: disabled ? 0xecececff : 0xd5d5d5ff };
        }
        default:
            if (button && edge === 0x000000ff && face === 0xefefefff) return { border: 0x767676ff };
            if (button && edge === 0xffffffff && face === 0x6b6b6bff) return { border: face };
            if ((edge === 0x767676ff && face === 0xffffffff) || (edge === 0x858585ff && face === 0x3b3b3bff))
                return { border: edge };
            if (!field.matches(':disabled')) return;
            if (edge === 0x7676764d && face === 0xefefef4d)
                return button ? { border: 0x1010104d, fill: 0xd8d8d870 } : { border: 0x70707066, fill: 0xf5f5f5ad };
            if (edge === 0x7676764d && face === 0x3b3b3b4d) return { border: 0x626262ff, fill: 0x3a3a3aad };
            if (edge === 0xc3c3c34d && face === 0x1301014d) return { border: 0x363636ff, fill: 0x363636ff };
            return;
    }
};

export interface ControlBorder {
    element: HTMLElement;
    container: ElementContainer;
    computed: CSSStyleDeclaration;
    theme?: Theme;
}

const applyFrame = (container: ElementContainer, frame: ControlFrame): void => {
    const s = container.styles;
    container.controlFrame = frame;
    s.backgroundColor = 0;
    s.borderTopStyle = s.borderRightStyle = s.borderBottomStyle = s.borderLeftStyle = BORDER_STYLE.NONE;
};

export const applyControlTheme = (container: ElementContainer, theme: Theme): void => {
    if ('frame' in theme) return applyFrame(container, theme.frame);
    const s = container.styles;
    s.borderTopStyle = s.borderRightStyle = s.borderBottomStyle = s.borderLeftStyle = BORDER_STYLE.SOLID;
    container.controlBorder = theme.border;
    if (theme.fill !== undefined) s.backgroundColor = theme.fill;
    // Desktop WebKit draws a search field inside its fixed-height box.
    // Keep the CSS rect for line layout, transforms and clipping.
    const box = container.bounds;
    if (theme.search && box.width > 2 && (box.height === 19 || box.height === 17)) {
        const top = box.height === 17 ? 3 : 2;
        container.controlBounds = box.add(1, top, -2, -top - 1);
        if (!theme.border && theme.fill)
            applyFrame(container, {
                search: true,
                fill: theme.fill,
                border: theme.fill === 0xffffffff ? 0x00000014 : 0x00000005,
                radius: box.height === 17 ? 3 : 4
            });
    }
};

const isCell = (element: Element): element is HTMLTableCellElement =>
    element.tagName === 'TD' || element.tagName === 'TH';

// Decide from the original computed style, before normalizing transforms.
// Apply the theme only once the control has measured layout bounds.
export const prepareControlBorder = (
    element: Element,
    container: ElementContainer,
    computed: CSSStyleDeclaration,
    queue?: ControlBorder[]
): Theme | 'queued' | undefined => {
    const s = container.styles;
    if (!s.borderLeftWidth) return;
    const { borderTopStyle: style, borderTopColor: edge } = s;
    // Reuse the live colour probe for a whole table. Alternating colour
    // writes and CSSOM reads would force style calculation for each cell.
    if (isCell(element)) {
        if (
            queue &&
            isReliefStyle(style) &&
            edge === s.color &&
            edge !== 0x040506ff &&
            isBlink() &&
            element.getRootNode() === element.ownerDocument
        ) {
            queue.push({ element, container, computed });
            return 'queued';
        }
        return;
    }
    const color = isInputElement(element) && element.type === 'color';
    // WebKit exposes the native color well as two inset sides. An
    // author-supplied background or border restores a normal CSS box.
    if (color && isWebKit()) {
        if (
            computed.appearance === 'auto' &&
            computed.borderRadius === '0px' &&
            !s.backgroundImage.length &&
            !s.borderTopWidth &&
            !s.borderBottomWidth &&
            s.borderLeftWidth === 2 &&
            s.borderRightWidth === 2 &&
            s.borderLeftStyle === BORDER_STYLE.INSET &&
            s.borderRightStyle === BORDER_STYLE.INSET &&
            s.borderLeftColor === 0x808080ff &&
            s.borderRightColor === 0x808080ff
        ) {
            if (s.backgroundColor === 0xffffffff) return { border: 0x00000014, fill: 0xfbfbfbe6 };
            if (s.backgroundColor === 0x1e1e1eff) return { border: 0, fill: 0xffffff0d };
        }
        return;
    }
    const adwaita = FEATURES.ADWAITA_CONTROLS;
    const list = isSelectElement(element) && isListBox(element);
    const solid =
        style === BORDER_STYLE.SOLID &&
        ((adwaita && (isTextareaElement(element) || (isSelectElement(element) && !list))) ||
            (color && (edge === 0x000000ff || edge === 0xffffffff) && isBlink()));
    const width = solid || (list && isWebKit()) ? 1 : 2;
    if (
        (!solid && style !== BORDER_STYLE.INSET && style !== BORDER_STYLE.OUTSET) ||
        computed.appearance !== 'auto' ||
        (!isInputElement(element) &&
            !isTextareaElement(element) &&
            !isSelectElement(element) &&
            !isButtonElement(element)) ||
        s.borderTopWidth !== width ||
        s.borderRightWidth !== width ||
        s.borderBottomWidth !== width ||
        s.borderLeftWidth !== width ||
        s.borderRightStyle !== style ||
        s.borderBottomStyle !== style ||
        s.borderLeftStyle !== style ||
        s.borderRightColor !== edge ||
        s.borderBottomColor !== edge ||
        s.borderLeftColor !== edge ||
        computed.borderRadius !== (adwaita && !list && style !== BORDER_STYLE.OUTSET ? '5px' : '0px') ||
        s.backgroundImage.length
    )
        return;
    const button =
        color || isButtonElement(element) || (isInputElement(element) && /^(button|reset|submit)$/.test(element.type));
    if (!solid && button !== (style === BORDER_STYLE.OUTSET)) return;
    if (s.boxShadow.length && !button && isBlink()) return;
    const theme = adwaita ? adwaitaTheme(element, s, computed, button) : controlTheme(element, s, button);
    const current = isBlink() && edge === s.color;
    if (!theme && !current) return;
    if (queue && element.getRootNode() === element.ownerDocument && edge !== 0x040506ff) {
        queue.push({ element, container, computed, theme });
        return 'queued';
    }
    return theme && !hasInlineThemeOverride(element) ? theme : undefined;
};

const hasInlineThemeOverride = (element: HTMLElement): boolean => {
    // Even an explicit declaration equal to the UA default can turn off
    // native painting. Inline declarations remain available on the clone.
    for (let i = 0; i < element.style.length; i++) {
        if (/^(border-|background-)/.test(element.style.item(i))) return true;
    }
    return false;
};

// CSS UI 4 §7.2.1 depends on the presence of an author declaration,
// including an explicit value equal to the browser default. A first,
// anonymous layer loses to every author rule. Check all ambiguous fields
// together after layout, without walking stylesheets or reading their rules.
export const resolveControlBorders = (doc: Document, queue: ControlBorder[], nonce?: string): void => {
    const marker = doc.createElement('style');
    if (nonce) marker.nonce = nonce;
    const probe = 'rgb(4, 5, 6)';
    const cells = queue.some(({ element }) => isCell(element));
    const controls = !cells || queue.some(({ element }) => !isCell(element));
    const controlRule = controls
        ? `:where(input,button,textarea,select) {
        border:3px solid rgb(1,2,3);border-radius:1px;background-color:rgb(3,2,1);color:${probe}!important
    }`
        : '';
    const cellRule = cells ? `:where(td,th) { color:${probe}!important }` : '';
    marker.textContent = `@layer { ${controlRule} ${cellRule} }`;
    try {
        doc.head?.prepend(marker);
        const sheet = marker.sheet;
        if (sheet && !sheet.disabled && sheet.cssRules.length) {
            // The original computed style objects are live.
            for (const { element, container, computed: c, theme } of queue) {
                if (
                    theme &&
                    c.border === '3px solid rgb(1, 2, 3)' &&
                    c.backgroundColor === 'rgb(3, 2, 1)' &&
                    c.borderRadius === '1px'
                ) {
                    applyControlTheme(container, theme);
                } else if (isBlink()) {
                    DOMNormalizer.resolveBorderColors(
                        element,
                        container.styles,
                        c,
                        c.color === probe ? probe : undefined
                    );
                }
            }
            return;
        }
    } catch {
        // An embedding host may reject insertion or reading the sheet.
    } finally {
        marker.remove();
    }
    // Restricted stylesheets and older engines retain the CSSOM fallback.
    for (const { element, container, computed, theme } of queue) {
        if (theme && !hasInlineThemeOverride(element)) applyControlTheme(container, theme);
        else DOMNormalizer.resolveBorderColors(element, container.styles, computed);
    }
};
