/**
 * Runtime feature detection.
 *
 * Probes are lazy and memoized. Test rendering behavior instead of
 * assuming all versions of a browser paint the same way.
 * Dead probes (IE-era CORS XHR / XHR response-type checks) were removed —
 * every supported browser exposes `crossOrigin`, `responseType` and
 * `withCredentials`; Intl.Segmenter is used unconditionally.
 */

const testRangeBounds = (document: Document) => {
    const TEST_HEIGHT = 123;

    if (document.createRange) {
        const range = document.createRange();
        if (range.getBoundingClientRect) {
            const testElement = document.createElement('boundtest');
            testElement.style.height = `${TEST_HEIGHT}px`;
            testElement.style.display = 'block';
            document.body.appendChild(testElement);

            range.selectNode(testElement);
            const rangeBounds = range.getBoundingClientRect();
            const rangeHeight = Math.round(rangeBounds.height);
            document.body.removeChild(testElement);
            if (rangeHeight === TEST_HEIGHT) {
                return true;
            }
        }
    }

    return false;
};

const testCORS = (): boolean => typeof new Image().crossOrigin !== 'undefined';

const testSVG = (document: Document): boolean => {
    const img = new Image();
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        return false;
    }

    img.src = `data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg'></svg>`;

    try {
        ctx.drawImage(img, 0, 0);
        canvas.toDataURL();
    } catch (e) {
        return false;
    }
    return true;
};

export const createForeignObjectSVG = (
    width: number,
    height: number,
    x: number,
    y: number,
    node: Node
): SVGSVGElement => {
    const ownerDocument = node.ownerDocument ?? document;
    const xmlns = 'http://www.w3.org/2000/svg';
    const svg = ownerDocument.createElementNS(xmlns, 'svg');
    const foreignObject = ownerDocument.createElementNS(xmlns, 'foreignObject');
    svg.setAttributeNS(null, 'width', width.toString());
    svg.setAttributeNS(null, 'height', height.toString());

    foreignObject.setAttributeNS(null, 'width', '100%');
    foreignObject.setAttributeNS(null, 'height', '100%');
    foreignObject.setAttributeNS(null, 'x', x.toString());
    foreignObject.setAttributeNS(null, 'y', y.toString());
    foreignObject.setAttributeNS(null, 'externalResourcesRequired', 'true');
    svg.appendChild(foreignObject);

    foreignObject.appendChild(node);

    return svg;
};

export const loadSerializedSVG = (svg: Node): Promise<HTMLImageElement> => {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = reject;

        img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`;
    });
};

// Some Canvas implementations rasterize a fractional hard-shadow offset
// as one opaque pixel. Others distribute coverage over two adjacent pixels.
const testShadowSnapping = (): boolean => {
    try {
        const canvas = document.createElement('canvas');
        canvas.width = 4;
        canvas.height = 1;
        const ctx = canvas.getContext('2d');
        if (!ctx) return false;
        ctx.shadowColor = '#000';
        ctx.shadowOffsetX = 2.5;
        ctx.fillRect(0, 0, 1, 1);
        const { data } = ctx.getImageData(2, 0, 2, 1);
        return (data[3] === 0 && data[7] === 255) || (data[3] === 255 && data[7] === 0);
    } catch {
        // Canvas readback may be disabled.
        return false;
    }
};

// Some engines paint equal-z-index flex/grid layers in DOM order even
// though regular items honor CSS order. Probe only for reordered layers.
const testLayerOrder = (): boolean => {
    if (typeof document === 'undefined' || !document.body || !document.elementsFromPoint) return true;
    const grid = document.createElement('div');
    const first = document.createElement('div');
    const last = document.createElement('div');
    grid.style.cssText =
        'all:initial;position:fixed;display:grid;inset:0 auto auto 0;width:2px;height:2px;opacity:0;contain:strict';
    first.style.cssText = last.style.cssText = 'all:initial;display:block;grid-area:1/1;width:2px;height:2px;z-index:1';
    first.style.order = '1';
    grid.append(first, last);
    document.body.appendChild(grid);
    try {
        const hits = document.elementsFromPoint(1, 1);
        return hits.indexOf(last) < 0 || hits.indexOf(first) <= hits.indexOf(last);
    } finally {
        grid.remove();
    }
};

export const FEATURES = {
    get SUPPORT_LAYER_ORDER(): boolean {
        const value = testLayerOrder();
        Object.defineProperty(FEATURES, 'SUPPORT_LAYER_ORDER', { value });
        return value;
    },
    get SNAPS_SHADOW_OFFSETS(): boolean {
        const value = testShadowSnapping();
        Object.defineProperty(FEATURES, 'SNAPS_SHADOW_OFFSETS', { value });
        return value;
    },
    get SUPPORT_RANGE_BOUNDS(): boolean {
        'use strict';
        const value = testRangeBounds(document);
        Object.defineProperty(FEATURES, 'SUPPORT_RANGE_BOUNDS', { value });
        return value;
    },
    get SUPPORT_SVG_DRAWING(): boolean {
        'use strict';
        const value = testSVG(document);
        Object.defineProperty(FEATURES, 'SUPPORT_SVG_DRAWING', { value });
        return value;
    },
    get SUPPORT_CORS_IMAGES(): boolean {
        'use strict';
        const value = testCORS();
        Object.defineProperty(FEATURES, 'SUPPORT_CORS_IMAGES', { value });
        return value;
    }
};
