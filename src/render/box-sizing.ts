import { getAbsoluteValue } from '../css/types/length-percentage';
import { Bounds } from '../css/layout/bounds';
import type { ElementContainer } from '../dom/element-container';
import type { LayoutZoom } from '../dom/layout-zoom';

export type Box = Pick<Bounds, 'left' | 'top' | 'width' | 'height'>;

type Side = 'Top' | 'Right' | 'Bottom' | 'Left';
export interface BoxGeometry {
    bounds: Bounds;
    controlBounds?: Bounds;
    layoutZoom?: LayoutZoom;
    paintOffset?: LayoutZoom;
    styles: Pick<
        ElementContainer['styles'],
        `border${Side}Width` | `border${'Top' | 'Bottom'}${'Left' | 'Right'}Radius` | `padding${Side}` | 'maskImage'
    > &
        Partial<Pick<ElementContainer['styles'], 'filter' | 'boxShadow' | 'backgroundImage'>>;
}

export const hasBorder = (styles: BoxGeometry['styles']): boolean =>
    Boolean(styles.borderTopWidth || styles.borderRightWidth || styles.borderBottomWidth || styles.borderLeftWidth);

// Blink resolves used border widths in display pixels after CSS zoom.
// The requested capture scale only controls how we rasterize that geometry.
export const blinkLayoutGrid = ({
    blinkGrid,
    layoutZoom
}: Pick<ElementContainer, 'blinkGrid' | 'layoutZoom'>): number => (blinkGrid ?? 1) * (layoutZoom?.scale ?? 1);

// WebKit reports the unzoomed border width. The inset truncates to
// whole device pixels, with a minimum of one for a visible edge.
export const usedBorderWidth = (width: number, grid?: number): number =>
    width && grid ? Math.max(1, Math.floor(width * grid)) / grid : width;

// Gecko quantizes client edges to 1/65536 CSS px before layout zoom
// is undone. Only compensate up to half a step on a known layer grid.
export const GECKO_CLIENT_ERROR = 1 / (2 * 65536);

/** Round shared edges together, retaining positive subpixel dimensions. */
export const snapBox = (box: Box, grid: number, origin?: Pick<Box, 'left' | 'top'> | LayoutZoom, error = 0): Box => {
    let x = 0,
        y = 0;
    if (origin && 'scale' in origin) {
        // Undoing nested zoom can put an exact half pixel a few ULPs
        // below the tie. Include the arithmetic round trip in the error.
        error +=
            4 *
            Number.EPSILON *
            grid *
            Math.max(
                1,
                Math.abs(origin.x),
                Math.abs(origin.y),
                (Math.abs(box.left) + box.width) * origin.scale,
                (Math.abs(box.top) + box.height) * origin.scale
            );
        x = -origin.x / origin.scale;
        y = -origin.y / origin.scale;
        grid *= origin.scale;
    } else if (origin) {
        x = origin.left;
        y = origin.top;
    }
    const left = Math.round((box.left - x) * grid + error);
    const top = Math.round((box.top - y) * grid + error);
    const width = Math.round((box.left - x + box.width) * grid + error) - left;
    const height = Math.round((box.top - y + box.height) * grid + error) - top;
    if (width <= 0 || height <= 0) return box;
    if (
        !origin &&
        box.left * grid === left &&
        box.top * grid === top &&
        box.width * grid === width &&
        box.height * grid === height
    )
        return box;
    return { left: left / grid + x, top: top / grid + y, width: width / grid, height: height / grid };
};

export const paddingBox = (element: BoxGeometry, bounds = element.bounds): Bounds => {
    const styles = element.styles;
    return bounds.add(
        styles.borderLeftWidth,
        styles.borderTopWidth,
        -(styles.borderRightWidth + styles.borderLeftWidth),
        -(styles.borderTopWidth + styles.borderBottomWidth)
    );
};

export const contentBox = (element: BoxGeometry, bounds = element.bounds, blinkGrid?: number): Bounds => {
    const styles = element.styles;

    const paddingLeft = getAbsoluteValue(styles.paddingLeft, bounds.width);
    const paddingRight = getAbsoluteValue(styles.paddingRight, bounds.width);
    const paddingTop = getAbsoluteValue(styles.paddingTop, bounds.width);
    const paddingBottom = getAbsoluteValue(styles.paddingBottom, bounds.width);

    let { borderTopWidth: top, borderRightWidth: right, borderBottomWidth: bottom, borderLeftWidth: left } = styles;
    if (blinkGrid) {
        // Blink serializes an integer device inset as a rounded CSS fraction.
        // At zoom 1.125, 0.888889px can move a half-pixel tie across the edge.
        top = Math.round(top * blinkGrid) / blinkGrid;
        right = Math.round(right * blinkGrid) / blinkGrid;
        bottom = Math.round(bottom * blinkGrid) / blinkGrid;
        left = Math.round(left * blinkGrid) / blinkGrid;
    }
    return bounds.add(
        paddingLeft + left,
        paddingTop + top,
        -(right + left + paddingLeft + paddingRight),
        -(top + bottom + paddingTop + paddingBottom)
    );
};
