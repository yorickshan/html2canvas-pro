import { contains } from '../core/bitwise';
import { FEATURES } from '../core/features';
import { DISPLAY } from '../css/property-descriptors/display';
import { LIST_STYLE_POSITION } from '../css/property-descriptors/list-style-position';
import { LIST_STYLE_TYPE } from '../css/property-descriptors/list-style-type';
import { isVerticalWritingMode } from '../css/property-descriptors/writing-mode';
import type { DocumentLayer } from '../core/background-parser';
import type { LineMetrics } from './line-measurement';
import { CSSParsedDeclaration, CSSParsedPseudoDeclaration } from '../css/index';
import { isStringToken, nonWhiteSpace } from '../css/syntax/parser';
import { TextContainer } from './text-container';
import { Bounds, parseBounds } from '../css/layout/bounds';
import type { BoxGeometry } from '../render/box-sizing';
import { Context } from '../core/context';
import { DebuggerType, isDebugging } from '../core/debugger';
import { DOMNormalizer, OriginalStyles } from './dom-normalizer';
import { normalizeTableBorders, type TableBorderCache } from './table-borders';
import { clientRectScale, type LayoutZoom } from './layout-zoom';
import { FilterReferences, resolveFilterReferences } from './filter-reference';
import { applyControlTheme, type ControlBorder, type ControlFrame, prepareControlBorder } from './control-border';
import { type Color, parseColor } from '../css/types/color';
import { summaryMarker } from './details';
import { isElementNode, isTextNode } from './node-type-guards';

export interface ElementContainerOptions {
    normalizeDom?: boolean;
    parentZoom?: number;
    controlBorders?: ControlBorder[];
    tableBorders?: TableBorderCache;
    // Scoped to one element. Reuse the style and the values that the
    // parser already needed to decide whether to descend into the node.
    style?: { computed: CSSStyleDeclaration; display: string; opacity: string; skipContents?: boolean };
}

export const computedStyle = (
    context: Context,
    element: Element,
    options: ElementContainerOptions
): CSSStyleDeclaration => options.style?.computed ?? context.config.window.getComputedStyle(element, null);

export const hasListMarker = ({ styles, summaryMarker }: ElementContainer): boolean =>
    summaryMarker !== undefined ||
    (contains(styles.display, DISPLAY.LIST_ITEM) &&
        (styles.listStyleImage !== null || styles.listStyleType !== LIST_STYLE_TYPE.NONE));

export const hasInsideDisclosure = ({ styles, summaryMarker, markerText }: ElementContainer): boolean =>
    summaryMarker !== undefined ||
    (styles.listStylePosition === LIST_STYLE_POSITION.INSIDE &&
        (styles.listStyleType === LIST_STYLE_TYPE.DISCLOSURE_OPEN ||
            styles.listStyleType === LIST_STYLE_TYPE.DISCLOSURE_CLOSED) &&
        !styles.listStyleImage &&
        markerText === undefined);

// The probe and painter must agree on the displayed size. The native
// control and Blink paint triangles, other models shape a font glyph.
export const disclosureZoom = (item: ElementContainer): LayoutZoom | undefined =>
    item.layoutZoom &&
    hasInsideDisclosure(item) &&
    !item.styles.letterSpacing &&
    !isVerticalWritingMode(item.styles.writingMode)
        ? item.layoutZoom
        : undefined;

const shiftsMarker = (align: string, rtl: boolean): boolean =>
    align === 'center' || align === 'end' || align === (rtl ? 'left' : 'right');

// A single text node can split into several bidi runs. Find the visual
// inline-start edge on its first line, including spaces with no ink.
const alignedMarkerRun = (
    context: Context,
    element: Element,
    style: CSSStyleDeclaration,
    scale: number
): Bounds | undefined => {
    const text = element.firstChild;
    if (!text || text !== element.lastChild || style.writingMode !== 'horizontal-tb') return;
    const rtl = style.direction === 'rtl';
    const last = style.textAlignLast;
    const align = last && last !== 'auto' ? last : style.textAlign;
    // A nonbreaking space can wrap without yielding a paintable text
    // run. In Blink even a start-aligned RTL marker then moves or vanishes.
    if (
        !shiftsMarker(align, rtl) &&
        !(
            rtl &&
            isTextNode(text) &&
            text.data.includes('\u00a0') &&
            !text.data.trim() &&
            FEATURES.CSS_PAINT_MODEL === 'blink'
        )
    )
        return;
    try {
        if (isElementNode(text)) {
            // A taller inline also participates in the shared baseline probe.
            // Only its unshifted inline box can anchor the marker directly.
            const first = text.firstChild;
            if (!first || first !== text.lastChild || !isTextNode(first)) return;
            const inner = element.ownerDocument.defaultView?.getComputedStyle(text);
            if (
                inner?.display !== 'inline' ||
                inner.position !== 'static' ||
                inner.marginLeft !== '0px' ||
                inner.marginRight !== '0px' ||
                !(parseFloat(inner.fontSize) > parseFloat(style.fontSize))
            )
                return;
            const rects = text.getClientRects();
            const rect = rects[0];
            return rects.length === 1 && rect && rect.width > 0
                ? Bounds.fromClientRect(context, rect, scale)
                : undefined;
        }
        if (!isTextNode(text)) return;
        const range = element.ownerDocument.createRange();
        range.selectNodeContents(text);
        const rects = range.getClientRects();
        const first = rects[0];
        if (!first) return;
        let run = first;
        for (let i = 1; i < rects.length; i++) {
            const part = rects[i]!;
            if (part.top !== first.top) {
                // text-align-last does not control the first of several lines.
                if (align !== style.textAlign && !shiftsMarker(style.textAlign, rtl)) return;
                break;
            }
            if (rtl ? part.right > run.right : part.left < run.left) run = part;
        }
        if (run.width > 0) return Bounds.fromClientRect(context, run, scale);
    } catch {
        // Restricted or incomplete Range implementations still get
        // the usual marker at the start of the content box.
    }
};

export class ElementContainer {
    declare lineMetrics?: LineMetrics;
    declare layoutZoom?: LayoutZoom;
    // Cumulative snapping coordinates for boxes and tiles, plus the
    // translation applied once at the start of the owning layer.
    declare paintOffset?: LayoutZoom & { dx: number; dy: number };
    // This box supplies the viewport's overflow, not a second clip.
    declare viewportOverflow?: true;
    declare backgroundViewport?: Bounds;
    declare backgroundScroll?: Bounds;
    // A themed widget may paint only part of its CSS border box. Keep
    // transforms, clip-path, masks and the surface bounds on the full box.
    declare controlBounds?: Bounds;
    declare clipBoxStyle?: BoxGeometry['styles'];
    declare controlBorder?: Color;
    declare controlFrame?: ControlFrame;
    readonly styles: CSSParsedDeclaration;
    readonly textNodes: TextContainer[] = [];
    readonly elements: ElementContainer[] = [];
    bounds: Bounds;

    get blinkGrid(): number | undefined {
        return this.context.blinkGrid;
    }

    get hasText(): boolean {
        return !!this.lineMetrics || this.textNodes.some((node) => node.textBounds.length > 0);
    }

    /**
     * Bounds of the <legend> child of a <fieldset>, when present. Browsers break
     * the fieldset's top border where the legend sits; the renderer uses these
     * bounds to leave a matching gap (issue #227).
     */
    readonly legendBounds?: Bounds;
    // The fieldset's layout box includes the legend above its top border.
    declare fieldset?: { legend: Element; bounds: Bounds; paint: boolean };
    declare isLegend?: true;

    /**
     * Same-document `filter: url(#id)` references, resolved while the cloned
     * DOM is available. The surface compositor renders them in an SVG pass.
     */
    readonly filterReferences?: FilterReferences;

    createsStackingContext = false;
    createsRealStackingContext = false;
    isListOwner = false;
    declare listOrdinal?: number;
    // An explicit empty string suppresses the default disclosure glyph.
    declare readonly markerText?: string;
    declare readonly markerFont?: string;
    declare readonly markerRun?: Bounds;
    // The first inline starts below the disclosure marker's line.
    declare markerOnOwnLine?: true;
    declare readonly summaryMarker?: LIST_STYLE_TYPE.DISCLOSURE_OPEN | LIST_STYLE_TYPE.DISCLOSURE_CLOSED;
    declare documentLayer?: DocumentLayer;
    debugRender = false;

    private originalStyles?: OriginalStyles;
    private originalElement?: Element;

    constructor(
        protected readonly context: Context,
        element: Element,
        options: ElementContainerOptions = {},
        computed = computedStyle(context, element, options)
    ) {
        if (isDebugging(element, DebuggerType.PARSE)) {
            debugger;
        }

        this.styles = new CSSParsedDeclaration(context, computed, options.style);
        const { listStyleType, display } = this.styles;
        if (element.tagName === 'SUMMARY') this.summaryMarker = summaryMarker(element, computed);
        const disclosure =
            (listStyleType === LIST_STYLE_TYPE.DISCLOSURE_OPEN ||
                listStyleType === LIST_STYLE_TYPE.DISCLOSURE_CLOSED) &&
            contains(display, DISPLAY.LIST_ITEM);
        if (disclosure) {
            const marker = context.config.window.getComputedStyle(element, '::marker');
            const color = marker.color;
            if (color && color !== computed.color) this.styles.markerColor = parseColor(context, color);
            const value = marker.content;
            if (
                value &&
                value !== 'normal' &&
                (FEATURES.CSS_PAINT_MODEL !== 'webkit' || FEATURES.WEBKIT_MARKERS.content)
            ) {
                const tokens = new CSSParsedPseudoDeclaration(context, marker, value).content.filter(nonWhiteSpace);
                if (tokens.every(isStringToken)) {
                    this.markerText = tokens.map((token) => token.value).join('');
                    // WebKit uses its system disclosure face even for literal
                    // content. Use the same font for the line probe and draw.
                    if (
                        this.markerText &&
                        FEATURES.CSS_PAINT_MODEL === 'webkit' &&
                        FEATURES.WEBKIT_DISCLOSURE.symbols === 'system'
                    ) {
                        this.markerFont = this.styles.fontSize.number + 'px system-ui';
                    }
                }
            }
        }
        const cell = normalizeTableBorders(element, this.styles, computed, options.parentZoom, options.tableBorders);
        const control = cell?.keepColor
            ? undefined
            : prepareControlBorder(element, this, computed, options.controlBorders);

        const shouldNormalize = options.normalizeDom !== false;
        // Outer <svg> elements normalize like HTML containers: their CSS
        // transform must not survive bounds measurement, or the paint-time
        // TransformEffect applies it a second time (issue #244).
        if (shouldNormalize) {
            if (!control && !cell?.keepColor) DOMNormalizer.resolveBorderColors(element, this.styles, computed);
            this.originalStyles = DOMNormalizer.normalizeElement(element, this.styles, computed);
            if (this.originalStyles) this.originalElement = element;
        }

        try {
            const scale = clientRectScale(element, options.parentZoom, this.styles.zoom);
            this.bounds = parseBounds(this.context, element, scale);
            if (cell && 'width' in cell) this.bounds = this.bounds.add(-cell.left, -cell.top, cell.width, cell.width);
            if ((this.summaryMarker !== undefined || disclosure) && hasInsideDisclosure(this))
                this.markerRun = alignedMarkerRun(context, element, computed, scale);
            if (control && control !== 'queued') applyControlTheme(this, control);

            if (element.tagName === 'FIELDSET' && !options.style?.skipContents) {
                const view = element.ownerDocument.defaultView ?? context.config.window;
                for (const legend of element.querySelectorAll(':scope > legend')) {
                    const css = view.getComputedStyle(legend);
                    if (
                        css.display === 'none' ||
                        css.display === 'contents' ||
                        css.position === 'absolute' ||
                        css.position === 'fixed' ||
                        (css.cssFloat && css.cssFloat !== 'none')
                    )
                        continue;
                    const legendBounds = parseBounds(this.context, legend, clientRectScale(legend));
                    this.legendBounds = legendBounds;
                    this.fieldset = {
                        legend,
                        bounds: this.bounds,
                        paint: computed.contentVisibility === 'auto' || /paint|strict|content/.test(computed.contain)
                    };

                    // A <fieldset>'s legend is centered on its top border line and
                    // overflows ABOVE it. Chrome's getBoundingClientRect() for the
                    // fieldset includes that overflow, so bounds.top is too high and
                    // the border would be drawn above the legend. Shift the bounds so
                    // the top border sits at the legend's vertical center, matching
                    // how the browser renders fieldset + legend (issue #227).
                    const offset = css.position === 'relative' ? parseFloat(css.top) || 0 : 0;
                    const borderBoxTop = Math.max(
                        this.bounds.top,
                        legendBounds.top - offset + legendBounds.height / 2 - this.styles.borderTopWidth / 2
                    );
                    this.bounds = new Bounds(
                        this.bounds.left,
                        borderBoxTop,
                        this.bounds.width,
                        this.bounds.height - (borderBoxTop - this.bounds.top)
                    );
                    break;
                }
            } else if (
                element.tagName === 'HTML2CANVASDISCLOSURE' &&
                context.blinkGrid &&
                computed.writingMode === 'horizontal-tb'
            ) {
                // Generated disclosure glyphs share the line's snapped baseline.
                // The surrogate's 1px padding is outside the triangle.
                const grid = context.blinkGrid;
                const baseline = this.bounds.top + this.bounds.height - 1;
                const dy = Math.round(baseline * grid) / grid - baseline;
                if (dy) this.bounds = this.bounds.add(0, dy, 0, 0);
            }

            this.filterReferences = resolveFilterReferences(element, this.styles.filter, this.bounds);

            if (isDebugging(element, DebuggerType.RENDER)) {
                this.debugRender = true;
            }
        } catch (error) {
            // The parent cannot restore a container whose constructor threw.
            this.restore();
            throw error;
        }
    }

    /**
     * Restore original element styles (if normalized)
     * Call this after rendering is complete to clean up DOM state
     */
    restore(): void {
        if (this.fieldset) this.fieldset = undefined;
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
