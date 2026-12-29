import { BACKGROUND_REPEAT } from '../../css/property-descriptors/background-repeat';
import { isWebKit } from '../../core/paint-model';
import {
    MAX_SURFACE_PIXELS,
    MAX_SURFACE_SIDE,
    releaseImageSample,
    releaseSurface,
    reserveSurface,
    type SurfaceBudget
} from './surface-budget';

export const repeatMode = (repeat: BACKGROUND_REPEAT): string => {
    switch (repeat) {
        case BACKGROUND_REPEAT.NO_REPEAT:
            return 'no-repeat';
        case BACKGROUND_REPEAT.REPEAT_X:
            return 'repeat-x';
        case BACKGROUND_REPEAT.REPEAT_Y:
            return 'repeat-y';
        default:
            return 'repeat';
    }
};

export const hasTileSize = (width: number, height: number): boolean =>
    width > 0 && height > 0 && Number.isFinite(width * height);

// WebKit can draw a same-origin SVG but mark a pattern from the same
// image as tainted. URLs need not include an extension. Test the actual
// pattern before touching the destination, then fall back to drawImage.
export const createImagePattern = (
    ctx: CanvasRenderingContext2D,
    image: HTMLImageElement | HTMLCanvasElement,
    repeat: string
): CanvasPattern | null => {
    let probe: HTMLCanvasElement | undefined;
    try {
        const pattern = ctx.createPattern(image, repeat);
        if (!pattern || !('naturalWidth' in image) || !isWebKit()) return pattern;
        probe = ctx.canvas.ownerDocument.createElement('canvas');
        probe.width = probe.height = 1;
        const test = probe.getContext('2d', { willReadFrequently: true });
        if (!test) return null;
        test.fillStyle = pattern;
        test.fillRect(0, 0, 1, 1);
        test.getImageData(0, 0, 1, 1);
        return pattern;
    } catch {
        return null;
    } finally {
        if (probe) releaseSurface(probe);
    }
};

// Keep source detail up to the output resolution. Upscaling an already
// low-resolution source would only increase the scratch bitmap's memory.
export const imageTileScale = (
    scale: number,
    width: number,
    height: number,
    sourceWidth: number,
    sourceHeight: number
) => Math.max(1, Math.min(scale, sourceWidth / width, sourceHeight / height));

// Map the destination back to the source. WebKit Skia clamps each axis
// until at least one whole source pixel of the next tile is visible.
export const tileEdge = (origin: number, size: number, pixels: number, start: number, end: number, scale: number) => {
    const phase = (((start - origin) % size) + size) % size;
    const over = end - start + phase - size;
    const repeats = over >= size / pixels;
    return {
        origin: start - phase,
        extra: repeats ? 0 : Math.max(0, over),
        wrap: repeats && size * scale > pixels
    };
};

type Edge = ReturnType<typeof tileEdge>;

interface TileOptions {
    /** Scratch canvas owned exclusively by this renderer. */
    canvas?: HTMLCanvasElement;
    spaced?: boolean;
    roundToNearest?: boolean;
    settings?: CanvasRenderingContext2DSettings;
    /** Only the software gradient painter can reuse a non-empty bitmap. */
    reuse?: SurfaceBudget;
}

const releaseTile = (canvas: HTMLCanvasElement, budget?: SurfaceBudget) => {
    if (budget?.sample?.bitmap === canvas) releaseImageSample(budget);
    else releaseSurface(canvas);
};

// Preserve CSS coordinates while bounding the backing store of a tile
// or generated image. The caller releases the raster when finished with it.
export const rasterizeTile = (
    owner: Document,
    width: number,
    height: number,
    paint: (tile: CanvasRenderingContext2D) => void,
    pixelRatio = 1,
    options?: TileOptions
): HTMLCanvasElement | undefined => {
    if (!hasTileSize(width, height)) return;
    const scale = Math.min(
        pixelRatio,
        MAX_SURFACE_SIDE / width,
        MAX_SURFACE_SIDE / height,
        Math.sqrt(MAX_SURFACE_PIXELS / (width * height))
    );
    // Leave room for partial transparent pixels at the end of a spaced
    // tile. A capped raster must still fit inside the same pixel budget.
    let round = Math.floor;
    if (
        (options?.spaced || options?.roundToNearest) &&
        Math.ceil(width * scale) * Math.ceil(height * scale) <= MAX_SURFACE_PIXELS
    ) {
        round = options.spaced ? Math.ceil : Math.round;
    }
    const canvas = options?.canvas ?? owner.createElement('canvas');
    const reuse = options?.reuse;
    const w = Math.max(1, round(width * scale));
    const h = Math.max(1, round(height * scale));
    const held = reuse?.sample?.bitmap === canvas;
    const reset = held && canvas.width === w && canvas.height === h;
    try {
        if (!reset) {
            if (held) releaseImageSample(reuse);
            canvas.width = w;
            canvas.height = h;
        }
        const tile = canvas.getContext('2d', options?.settings);
        if (!tile) {
            releaseTile(canvas, reuse);
            return;
        }
        if (reset) {
            // Do not accumulate the previous scale or show the last
            // gradient through a transparent stop.
            tile.setTransform(1, 0, 0, 1, 0, 0);
            tile.clearRect(0, 0, w, h);
        }
        const scaled = canvas.width !== width || canvas.height !== height;
        if (scaled) tile.scale(canvas.width / width, canvas.height / height);
        paint(tile);
        return canvas;
    } catch (error) {
        releaseTile(canvas, reuse);
        throw error;
    }
};

/**
 * CSS tile dimensions can be fractional or much larger than the output.
 * Bound the backing store and restore the CSS period on the pattern itself.
 * The snapshot outlives its scratch canvas. Keep the latter only when
 * the renderer explicitly lends a place in its surface budget.
 */
export const createTilePattern = (
    ctx: CanvasRenderingContext2D,
    owner: Document,
    width: number,
    height: number,
    repeat: string,
    paint: (tile: CanvasRenderingContext2D) => void,
    pixelRatio = 1,
    options?: TileOptions
): CanvasPattern | undefined => {
    const canvas = rasterizeTile(owner, width, height, paint, pixelRatio, options);
    if (!canvas) return;
    let keep = false;
    const budget = options?.reuse;
    try {
        const pattern = ctx.createPattern(canvas, repeat);
        if (!pattern) return;
        if (canvas.width !== width || canvas.height !== height)
            pattern.setTransform({ a: width / canvas.width, d: height / canvas.height });
        if (budget && !budget.sample && options?.canvas === canvas) {
            const reserved = reserveSurface(budget, canvas.width, canvas.height);
            if (reserved) budget.sample = { source: null, bitmap: canvas, reserved };
        }
        keep = budget?.sample?.bitmap === canvas;
        return pattern;
    } finally {
        if (!keep) releaseTile(canvas, budget);
    }
};

// A one-pixel border lets the CPU resizer blend across a seam on one
// axis while clamping the other. Copy rows last to include the corners.
export const createPaddedPattern = (
    ctx: CanvasRenderingContext2D,
    owner: Document,
    image: HTMLImageElement,
    width: number,
    height: number,
    x: Edge,
    y: Edge,
    scale: number,
    budget: SurfaceBudget
): CanvasPattern | undefined => {
    const { width: iw, height: ih } = image;
    const left = Number(x.wrap);
    const top = Number(y.wrap);
    const w = iw + left + Number(x.wrap || x.extra > 0);
    const h = ih + top + Number(y.wrap || y.extra > 0);
    const reserved = reserveSurface(budget, w, h);
    if (!reserved) return;
    let source: HTMLCanvasElement | undefined;
    try {
        const options = { settings: { willReadFrequently: true } };
        source = rasterizeTile(
            owner,
            w,
            h,
            (tile) => {
                tile.drawImage(image, left, top);
                if (left) tile.drawImage(image, iw - 1, 0, 1, ih, 0, top, 1, ih);
                if (w > iw) tile.drawImage(image, left ? 0 : iw - 1, 0, 1, ih, left + iw, top, 1, ih);
                if (top) tile.drawImage(tile.canvas, 0, ih, w, 1, 0, 0, w, 1);
                if (h > ih) tile.drawImage(tile.canvas, 0, top ? 1 : ih - 1, w, 1, 0, top + ih, w, 1);
            },
            1,
            options
        );
        if (!source) return;
        const padded = source;
        const sx = width / iw;
        const sy = height / ih;
        return createTilePattern(
            ctx,
            owner,
            width + x.extra,
            height + y.extra,
            'repeat',
            (tile) => tile.drawImage(padded, -left * sx, -top * sy, w * sx, h * sy),
            scale,
            options
        );
    } finally {
        if (source) releaseSurface(source);
        budget.pixels -= reserved;
    }
};
