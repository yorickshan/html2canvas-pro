import { WEBKIT_CPU_PIXELS } from '../../core/constants';
import { FEATURES } from '../../core/features';
import type { RenderOptions } from './canvas-renderer';
import { FilterSurfaceError, releaseSurface } from './filter-surface';

export const sizeCanvas = (
    canvas: HTMLCanvasElement,
    { width, height, scale }: RenderOptions,
    surface = false
): void => {
    // Group bounds already align to pixels. Recover the reservation after
    // division by a fractional raster scale. Output sizes round down as usual.
    const size = surface ? Math.round : Math.floor;
    canvas.width = size(width * scale);
    canvas.height = size(height * scale);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
};

export const createRenderTarget = (
    owner: Document,
    options: RenderOptions,
    kind: 'canvas' | 'surface' | 'foreignObject'
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } => {
    const canvas = options.canvas ?? owner.createElement('canvas');
    try {
        // WebKit Skia's CPU path matches CSS ellipse coverage. Limit this
        // hint to small captures. Large shadowed pages need acceleration.
        const { width, height, scale } = options;
        const ctx =
            !options.canvas &&
            kind === 'canvas' &&
            width * height * scale * scale <= WEBKIT_CPU_PIXELS &&
            FEATURES.WEBKIT_SKIA
                ? canvas.getContext('2d', { willReadFrequently: true })
                : canvas.getContext('2d');
        if (!ctx) throw new Error('Failed to get 2D rendering context from canvas');
        // CanvasRenderer defers the full-size output until any opaque text
        // pass has completed. Internal surfaces bypass that entry point.
        if (!options.canvas && kind !== 'canvas') sizeCanvas(canvas, options, kind === 'surface');
        return { canvas, ctx };
    } catch (error) {
        if (!options.canvas) releaseSurface(canvas);
        if (kind === 'surface') throw new FilterSurfaceError('Filter surface canvas is unavailable');
        throw error;
    }
};
