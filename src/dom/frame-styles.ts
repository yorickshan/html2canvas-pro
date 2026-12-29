import { isWebKit } from '../core/paint-model';
import { appendStyle } from './adopted-styles';
import { ComputedStyleSerializer } from './copy-css-styles';

const MARKER = 'data-html2canvas-style';
const BOX = /^(DIV|SPAN|P|A|UL|OL|LI|TABLE|THEAD|TBODY|TR|TD|TH|SECTION|MAIN|NAV|ARTICLE|ASIDE|HEADER|FOOTER|H[1-6])$/;
type Box = HTMLElement | SVGElement;
type Group = { first: Box; rest?: Box[] };

// One computed declaration can be several kilobytes. A private
// foreign-object capture would otherwise parse and serialize it once
// per box, then encode it again for every enclosing frame.
export class FrameStyles extends ComputedStyleSerializer {
    private readonly groups = new Map<string, Group>();
    private readonly declarations: string[] = [];
    private styleElement?: HTMLStyleElement;
    declare layout?: WeakMap<Element, CSSStyleDeclaration>;
    private shadow = false;

    override copy<T extends HTMLElement | SVGElement>(style: CSSStyleDeclaration, target: T): T {
        if (target.shadowRoot) this.shadow = true;
        if (!BOX.test(target.tagName) || style.contentVisibility === 'auto') return super.copy(style, target);
        const text = this.text(style);
        // Limit distinct keys and their retained text. Leave short rules
        // and large data URLs on the inline path.
        if (text.length >= 512 && text.length <= 32768) {
            const group = this.groups.get(text);
            if (group) {
                (group.rest ??= []).push(target);
                return target;
            }
            if (this.groups.size < 64) this.groups.set(text, { first: target });
        }
        if (text) target.style.cssText = text;
        return target;
    }

    prepare(root: HTMLElement, scrolled: boolean): void {
        let canShare: boolean | undefined;
        for (const [text, { first, rest }] of this.groups) {
            if (!rest) continue;
            // A linked or SVG stylesheet could override a selector that
            // would lose to an inline style. Shadow roots have their own
            // cascade and are flattened only after scroll adjustment.
            canShare ??=
                !this.shadow && !root.hasAttribute(MARKER) && !root.querySelector(`link,svg style,[${MARKER}]`);
            const css = first.style.cssText;
            if (!canShare || !css || /[{}]/.test(css)) {
                for (const child of rest) child.style.cssText = text;
                continue;
            }
            const index = String(this.declarations.length);
            this.declarations.push(css);
            // Scroll calculations run on an unmounted tree. They still
            // need the original zoom, offsets and positioning per group.
            const style = scrolled ? root.ownerDocument.createElement('div').style : undefined;
            if (style) style.cssText = text;
            rest.push(first);
            for (const child of rest) {
                if (style) (this.layout ??= new WeakMap()).set(child, style);
                child.removeAttribute('style');
                child.setAttribute(MARKER, index);
            }
        }
        this.groups.clear();
    }

    private css(used?: Set<number>): string {
        const rules: string[] = [];
        this.declarations.forEach((css, index) => {
            if (!used || used.has(index)) rules.push(`[${MARKER}="${index}"]{${css}}`);
        });
        return rules.join('\n');
    }

    attach(style: HTMLStyleElement): void {
        if (!this.declarations.length) return;
        // The generated pseudo-element rules already carry the clone's
        // nonce. Install both sets before the document is mounted.
        this.styleElement = style;
        style.textContent += '\n' + this.css();
    }

    restoreIfBlocked(root: HTMLElement): void {
        // An inherited policy can reject the sheet. Restore the original
        // inline declarations before resources, layout and scroll replay.
        if (!this.styleElement || this.styleElement.sheet) return;
        // A WebKit document with a rejected sheet can report empty
        // bounds if we write the replacement styles before first layout.
        if (isWebKit()) root.getBoundingClientRect();
        for (const child of root.querySelectorAll<HTMLElement>(`[${MARKER}]`)) {
            const css = this.declarations[Number(child.getAttribute(MARKER))];
            if (css) child.style.cssText = css;
            child.removeAttribute(MARKER);
        }
        this.layout = undefined;
        this.declarations.length = 0;
    }

    addRules(svg: SVGSVGElement): void {
        if (!this.declarations.length) return;
        // A small target should not serialize rules (including image URLs)
        // from elsewhere in the mounted document.
        const used = new Set<number>();
        for (const child of svg.querySelectorAll(`[${MARKER}]`)) used.add(Number(child.getAttribute(MARKER)));
        if (used.size) appendStyle(svg, this.css(used));
    }
}
