import { isBlink, isWebKit } from '../core/paint-model';
import { restoreInlineStyle } from './copy-css-styles';
import {
    isCanvasElement,
    isIFrameElement,
    isImageElement,
    isInputElement,
    isSelectElement,
    isSVGElement,
    isTextareaElement
} from './node-type-guards';

// content-visibility skips a box's contents, including replaced paint,
// but the box itself keeps its background and border. Non-atomic inline
// boxes and internal table boxes cannot always establish containment.
export const skipsContents = (element: Element, style: CSSStyleDeclaration, display: string): boolean => {
    if (style.contentVisibility !== 'hidden') return false;
    if (display === 'contents' || display === 'none' || display.startsWith('ruby')) return false;
    if (display === 'inline' || display === 'inline list-item') {
        return (
            isImageElement(element) ||
            isCanvasElement(element) ||
            isSVGElement(element) ||
            isIFrameElement(element) ||
            isInputElement(element) ||
            isSelectElement(element) ||
            isTextareaElement(element) ||
            element.tagName === 'VIDEO' ||
            element.tagName === 'OBJECT' ||
            element.tagName === 'EMBED' ||
            (element.tagName === 'BUTTON' && !isWebKit())
        );
    }
    if (display.includes('table')) return isBlink() ? display === 'table-cell' : display === 'table-caption';
    return true;
};

// Revealing skipped content must preserve its containing block and clip.
// Auto implies layout, style and paint, but not size containment.
export const showAutoContent = (style: CSSStyleDeclaration, contain: string): void => {
    style.setProperty('content-visibility', 'visible', 'important');
    if (contain !== 'strict' && contain !== 'content') {
        const value = contain.includes('inline-size')
            ? 'inline-size layout style paint'
            : contain.includes('size')
              ? 'strict'
              : 'content';
        style.setProperty('contain', value, 'important');
    }
};

type BoxElement = HTMLElement | SVGElement;
export type AutoContents = Map<BoxElement, string | undefined>;

// A skipped WebKit box cannot expose its children along an open axis.
// Check the same child with and without the auto flag. The offscreen
// clone reports skipped for *all* auto boxes before its first frame.
export const skippedOverflow = (node: Element, style: CSSStyleDeclaration): string | undefined => {
    if (!isWebKit()) return;
    const axis = style.overflow;
    if (axis !== 'clip visible' && axis !== 'visible clip') return;
    const child = node.firstElementChild;
    if (child?.checkVisibility?.() && !child.checkVisibility({ contentVisibilityAuto: true })) return axis;
};

// The mount is offscreen. Waiting for animation frames doesn't guarantee
// that an auto box will become relevant. Size it before reading the target
// or any ancestors. Read all post-hook values before the first write.
export const prepareAutoLayout = (
    root: HTMLElement,
    candidates: AutoContents | undefined,
    hook: boolean
): (() => void) | undefined => {
    if (hook) {
        if (root.style.contentVisibility === 'auto' && !candidates?.has(root))
            (candidates ??= new Map()).set(root, undefined);
        for (const child of root.querySelectorAll<BoxElement>('[style*="content-visibility" i]')) {
            if (child.style?.contentVisibility === 'auto' && !candidates?.has(child))
                (candidates ??= new Map()).set(child, undefined);
        }
    }
    if (!candidates) return;
    const doc = root.ownerDocument;
    const view = doc.defaultView;
    if (!view) return;
    const changes: [BoxElement, string | null, string, boolean][] = [];
    for (const [element, axis] of candidates) {
        if (element.ownerDocument !== doc || !element.isConnected) continue;
        const style = view.getComputedStyle(element);
        if (style.contentVisibility === 'auto')
            changes.push([
                element,
                element.getAttribute('style'),
                style.contain,
                axis !== undefined && axis === style.overflow
            ]);
    }
    if (!changes.length) return;
    const restore = () => {
        for (const [element, inline] of changes) restoreInlineStyle(element, inline);
    };
    try {
        for (const [element, , contain, closed] of changes) {
            element.style.setProperty('transition-property', 'none', 'important');
            showAutoContent(element.style, contain);
            if (closed) element.style.setProperty('overflow', 'clip', 'important');
        }
        return restore;
    } catch (error) {
        restore();
        throw error;
    }
};
