import { CSSParsedDeclaration, CSSParsedPseudoDeclaration } from '../css/index';
import { TextContainer } from './text-container';
import { Bounds, parseBounds } from '../css/layout/bounds';
import { Context } from '../core/context';
import { DebuggerType, isDebugging } from '../core/debugger';
import { DOMNormalizer, OriginalStyles } from './dom-normalizer';
import { FilterReferences, resolveFilterReferences } from './filter-reference';
import { BORDER_STYLE } from '../css/property-descriptors/border-style';
import { DISPLAY } from '../css/property-descriptors/display';
import { TEXT_DECORATION_LINE } from '../css/property-descriptors/text-decoration-line';
import { isStringToken } from '../css/syntax/parser';
import { contains } from '../core/bitwise';

// Browsers shade the default inset border of <hr> and <iframe> from this
// colour, although its computed value is the element's text colour.
const DEFAULT_INSET_BORDER_COLOR = 0xeeeeeeff;

const useDefaultInsetBorderColor = (styles: CSSParsedDeclaration): void => {
    if (styles.borderTopStyle === BORDER_STYLE.INSET && styles.borderTopColor === styles.color)
        styles.borderTopColor = DEFAULT_INSET_BORDER_COLOR;
    if (styles.borderRightStyle === BORDER_STYLE.INSET && styles.borderRightColor === styles.color)
        styles.borderRightColor = DEFAULT_INSET_BORDER_COLOR;
    if (styles.borderBottomStyle === BORDER_STYLE.INSET && styles.borderBottomColor === styles.color)
        styles.borderBottomColor = DEFAULT_INSET_BORDER_COLOR;
    if (styles.borderLeftStyle === BORDER_STYLE.INSET && styles.borderLeftColor === styles.color)
        styles.borderLeftColor = DEFAULT_INSET_BORDER_COLOR;
};

export interface ElementContainerOptions {
    normalizeDom?: boolean;
}

export class ElementContainer {
    readonly styles: CSSParsedDeclaration;
    readonly textNodes: TextContainer[] = [];
    readonly elements: ElementContainer[] = [];
    bounds: Bounds;

    /** Styles of the elements that decorate the text of this one, outermost first. */
    textDecorations: readonly CSSParsedDeclaration[];

    /**
     * Bounds of the <legend> child of a <fieldset>, when present. Browsers break
     * the fieldset's top border where the legend sits; the renderer uses these
     * bounds to leave a matching gap (issue #227).
     */
    readonly legendBounds?: Bounds;

    /**
     * Same-document `filter: url(#id)` references, resolved while the cloned
     * DOM is available. The surface compositor renders them in an SVG pass.
     */
    readonly filterReferences?: FilterReferences;

    /** Text from `::marker { content }`, empty when the page hides the marker that way. */
    readonly markerText?: string;

    createsStackingContext = false;
    createsRealStackingContext = false;
    isListOwner = false;
    debugRender = false;

    private originalStyles?: OriginalStyles;
    private originalElement?: Element;

    constructor(
        protected readonly context: Context,
        element: Element,
        options: ElementContainerOptions = {}
    ) {
        if (isDebugging(element, DebuggerType.PARSE)) {
            debugger;
        }

        this.styles = new CSSParsedDeclaration(context, context.config.window.getComputedStyle(element, null));
        // An element without a box cannot decorate. `none` is parsed as BLINK, which draws nothing either.
        const decorates =
            !contains(this.styles.display, DISPLAY.CONTENTS) &&
            this.styles.textDecorationLine.some((line) => line !== TEXT_DECORATION_LINE.BLINK);
        this.textDecorations = decorates ? [this.styles] : [];

        if (element.tagName === 'HR' || element.tagName === 'IFRAME') useDefaultInsetBorderColor(this.styles);

        if (contains(this.styles.display, DISPLAY.LIST_ITEM)) {
            const marker = context.config.window.getComputedStyle(element, '::marker');
            const content = marker.content ? new CSSParsedPseudoDeclaration(context, marker).content : null;
            if (content?.every(isStringToken)) this.markerText = content.map((token) => token.value).join('');
        }

        const shouldNormalize = options.normalizeDom !== false;
        // Outer <svg> elements normalize like HTML containers: their CSS
        // transform must not survive bounds measurement, or the paint-time
        // TransformEffect applies it a second time (issue #244).
        if (shouldNormalize) {
            this.originalStyles = DOMNormalizer.normalizeElement(element, this.styles);
            if (this.originalStyles) this.originalElement = element;
        }

        this.bounds = parseBounds(this.context, element);

        if (element.tagName === 'FIELDSET') {
            const legend = element.querySelector(':scope > legend');
            if (legend) {
                const legendBounds = parseBounds(this.context, legend);
                this.legendBounds = legendBounds;

                // A <fieldset>'s legend is centered on its top border line and
                // overflows ABOVE it. Chrome's getBoundingClientRect() for the
                // fieldset includes that overflow, so bounds.top is too high and
                // the border would be drawn above the legend. Shift the bounds so
                // the top border sits at the legend's vertical center, matching
                // how the browser renders fieldset + legend (issue #227).
                const borderBoxTop = legendBounds.top + legendBounds.height / 2 - this.styles.borderTopWidth / 2;
                this.bounds = new Bounds(
                    this.bounds.left,
                    borderBoxTop,
                    this.bounds.width,
                    this.bounds.height - (borderBoxTop - this.bounds.top)
                );
            }
        }

        this.filterReferences = resolveFilterReferences(element, this.styles.filter, this.bounds);

        if (isDebugging(element, DebuggerType.RENDER)) {
            this.debugRender = true;
        }
    }

    /**
     * Restore original element styles (if normalized)
     * Call this after rendering is complete to clean up DOM state
     */
    restore(): void {
        if (this.originalStyles && this.originalElement) {
            DOMNormalizer.restoreElement(this.originalElement, this.originalStyles);
            // Clear references to prevent memory leaks
            this.originalStyles = undefined;
            this.originalElement = undefined;
        }
    }

    /**
     * Recursively restore all elements in the tree
     * Call this on the root container after rendering is complete
     */
    restoreTree(): void {
        this.restore();
        // Recursively restore all child elements
        for (const child of this.elements) {
            child.restoreTree();
        }
    }
}
