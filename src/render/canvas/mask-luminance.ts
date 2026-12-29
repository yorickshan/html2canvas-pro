import { paintModel } from '../../core/paint-model';
import type { CSSGradientImage } from '../../css/types/image';
import { releaseSurface } from './surface-budget';
import { isSolidGradient } from './gradient-rasterizer';

/**
 * CSS Masking §7.10.1: luminance multiplied by source alpha. Canvas
 * readback gives straight RGBA. Recover the premultiplied colour bytes
 * before taking the weighted sum, including partially transparent edges.
 */
function luminanceConverter() {
    const model = paintModel();
    // Gecko uses integer coefficients. WebKit uses the SVG coefficients.
    const gecko = model === 'gecko';
    const wr = gecko ? 55 : model === 'webkit' ? 2125 : 2126;
    const wg = gecko ? 183 : model === 'webkit' ? 7154 : 7152;
    const wb = gecko ? 18 : model === 'webkit' ? 721 : 722;
    return (r: number, g: number, b: number, a: number) => {
        if (a !== 255) {
            r = Math.round((r * a) / 255);
            g = Math.round((g * a) / 255);
            b = Math.round((b * a) / 255);
        }
        const value = r * wr + g * wg + b * wb;
        return gecko ? value >> 8 : Math.round(value / 10000);
    };
}

// White contributes its full alpha. Solid colours need only a single
// conversion. For other gradients, interpolate first to preserve rounding
// and colour-space conversion before measuring each pixel's luminance.
export function asAlphaGradient(image: CSSGradientImage): CSSGradientImage | undefined {
    const first = image.stops[0];
    if (first && isSolidGradient(image)) {
        const c = first.color;
        const color = luminanceConverter()(c >>> 24, (c >> 16) & 255, (c >> 8) & 255, c & 255);
        return { ...image, stops: [{ color, stop: null }] };
    }
    if (
        (!image.interpolation || image.interpolation.space === 'srgb') &&
        image.stops.every(({ color }) => !(color & 255) || color >>> 8 === 0xffffff)
    )
        return image;
}

export function luminanceToAlpha(ctx: CanvasRenderingContext2D): void {
    const { width, height } = ctx.canvas;
    const convert = luminanceConverter();
    // Limit each readback to 256 KiB. Coordinates are always device pixels.
    const rows = Math.max(1, Math.floor(65536 / width));
    for (let y = 0; y < height; y += rows) {
        const pixels = ctx.getImageData(0, y, width, Math.min(rows, height - y));
        const { data } = pixels;
        for (let i = 0; i < data.length; i += 4) {
            const a = data[i + 3]!;
            if (a) data[i + 3] = convert(data[i]!, data[i + 1]!, data[i + 2]!, a);
        }
        ctx.putImageData(pixels, 0, y);
    }
}

// Only an upper luminance layer needs isolation. The group's surface
// reservation covers this scratch bitmap after filter decoding completes.
export function paintLuminanceLayer(
    ctx: CanvasRenderingContext2D,
    draw: (layer: CanvasRenderingContext2D) => void
): void {
    const bitmap = ctx.canvas.ownerDocument.createElement('canvas');
    try {
        bitmap.width = ctx.canvas.width;
        bitmap.height = ctx.canvas.height;
        const layer = bitmap.getContext('2d', { willReadFrequently: true });
        if (!layer) throw new Error('Unable to allocate mask layer');
        layer.setTransform(ctx.getTransform());
        draw(layer);
        luminanceToAlpha(layer);
        ctx.save();
        try {
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.drawImage(bitmap, 0, 0);
        } finally {
            ctx.restore();
        }
    } finally {
        releaseSurface(bitmap);
    }
}
