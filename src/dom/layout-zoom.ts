import { FEATURES } from '../core/features';
import { isWebKit } from '../core/paint-model';
import { Bounds } from '../css/layout/bounds';
import { composedParent } from './node-type-guards';

// Some engines apply zoom to client rectangles without exposing the
// accumulated factor. Follow the rendered ancestors, including slots, only
// when a capture or a native control needs the complete scale.
export const effectiveZoom = (element: Element, local?: number): number => {
    const used = element.currentCSSZoom;
    const view = element.ownerDocument.defaultView;
    if (used > 0) {
        if (!view || view === view.top || !isWebKit()) return used;
        // WebKit includes the embedding frame's zoom in this property,
        // while client rects are local to the document. Across origins
        // frameElement is null, so use the local ancestor walk below.
        const outer = view.frameElement?.currentCSSZoom;
        if (outer && outer > 0) return used / outer;
    }
    let scale = local || 1;
    if (!view) return scale;
    let node: Element | undefined = element;
    while (node) {
        if (node !== element || local === undefined) {
            const value = view.getComputedStyle(node).zoom;
            const factor = value?.endsWith('%') ? parseFloat(value) / 100 : Number(value);
            if (factor > 0 && Number.isFinite(factor)) scale *= factor;
        }
        node = composedParent(node);
    }
    return scale;
};

// Convert viewport units before adding window scroll. Only the capture
// root lacks a parsed parent, so descendants never repeat its ancestor walk.
export const clientRectScale = (element: Element, parent?: number, local?: number): number => {
    if (!FEATURES.UNSCALED_ZOOM_RECTS) return 1;
    return parent === undefined ? effectiveZoom(element, local) : parent * (local || 1);
};

// A whole zoomed branch shares the same mapping from layout to page coordinates.
export type LayoutZoom = { scale: number; x: number; y: number };

// The older CSS zoom model reports Element and Range rectangles in
// local units. Ordinary text and form probes need the same conversion.
export const textRectScale = (zoom?: LayoutZoom): number => (zoom && FEATURES.UNSCALED_ZOOM_RECTS ? zoom.scale : 1);

// DOM Ranges are in page coordinates. Convert to local units only for
// operations that combine them with unzoomed CSS lengths (e.g. outsets).
export const layoutBounds = (rect: Bounds, zoom: LayoutZoom): Bounds =>
    new Bounds(
        (rect.left - zoom.x) / zoom.scale,
        (rect.top - zoom.y) / zoom.scale,
        rect.width / zoom.scale,
        rect.height / zoom.scale
    );

// WebKit truncates the layout distance, then rounds its CSS readback
// toward zero at low zoom. Undo the latter step on the same float grid.
export const scrollDistance = (value: number, zoom: number): number => {
    if (zoom === 1 || !value) return value;
    const scaled = Math.fround(Math.abs(value) * zoom);
    return (Math.sign(value) * (zoom < 1 ? Math.ceil(scaled) : Math.floor(scaled))) / zoom;
};
