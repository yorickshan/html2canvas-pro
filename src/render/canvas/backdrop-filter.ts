import { throwIfAborted } from '../../core/abort-helper';
import type { Context } from '../../core/context';
import { Bounds } from '../../css/layout/bounds';
import type { Matrix } from '../../css/property-descriptors/transform';
import { calculateBorderBoxPath } from '../bound-curves';
import { invertMatrix, transformBoundsToAabb } from '../matrix';
import type { ElementPaint } from '../stacking-context';
import { createCanvasPath } from './canvas-path';
import {
    FilterSurfaceError,
    type ParsedFilter,
    parseFilterChain,
    releaseSurface,
    renderFilterSurface
} from './filter-surface';
import { cropSurface, reserveSurface, SurfaceBudget } from './surface-bounds';

// Backdrop blur has mirror edges, whereas canvas blurs sample transparent
// black. Grow each axis by reflecting the populated strip on either side.
// The strip triples each pass until the padding fits, even for a 1px box.
function mirrorEdges(ctx: CanvasRenderingContext2D, pad: number): void {
    const { canvas } = ctx;
    const { width, height } = canvas;
    for (let left = pad; left > 0;) {
        const right = width - left;
        const count = Math.min(left, right - left);
        ctx.setTransform(-1, 0, 0, 1, 2 * left, 0);
        ctx.drawImage(canvas, left, 0, count, height, left, 0, count, height);
        ctx.setTransform(-1, 0, 0, 1, 2 * right, 0);
        ctx.drawImage(canvas, right - count, 0, count, height, right - count, 0, count, height);
        left -= count;
    }
    for (let top = pad; top > 0;) {
        const bottom = height - top;
        const count = Math.min(top, bottom - top);
        ctx.setTransform(1, 0, 0, -1, 0, 2 * top);
        ctx.drawImage(canvas, 0, top, width, count, 0, top, width, count);
        ctx.setTransform(1, 0, 0, -1, 0, 2 * bottom);
        ctx.drawImage(canvas, 0, bottom - count, width, count, 0, bottom - count, width, count);
        top -= count;
    }
}

// Filter in backdrop device pixels, then project into the target. The
// target and backdrop differ for a group with opacity, a mask or a filter.
export async function paintBackdrop(
    target: CanvasRenderingContext2D,
    backdrop: CanvasRenderingContext2D,
    paint: ElementPaint,
    options: { x: number; y: number; scale: number; signal?: AbortSignal },
    context: Context,
    budget: SurfaceBudget,
    tint?: ParsedFilter
): Promise<boolean> {
    const { styles, bounds } = paint.container;
    const filter = parseFilterChain(styles.backdropFilter);
    if (!filter?.functions.length || bounds.width <= 0 || bounds.height <= 0) return false;
    const { scale, signal } = options;
    throwIfAborted(signal);
    const m = backdrop.getTransform();
    const matrix: Matrix = [m.a, m.b, m.c, m.d, m.e, m.f];
    const inverse = invertMatrix(matrix);
    if (!inverse) return false;
    const viewport = new Bounds(0, 0, backdrop.canvas.width, backdrop.canvas.height);
    const { left, top, width, height } = cropSurface(transformBoundsToAabb(matrix, bounds), viewport, 0, 1);
    if (!width || !height) return false;

    // If the extended bitmap does not fit, keep the original (unpadded)
    // filter path before considering the no-backdrop fallback.
    const blur = filter.functions.reduce((sum, fn) => (fn.kind === 'blur' ? sum + fn.value : sum), 0);
    let pad = Math.ceil(3 * blur * scale);
    let reserved = reserveSurface(budget, width + 2 * pad, height + 2 * pad);
    if (!reserved && pad) {
        pad = 0;
        reserved = reserveSurface(budget, width, height);
    }
    if (!reserved) return false;

    let source: HTMLCanvasElement | undefined;
    let filtered: HTMLCanvasElement | undefined;
    try {
        source = context.resourceDocument.createElement('canvas');
        source.width = width + 2 * pad;
        source.height = height + 2 * pad;
        const ctx = source.getContext('2d');
        if (!ctx) return false;
        ctx.drawImage(backdrop.canvas, left, top, width, height, pad, pad, width, height);
        if (pad) mirrorEdges(ctx, pad);
        const pass = tint ? { functions: filter.functions.concat(tint.functions) } : filter;
        filtered = await renderFilterSurface(source, pass, 1, scale, signal);
        throwIfAborted(signal);
        target.save();
        try {
            target.filter = 'none';
            createCanvasPath(target, calculateBorderBoxPath(paint.curves));
            target.clip();
            target.transform(...inverse);
            target.drawImage(filtered, left - pad, top - pad);
        } finally {
            target.restore();
        }
        return true;
    } catch (error) {
        if (!(error instanceof FilterSurfaceError)) throw error;
        context.logger.info(`${error.message}; rendering without the backdrop effect`);
        return false;
    } finally {
        if (source) releaseSurface(source);
        if (filtered) releaseSurface(filtered);
        budget.pixels -= reserved;
    }
}
