import { BACKGROUND_REPEAT } from '../../css/property-descriptors/background-repeat';
import { releaseSurface } from './filter-surface';
import { MAX_SURFACE_PIXELS, MAX_SURFACE_SIDE } from './surface-bounds';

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

// Keep source detail up to the output resolution. Upscaling an already
// low-resolution source would only increase the scratch bitmap's memory.
export const imageTileScale = (
    scale: number,
    width: number,
    height: number,
    sourceWidth: number,
    sourceHeight: number
) => Math.max(1, Math.min(scale, sourceWidth / width, sourceHeight / height));

// Preserve CSS coordinates while bounding the backing store of a tile
// or generated image. The caller releases the raster when finished with it.
export const rasterizeTile = (
    owner: Document,
    width: number,
    height: number,
    paint: (tile: CanvasRenderingContext2D) => void,
    pixelRatio = 1
): HTMLCanvasElement | undefined => {
    if (!hasTileSize(width, height)) return;
    const scale = Math.min(
        pixelRatio,
        MAX_SURFACE_SIDE / width,
        MAX_SURFACE_SIDE / height,
        Math.sqrt(MAX_SURFACE_PIXELS / (width * height))
    );
    const canvas = owner.createElement('canvas');
    try {
        canvas.width = Math.max(1, Math.floor(width * scale));
        canvas.height = Math.max(1, Math.floor(height * scale));
        const tile = canvas.getContext('2d');
        if (!tile) {
            releaseSurface(canvas);
            return;
        }
        const scaled = canvas.width !== width || canvas.height !== height;
        if (scaled) tile.scale(canvas.width / width, canvas.height / height);
        paint(tile);
        return canvas;
    } catch (error) {
        releaseSurface(canvas);
        throw error;
    }
};

/**
 * CSS tile dimensions can be fractional or much larger than the output.
 * Bound the backing store and restore the CSS period on the pattern itself.
 * The pattern captures a snapshot, so the scratch canvas can be released
 * immediately even when the pattern will be reused.
 */
export const createTilePattern = (
    ctx: CanvasRenderingContext2D,
    owner: Document,
    width: number,
    height: number,
    repeat: string,
    paint: (tile: CanvasRenderingContext2D) => void,
    pixelRatio = 1
): CanvasPattern | undefined => {
    const canvas = rasterizeTile(owner, width, height, paint, pixelRatio);
    if (!canvas) return;
    try {
        const pattern = ctx.createPattern(canvas, repeat);
        if (!pattern) return;
        if (canvas.width !== width || canvas.height !== height)
            pattern.setTransform({ a: width / canvas.width, d: height / canvas.height });
        return pattern;
    } finally {
        releaseSurface(canvas);
    }
};
