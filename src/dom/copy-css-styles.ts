/**
 * Copying and restoring styles on cloned elements.
 *
 * copyCSSStyles copies every computed CSS property of the source element onto
 * the clone's inline style so the clone renders identically without
 * stylesheets (the clone iframe only carries the <style> tags the cloner could
 * read). copySVGStyles copies the much smaller set that SVG content needs.
 */

// Blink can lazily create a style attribute after a CSSOM write. Check
// its presence first so removal cannot leave style="" matching [style].
// An originally empty attribute must still be restored verbatim.
export const restoreInlineStyle = (element: Element, inline: string | null): void => {
    if (inline !== null) element.setAttribute('style', inline);
    else if (element.hasAttribute('style')) element.removeAttribute('style');
};

const ignoredStyleProperties = [
    'all', // #2476
    'd', // #2483
    'content' // Safari shows pseudoelements if content is set
];

// WebKit reparses serialized inline styles in cloneNode(). A script-set
// 1.833333333px can become 1.833333px, crossing a layout unit at zoom:3.
// Read only specified pixel lengths, without forcing layout or freezing
// relative units that should respond to the clone's viewport.
export const copyInlineLengths = (source: HTMLElement | SVGElement, target: HTMLElement | SVGElement): void => {
    const inline = target.getAttribute('style');
    if (!inline || !/\.\d{4,}px/.test(inline) || !source.attributeStyleMap || !target.attributeStyleMap) return;
    const style = source.style;
    for (let i = 0; i < style.length; i++) {
        const key = style.item(i);
        if (!/^(?:(?:margin-|padding-)?(?:top|right|bottom|left)|(?:min-|max-)?(?:width|height))$/.test(key)) continue;
        const length = source.attributeStyleMap.get(key);
        if (!length || !('unit' in length) || length.unit !== 'px' || !('value' in length)) continue;
        const copy = target.attributeStyleMap.get(key);
        if (copy && 'value' in copy && length.value !== copy.value && typeof length.value === 'number') {
            target.style.setProperty(key, String(length.value) + 'px', style.getPropertyPriority(key));
        }
    }
};

const styleProperties = (style: CSSStyleDeclaration): string[] => {
    const names: string[] = [];
    for (let i = style.length - 1; i >= 0; i--) {
        const property = style.item(i);
        // fix: Chrome_138 ignore custom properties
        if (!ignoredStyleProperties.includes(property) && !property.startsWith('--')) names.push(property);
    }
    // Blink 120 can expose the values without listing the properties.
    // A foreignObject still needs the containing block and paint clip.
    if ('contain' in style && !names.includes('contain')) names.push('contain');
    if ('contentVisibility' in style && !names.includes('content-visibility')) names.push('content-visibility');
    return names;
};

// CSSOM enumerates the supported longhands in the same order for every
// computed declaration in one document. Custom properties vary by element
// and are excluded above. Never retain a live declaration or its values.
// https://drafts.csswg.org/cssom/#dom-window-getcomputedstyle
export class ComputedStyleSerializer {
    private properties?: string[];

    // getComputedStyle resolves the cascade. Only a specified declaration
    // (e.g. element.style passed to copyCSSStyles) carries !important.
    constructor(private readonly preservePriority = false) {}

    text(style: CSSStyleDeclaration): string {
        if (!style.length) return '';
        const parts: string[] = [];
        for (const property of (this.properties ??= styleProperties(style))) {
            const value = style.getPropertyValue(property);
            if (!value) continue;
            const priority = this.preservePriority && style.getPropertyPriority(property);
            parts.push(priority ? `${property}:${value} !${priority}` : `${property}:${value}`);
        }
        return parts.length ? parts.join(';') + ';' : '';
    }

    copy<T extends HTMLElement | SVGElement>(style: CSSStyleDeclaration, target: T): T {
        const text = this.text(style);
        if (text) target.style.cssText = text;
        return target;
    }
}

// Standalone callers may also pass inline styles with different keys.
export const copyCSSStyles = <T extends HTMLElement | SVGElement>(style: CSSStyleDeclaration, target: T): T =>
    new ComputedStyleSerializer(true).copy(style, target);

/**
 * The computed properties that can change how SVG content renders once the
 * <svg> is serialized to a standalone image (SVGElementContainer). Copying
 * all ~800 computed properties onto every <svg>, <path>, <circle>, ...
 * dominated clone time on icon-heavy pages, while the rest (box model,
 * flex/grid, backgrounds, borders, scrolling, animation, ...) has no effect
 * on SVG content. The outer <svg>'s own box is laid out and painted by
 * html2canvas from the clone document, like any HTML element; inlining those
 * properties too made the image paint its border/background/padding a second
 * time inside the box.
 *
 * Inherited properties are listed too: the serialized image no longer sees
 * the page's stylesheets, so each element carries its resolved value.
 * Longhands are preferred over shorthands so the copied values round-trip
 * in every engine. `d` stays excluded (#2483), as in copyCSSStyles.
 */
const SVG_GRAPHICS_PROPERTIES: readonly string[] = [
    // paint
    'color',
    'fill',
    'fill-opacity',
    'fill-rule',
    'stroke',
    'stroke-width',
    'stroke-opacity',
    'stroke-linecap',
    'stroke-linejoin',
    'stroke-miterlimit',
    'stroke-dasharray',
    'stroke-dashoffset',
    'paint-order',
    'vector-effect',
    'marker-start',
    'marker-mid',
    'marker-end',
    'color-interpolation',
    'color-interpolation-filters',
    'shape-rendering',
    'text-rendering',
    'image-rendering',
    // visibility, clipping and compositing
    'display',
    'visibility',
    'opacity',
    'overflow-x',
    'overflow-y',
    'clip-path',
    'clip-rule',
    'mask-image',
    'filter',
    'mix-blend-mode',
    'isolation',
    // transforms
    'transform',
    'transform-origin',
    'transform-box',
    'translate',
    'rotate',
    'scale',
    // Font-relative units can also affect geometry and stroke widths.
    'font-family',
    'font-size'
];

const SVG_MASK_PROPERTIES = [
    'mask-mode',
    'mask-repeat',
    'mask-position',
    'mask-clip',
    'mask-origin',
    'mask-size',
    'mask-composite'
];

export const SVG_STYLE_PROPERTIES: readonly string[] = /* @__PURE__ */ SVG_GRAPHICS_PROPERTIES.concat(
    SVG_MASK_PROPERTIES,
    'mask-type',
    'stop-color',
    'stop-opacity',
    'flood-color',
    'flood-opacity',
    'lighting-color',
    // geometry properties (SVG 2)
    'x',
    'y',
    'cx',
    'cy',
    'r',
    'rx',
    'ry',
    'width',
    'height',
    // text
    'font-size-adjust',
    'font-style',
    'font-weight',
    'font-stretch',
    'font-variant-caps',
    'font-variant-ligatures',
    'font-variant-numeric',
    'font-variant-east-asian',
    'font-variant-position',
    'font-variant-alternates',
    'font-kerning',
    'font-feature-settings',
    'font-variation-settings',
    'font-optical-sizing',
    'letter-spacing',
    'word-spacing',
    'text-anchor',
    'dominant-baseline',
    'alignment-baseline',
    'baseline-shift',
    'text-decoration-line',
    'text-decoration-color',
    'text-decoration-style',
    'text-decoration-thickness',
    'text-transform',
    'white-space',
    'writing-mode',
    'text-orientation',
    'direction',
    'unicode-bidi'
);

// Geometry properties are not inherited. A path cannot use a circle's
// radius, and a tree of shapes cannot contain filter or gradient stops.
/* @__NO_SIDE_EFFECTS__ */
const shapeProperties = (...geometry: string[]) => [...SVG_GRAPHICS_PROPERTIES, ...geometry];
const SVG_SHAPES = new Map<string, readonly string[]>([
    ['circle', shapeProperties('cx', 'cy', 'r')],
    ['ellipse', shapeProperties('cx', 'cy', 'rx', 'ry')],
    ['rect', shapeProperties('x', 'y', 'width', 'height', 'rx', 'ry')],
    ['line', SVG_GRAPHICS_PROPERTIES],
    ['path', SVG_GRAPHICS_PROPERTIES],
    ['polygon', SVG_GRAPHICS_PROPERTIES],
    ['polyline', SVG_GRAPHICS_PROPERTIES]
]);
const VIEWPORT_PROPERTIES = shapeProperties('x', 'y', 'width', 'height');

const propertiesFor = (target: SVGElement): readonly string[] => {
    if (target.localName !== 'svg') return SVG_SHAPES.get(target.localName) ?? SVG_STYLE_PROPERTIES;
    if (!target.firstElementChild) return SVG_STYLE_PROPERTIES;
    for (let child: Element | null = target.firstElementChild; child; child = child.nextElementSibling) {
        if (!SVG_SHAPES.has(child.localName)) return SVG_STYLE_PROPERTIES;
    }
    return VIEWPORT_PROPERTIES;
};

// <use> instances inherit paint from the instance, not the <defs> tree.
// Inline only the values the referenced graphics actually change.
const SVG_INHERITED_PAINT = new Set([
    'color',
    'fill',
    'fill-opacity',
    'fill-rule',
    'stroke',
    'stroke-width',
    'stroke-opacity',
    'stroke-linecap',
    'stroke-linejoin',
    'stroke-miterlimit',
    'stroke-dasharray',
    'stroke-dashoffset',
    'paint-order',
    'visibility',
    'marker-start',
    'marker-mid',
    'marker-end'
]);

/**
 * Copies only SVG_STYLE_PROPERTIES onto an SVG element clone. The values
 * are appended to the clone's own inline declarations (rather than replacing
 * them as copyCSSStyles does), so they win where both are set and nothing the
 * original's style attribute declared is lost.
 */
export const copySVGStyles = <T extends SVGElement>(
    style: CSSStyleDeclaration,
    target: T,
    referenceParent?: CSSStyleDeclaration,
    outerViewport = false
): T => {
    const parts: string[] = [];
    const properties = propertiesFor(target);
    for (const property of properties) {
        // Keep the author's sizing rules until the clone is laid out.
        // Computed CSS pixels can lose precision and freeze percentages
        // against the original viewport. Nested SVG geometry still needs
        // its stylesheet values inside the standalone image.
        if (outerViewport && (property === 'width' || property === 'height')) continue;
        const value = style.getPropertyValue(property);
        if (!value) continue;
        if (referenceParent && SVG_INHERITED_PAINT.has(property)) {
            const specified = target.style.getPropertyValue(property) || target.getAttribute(property);
            if (!specified && value === referenceParent.getPropertyValue(property)) continue;
            if (specified?.toLowerCase() === 'currentcolor' && value === style.color) continue;
        }
        parts.push(`${property}:${value}`);
        if (property === 'mask-image' && value !== 'none' && properties !== SVG_STYLE_PROPERTIES) {
            for (const field of SVG_MASK_PROPERTIES) {
                const mask = style.getPropertyValue(field);
                if (mask) parts.push(`${field}:${mask}`);
            }
        }
    }
    if (parts.length > 0) {
        const inline = target.style.cssText.trim();
        const separator = inline === '' || inline.endsWith(';') ? '' : ';';
        target.setAttribute('style', `${inline}${separator}${parts.join(';')};`);
    }
    return target;
};
