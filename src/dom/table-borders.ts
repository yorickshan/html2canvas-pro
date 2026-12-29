import { contains } from '../core/bitwise';
import { FEATURES } from '../core/features';
import { isBlink, isGecko, isWebKit } from '../core/paint-model';
import type { CSSParsedDeclaration } from '../css';
import { BORDER_STYLE, isReliefStyle } from '../css/property-descriptors/border-style';
import { DISPLAY } from '../css/property-descriptors/display';
import { hasBorder } from '../render/box-sizing';
import { composedParent, isHTMLElementNode } from './node-type-guards';

const INTERNAL_BOX =
    DISPLAY.TABLE_ROW |
    DISPLAY.TABLE_ROW_GROUP |
    DISPLAY.TABLE_HEADER_GROUP |
    DISPLAY.TABLE_FOOTER_GROUP |
    DISPLAY.TABLE_COLUMN |
    DISPLAY.TABLE_COLUMN_GROUP;

interface TableModel {
    collapse: boolean;
    competingWidth: number;
}

export type TableBorderCache = WeakMap<Element, TableModel>;

// Cells may override border-collapse without changing their table's model.
// Resolve the enclosing box once for siblings. Anonymous tables inherit from
// the first box outside the rows and row groups.
const tableModel = (part: Element, cache?: TableBorderCache): TableModel | undefined => {
    const parent = composedParent(part);
    const view = part.ownerDocument.defaultView;
    if (!view || !parent) return;
    const known = cache?.get(parent);
    if (known) return known;

    let competingWidth = 0;
    for (let node: Element | undefined = parent; node; node = composedParent(node)) {
        const style = view.getComputedStyle(node);
        const display = style.display;
        if (display === 'contents' || display === 'table-column-group') continue;
        const row =
            display === 'table-row' ||
            display === 'table-row-group' ||
            display === 'table-header-group' ||
            display === 'table-footer-group';
        if (row || display === 'table' || display === 'inline-table') {
            competingWidth = Math.max(
                competingWidth,
                parseFloat(style.borderTopWidth) || 0,
                parseFloat(style.borderRightWidth) || 0,
                parseFloat(style.borderBottomWidth) || 0,
                parseFloat(style.borderLeftWidth) || 0
            );
        }
        if (!row) {
            const model = { collapse: style.borderCollapse === 'collapse', competingWidth };
            cache?.set(parent, model);
            return model;
        }
    }
};

// Avoid probing currentColor on boxes which use the computed border colour.
const KEEP_COLOR = { keepColor: true } as const;

export const normalizeTableBorders = (
    element: Element,
    s: CSSParsedDeclaration,
    computed: CSSStyleDeclaration,
    parentZoom = 1,
    cache?: TableBorderCache
) => {
    if (contains(s.display, INTERNAL_BOX)) {
        // CSS 2.2 §17.6.1 ignores row and column border paint. Retain the
        // measured widths because backgrounds can still use the padding box.
        if ((hasBorder(s) || s.borderImageSource) && tableModel(element)?.collapse === false) {
            s.borderTopStyle = s.borderRightStyle = s.borderBottomStyle = s.borderLeftStyle = BORDER_STYLE.NONE;
            s.borderImageSource = null;
        }
        return;
    }
    if (!contains(s.display, DISPLAY.TABLE_CELL | DISPLAY.TABLE | DISPLAY.INLINE_TABLE)) return;
    const { borderTopStyle: style, borderTopWidth: width } = s;
    if (
        !isReliefStyle(style) &&
        !isReliefStyle(s.borderRightStyle) &&
        !isReliefStyle(s.borderBottomStyle) &&
        !isReliefStyle(s.borderLeftStyle)
    )
        return;

    // Blink can retain the text colour on table boxes even when it would
    // substitute a neutral shade on a block with the same currentColor.
    const usesTextColor = isBlink() && !FEATURES.GRAY_TABLE_BORDER;
    const keepSeparate = usesTextColor && computed.borderCollapse !== 'collapse';
    if (!contains(s.display, DISPLAY.TABLE_CELL)) return keepSeparate ? KEEP_COLOR : undefined;

    // The client rect in a collapsed table runs between border centre
    // lines. A zoomed hairline can round to the same inset in either model.
    const zoom = parentZoom * (s.zoom || 1);
    const uniform =
        width > 0 &&
        Number.isInteger(width) &&
        (width !== 1 || zoom === 1) &&
        s.borderRightStyle === style &&
        s.borderBottomStyle === style &&
        s.borderLeftStyle === style &&
        s.borderRightWidth === width &&
        s.borderBottomWidth === width &&
        s.borderLeftWidth === width;

    const table = uniform || (usesTextColor && !keepSeparate) ? tableModel(element, cache) : undefined;
    const fallback = keepSeparate || (usesTextColor && table?.collapse === false) ? KEEP_COLOR : undefined;
    // Leave conflicting edges alone. The two measured insets along each
    // axis must add up to one border width, with at most a pixel between them.
    if (
        !uniform ||
        !table?.collapse ||
        table.competingWidth >= width ||
        !isHTMLElementNode(element) ||
        element.offsetWidth - element.clientWidth !== width ||
        element.offsetHeight - element.clientHeight !== width
    )
        return fallback;
    const left = element.clientLeft;
    const top = element.clientTop;
    const half = width / 2;
    if (Math.abs(left - half) > 0.5 || Math.abs(top - half) > 0.5) return fallback;

    // CSS 2.2 §17.6.3 maps inset/outset to ridge/groove in this model.
    if (style === BORDER_STYLE.INSET || style === BORDER_STYLE.OUTSET) {
        const band = style === BORDER_STYLE.INSET ? BORDER_STYLE.RIDGE : BORDER_STYLE.GROOVE;
        s.borderTopStyle = s.borderRightStyle = s.borderBottomStyle = s.borderLeftStyle = band;
    }
    // WebKit splits at a device pixel. Earlier Gecko assigns the extra
    // CSS pixel to the outside, which is visible in clientLeft/clientTop.
    const grid = isWebKit() ? element.ownerDocument.defaultView?.devicePixelRatio : undefined;
    const outside = (inside: number) => {
        if (grid) return (inside < half ? Math.ceil : Math.floor)(half * zoom * grid) / grid;
        return (inside < half && isGecko() ? width - inside : half) * zoom;
    };
    return { left: outside(left), top: outside(top), width: width * zoom, keepColor: usesTextColor };
};
