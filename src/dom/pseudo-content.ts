/**
 * Pseudo-element (::before / ::after) content resolution.
 *
 * Extracted from DocumentCloner: the cloner creates surrogate
 * `<html2canvaspseudoelement>` nodes carrying the pseudo's computed styles and
 * resolved content tokens (strings, url() images, attr(), counter(s), and
 * quotes) as children of the cloning element. The hide classes ensure the
 * surrogate itself is never painted; only its children are.
 */

import { counterRules, counterContent } from './counter-content';
import { counterBehavior } from './counter-styles';
import { appendStyle } from './adopted-styles';
import { isIdentToken, nonFunctionArgSeparator } from '../css/syntax/parser';
import { TokenType } from '../css/syntax/tokenizer';
import { CounterState, createCounterText, disclosureGlyph } from '../css/types/functions/counter';
import { LIST_STYLE_TYPE, listStyleType } from '../css/property-descriptors/list-style-type';
import { writingMode } from '../css/property-descriptors/writing-mode';
import { CSSParsedCounterDeclaration, CSSParsedPseudoDeclaration } from '../css/index';
import { autoQuote, getQuote, type Quotes } from '../css/property-descriptors/quotes';
import { Context } from '../core/context';
import { isBlink, isWebKit, paintModel } from '../core/paint-model';
import { ComputedStyleSerializer } from './copy-css-styles';
import { elementLanguage } from './text-container';
import { composedParent, containingShadowRoot, isSVGElementNode } from './node-type-guards';

export enum PseudoElementType {
    BEFORE,
    AFTER
}

const PSEUDO_BEFORE = ':before';
const PSEUDO_AFTER = ':after';
const PSEUDO_HIDE_ELEMENT_CLASS_BEFORE = '___html2canvas___pseudoelement_before';
const PSEUDO_HIDE_ELEMENT_CLASS_AFTER = '___html2canvas___pseudoelement_after';

// Blink uses an inline triangle even in generated content. Keep the
// character for onclone, and let the same inline box participate in
// both Canvas and foreignObject layout.
const triangle: Record<string, string> = {
    '▾': '0 7%,100% 7%,50% 93%',
    '▴': '0 93%,100% 93%,50% 7%',
    '◂': '100% 0,100% 100%,14% 50%',
    '▸': '0 0,0 100%,86% 50%'
};

const appendDisclosure = (parent: HTMLElement, glyph: string, color: string, count: number, separator: string) => {
    const doc = parent.ownerDocument;
    const shape = doc.createElement('html2canvasdisclosure');
    // Keep the painted backdrop beyond the triangle on both axes.
    // Only the polygon should antialias the edge. Negative margins
    // preserve the inline advance and the position of the baseline.
    shape.style.cssText = `display:inline-block;width:.66em;height:.66em;vertical-align:baseline;overflow:hidden;
        box-sizing:content-box;margin:-1px;padding:1px;
        clip-path:polygon(${triangle[glyph]}) content-box;color:transparent;text-shadow:none;-webkit-text-stroke-width:0`;
    shape.style.backgroundColor = color;
    shape.textContent = glyph;
    for (let i = 0; i < count; i++) {
        if (i && separator) parent.appendChild(doc.createTextNode(separator));
        parent.appendChild(i ? shape.cloneNode(true) : shape);
    }
};

const hidePseudoElement = (clone: Element, pseudoElt: PseudoElementType): void => {
    const newClassName =
        pseudoElt === PseudoElementType.BEFORE
            ? ` ${PSEUDO_HIDE_ELEMENT_CLASS_BEFORE}`
            : ` ${PSEUDO_HIDE_ELEMENT_CLASS_AFTER}`;

    if (isSVGElementNode(clone)) {
        clone.className.baseValue += newClassName;
    } else {
        clone.className += newClassName;
    }
};
const PSEUDO_HIDE_ELEMENT_STYLE = `{
    content: "" !important;
    display: none !important;
}`;

/**
 * Disable transitions in the clone and hide original pseudo-elements
 * replaced by surrogates. Setting a transition on each clone inline
 * would add or rewrite style attributes used by CSS selectors.
 */
export const createPseudoHideStyles = (parent: Element | ShadowRoot, cspNonce?: string): HTMLStyleElement => {
    return appendStyle(
        parent,
        `* { transition-property: none !important; }
         .${PSEUDO_HIDE_ELEMENT_CLASS_BEFORE}${PSEUDO_BEFORE}${PSEUDO_HIDE_ELEMENT_STYLE}
         .${PSEUDO_HIDE_ELEMENT_CLASS_AFTER}${PSEUDO_AFTER}${PSEUDO_HIDE_ELEMENT_STYLE}`,
        cspNonce
    );
};

// Gecko resolves automatic marks against the surrounding box. For a
// nested quotation the second <q> establishes the scope used throughout
// its descendants. display:contents ancestors do not generate boxes.
const geckoScope = (node: Element): Element | undefined => {
    let inner: Element | undefined;
    let nested: Element | undefined;
    for (let current: Element | undefined = node; current; current = composedParent(current)) {
        if (current.localName === 'q') {
            nested = inner;
            inner = current;
        }
    }
    const view = node.ownerDocument.defaultView;
    let parent = composedParent(nested ?? node);
    let remaining = nested ? 2 : 1;
    while (parent) {
        if (view?.getComputedStyle(parent).display !== 'contents' && --remaining === 0) break;
        parent = composedParent(parent);
    }
    return parent;
};

const quote = (node: Element, quotes: Quotes, depth: number, open: boolean): string => {
    if (quotes?.length !== 0) return getQuote(quotes, depth, open);
    // For automatic punctuation Gecko consults the surrounding language,
    // as does Blink for <q>. Other generated quotes follow the element.
    const model = paintModel();
    const owner =
        model === 'gecko'
            ? geckoScope(node)
            : model === 'blink' && node.localName === 'q'
              ? (node.parentElement ?? containingShadowRoot(node)?.host)
              : node;
    return autoQuote((owner && elementLanguage(owner)) ?? '', model, depth, open);
};

// Style containment can be implicit. Size containment alone does not
// isolate generated content. Read these only for active counters or a change in quote depth.
const containsStyle = (style: CSSStyleDeclaration): boolean =>
    /style|strict|content/.test(style.contain) ||
    style.contentVisibility === 'auto' ||
    style.contentVisibility === 'hidden' ||
    !!style.containerType?.includes('size');

/**
 * Resolves computed `content` of ::before/::after into surrogate DOM nodes.
 *
 * One instance per DocumentCloner: `quoteDepth` tracks open-quote/close-quote
 * pairing across the whole clone walk, shared with the cloner's counter state.
 */
export class PseudoContentResolver {
    private quoteDepth = 0;
    private counterSources?: WeakMap<Document | ShadowRoot, ReturnType<typeof counterRules>>;
    private readonly templates: Partial<Record<PseudoElementType, { text: string; element: HTMLElement }>> = {};

    constructor(
        private readonly context: Context,
        private readonly counters: CounterState,
        private readonly styles = new ComputedStyleSerializer(),
        private readonly copyStyles = false,
        private readonly cspNonce?: string
    ) {}

    // Inherit the outer quote depth, including inside a style container.
    // Capture it on the traversal stack without allocating per-element state.
    enterElement(
        counters: CSSParsedCounterDeclaration | undefined,
        display: string,
        style: CSSStyleDeclaration
    ): number {
        // No principal box contributes counter declarations. Some versions
        // of Blink still scope descendant resets to this DOM element.
        if (display === 'contents') {
            if (this.counters.scopesContents) this.counters.enter();
            return this.quoteDepth;
        }
        this.counters.enter(counters, display);
        // The container itself can still increment its parent's counters.
        if (this.counters.hasCounters && containsStyle(style)) this.counters.isolate();
        return this.quoteDepth;
    }

    leaveElement(quotes: number, display: string, style: CSSStyleDeclaration): void {
        if (display !== 'contents' || this.counters.scopesContents) this.counters.leave();
        if (quotes === this.quoteDepth) return;
        // Preserve the surrogate text for onclone. Blink also isolates
        // quotations in a display:contents subtree without a principal box.
        if (display === 'none' || ((display !== 'contents' || isBlink()) && containsStyle(style)))
            this.quoteDepth = quotes;
    }

    // Reuse only the last matching box on each side. A shallow copy
    // preserves its parsed style without copying generated children.
    // Counters and attr() still resolve separately for each element.
    private createBox(doc: Document, style: CSSStyleDeclaration, side: PseudoElementType): HTMLElement {
        const text = this.styles.text(style);
        const template = this.templates[side];
        if (template?.text === text && template.element.ownerDocument === doc) {
            return template.element.cloneNode(false) as HTMLElement;
        }
        const element = doc.createElement('html2canvaspseudoelement');
        if (text) element.style.cssText = text;
        // WebKit reparses the serialized corner shorthand in cloneNode
        // and loses border radii. Avoid retaining large data URLs too.
        if (!isWebKit() && text.length <= 65536) this.templates[side] = { text, element };
        return element;
    }

    resolvePseudoContent(
        node: Element,
        clone: Element,
        style: CSSStyleDeclaration,
        pseudoElt: PseudoElementType,
        hostStyle?: CSSStyleDeclaration
    ): HTMLElement | void {
        if (!style) {
            return;
        }

        const value = style.content;
        const document = clone.ownerDocument;
        if (!document || !value || value === 'none' || value === '-moz-alt-content' || style.display === 'none') {
            // An isolated foreignObject has no author rules to suppress
            // a q's default punctuation. Mark even an intentionally empty
            // side, but leave elements added later in onclone untouched.
            if (this.copyStyles && node.localName === 'q') hidePseudoElement(clone, pseudoElt);
            return;
        }

        if (
            pseudoElt === PseudoElementType.AFTER &&
            isWebKit() &&
            hostStyle?.containerType?.includes('size') &&
            hostStyle.display !== 'contents'
        ) {
            this.counters.restoreFirstCounters();
        }
        this.counters.enter(CSSParsedCounterDeclaration.from(this.context, style), style.display);
        let content = value;
        if (
            /^counter\([-\w\u0080-\uffff]+\)(?: |$)/.test(value) &&
            isWebKit() &&
            counterBehavior(node.ownerDocument, this.cspNonce).stripsCounterStyle
        ) {
            const root = containingShadowRoot(node) ?? node.ownerDocument;
            const sources = (this.counterSources ??= new WeakMap());
            let rules = sources.get(root);
            if (!rules) {
                rules = counterRules(root);
                sources.set(root, rules);
            }
            content = counterContent(rules, node, pseudoElt === PseudoElementType.AFTER, value);
        }
        const declaration = new CSSParsedPseudoDeclaration(this.context, style, content);

        const anonymousReplacedElement = this.createBox(document, style, pseudoElt);

        declaration.content.forEach((token) => {
            if (token.type === TokenType.STRING_TOKEN) {
                anonymousReplacedElement.appendChild(document.createTextNode(token.value));
            } else if (token.type === TokenType.URL_TOKEN) {
                const img = document.createElement('img');
                img.src = token.value;
                img.style.opacity = '1';
                anonymousReplacedElement.appendChild(img);
            } else if (token.type === TokenType.FUNCTION) {
                if (token.name === 'attr') {
                    const attr = token.values.filter(isIdentToken);
                    if (attr.length && attr[0]) {
                        anonymousReplacedElement.appendChild(
                            document.createTextNode(node.getAttribute(attr[0].value) || '')
                        );
                    }
                } else if (token.name === 'counter' || token.name === 'counters') {
                    const nested = token.name === 'counters';
                    const args = token.values.filter(nonFunctionArgSeparator);
                    const counter = args[0];
                    if (!counter || !isIdentToken(counter)) return;
                    const format = args[nested ? 2 : 1];
                    const name = format && isIdentToken(format) ? format.value : 'decimal';
                    // Blink serializes explicit none as a zero-width counter.
                    // Unrecognized styles still fall back to decimal.
                    if (name === 'none') return;
                    const type = listStyleType.parse(this.context, name);
                    const delimiter = args[1];
                    const separator = nested && delimiter?.type === TokenType.STRING_TOKEN ? delimiter.value : '';
                    const values = this.counters.getCounterValues(counter.value);
                    const start = nested ? 0 : values.length - 1;
                    const glyph =
                        type === LIST_STYLE_TYPE.DISCLOSURE_CLOSED || type === LIST_STYLE_TYPE.DISCLOSURE_OPEN
                            ? disclosureGlyph(
                                  type,
                                  style.direction === 'rtl',
                                  writingMode.parse(this.context, style.writingMode)
                              )
                            : undefined;
                    if (glyph && isBlink()) {
                        appendDisclosure(
                            anonymousReplacedElement,
                            glyph,
                            style.color,
                            values.length - start,
                            separator
                        );
                        return;
                    }
                    let text = '';
                    for (let i = start; i < values.length; i++) {
                        if (i !== start) text += separator;
                        text += glyph ?? createCounterText(values[i]!, type, false);
                    }
                    anonymousReplacedElement.appendChild(document.createTextNode(text));
                }
            } else if (token.type === TokenType.IDENT_TOKEN) {
                switch (token.value) {
                    case 'no-open-quote':
                        this.quoteDepth++;
                        break;
                    case 'open-quote':
                        anonymousReplacedElement.appendChild(
                            document.createTextNode(quote(node, declaration.quotes, this.quoteDepth++, true))
                        );
                        break;
                    case 'no-close-quote':
                    case 'close-quote': {
                        // Per CSS, close-quote at depth 0 renders nothing and
                        // must not drive the depth negative: an unbalanced
                        // close-quote would otherwise shift every later quote
                        // level by one.
                        const hasOpenQuote = this.quoteDepth > 0;
                        this.quoteDepth = Math.max(0, this.quoteDepth - 1);
                        if (hasOpenQuote && token.value === 'close-quote') {
                            anonymousReplacedElement.appendChild(
                                document.createTextNode(quote(node, declaration.quotes, this.quoteDepth, false))
                            );
                        }
                        break;
                    }
                    default:
                        // safari doesn't parse string tokens correctly because of lack of quotes
                        anonymousReplacedElement.appendChild(document.createTextNode(token.value));
                }
            }
        });

        this.counters.leave();
        anonymousReplacedElement.className = `${PSEUDO_HIDE_ELEMENT_CLASS_BEFORE} ${PSEUDO_HIDE_ELEMENT_CLASS_AFTER}`;
        hidePseudoElement(clone, pseudoElt);
        return anonymousReplacedElement;
    }
}
