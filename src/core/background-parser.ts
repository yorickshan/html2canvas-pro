import { contained } from '../css/property-descriptors/contain';
import { parseColor, TRANSPARENT_COLOR, type Color } from '../css/types/color';
import { isTransparent } from '../css/types/color-utilities';
import type { Context } from './context';
import { isBlink, isWebKit } from './paint-model';

// Only the document paint root carries a layer. Keep the element
// reference out of the paint tree, including in recursive frames.
export interface DocumentLayer {
    opacity: number;
    grouped: boolean;
    bodyBackdrop?: Color;
    mix: boolean;
}

interface DocumentBackground {
    element: HTMLElement;
    color: Color;
    layer?: DocumentLayer;
}

// The document paints its propagated colour once over the entire viewport.
// Keep the source so descendants with the same colour still paint normally.
export const documentBackground = (
    context: Context,
    element: HTMLElement,
    view = element.ownerDocument.defaultView ?? context.config.window,
    topLevel = false
): DocumentBackground | null => {
    const doc = element.ownerDocument;
    if (element !== doc.documentElement) return null;
    const root = view.getComputedStyle(element);
    // Without a root box there is no colour to propagate. In Firefox
    // an iframe mounted under display:none can have no computed style.
    if (root.display === 'none' || !root.backgroundColor) return null;
    let color = parseColor(context, root.backgroundColor);
    let source = element;
    const opacity = parseFloat(root.opacity || '1');
    const hidden = root.visibility === 'hidden';
    let bodyBackdrop: Color | undefined;
    if (isTransparent(color)) {
        if (!doc.body || (root.backgroundImage && root.backgroundImage !== 'none') || contained(root)) return null;
        const body = view.getComputedStyle(doc.body);
        if (body.display === 'none' || !body.backgroundColor || contained(body)) return null;
        color = parseColor(context, body.backgroundColor);
        if (isTransparent(color)) return null;
        source = doc.body;
    } else if (isWebKit()) {
        if (!topLevel && hidden) return null;
        // A top-level WebKit viewport can expose the body colour
        // behind the root. Keep its ordinary local paint as well.
        if (topLevel && doc.body && (opacity < 1 || hidden)) {
            const body = view.getComputedStyle(doc.body);
            if (body.display !== 'none' && body.backgroundColor) {
                const backing = parseColor(context, body.backgroundColor);
                if (!isTransparent(backing)) bodyBackdrop = backing;
            }
        }
    }
    if (opacity === 1 && !bodyBackdrop) return { element: source, color };
    const grouped = opacity < 1 && (isBlink() || (isWebKit() && (!topLevel || (!!bodyBackdrop && !hidden))));
    // Two translucent layers must share the same backing. Add the
    // uncovered body contribution before applying the root colour.
    const mix = grouped && opacity > 0 && !!bodyBackdrop && (color & 255) !== 255;
    return { element: source, color, layer: { opacity, grouped, bodyBackdrop, mix } };
};

export const parseBackgroundColor = (
    context: Context,
    element: HTMLElement,
    backgroundColorOverride?: string | null,
    background = documentBackground(context, element)
): Color =>
    background?.color ??
    (typeof backgroundColorOverride === 'string'
        ? parseColor(context, backgroundColorOverride)
        : backgroundColorOverride === null
          ? TRANSPARENT_COLOR
          : 0xffffffff);
