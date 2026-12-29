import { MAX_SURFACE_PIXELS, MAX_SURFACE_SIDE } from '../../core/constants';

export const releaseSurface = (canvas: HTMLCanvasElement): void => {
    canvas.width = canvas.height = 0;
};

// Budget backing stores across all active nested surfaces in one capture.
// Reserve source, filtered output and decoded SVG/PNG rasters conservatively.
// Browser encoder/decoder overhead and the caller's output canvas are separate.
export { MAX_SURFACE_PIXELS, MAX_SURFACE_SIDE };
export interface SurfaceBudget {
    pixels: number;
    // Keep at most one reusable image, software ramp or dotted border.
    // The next active effect always has priority over this backing store.
    sample?:
        | { source: HTMLImageElement; bitmap: ImageBitmap | HTMLCanvasElement; smooth: boolean; reserved: number }
        | { source: null; bitmap: HTMLCanvasElement; reserved: number }
        | { source: 'dots'; bitmap: HTMLCanvasElement; reserved: number; key: string };
}

export function releaseImageSample(budget: SurfaceBudget): void {
    const sample = budget.sample;
    if (!sample) return;
    budget.sample = undefined;
    budget.pixels -= sample.reserved;
    if ('getContext' in sample.bitmap) releaseSurface(sample.bitmap);
    else sample.bitmap.close?.();
}

export function reserveSurface(budget: SurfaceBudget, width: number, height: number): number {
    if (budget.sample) releaseImageSample(budget);
    const pixels = width * height * 4;
    if (
        !Number.isFinite(pixels) ||
        width <= 0 ||
        height <= 0 ||
        width > MAX_SURFACE_SIDE ||
        height > MAX_SURFACE_SIDE ||
        budget.pixels + pixels > MAX_SURFACE_PIXELS
    )
        return 0;
    budget.pixels += pixels;
    return pixels;
}
