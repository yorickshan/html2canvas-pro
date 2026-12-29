/**
 * DOM Normalizer
 * Handles DOM side effects that need to happen before rendering
 * Extracted from ElementContainer to follow SRP
 */

import { CSSParsedDeclaration } from '../css';
import { isReliefStyle } from '../css/property-descriptors/border-style';
import { isBlink } from '../core/paint-model';
import { showAutoContent } from './content-visibility';
import { restoreInlineStyle } from './copy-css-styles';
import { isHTMLElementNode, isSVGElementNode } from './node-type-guards';

export interface OriginalStyles {
    // Preserve shorthand declarations and priorities, including the
    // difference between a missing style attribute and an empty one.
    inline: string | null;
}

/**
 * Normalize element styles for accurate rendering
 * This includes disabling animations and neutralizing transforms.
 */
export class DOMNormalizer {
    // Blink uses a neutral base for currentColor on 3D borders. CSSOM
    // resolves it to the text colour, which can also be an explicit RGB.
    // A batch can supply an active probe. Otherwise change only the
    // element in the cloned document and restore its exact inline styles.
    static resolveBorderColors(
        element: Element,
        s: CSSParsedDeclaration,
        computed: CSSStyleDeclaration,
        activeProbe?: string
    ): void {
        const top = isReliefStyle(s.borderTopStyle) && s.borderTopColor === s.color;
        const right = isReliefStyle(s.borderRightStyle) && s.borderRightColor === s.color;
        const bottom = isReliefStyle(s.borderBottomStyle) && s.borderBottomColor === s.color;
        const left = isReliefStyle(s.borderLeftStyle) && s.borderLeftColor === s.color;
        if (!(top || right || bottom || left) || !isBlink() || !isHTMLElementNode(element)) return;

        const original = activeProbe ? undefined : { inline: element.getAttribute('style') };
        const probe = activeProbe ?? (computed.color === 'rgb(1, 2, 3)' ? 'rgb(4, 5, 6)' : 'rgb(1, 2, 3)');
        try {
            if (original) element.style.setProperty('color', probe, 'important');
            if (top && computed.borderTopColor === probe) s.borderTopColor = 0xeeeeeeff;
            if (right && computed.borderRightColor === probe) s.borderRightColor = 0xeeeeeeff;
            if (bottom && computed.borderBottomColor === probe) s.borderBottomColor = 0xeeeeeeff;
            if (left && computed.borderLeftColor === probe) s.borderLeftColor = 0xeeeeeeff;
        } finally {
            if (original) DOMNormalizer.restoreElement(element, original);
        }
    }

    /**
     * Normalize a single element and return original styles.
     *
     * ## Why we replace transforms with an identity value instead of "none"
     *
     * `getBoundingClientRect()` returns visual (post-transform) coordinates, so we
     * must neutralize any active transform before measuring element bounds.
     *
     * The naive approach of setting `transform: none` (or `rotate: none`) has a
     * critical side-effect: per **CSS Transforms Level 2**, an element whose
     * `transform` is non-none automatically becomes the **containing block** for
     * all of its `position: absolute` *and* `position: fixed` descendants.
     * Setting it to `none` destroys that role, causing children to resolve their
     * percentage dimensions and offsets against an unintended ancestor — which
     * produces completely wrong bounds.
     *
     * Solution: instead of removing the transform, we replace it with a visually
     * inert identity value:
     *
     * - `transform: scale(0.5)` → `transform: translate(0, 0)`
     *   - `translate(0, 0)` is an identity transform (no visual change, no layout shift).
     *   - `getBoundingClientRect()` returns the same layout-space coordinates as
     *     if there were no transform at all.
     *   - Because the value is still non-none, the element **remains a containing
     *     block** for both `position: absolute` and `position: fixed` descendants.
     *
     * - `rotate: 45deg` → `rotate: 0deg`
     *   - `0deg` is the identity rotation; `0deg ≠ none`, so the same containing-
     *     block guarantee holds.
     *
     * @param element - Element to normalize
     * @param styles - Parsed CSS styles
     * @returns Original inline style for restoration, if anything changed
     */
    static normalizeElement(
        element: Element,
        styles: CSSParsedDeclaration,
        computed?: CSSStyleDeclaration
    ): OriginalStyles | undefined {
        // A nested frame or a new rule in a clone hook may introduce
        // automatic content that wasn't present in the source document.
        const automatic = computed?.contentVisibility === 'auto';
        const transformed = styles.isTransformed();
        const animated = styles.animationDuration.some((duration) => duration > 0);
        // The common path needs neither a style snapshot nor a DOM reference.
        if ((!automatic && !transformed && !animated) || (!isHTMLElementNode(element) && !isSVGElementNode(element))) {
            return undefined;
        }

        const original = { inline: element.getAttribute('style') };
        const style = element.style;
        // The clone's stylesheet cannot reach a shadow tree or override
        // inline !important transitions while neutralizing transforms.
        style.setProperty('transition-property', 'none', 'important');
        if (automatic) showAutoContent(style, computed.contain);
        if (animated) style.setProperty('animation-duration', '0s', 'important');
        // Author !important rules must also be neutralised for measurement.
        // An identity transform keeps the containing block for descendants
        // even on browsers with partial support for individual transforms.
        if (transformed) style.setProperty('transform', 'translate(0, 0)', 'important');
        if (styles.rotate !== null) style.setProperty('rotate', '0deg', 'important');
        if (styles.translate !== null) style.setProperty('translate', '0px', 'important');
        if (styles.scale !== null) style.setProperty('scale', '1', 'important');
        return original;
    }

    static restoreElement(element: Element, original?: OriginalStyles): void {
        if (original) restoreInlineStyle(element, original.inline);
    }
}
