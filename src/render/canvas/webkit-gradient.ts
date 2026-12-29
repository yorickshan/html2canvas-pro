import { throwIfAborted } from '../../core/abort-helper';
import { MAX_CACHED_TILE_PIXELS, MAX_SURFACE_SIDE } from '../../core/constants';
import type { Context } from '../../core/context';
import { FEATURES } from '../../core/features';
import { LRUMap } from '../../core/lru-map';
import { asString } from '../../css/types/color-utilities';
import { isLinearGradient, type ICSSImage } from '../../css/types/image-types';
import { getAbsoluteValue } from '../../css/types/length-percentage';
import type { TileLayout } from '../background';
import { decodeInlineSvg } from './svg-image';
import { createTilePattern, repeatMode } from './tile-pattern';

// Each masked group has a new renderer. Share only small, immutable
// pattern snapshots between those groups within a single capture.
export interface MaskPatterns {
    maskPatterns?: LRUMap<string, CanvasPattern>;
}

// Core Graphics uses different dithering grids for CSS tiles and
// CanvasGradient. A CSS repeat can also collapse its constant axis to
// a single row. Ask WebKit for just one tile, keeping placement, gaps,
// clipping and compositing in the normal canvas renderer.
export const webKitGradientPattern = (
    ctx: CanvasRenderingContext2D,
    context: Context,
    options: { imageTimeout?: number; signal?: AbortSignal },
    image: ICSSImage,
    { width, height, gapX, gapY, repeat }: TileLayout,
    scale: number,
    cache?: MaskPatterns
): Promise<CanvasPattern | undefined> | undefined => {
    if (
        !isLinearGradient(image) ||
        image.line ||
        image.stops.length !== 2 ||
        typeof image.angle !== 'number' ||
        !Number.isInteger(image.angle / (Math.PI / 2)) ||
        !Number.isInteger(width) ||
        !Number.isInteger(height) ||
        !Number.isInteger(scale) ||
        Math.max(width + gapX, height + gapY) * scale > MAX_SURFACE_SIDE ||
        (width + gapX) * (height + gapY) * scale * scale > MAX_CACHED_TILE_PIXELS ||
        !FEATURES.WEBKIT_GRADIENT_DITHER
    )
        return;
    const [a, b] = image.stops;
    if (!a?.stop || !b?.stop || a.hint || b.hint || a.color === b.color) return;
    const axis = (((image.angle / (Math.PI / 2)) % 4) + 4) % 4;
    const length = axis % 2 ? width : height;
    const stop = getAbsoluteValue(a.stop, length);
    if (stop <= 0 || stop >= length || stop !== getAbsoluteValue(b.stop, length)) return;
    const first = (a.color & 255) === 255;
    if (!first && (b.color & 255) !== 255) return;
    const position = (stop / length) * 100 + '%';
    const direction = ['top', 'right', 'bottom', 'left'][axis];
    const spaced = gapX > 0 || gapY > 0;
    const count = spaced ? 1 : 2;
    // Only resolved numbers and fixed keywords enter this private image.
    // The viewport clips a repeated field to exactly one CSS tile.
    const ramp = `linear-gradient(to ${direction},${asString(a.color)} ${position},${asString(b.color)} ${position})`;
    const key =
        cache && !spaced && width * height * scale * scale <= 256 * 256
            ? `${width}|${height}|${scale}|${repeat}|${ramp}`
            : undefined;
    const cached = key && cache?.maskPatterns?.get(key);
    if (cached) return Promise.resolve(cached);
    const svg =
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
        `<foreignObject width="${width * count}" height="${height * count}">` +
        `<div xmlns="http://www.w3.org/1999/xhtml" style="width:100%;height:100%;` +
        `background:${ramp} 0 0 / ${width}px ${height}px ${spaced ? 'no-repeat' : 'repeat'}"></div></foreignObject></svg>`;
    return decodeInlineSvg(context, svg, options).then((source) => {
        if (!source) return;
        try {
            throwIfAborted(options.signal);
            const pattern = createTilePattern(
                ctx,
                ctx.canvas.ownerDocument,
                width + gapX,
                height + gapY,
                spaced ? 'repeat' : repeatMode(repeat),
                (tile) => {
                    tile.drawImage(source, 0, 0, width, height);
                    // A restricted SVG may paint blank or taint its target.
                    // Test only the scratch bitmap before making a pattern.
                    const end = first !== (axis === 1 || axis === 2);
                    const x = end && axis % 2 ? width * scale - 1 : 0;
                    const y = end && !(axis % 2) ? height * scale - 1 : 0;
                    if (!tile.getImageData(x, y, 1, 1).data[3]) throw new Error('Empty gradient tile');
                },
                scale,
                { spaced }
            );
            if (pattern && key && cache) (cache.maskPatterns ??= new LRUMap(4)).set(key, pattern);
            return pattern;
        } catch {
            throwIfAborted(options.signal);
            return;
        } finally {
            source.removeAttribute('src');
        }
    });
};
