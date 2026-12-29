import { CSSParsedDeclaration } from '../css';
import { ElementContainer, ElementContainerOptions } from './element-container';
import { TextContainer } from './text-container';
import { ImageElementContainer } from './replaced-elements/image-element-container';
import { CanvasElementContainer } from './replaced-elements/canvas-element-container';
import { SVGElementContainer } from './replaced-elements/svg-element-container';
import { LIElementContainer } from './elements/li-element-container';
import { OLElementContainer } from './elements/ol-element-container';
import { InputElementContainer } from './replaced-elements/input-element-container';
import { SelectElementContainer } from './elements/select-element-container';
import { TextareaElementContainer } from './elements/textarea-element-container';
import { IFrameElementContainer } from './replaced-elements/iframe-element-container';
import { Context } from '../core/context';
import {
    isBodyElement,
    isCanvasElement,
    isDetailsElement,
    isElementNode,
    isIFrameElement,
    isImageElement,
    isInputElement,
    isLIElement,
    isOLElement,
    isSelectElement,
    isSlotElement,
    isSVGElement,
    isTextareaElement,
    isTextNode
} from './node-type-guards';

import { contains } from '../core/bitwise';
import { ISOLATION } from '../css/property-descriptors/isolation';
import { WILL_CHANGE } from '../css/property-descriptors/will-change';
import { CLIP_PATH_TYPE } from '../css/property-descriptors/clip-path';
import { CONTAIN } from '../css/property-descriptors/contain';
import { DISPLAY } from '../css/property-descriptors/display';
import { MIX_BLEND_MODE } from '../css/property-descriptors/mix-blend-mode';
import { POSITION } from '../css/property-descriptors/position';
import { isVerticalWritingMode } from '../css/property-descriptors/writing-mode';
import { Bounds } from '../css/layout/bounds';
import { TextBounds } from '../css/layout/text';

const LIST_OWNERS = ['OL', 'UL', 'MENU'];

// A client rect includes every ancestor's CSS zoom. The renderer applies
// those transforms again, each around its own layout-space top-left corner.
// Keep the inverse mapping for the whole branch, including text and slots.
type Zoom = { scale: number; x: number; y: number };

const layoutBounds = (rect: Bounds, zoom: Zoom): Bounds =>
    new Bounds(
        (rect.left - zoom.x) / zoom.scale,
        (rect.top - zoom.y) / zoom.scale,
        rect.width / zoom.scale,
        rect.height / zoom.scale
    );

const applyZoom = (container: ElementContainer, parent?: Zoom): Zoom | undefined => {
    const own = container.styles.zoom || 1;
    const rect = container.bounds;
    if (parent) container.bounds = layoutBounds(rect, parent);
    if (own === 1) return parent;
    const { left, top, width, height } = container.bounds;
    container.bounds = new Bounds(left, top, width / own, height / own);
    const scale = (parent?.scale ?? 1) * own;
    return { scale, x: rect.left - left * scale, y: rect.top - top * scale };
};

/**
 * Browsers skip the contents of a closed `<details>` through
 * `::details-content { content-visibility: hidden }`. The computed styles of
 * the children do not show it, and they still report layout boxes. Authors can
 * override that rule to keep the contents visible.
 */
const isCollapsedDetails = (node: Node): boolean => {
    if (!isElementNode(node) || !isDetailsElement(node) || node.open) return false;
    // Engines without the pseudo-element can return the styles of <details> instead.
    if (!globalThis.CSS?.supports?.('selector(::details-content)')) return true;
    const view = node.ownerDocument.defaultView;
    return view?.getComputedStyle(node, '::details-content').contentVisibility !== 'visible';
};

/** The first `<summary>` and the pseudo-elements of `<details>` are outside its collapsible contents. */
const isShownWhenCollapsed = (child: Node): boolean =>
    isElementNode(child) &&
    (child.tagName === 'HTML2CANVASPSEUDOELEMENT' || child === child.parentElement?.querySelector(':scope > summary'));

const parseNodeTree = (
    context: Context,
    node: Node,
    parent: ElementContainer,
    root: ElementContainer,
    zoom: Zoom | undefined,
    options: ElementContainerOptions = {}
) => {
    const collapsed = isCollapsedDetails(node);
    for (let childNode = node.firstChild, nextNode; childNode; childNode = nextNode) {
        nextNode = childNode.nextSibling;
        if (collapsed && !isShownWhenCollapsed(childNode)) continue;
        parseChildNode(context, childNode, parent, root, zoom, options);
    }
};

/**
 * Parse a single node as a child of `parent`.
 *
 * Separated from the tree walk so that nodes assigned to a `<slot>` (including
 * bare text nodes, which have no child nodes) can be parsed directly. Without
 * this, slotted shadow-DOM content such as web component labels was silently
 * dropped because `parseNodeTree` only iterates `node.firstChild` (issue #226).
 */
const parseChildNode = (
    context: Context,
    childNode: Node,
    parent: ElementContainer,
    root: ElementContainer,
    zoom: Zoom | undefined,
    options: ElementContainerOptions = {}
) => {
    // Fixes #2238 #1624 - Fix the issue of TextNode content being overlooked in rendering due to being perceived as blank by trim().
    if (isTextNode(childNode) && childNode.data.length > 0) {
        const textContainer = new TextContainer(context, childNode, parent.styles);
        if (zoom) {
            textContainer.textBounds = textContainer.textBounds.map(
                (tb) => new TextBounds(tb.text, layoutBounds(tb.bounds, zoom))
            );
        }
        parent.textNodes.push(textContainer);
    } else if (isElementNode(childNode)) {
        if (isSlotElement(childNode) && childNode.assignedNodes) {
            // Slotted content is laid out at the slot's position: parse each
            // assigned node (text or element) as a direct child of the slot's
            // parent container.
            const assigned = childNode.assignedNodes({ flatten: true });
            if (assigned.length) {
                assigned.forEach((node) => parseChildNode(context, node, parent, root, zoom, options));
            } else {
                parseNodeTree(context, childNode, parent, root, zoom, options);
            }
        } else {
            const container = createContainer(context, childNode, options);
            if (container.styles.isSubtreeVisible()) {
                const childZoom = applyZoom(container, zoom);
                if (receivesTextDecorations(container.styles)) {
                    container.textDecorations = [...parent.textDecorations, ...container.textDecorations];
                }
                const indexedItem = !container.styles.zIndex.auto && parent.styles.isFlexOrGrid();
                if (indexedItem || createsRealStackingContext(childNode, container, root)) {
                    container.createsRealStackingContext = true;
                } else if (createsStackingContext(container.styles)) {
                    container.createsStackingContext = true;
                }

                if (LIST_OWNERS.indexOf(childNode.tagName) !== -1) {
                    container.isListOwner = true;
                }

                parent.elements.push(container);
                if (childNode.shadowRoot) {
                    parseNodeTree(context, childNode.shadowRoot, container, root, childZoom, options);
                } else if (!isTextareaElement(childNode) && !isSVGElement(childNode) && !isSelectElement(childNode)) {
                    parseNodeTree(context, childNode, container, root, childZoom, options);
                }
            } else {
                // Pruned nodes are never reached by the root cleanup.
                container.restoreTree();
            }
        }
    }
};

const createContainer = (
    context: Context,
    element: Element,
    options: ElementContainerOptions = {}
): ElementContainer => {
    if (isImageElement(element)) {
        return new ImageElementContainer(context, element, options);
    }

    if (isCanvasElement(element)) {
        return new CanvasElementContainer(context, element, options);
    }

    if (isSVGElement(element)) {
        return new SVGElementContainer(context, element, options);
    }

    if (isLIElement(element)) {
        return new LIElementContainer(context, element, options);
    }

    if (isOLElement(element)) {
        return new OLElementContainer(context, element, options);
    }

    if (isInputElement(element)) {
        return new InputElementContainer(context, element, options);
    }

    if (isSelectElement(element)) {
        return new SelectElementContainer(context, element, options);
    }

    if (isTextareaElement(element)) {
        return new TextareaElementContainer(context, element, options);
    }

    if (isIFrameElement(element)) {
        return new IFrameElementContainer(context, element, (ctx, node) => parseTree(ctx, node, options), options);
    }

    return new ElementContainer(context, element, options);
};

export const parseTree = (
    context: Context,
    element: HTMLElement,
    options: ElementContainerOptions = {}
): ElementContainer => {
    const container = createContainer(context, element, options);
    container.createsRealStackingContext = true;
    try {
        if (container.styles.isSubtreeVisible()) {
            parseNodeTree(context, element.shadowRoot ?? element, container, container, applyZoom(container), options);
        }
        return container;
    } catch (error) {
        container.restoreTree();
        throw error;
    }
};

const createsRealStackingContext = (node: Element, container: ElementContainer, root: ElementContainer): boolean => {
    return (
        container.styles.isPositionedWithZIndex() ||
        container.styles.opacity < 1 ||
        Boolean(container.styles.filter) ||
        Boolean(container.styles.backdropFilter) ||
        container.styles.clipPath.type !== CLIP_PATH_TYPE.NONE ||
        container.styles.maskImage.length > 0 ||
        Boolean(container.styles.webkitBoxReflect) ||
        container.styles.isolation === ISOLATION.ISOLATE ||
        container.styles.willChange === WILL_CHANGE.STACKING ||
        container.styles.contain === CONTAIN.PAINT_ISOLATION ||
        container.styles.isTransformed() ||
        (isBodyElement(node) && root.styles.isTransparent())
    );
};

const isAtomicInline = (styles: CSSParsedDeclaration): boolean =>
    contains(styles.display, DISPLAY.INLINE_FLEX | DISPLAY.INLINE_BLOCK | DISPLAY.INLINE_GRID | DISPLAY.INLINE_TABLE);

/**
 * `text-decoration` is not inherited, so the computed style of a descendant does
 * not show the lines of its ancestors. They are still drawn across its text,
 * except in atomic inlines, ruby annotations, floats and out-of-flow elements.
 * Vertical text is left out because only horizontal lines can be drawn so far.
 */
const receivesTextDecorations = (styles: CSSParsedDeclaration): boolean =>
    !isAtomicInline(styles) &&
    !contains(styles.display, DISPLAY.RUBY_TEXT) &&
    !styles.isFloating() &&
    styles.position !== POSITION.ABSOLUTE &&
    styles.position !== POSITION.FIXED &&
    !isVerticalWritingMode(styles.writingMode);

const createsStackingContext = (styles: CSSParsedDeclaration): boolean => {
    // Positioned and floating elements create stacking contexts
    if (styles.isPositioned() || styles.isFloating()) {
        return true;
    }

    // mix-blend-mode blends the element as one isolated group with the
    // backdrop, which requires its own stacking context (same as opacity<1).
    if (styles.mixBlendMode !== MIX_BLEND_MODE.NORMAL) {
        return true;
    }

    // Fix for Issue #137: Inline-level containers (inline-flex, inline-block, etc.)
    // should create stacking contexts to prevent their children from being added
    // to the parent's stacking context, which causes rendering order issues
    return isAtomicInline(styles);
};
