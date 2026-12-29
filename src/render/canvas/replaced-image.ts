import { geckoImageBox, objectFitBounds, type AnchoredImage, type ObjectFitBox } from '../object-fit';
import { OBJECT_FIT } from '../../css/property-descriptors/object-fit';
import type { ReplacedElementContainer } from '../../dom/replaced-elements';
import { isSVG } from '../../core/image-loader';
import { isVideoFrame } from '../../dom/bitmap-clone';
import { FEATURES, type WebKitImageSizing } from '../../core/features';
import { paintModel } from '../../core/paint-model';
import { blinkLayoutGrid, contentBox, GECKO_CLIENT_ERROR, snapBox, type Box } from '../box-sizing';
import { maximumScale } from '../matrix';
import { throwIfAborted, waitWithAbort } from '../../core/abort-helper';
import { releaseSurface, reserveSurface, type SurfaceBudget } from './surface-budget';
import type { SvgImage } from './svg-image';
import { createImagePattern } from './tile-pattern';
import { createCanvasPath } from './canvas-path';
import type { BoundCurves } from '../bound-curves';
import { isBezierCurve } from '../bezier-curve';
import type { ImageElementContainer } from '../../dom/replaced-elements/image-element-container';

// Only an upright frame with whole CSS insets shares the image's
// device grid. Fractional padding, transforms and zoom can each move it.
function geckoFrameGrid(
    ctx: CanvasRenderingContext2D,
    container: ImageElementContainer,
    box: Box,
    scale: number
): DOMMatrixReadOnly | undefined {
    if (
        scale < 1 ||
        Number.isInteger(scale) ||
        box.width < 3 ||
        box.height < 3 ||
        container.layoutZoom ||
        container.paintOffset
    )
        return;
    const { bounds } = container;
    if (
        !Number.isInteger(box.left - bounds.left) ||
        !Number.isInteger(box.top - bounds.top) ||
        !Number.isInteger(box.width - bounds.width) ||
        !Number.isInteger(box.height - bounds.height)
    )
        return;
    const m = ctx.getTransform();
    const axis = Math.fround(scale);
    if (m.a === axis && m.d === axis && !m.b && !m.c && Number.isInteger(m.e) && Number.isInteger(m.f)) return m;
}

// A missing resource with an explicit box has a frame inside the
// author's padding. The browser's native broken-image icon isn't exposed.
export function drawMissingImage(
    ctx: CanvasRenderingContext2D,
    container: ImageElementContainer,
    curves: BoundCurves,
    scale: number,
    density: number,
    scroll?: Pick<Box, 'left' | 'top'>
): void {
    const model = paintModel();
    const skia = model === 'webkit' && FEATURES.WEBKIT_SKIA;
    const box = contentBox(container);
    const rounded = curves.contentBox.some(isBezierCurve);
    const grid =
        model === 'gecko' && !rounded && !container.styles.filter && geckoFrameGrid(ctx, container, box, scale);
    let { left, top, width, height } = grid
        ? box
        : snapBox(box, skia ? density : model === 'blink' ? (container.blinkGrid ?? 1) : scale, container.paintOffset);
    const min = model === 'blink' ? 18 : model === 'webkit' ? 3 : 2;
    if (skia ? box.width <= 2 || box.height <= 2 : width < min || height < min) return;
    const t = model === 'webkit' ? 1 / scale : 1;
    ctx.save();
    try {
        if (rounded) {
            createCanvasPath(ctx, curves.contentBox);
            ctx.clip();
        }
        if (skia) {
            // WebKit Skia outlines both edges of an integer region. The
            // one-device-pixel inset can truncate to an empty region.
            const inset = Math.floor(1 / density);
            if (!inset) return;
            ctx.lineWidth = 1;
            ctx.strokeStyle = '#c0c0c0';
            ctx.setLineDash([]);
            ctx.beginPath();
            ctx.rect(left, top, width, height);
            if (width > 2 * inset && height > 2 * inset)
                ctx.rect(left + inset, top + inset, width - 2 * inset, height - 2 * inset);
            ctx.stroke();
            return;
        }
        let leftInset = t,
            topInset = t,
            rightInset = t,
            bottomInset = t;
        if (grid) {
            // At 2.5x the two sides of a one-pixel frame can be three
            // and two device pixels wide. Snap all eight edges before
            // subtracting. Stay in device units to avoid rounding twice.
            ctx.setTransform(1, 0, 0, 1, grid.e, grid.f);
            // Recover Gecko's 60 layout units per CSS pixel. Convert
            // position and extent separately to floats in the local
            // layer, before rounding the inner and outer edges.
            const unit = (value: number) => Math.fround(Math.round(value * 60) / 60);
            const snap = (value: number) => Math.round(Math.fround(Math.fround(value) * grid.a));
            // Bounds include the viewport scroll. Undo just that offset.
            // An isolated surface can add its own device translation.
            const dx = scroll && Number.isInteger(scroll.left * scale) ? scroll.left : 0;
            const dy = scroll && Number.isInteger(scroll.top * scale) ? scroll.top : 0;
            const x = box.left - dx;
            const y = box.top - dy;
            const x1 = unit(x);
            const y1 = unit(y);
            const x2 = Math.fround(x1 + unit(box.width));
            const y2 = Math.fround(y1 + unit(box.height));
            // The independently rounded content clip can end one
            // device pixel before the frame's computed extent.
            const right = snap(Math.min(x2, unit(x + box.width)));
            const bottom = snap(Math.min(y2, unit(y + box.height)));
            left = snap(x1);
            top = snap(y1);
            width = right - left;
            height = bottom - top;
            leftInset = snap(x1 + 1) - left;
            topInset = snap(y1 + 1) - top;
            rightInset = right - snap(x2 - 1);
            bottomInset = bottom - snap(y2 - 1);
            left += dx * scale;
            top += dy * scale;
        }
        ctx.fillStyle = model === 'gecko' ? '#4c4c4c' : '#c0c0c0';
        ctx.fillRect(left, top, width - rightInset, topInset);
        ctx.fillRect(left, top + topInset, leftInset, height - (topInset + bottomInset));
        if (model === 'gecko') ctx.fillStyle = '#b2b2b2';
        ctx.fillRect(left + width - rightInset, top, rightInset, height - bottomInset);
        ctx.fillRect(left, top + height - bottomInset, width, bottomInset);
    } finally {
        ctx.restore();
    }
}

// Gecko snaps an upright image in device space. Oblique edges keep their
// fractional coordinates. A reflection or quarter turn uses the original
// layer grid for placement, even though its scale still affects sampling.
const geckoProjection = (matrix: DOMMatrixReadOnly, scale: number, translated: boolean, error: number) => {
    const { a, b, c, d } = matrix;
    const zero = (x: number) => Math.abs(x) < 1e-12;
    if (zero(a) && zero(d)) return;
    if (!zero(b) || !zero(c)) return (box: ObjectFitBox) => box;
    if (a <= 0 || d <= 0 || (a === scale && d === scale && !translated)) return;
    const edge = (v: number, k: number, p: number) => (Math.round(Math.fround(v * k + p) + error) - p) / k;
    return (box: ObjectFitBox) => {
        const left = edge(box.left, a, matrix.e);
        const top = edge(box.top, d, matrix.f);
        const width = edge(box.left + box.width, a, matrix.e) - left;
        const height = edge(box.top + box.height, d, matrix.f) - top;
        return width > 0 && height > 0 ? { left, top, width, height } : box;
    };
};

// CSSOM truncates both dimensions. A 40x20 candidate at 3x
// reports 13x6. Accept a candidate (whole steps in Blink, half
// steps for WebKit's 1.5x etc.) only if both axes round-trip.
const intrinsicScale = (sw: number, sh: number, w: number, h: number, steps = 1): number => {
    const factor = Math.max(w / sw, h / sh);
    if (factor > 0 && factor < 1) {
        const density = Math.floor(steps / factor) / steps;
        if (Math.floor(sw / density) === w && Math.floor(sh / density) === h) return 1 / density;
    }
    return factor;
};

// Only none, scale-down and an SVG without an aspect ratio can
// depend on which intrinsic dimensions an image element reports.
export const needsWebKitImageSizing = (
    container: ReplacedElementContainer,
    image: HTMLImageElement | HTMLCanvasElement,
    svg?: SvgImage
): boolean => {
    if (!('src' in container && 'naturalWidth' in image)) return false;
    const { intrinsicWidth, intrinsicHeight } = container;
    if (!intrinsicWidth || !intrinsicHeight) return false;
    const fit = container.styles.objectFit;
    if (fit === OBJECT_FIT.CONTAIN) return svg?.size[2] === null;
    if (fit !== OBJECT_FIT.SCALE_DOWN && fit !== OBJECT_FIT.NONE) return false;
    return (
        intrinsicWidth !== image.naturalWidth ||
        intrinsicHeight !== image.naturalHeight ||
        !!(svg && (!svg.fixedDimensions || svg.mixed || svg.size[2] === null))
    );
};

// Some WebKit builds expose the size after layout. Others expose
// density-adjusted natural dimensions, or fit the raw decoded image.
function fitWebKitImage(
    sizing: WebKitImageSizing,
    container: ReplacedElementContainer,
    content: ObjectFitBox,
    sw: number,
    sh: number,
    svg?: SvgImage
) {
    const { objectFit: fit, objectPosition: position } = container.styles;
    const { intrinsicWidth: iw, intrinsicHeight: ih } = container;
    if (sizing === 'decoded' || !iw || !ih || !sw || !sh) return;
    if (fit === OBJECT_FIT.SCALE_DOWN && iw === sw && ih === sh && (sw >= content.width || sh >= content.height)) {
        // The constraint already wins. Keep the declared SVG aspect ratio.
        return;
    }
    if (svg?.size[2] === null) {
        if (sizing !== 'layout') return;
        if (fit === OBJECT_FIT.NONE && (svg.fixedDimensions || svg.relativeWidth !== 1 || svg.relativeHeight !== 1))
            return;
        // Both unconstrained axes can take their dimensions from the box.
        if (Math.floor(content.width) === iw && Math.floor(content.height) === ih)
            return objectFitBounds(content.width, content.height, content, fit, position);
        if (fit === OBJECT_FIT.CONTAIN) return objectFitBounds(sw, sh, content, fit, position);
    }
    if (fit === OBJECT_FIT.SCALE_DOWN) {
        // Preserve the unrounded aspect ratio when CSSOM reported
        // the already contained dimensions.
        const fitted = objectFitBounds(sw, sh, content, fit, position);
        if (Math.floor(fitted.width) === iw && Math.floor(fitted.height) === ih) return fitted;
    } else if (fit !== OBJECT_FIT.NONE) return;

    if (iw < sw && ih < sh) {
        const scale = intrinsicScale(sw, sh, iw, ih, 2);
        return objectFitBounds(sw * scale, sh * scale, content, fit, position);
    }
    return objectFitBounds(iw, ih, content, fit, position);
}

// Resolve the object's dimensions in layout space. Projection and
// sampling depend on the paint layer and run only after this step.
const fitImage = (
    container: ReplacedElementContainer,
    content: ObjectFitBox,
    sw: number,
    sh: number,
    model: ReturnType<typeof paintModel>,
    svg?: SvgImage,
    webkit?: WebKitImageSizing
) => {
    const { objectFit, objectPosition } = container.styles;
    const { intrinsicWidth: iw, intrinsicHeight: ih } = container;
    if (model === 'webkit' && webkit) {
        const result = fitWebKitImage(webkit, container, content, sw, sh, svg);
        if (result) return result;
    }
    const raw =
        'src' in container &&
        ((model === 'webkit' && (objectFit === OBJECT_FIT.NONE || objectFit === OBJECT_FIT.SCALE_DOWN)) ||
            (model === 'blink' && objectFit === OBJECT_FIT.SCALE_DOWN && (!svg || svg.fixedDimensions === 'both')));
    let w = raw ? sw : iw || sw;
    let h = raw ? sh : ih || sh;
    if (!svg) return objectFitBounds(w, h, content, objectFit, objectPosition);
    // A loaded SVG without intrinsic dimensions fills the CSS box.
    if (objectFit === OBJECT_FIT.FILL)
        return objectFitBounds(content.width, content.height, content, objectFit, objectPosition);

    const [x, y, ratio] = svg.size;
    const sizing = model === 'blink' ? FEATURES.SVG_OBJECT_SIZE : 'natural';
    let fit = objectFit;
    // Before M134 Blink derived both fit and aspect from the decoded
    // viewport. naturalWidth/Height individually truncate srcset sizes,
    // so use one density for both axes to keep a fractional dimension.
    if (sizing === 'decoded') {
        const factor = fit !== OBJECT_FIT.SCALE_DOWN && sw && sh ? intrinsicScale(sw, sh, w, h) : 1;
        // LayoutImage rounds the scaled intrinsic dimensions to
        // LayoutUnits before computing contain/cover and object-position.
        const units = 64 * (container.layoutZoom?.scale ?? 1);
        w = Math.round(sw * factor * units) / units;
        h = Math.round(sh * factor * units) / units;
    } else if (ratio === null) {
        // WebKit preserves a lone specified dimension. Other engines
        // use the constraint rectangle when there is no natural ratio.
        const natural = model === 'webkit' && (fit === OBJECT_FIT.NONE || fit === OBJECT_FIT.SCALE_DOWN);
        w = natural ? (x ?? content.width) : content.width;
        h = natural ? (y ?? content.height) : content.height;
    } else if (x === null && y === null) {
        // A ratio alone does not impose a natural size limit.
        w = ratio;
        h = 1;
        if (fit !== OBJECT_FIT.COVER) fit = OBJECT_FIT.CONTAIN;
    } else {
        if (sizing === 'density' && fit === OBJECT_FIT.SCALE_DOWN && (iw || ih)) {
            // Chromium 134 applied the density twice to a fixed size.
            // With a single axis only its specified width could limit
            // the contained size. Height alone used the natural box.
            const density = Math.min(sw / iw, sh / ih);
            if (density > 1 && svg.fixedDimensions === 'both' && Number.isInteger(density)) {
                w *= density;
                h *= density;
            } else if (svg.fixedDimensions === 'height' || (svg.fixedDimensions === 'width' && density > 1)) {
                w = sw;
                h = sh;
                // CSSOM truncates both dimensions. A 5px image at 3x
                // reports 1px. Only fit if the lower bound suffices.
                const lower = Math.max(sw / (iw + 1), sh / (ih + 1));
                const contained = Math.min(content.width, content.height * ratio);
                fit = svg.fixedDimensions === 'width' && contained <= w * lower ? OBJECT_FIT.CONTAIN : OBJECT_FIT.NONE;
            }
        }
        // Keep the density-corrected dimension from the element when
        // the other axis was a percentage or absent from the decoder.
        if (svg.mixed || !w || !h) {
            if (svg.fixedDimensions === 'width') h = w / ratio;
            else w = h * ratio;
        }
    }
    return objectFitBounds(w, h, content, fit, objectPosition);
};

// Fit the entire object, then snap both edges before clipping. Cropping
// first distorts the edge samples and can rasterize an SVG too early.
export function placeReplacedImage(
    container: ReplacedElementContainer,
    image: HTMLImageElement | HTMLCanvasElement,
    scale: number,
    matrix?: DOMMatrixReadOnly,
    useSampler = true,
    filterOrigin?: { x: number; y: number },
    svg?: SvgImage,
    webkit?: WebKitImageSizing
) {
    const model = paintModel();
    const zoomGrid = model === 'blink' && container.layoutZoom ? blinkLayoutGrid(container) : undefined;
    const content = contentBox(container, container.bounds, zoomGrid);
    const canvas = !('naturalWidth' in image);
    const sw = canvas ? image.width : image.naturalWidth;
    const sh = canvas ? image.height : image.naturalHeight;
    const object = fitImage(container, content, sw, sh, model, svg, webkit);
    object.left += content.left;
    object.top += content.top;
    // WebKit snaps a canvas on the CSS grid relative to its transformed
    // layer. A decoded video has its own content-box origin.
    const video = canvas && isVideoFrame(image);
    // Like its border, a Blink image snaps after multiplying by every
    // ancestor's CSS zoom. An explicit layer offset already includes that zoom.
    let origin: Parameters<typeof snapBox>[2] =
        container.paintOffset ?? (model === 'blink' ? container.layoutZoom : undefined);
    if (model === 'webkit' && canvas) {
        if (video) origin = content;
        else if (container.styles.isTransformed()) origin = snapBox(container.bounds, scale, container.layoutZoom);
    }
    const grid = model === 'blink' ? (container.blinkGrid ?? 1) : model === 'webkit' && canvas ? 1 : scale;
    const raster = model !== 'blink' && !video && (canvas || !isSVG(image.src));
    const gecko = model === 'gecko' && raster;
    let project: ReturnType<typeof geckoProjection>;
    if (gecko && matrix) {
        const zoom = container.layoutZoom;
        // The canvas stores its translation in float32 separately from
        // the projected client edge. A true tie may round down twice.
        // Require an unresized bitmap on the exact zoom and filter grid.
        const error =
            filterOrigin &&
            zoom &&
            !container.styles.filter &&
            object.fit === OBJECT_FIT.FILL &&
            content.width === sw &&
            content.height === sh &&
            content.left === Math.fround(content.left) &&
            content.top === Math.fround(content.top) &&
            scale === Math.fround(scale) &&
            Number.isInteger(matrix.a) &&
            matrix.a === matrix.d &&
            matrix.a === zoom.scale * scale &&
            matrix.e === Math.fround((zoom.x + filterOrigin.x) * scale) &&
            matrix.f === Math.fround((zoom.y + filterOrigin.y) * scale)
                ? matrix.a * GECKO_CLIENT_ERROR
                : 0;
        const translated =
            (useSampler || object.fit === OBJECT_FIT.FILL) &&
            (!!container.paintOffset || container.styles.isTransformed());
        project = geckoProjection(matrix, scale, translated, error);
    }
    // Only a translation keeps the sampling rate unchanged. Pass its
    // device offset to the anchor calculation without projecting twice.
    const translation =
        project && useSampler && matrix?.a === scale && matrix.d === scale && !matrix.b && !matrix.c
            ? matrix
            : undefined;
    const anchorGrid = project && !translation ? undefined : grid;
    const anchored = gecko
        ? geckoImageBox(content, object, container.styles.objectPosition, sw, sh, anchorGrid, translation)
        : undefined;
    const box = project ? project(content) : snapBox(content, grid, origin);
    const rect =
        project && !(translation && anchored)
            ? project(anchored ?? object)
            : (anchored ?? snapBox(object, grid, origin));
    const { left, top, width, height } = rect;
    if (
        width <= 0 ||
        height <= 0 ||
        left + width <= box.left ||
        top + height <= box.top ||
        left >= box.left + box.width ||
        top >= box.top + box.height
    )
        return;
    // Some WebKit builds clip a native-size raster at the unsnapped
    // content edge. Keep the snapped box for sampling. Zoom, transforms
    // and fractional device insets can give the clip its own origin.
    const fractionalClip =
        model === 'webkit' &&
        raster &&
        !canvas &&
        container.styles.objectFit === OBJECT_FIT.NONE &&
        width === sw &&
        height === sh &&
        (width > box.width || height > box.height) &&
        (box.left !== content.left ||
            box.top !== content.top ||
            box.width !== content.width ||
            box.height !== content.height) &&
        !container.layoutZoom &&
        !container.paintOffset &&
        !container.styles.isTransformed() &&
        (Number.isInteger(scale) ||
            (content.width === container.bounds.width && content.height === container.bounds.height))
            ? content
            : undefined;
    return { box, rect, raster, fractionalClip };
}

// A rectangle takes a hard, pixel-aligned clip path on Core Graphics.
// Splitting a straight edge keeps fractional coverage without changing
// the geometry, the sampling origin or the source rectangle.
export function traceFractionalClip(ctx: CanvasRenderingContext2D, { left, top, width, height }: Box): void {
    const bottom = top + height;
    ctx.moveTo(left, top);
    ctx.lineTo(left, bottom);
    ctx.lineTo(left + width / 2, bottom);
    ctx.lineTo(left + width, bottom);
    ctx.lineTo(left + width, top);
    ctx.closePath();
}

const cachedBitmap = (
    budget: SurfaceBudget,
    image: HTMLImageElement,
    width: number,
    height: number,
    smooth: boolean
) => {
    const sample = budget.sample;
    if (
        sample?.source === image &&
        sample.smooth === smooth &&
        sample.bitmap.width === width &&
        sample.bitmap.height === height
    )
        return sample.bitmap;
};

type Slice = [
    source: number,
    sourceSize: number,
    destination: number,
    size: number,
    clipStart?: number,
    clipSize?: number
];

// Clamp the outermost sample instead of blending transparent pixels
// beyond the source. The rest of the axis is a single contiguous slice.
const slices = (
    pixels: number,
    edge: number,
    start: number,
    size: number,
    step: number,
    mode: 'nearest' | 'image' | 'background'
): Slice[] => {
    if (Math.abs(start - edge) < 0.00001) return [[0, pixels, edge, size]];
    const ratio = pixels / size;
    // Nearest-neighbour samples do not cross the boundary until the
    // sampling origin moves by half a device pixel.
    if (mode === 'nearest' && Math.abs(start - edge) < 0.4999 * step)
        return [[(edge - start) * ratio, pixels, edge, size]];
    const border = start > edge ? edge : edge + size - step;
    const inner = start > edge ? edge + step : edge;
    const sample = Math.max(0, Math.min(pixels - 1, (border + step / 2 - start) * ratio - 0.5));
    return [
        [sample, 1, border, step],
        // Recomputing a subrectangle's scale changes interior texel
        // weights on smooth backgrounds. Clip the original draw instead.
        mode === 'background'
            ? [0, pixels, start, size, inner, size - step]
            : [(inner - start) * ratio, (size - step) * ratio, inner, size - step]
    ];
};

// The border slice copies a single texel. On a shrinking axis this
// preserves the sampling phase only if the shift spans at most one
// texel and the outer pixel centre maps to its centre.
const canClampAxis = (source: number, destination: number, offset: number): boolean => {
    if (source <= destination || !offset) return true;
    const ratio = source / destination;
    const shift = Math.abs(offset);
    return shift * ratio <= 1.00001 && Math.abs((0.5 - shift) * ratio - 0.5) <= 0.00001;
};

export function drawAnchoredImage(
    ctx: CanvasRenderingContext2D,
    image: HTMLImageElement | HTMLCanvasElement,
    box: AnchoredImage | ObjectFitBox,
    scale: number,
    layer: 'image' | 'background' = 'image'
): boolean {
    const { left, top, width, height } = box;
    const bitmap = 'naturalWidth' in image;
    const sw = bitmap ? image.naturalWidth : image.width;
    const sh = bitmap ? image.naturalHeight : image.height;
    // Gecko positions a canvas like an image, but samples from its top left.
    const anchor = bitmap && 'sampleLeft' in box ? box : undefined;
    const { sampleLeft = left, sampleTop = top } = anchor ?? {};
    const step = 1 / scale;
    const nearest = !ctx.imageSmoothingEnabled;
    const shift = Math.max(Math.abs(sampleLeft - left), Math.abs(sampleTop - top));
    if (!sw || !sh || shift >= step || width <= step || height <= step) return false;
    const aligned = shift < 0.00001;
    const dw = width * scale;
    const dh = height * scale;
    if (aligned && (!nearest || (sw <= dw && sh <= dh))) return false;
    const mode = nearest ? 'nearest' : layer;
    if (
        mode === 'background' &&
        (!canClampAxis(sw, dw, (sampleLeft - left) * scale) || !canClampAxis(sh, dh, (sampleTop - top) * scale))
    )
        return false;
    const matrix = ctx.getTransform();
    if (matrix.a !== scale || matrix.d !== scale || matrix.b || matrix.c) return false;
    // In Gecko drawImage can interpolate when shrinking even with
    // smoothing disabled. A no-repeat pattern respects nearest sampling.
    const pattern = nearest ? createImagePattern(ctx, image, 'no-repeat') : null;
    if (nearest && !pattern?.setTransform) return false;
    // Composing a fractional canvas scale with a separate pattern scale
    // can move texel ties across a source pixel. With aligned samples and
    // integer device extents, map the source to device space in one step.
    // Both callers save and restore the context around the image.
    if (pattern && aligned && !Number.isInteger(scale) && Number.isInteger(dw) && Number.isInteger(dh)) {
        ctx.setTransform(dw / sw, 0, 0, dh / sh, left * scale + matrix.e, top * scale + matrix.f);
        ctx.fillStyle = pattern;
        ctx.fillRect(0, 0, sw, sh);
        return true;
    }
    const xs = slices(sw, left, sampleLeft, width, step, mode);
    const ys = slices(sh, top, sampleTop, height, step, mode);
    for (const [sx, sourceWidth, x, w, clipX, clipWidth] of xs) {
        for (const [sy, sourceHeight, y, h, clipY, clipHeight] of ys) {
            if (pattern) {
                const a = w / sourceWidth;
                const d = h / sourceHeight;
                pattern.setTransform({ a, d, e: x - sx * a, f: y - sy * d });
                ctx.fillStyle = pattern;
                ctx.fillRect(x, y, w, h);
            } else if (clipX !== undefined || clipY !== undefined) {
                ctx.save();
                try {
                    ctx.beginPath();
                    ctx.rect(clipX ?? x, clipY ?? y, clipWidth ?? w, clipHeight ?? h);
                    ctx.clip();
                    ctx.drawImage(image, sx, sy, sourceWidth, sourceHeight, x, y, w, h);
                } finally {
                    ctx.restore();
                }
            } else ctx.drawImage(image, sx, sy, sourceWidth, sourceHeight, x, y, w, h);
        }
    }
    return true;
}

// Gecko's canvas interpolates the nearest texels even when each output
// pixel covers many source pixels. The native image resizer applies the
// CSS downsampling filter. Older implementations can ignore resize options.
export const resizeGeckoImage = async (
    ctx: CanvasRenderingContext2D,
    image: HTMLImageElement,
    width: number,
    height: number,
    scale: number,
    budget: SurfaceBudget,
    signal?: AbortSignal,
    direct?: DOMMatrixReadOnly
): Promise<HTMLCanvasElement | ImageBitmap | undefined> => {
    throwIfAborted(signal);
    // A single draw follows the projected axes. A repeated tile is
    // rasterized on its own grid before the pattern transform is applied.
    const w = Math.round(width * (direct ? Math.hypot(direct.a, direct.b) : scale));
    const h = Math.round(height * (direct ? Math.hypot(direct.c, direct.d) : scale));
    if (!(w > 0 && h > 0) || image.naturalWidth <= w || image.naturalHeight <= h) return;
    const owner = ctx.canvas.ownerDocument.defaultView;
    if (!owner?.createImageBitmap) return;
    if (!direct) {
        const matrix = ctx.getTransform();
        if (matrix.a !== scale || matrix.d !== scale || matrix.b || matrix.c) return;
    }
    const cached = cachedBitmap(budget, image, w, h, true);
    if (cached) return cached;
    const reserved = reserveSurface(budget, w, h);
    if (!reserved) return;

    let pending: Promise<ImageBitmap> | undefined;
    let bitmap: ImageBitmap | undefined;
    try {
        pending = owner.createImageBitmap(image, { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
        bitmap = await waitWithAbort(pending, signal);
        throwIfAborted(signal);
        if (bitmap.width !== w || bitmap.height !== h) return;
        budget.sample = { source: image, bitmap, smooth: true, reserved };
        return bitmap;
    } catch {
        // Resizing cannot be cancelled. An abort stops the render immediately
        // and closes a late result without drawing into a released canvas.
        if (!bitmap && signal?.aborted)
            pending?.then(
                (late) => late.close?.(),
                () => {}
            );
        throwIfAborted(signal);
        return;
    } finally {
        if (!budget.sample) {
            budget.pixels -= reserved;
            bitmap?.close?.();
        }
    }
};

/**
 * WebKit's accelerated drawImage uses a different interpolation kernel
 * from CSS images. Resample only the visible portion. Full images
 * can be reused while scrolling and clipping offsets remain independent.
 * Return false to use ordinary drawImage when resources are unavailable.
 */
export const drawResampledImage = (
    ctx: CanvasRenderingContext2D,
    image: HTMLImageElement | HTMLCanvasElement,
    rect: ObjectFitBox,
    clip: ObjectFitBox,
    scale: number,
    budget: SurfaceBudget
): boolean => {
    const { left, top, width, height } = rect;
    const w = width * scale;
    const h = height * scale;
    const bitmap = 'naturalWidth' in image;
    const sw = bitmap ? image.naturalWidth : image.width;
    const sh = bitmap ? image.naturalHeight : image.height;
    if (!sw || !sh || (w === sw && h === sh)) return false;
    // Pre-sampling before an additional scale would discard detail.
    const matrix = ctx.getTransform();
    if (ctx.imageSmoothingQuality && ctx.imageSmoothingQuality !== 'low') return false;
    const { a, b, c, d, e, f } = matrix;
    const tolerance = 0.00001 * scale;
    if (Math.abs(maximumScale(a, b, c, d) - scale) > tolerance) return false;
    // An oblique draw would filter an already resized bitmap a second
    // time. Skia also filters the source directly for fractional shifts.
    // Keep nearest-neighbour samples on the aligned axes of quarter turns.
    const smooth = ctx.imageSmoothingEnabled;
    const oblique = Math.abs(a) > tolerance && Math.abs(b) > tolerance;
    if (
        (oblique && !smooth) ||
        (smooth &&
            (oblique || Math.abs(e - Math.round(e)) > 0.00001 || Math.abs(f - Math.round(f)) > 0.00001) &&
            FEATURES.WEBKIT_SKIA)
    )
        return false;

    const x = Math.max(clip.left, left);
    const y = Math.max(clip.top, top);
    const pixelsX = Math.round((Math.min(clip.left + clip.width, left + width) - x) * scale);
    const pixelsY = Math.round((Math.min(clip.top + clip.height, top + height) - y) * scale);
    const whole = bitmap && left === x && top === y && pixelsX === w && pixelsY === h;
    const cached = whole && cachedBitmap(budget, image, w, h, smooth);
    if (cached) {
        ctx.drawImage(cached, left, top, width, height);
        return true;
    }
    const reserved = reserveSurface(budget, pixelsX, pixelsY);
    if (!reserved) return false;
    let canvas: HTMLCanvasElement | undefined;
    try {
        let sampler: CanvasRenderingContext2D | null;
        try {
            canvas = ctx.canvas.ownerDocument.createElement('canvas');
            canvas.width = pixelsX;
            canvas.height = pixelsY;
            sampler = canvas.getContext('2d', { willReadFrequently: true });
        } catch {
            return false;
        }
        if (!sampler) return false;
        sampler.imageSmoothingEnabled = smooth;
        // The Skia port matches CSS at the CPU context's default setting.
        // Its cubic kernel changes the coverage of thin lines. Core Graphics
        // needs the high-quality filter to match the same CSS reductions.
        if (smooth && bitmap && (w < sw || h < sh) && !FEATURES.WEBKIT_SKIA) sampler.imageSmoothingQuality = 'high';
        sampler.drawImage(image, (left - x) * scale, (top - y) * scale, w, h);
        ctx.drawImage(canvas, x, y, pixelsX / scale, pixelsY / scale);
        if (whole) budget.sample = { source: image, bitmap: canvas, smooth, reserved };
        return true;
    } finally {
        if (!budget.sample) {
            budget.pixels -= reserved;
            if (canvas) releaseSurface(canvas);
        }
    }
};
