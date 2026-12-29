import type { CanvasLanguage } from '../css/grouped/font-styles';
import { CSSParsedDeclaration } from '../css';
import { ElementContainer, type ElementContainerOptions, hasListMarker } from './element-container';
import { effectiveZoom, layoutBounds, textRectScale, type LayoutZoom } from './layout-zoom';
import { elementLanguage, TextContainer } from './text-container';
import { ImageElementContainer } from './replaced-elements/image-element-container';
import { CanvasElementContainer } from './replaced-elements/canvas-element-container';
import { SVGElementContainer } from './replaced-elements/svg-element-container';
import { LIElementContainer } from './elements/li-element-container';
import { OLElementContainer } from './elements/ol-element-container';
import {
    InputElementContainer,
    type InputProbe,
    measureInputInsets
} from './replaced-elements/input-element-container';
import { SelectElementContainer } from './elements/select-element-container';
import { TextareaElementContainer } from './elements/textarea-element-container';
import { IFrameElementContainer } from './replaced-elements/iframe-element-container';
import { Context } from '../core/context';
import { TRANSPARENT_COLOR } from '../css/types/color';
import {
    composedParent,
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

import { ISOLATION } from '../css/property-descriptors/isolation';
import { CLIP_PATH_TYPE } from '../css/property-descriptors/clip-path';
import { bodyOverflowPropagates, rootPaintClip } from '../css/property-descriptors/overflow';
import { CONTAIN } from '../css/property-descriptors/contain';
import { DISPLAY, type Display } from '../css/property-descriptors/display';
import { MIX_BLEND_MODE } from '../css/property-descriptors/mix-blend-mode';
import { POSITION } from '../css/property-descriptors/position';
import { Bounds } from '../css/layout/bounds';
import { hasTextDecoration, type TextMeasurement } from '../css/layout/text';
import { LRUMap } from '../core/lru-map';
import { isGecko } from '../core/paint-model';
import { skipsContents } from './content-visibility';
import { skipsDetailsContent } from './details';
import { isVerticalWritingMode } from '../css/property-descriptors/writing-mode';
import { LineTarget, measureLineBoxes } from './line-measurement';
import { isListOwner, listItem, numberMarkers, type ListItem } from './list-item-counter';
import { resolveControlBorders } from './control-border';
import { isLoadedRasterEmbed } from './clone-resources';
import { resolveBackgroundAttachment, type AttachmentState } from './background-attachment';

interface TreeOptions extends ElementContainerOptions, TextMeasurement, AttachmentState {
    cspNonce?: string;
    backgroundSource?: HTMLElement;
    frameStyle?: CSSStyleDeclaration;
    svgUrls?: LRUMap<string, string>;
    lineBoxes?: LineTarget[];
    inputProbes?: InputProbe[];
    listItems?: ListItem[];
}

// These containers paint their value or bitmap. Their DOM may contain
// fallback text, an old default value, options, or SVG that was serialized.
const paintsOwnContents = (element: Element, container: ElementContainer): boolean =>
    isTextareaElement(element) ||
    isSelectElement(element) ||
    isCanvasElement(element) ||
    isSVGElement(element) ||
    container instanceof ImageElementContainer;

// Decorations propagate to the ruby base only. Chrome 120 and WebKit 17
// expose a direct <rt> as a block. Flex/grid items can also be blockified.
const isRubyAnnotation = (element: Element, display: Display, parent: CSSParsedDeclaration): boolean =>
    (display & (DISPLAY.RUBY_TEXT | DISPLAY.RUBY_TEXT_CONTAINER)) !== 0 ||
    (display === DISPLAY.BLOCK &&
        element.tagName === 'RT' &&
        element.parentElement?.tagName === 'RUBY' &&
        !parent.isFlexOrGrid());

// A client rect includes every ancestor's CSS zoom. The renderer applies
// those transforms again, each around its own layout-space top-left corner.
// Keep the inverse mapping for the whole branch, including text and slots.
const applyZoom = (container: ElementContainer, parent?: LayoutZoom): LayoutZoom | undefined => {
    const own = container.styles.zoom || 1;
    const rect = container.bounds;
    if (!parent && own === 1) return;
    if (parent) container.bounds = layoutBounds(rect, parent);
    let zoom = parent;
    if (own !== 1) {
        const { left, top, width, height } = container.bounds;
        container.bounds = new Bounds(left, top, width / own, height / own);
        const scale = (parent?.scale ?? 1) * own;
        zoom = { scale, x: rect.left - left * scale, y: rect.top - top * scale };
    }
    if (zoom && container.controlBounds) container.controlBounds = layoutBounds(container.controlBounds, zoom);
    if (zoom && container instanceof TextareaElementContainer) container.adjustZoomedBorder(zoom.scale);
    return (container.layoutZoom = zoom);
};

// Capture these live values once, before any constructor can register
// an image, serialize markup or descend into a frame. Inherited visibility
// may still be overridden below this element.
const inspectStyle = (context: Context, element: Element) => {
    const computed = context.config.window.getComputedStyle(element, null);
    const display = computed.display;
    const opacity = display === 'contents' || display === 'none' ? '1' : computed.opacity;
    return { computed, display, opacity, skipContents: opacity !== '0' && skipsContents(element, computed, display) };
};

const pruned = (style: ReturnType<typeof inspectStyle>): boolean => style.display === 'none' || style.opacity === '0';

const parseNodeTree = (
    context: Context,
    node: Node,
    parent: ElementContainer,
    root: ElementContainer,
    options: TreeOptions,
    layoutParent: ElementContainer = parent
) => {
    // Keep the slot's own style and box. Only substitute its children,
    // including bare text (issue #226). Nested slots keep their own styles.
    if (isElementNode(node)) {
        if (isSlotElement(node)) {
            const assigned = node.assignedNodes?.();
            if (assigned?.length) {
                for (const child of assigned) parseChildNode(context, child, parent, root, layoutParent, options);
                return;
            }
        } else if (isDetailsElement(node) && skipsDetailsContent(node)) {
            // Only the first direct summary and the host's generated boxes
            // live outside ::details-content. Do not load hidden resources.
            let heading = false;
            for (let child = node.firstElementChild; child; child = child.nextElementSibling) {
                if (!heading && child.tagName === 'SUMMARY') heading = true;
                else if (child.tagName !== 'HTML2CANVASPSEUDOELEMENT') continue;
                parseChildNode(context, child, parent, root, layoutParent, options);
            }
            return;
        }
    }
    if (hasListMarker(parent)) (options.lineBoxes ??= []).push(parent);
    for (let childNode = node.firstChild, nextNode; childNode; childNode = nextNode) {
        nextNode = childNode.nextSibling;
        parseChildNode(context, childNode, parent, root, layoutParent, options);
    }
};

const parseChildNode = (
    context: Context,
    childNode: Node,
    parent: ElementContainer,
    root: ElementContainer,
    layoutParent: ElementContainer,
    options: TreeOptions
) => {
    const zoom = parent.layoutZoom;
    // Fixes #2238 #1624 - Fix the issue of TextNode content being overlooked in rendering due to being perceived as blank by trim().
    if (isTextNode(childNode) && childNode.data.length > 0) {
        // Zoom changes the selected face and the unit of the DOM advance.
        const scale = textRectScale(zoom);
        const textContainer = new TextContainer(context, childNode, parent.styles, zoom ? undefined : options, scale);
        // Gecko expands horizontal text ranges to include fallback faces,
        // even though the primary font still sets the alphabetic baseline.
        if (
            isGecko() &&
            textContainer.textBounds.length &&
            (/[\u0100-\uffff]/.test(textContainer.text) ||
                (parent.styles.textEmphasisStyle && parent.styles.textEmphasisPosition.auto)) &&
            !isVerticalWritingMode(parent.styles.writingMode)
        ) {
            (options.lineBoxes ??= []).push({
                styles: parent.styles,
                runs: textContainer.textBounds,
                zoom: zoom?.scale
            });
        }
        parent.textNodes.push(textContainer);
    } else if (isElementNode(childNode)) {
        const style = inspectStyle(context, childNode);
        const item = style.display?.includes('list-item');
        if (pruned(style)) {
            if (item) (options.listItems ??= []).push(listItem(context, childNode, style.computed));
            return;
        }
        const container = createContainer(context, childNode, options, zoom, {
            normalizeDom: options.normalizeDom,
            parentZoom: zoom?.scale ?? 1,
            controlBorders: options.controlBorders,
            // Share only primitive border measurements within this parse.
            tableBorders: style.display === 'table-cell' ? (options.tableBorders ??= new WeakMap()) : undefined,
            style
        });
        if (container.styles.isSubtreeVisible()) {
            // Only the element that supplied the viewport colour loses its
            // local fill. Its images, borders and descendants are unaffected.
            if (childNode === options.backgroundSource) container.styles.backgroundColor = TRANSPARENT_COLOR;
            if (
                options.frameStyle &&
                parent === root &&
                isBodyElement(childNode) &&
                bodyOverflowPropagates(options.frameStyle, style.computed)
            )
                container.viewportOverflow = true;
            if (parent.fieldset?.legend === childNode) container.isLegend = true;
            // Empty lang explicitly resets the inherited language.
            const language = childNode.getAttribute('lang') ?? parent.styles.language;
            if (language !== undefined) container.styles.language = language;
            const childZoom = applyZoom(container, zoom);
            if (container.styles.backgroundAttachment)
                resolveBackgroundAttachment(context, childNode, style.computed, container, options);
            if (
                hasTextDecoration(parent.styles) &&
                !isAtomicInline(container.styles) &&
                !isRubyAnnotation(childNode, container.styles.display, parent.styles) &&
                container.styles.position !== POSITION.ABSOLUTE &&
                container.styles.position !== POSITION.FIXED &&
                (!container.styles.isFloating() || layoutParent.styles.isFlexOrGrid()) &&
                !paintsOwnContents(childNode, container)
            ) {
                container.styles.decorationParent = parent.styles;
            }
            const indexedItem = !container.styles.zIndex.auto && layoutParent.styles.isFlexOrGrid();
            if (
                indexedItem ||
                createsRealStackingContext(container) ||
                (isBodyElement(childNode) && root.styles.isTransparent())
            ) {
                container.createsRealStackingContext = true;
            } else if (createsStackingContext(container.styles)) {
                container.createsStackingContext = true;
            }

            if (item) (options.listItems ??= []).push(listItem(context, childNode, style.computed, container));
            const outer = options.listItems;
            if (isListOwner(childNode)) {
                container.isListOwner = true;
                options.listItems = undefined;
            }

            layoutParent.elements.push(container);
            if (!style.skipContents && (childNode.shadowRoot || !paintsOwnContents(childNode, container))) {
                // A boxless wrapper can own styled text. Its element children
                // participate directly in the surrounding flex/grid order.
                // Retain local zoom boundaries for the layout transform.
                const items =
                    container.styles.display === DISPLAY.CONTENTS &&
                    childZoom === zoom &&
                    layoutParent.styles.isFlexOrGrid()
                        ? layoutParent
                        : container;
                parseNodeTree(context, childNode.shadowRoot ?? childNode, container, root, options, items);
            }
            if (container.isListOwner) {
                numberMarkers(context, childNode, style.computed, options.listItems);
                options.listItems = outer;
            }
        } else {
            // Pruned nodes are never reached by the root cleanup.
            container.restoreTree();
        }
    }
};

const createContainer = (
    context: Context,
    element: Element,
    tree: TreeOptions,
    zoom?: LayoutZoom,
    options: ElementContainerOptions = tree
): ElementContainer => {
    // A skipped control, frame or bitmap still contributes its own box.
    if (options.style?.skipContents) return new ElementContainer(context, element, options);
    if (isImageElement(element) || isLoadedRasterEmbed(element)) {
        return new ImageElementContainer(context, element, options);
    }

    if (isCanvasElement(element)) {
        return new CanvasElementContainer(context, element, options);
    }

    if (isSVGElement(element)) {
        return new SVGElementContainer(context, element, options, (tree.svgUrls ??= new LRUMap(32)), zoom?.scale);
    }

    if (isLIElement(element)) {
        return new LIElementContainer(context, element, options);
    }

    if (isOLElement(element)) {
        return new OLElementContainer(context, element, options);
    }

    if (isInputElement(element) || isTextareaElement(element) || isSelectElement(element)) {
        const field = isInputElement(element)
            ? new InputElementContainer(context, element, options)
            : isSelectElement(element)
              ? new SelectElementContainer(context, element, options)
              : new TextareaElementContainer(context, element, options);
        if (
            field.value &&
            field.styles.isVisible() &&
            (!(field instanceof InputElementContainer) || field.paintsText)
        ) {
            (tree.lineBoxes ??= []).push(field);
            if (
                tree.normalizeDom !== false &&
                field instanceof InputElementContainer &&
                isInputElement(element) &&
                (field.type === 'number' || field.type === 'search') &&
                !isVerticalWritingMode(field.styles.writingMode) &&
                (isGecko() ? field.type === 'number' : !field.isPlaceholder)
            ) {
                (tree.inputProbes ??= []).push({ element, field });
            }
        }
        return field;
    }

    if (isIFrameElement(element)) {
        return new IFrameElementContainer(
            context,
            element,
            (ctx, node, backgroundSource) =>
                parseTree(ctx, node, {
                    embedded: true,
                    normalizeDom: tree.normalizeDom,
                    cspNonce: tree.cspNonce,
                    languages: tree.languages,
                    fontDocument: tree.fontDocument,
                    backgroundSource
                }),
            options
        );
    }

    return new ElementContainer(context, element, options);
};

export const parseTree = (
    context: Context,
    element: HTMLElement,
    {
        normalizeDom,
        cspNonce,
        languages,
        fontDocument,
        backgroundSource,
        embedded
    }: ElementContainerOptions & {
        cspNonce?: string;
        languages?: CanvasLanguage;
        fontDocument?: Document;
        backgroundSource?: HTMLElement;
        embedded?: boolean;
    } = {}
): ElementContainer => {
    // Drop memoized markup as soon as parsing finishes, even when a caller
    // keeps the cloned document or reuses the same options and image cache.
    const style = inspectStyle(context, element);
    const options: TreeOptions = {
        backgroundSource,
        normalizeDom,
        cspNonce,
        languages,
        fontDocument: element.ownerDocument === fontDocument ? fontDocument : undefined,
        style,
        controlBorders: normalizeDom === false ? undefined : []
    };
    // A hidden root still provides bounds and styles to the renderer.
    const container = pruned(style)
        ? new ElementContainer(context, element, options)
        : createContainer(context, element, options);
    try {
        if (container.styles.isSubtreeVisible()) {
            if (embedded) {
                options.frameStyle = style.computed;
                if (!rootPaintClip(style.computed)) container.viewportOverflow = true;
            }
            // parseStackingContexts always starts a paint tree here. Only
            // a CSS stacking context isolates descendants from the backdrop.
            container.createsRealStackingContext =
                createsRealStackingContext(container) ||
                (!container.styles.zIndex.auto && isFlexOrGridItem(context, element));
            // The capture can start below the document's language declaration.
            const language = elementLanguage(element);
            if (language !== undefined) container.styles.language = language;
            container.styles.zoom = effectiveZoom(element, container.styles.zoom);
            applyZoom(container);
            if (container.styles.backgroundAttachment)
                resolveBackgroundAttachment(context, element, style.computed, container, options);
            if (!style.skipContents && !paintsOwnContents(element, container)) {
                parseNodeTree(context, element.shadowRoot ?? element, container, container, options);
            }
            if (style.display?.includes('list-item'))
                numberMarkers(context, element, style.computed, [
                    listItem(context, element, style.computed, container)
                ]);
            numberMarkers(context, element, style.computed, options.listItems);
            if (options.lineBoxes) measureLineBoxes(element.ownerDocument, options.lineBoxes);
            if (options.inputProbes) measureInputInsets(element.ownerDocument, options.inputProbes, cspNonce);
            if (options.controlBorders?.length)
                resolveControlBorders(element.ownerDocument, options.controlBorders, cspNonce);
        }
        return container;
    } catch (error) {
        container.restoreTree();
        throw error;
    }
};

// The capture root has no parsed layout parent. An explicit z-index
// also applies to flex and grid items, even when position is static.
const isFlexOrGridItem = (context: Context, element: Element): boolean => {
    for (let parent = composedParent(element); parent; parent = composedParent(parent)) {
        const display = context.config.window.getComputedStyle(parent).display;
        if (display !== 'contents')
            return display === 'flex' || display === 'inline-flex' || display === 'grid' || display === 'inline-grid';
    }
    return false;
};

const createsRealStackingContext = (container: ElementContainer): boolean => {
    return (
        container.styles.isPositionedWithZIndex() ||
        container.styles.position === POSITION.FIXED ||
        container.styles.position === POSITION.STICKY ||
        container.styles.mixBlendMode !== MIX_BLEND_MODE.NORMAL ||
        container.styles.opacity < 1 ||
        Boolean(container.styles.filter) ||
        Boolean(container.styles.backdropFilter) ||
        container.styles.clipPath.type !== CLIP_PATH_TYPE.NONE ||
        container.styles.maskImage.length > 0 ||
        Boolean(container.styles.webkitBoxReflect) ||
        container.styles.isolation === ISOLATION.ISOLATE ||
        Boolean(container.styles.willChange) ||
        container.styles.willChangeBackdrop ||
        container.styles.transformContext ||
        container.styles.contain === CONTAIN.PAINT_ISOLATION ||
        container.styles.isTransformed()
    );
};

const isAtomicInline = (styles: CSSParsedDeclaration): boolean =>
    (styles.display & (DISPLAY.INLINE_FLEX | DISPLAY.INLINE_BLOCK | DISPLAY.INLINE_GRID | DISPLAY.INLINE_TABLE)) !== 0;

// Atomic inlines keep their children in their own paint group (#137).
const createsStackingContext = (styles: CSSParsedDeclaration): boolean =>
    styles.isPositioned() || styles.isFloating() || isAtomicInline(styles);
