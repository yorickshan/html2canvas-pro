import { isWebKit } from '../../core/paint-model';
import { effectiveZoom, scrollDistance } from '../../dom/layout-zoom';
import { restoreScrollPositions } from '../../dom/iframe-mount';
import {
    composedChildren,
    isElementNode,
    isHTMLElementNode,
    isInputElement,
    isSelectElement,
    isSlotElement,
    isSVGElement,
    isTextareaElement,
    isTextNode
} from '../../dom/node-type-guards';
import { appendStyle } from '../../dom/adopted-styles';
import { restoreInlineStyle } from '../../dom/copy-css-styles';

const SCROLL_MARKER = 'data-html2canvas-scroll';
type Offset = { x: number; y: number; keepFlow?: true };
type Change = [HTMLElement | SVGSVGElement | Text, Offset];

// A serialized SVG starts every scrollport at zero. Read the live
// positions once, after the hook and before moving the target into the SVG.
export class ScrollSnapshot {
    private readonly positions: [Element, number, number][] = [];
    private readonly styles: [HTMLElement | SVGSVGElement, string | null][] = [];
    private readonly marked: Element[] = [];
    private readonly rules = new Map<string, number>();
    private readonly text: [HTMLElement, Text][] = [];

    apply(
        root: HTMLElement,
        sources?: ReadonlyMap<Element, HTMLElement>,
        shared?: WeakMap<Element, CSSStyleDeclaration>
    ): void {
        const viewport = root.ownerDocument.scrollingElement;
        const offsets = new Map<Element, Offset>();
        const changes: Change[] = [];
        let canMark = true;
        const visit = (element: Element, parent?: Offset): boolean => {
            if (canMark && element.hasAttribute(SCROLL_MARKER)) canMark = false;
            const html = isHTMLElementNode(element);
            if (!html && !isSVGElement(element)) return false;
            const style = shared?.get(element) ?? element.style;
            if (style.display === 'none') return false;
            // Out-of-flow descendants follow their containing block. A
            // viewport-fixed layer has no scrolling offset parent.
            const absolute = style.position === 'absolute' || style.position === 'fixed';
            // A detached child document has no offset parents, CSS zoom or
            // live scroll positions. Only the boxes needing these reads
            // have a corresponding layout node in the mounted document.
            const layout = html && (sources ? sources.get(element) : element);
            const block = absolute && offsets.size && layout && layout.offsetParent;
            // Making a following static sibling positioned can paint it in
            // front of a sticky box that overlaps it after scrolling.
            if (parent && style.position === 'sticky') parent.keepFlow = true;
            const delta = absolute ? (block ? offsets.get(block) : undefined) : parent;
            const contents = style.display === 'contents';
            if (delta && !contents) changes.push([element, delta]);
            if (!html) return absolute;
            let childOffset = contents ? parent : undefined;
            if (
                layout &&
                layout !== viewport &&
                !contents &&
                (style.overflowX !== 'visible' || style.overflowY !== 'visible')
            ) {
                const x = layout.scrollLeft,
                    y = layout.scrollTop;
                if (x || y) {
                    if (!sources) this.positions.push([element, x, y]);
                    const zoom = isWebKit() ? layout.currentCSSZoom || Math.fround(effectiveZoom(layout)) : 1;
                    childOffset = { x: scrollDistance(x, zoom), y: scrollDistance(y, zoom) };
                    offsets.set(layout, childOffset);
                }
            }
            // Native controls own their content. In particular, never
            // wrap a textarea value or an option label in an HTML span.
            if (!element.firstChild && !element.shadowRoot && !isSlotElement(element)) return absolute;
            if (isSelectElement(element) || isInputElement(element) || isTextareaElement(element)) return absolute;
            let anchored = false;
            for (const child of composedChildren(element)) {
                if (isElementNode(child)) {
                    if (visit(child, childOffset)) anchored = true;
                } else if (childOffset && isTextNode(child) && child.data.trim()) changes.push([child, childOffset]);
            }
            // A newly positioned static box can capture a descendant's
            // absolute coordinates or paint over a positioned sibling.
            if (anchored && childOffset) childOffset.keepFlow = true;
            return absolute || (anchored && (contents || !style.position || style.position === 'static'));
        };
        visit(root);

        // All changes read the original computed styles. Batch the writes
        // so that a large scroller never alternates layout reads and writes.
        for (const [child, delta] of changes) {
            if (isTextNode(child)) {
                const span = child.ownerDocument.createElement('span');
                child.replaceWith(span);
                this.text.push([span, child]);
                span.appendChild(child);
                span.style.position = 'relative';
                for (const [key, value] of shiftDeclarations(span.style, delta))
                    span.style.setProperty(key, value, 'important');
                continue;
            }
            // Reading and reparsing the full inline style can dominate the
            // snapshot. Share short numeric rules inside this SVG instead.
            // Inline priorities and incomplete styles supplied by a hook
            // need a local override with an exact attribute backup.
            const style = shared?.get(child) ?? child.style;
            const props = shiftDeclarations(style, delta);
            if (
                !canMark ||
                !style.display ||
                !style.position ||
                props.some(([key]) => style.getPropertyPriority(key))
            ) {
                this.styles.push([child, child.getAttribute('style')]);
                for (const [key, value] of props) child.style.setProperty(key, value, 'important');
                continue;
            }
            const css = props.map(([key, value]) => `${key}:${value}!important;`).join('');
            let index = this.rules.get(css);
            if (index === undefined) {
                index = this.rules.size;
                this.rules.set(css, index);
            }
            this.marked.push(child);
            child.setAttribute(SCROLL_MARKER, String(index));
        }
    }

    addRules(svg: SVGSVGElement): void {
        if (this.rules.size) {
            const rules = Array.from(this.rules, ([css, index]) => `[${SCROLL_MARKER}="${index}"]{${css}}`);
            appendStyle(svg, rules.join('\n'));
        }
    }

    restore(): void {
        for (const child of this.marked) child.removeAttribute(SCROLL_MARKER);
        for (const [span, text] of this.text) span.replaceWith(text);
        for (const [node, style] of this.styles) restoreInlineStyle(node, style);
        restoreScrollPositions(this.positions);
    }
}

const shiftDeclarations = (style: CSSStyleDeclaration, delta: Offset): [string, string][] => {
    const props: [string, string][] = [];
    const zoom = parseFloat(style.zoom) || 1;
    const x = delta.x / zoom,
        y = delta.y / zoom;
    const put = (name: string, offset: number, reset = false) => {
        const base = reset ? 0 : parseFloat(style.getPropertyValue(name)) || 0;
        props.push([name, base + offset + 'px']);
    };
    const flow = !style.position || style.position === 'static';
    if (style.position === 'sticky' || (flow && delta.keepFlow)) {
        // Paired margins preserve the space used by siblings and avoid
        // giving absolutely positioned descendants a new containing block.
        if (x) {
            put('margin-left', -x);
            put('margin-right', x);
        }
        if (y) {
            put('margin-top', -y);
            put('margin-bottom', y);
        }
    } else {
        // Keep normal flow and collapsing margins. Insets on a static box
        // were inactive and must not start affecting the captured position.
        if (flow) props.push(['position', 'relative']);
        if (x || flow) {
            put('left', -x, flow);
            props.push(['right', 'auto']);
        }
        if (y || flow) {
            put('top', -y, flow);
            props.push(['bottom', 'auto']);
        }
    }
    return props;
};
