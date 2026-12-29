import { isBezierCurve } from '../bezier-curve';
import type { BoundCurves } from '../bound-curves';
import type { Box } from '../box-sizing';
import { Path } from '../path';
import { Vector } from '../vector';
import type { ClipEffect } from '../effects';
import { shadowSpace } from './box-shadow-transform';

// Resolve the open axis in the bitmap currently being painted. A fixed
// extension can cut off translated content. Each offscreen group and
// text mask has its own transform, origin and scale.
export const beginOverflowStrip = (
    ctx: CanvasRenderingContext2D,
    { axis, start, size, limit }: NonNullable<ClipEffect['strip']>
): boolean => {
    const viewport = limit ?? shadowSpace(ctx.getTransform(), ctx.canvas.width, ctx.canvas.height)?.viewport;
    if (!viewport) return false;
    ctx.beginPath();
    if (axis === 'x') ctx.rect(start, viewport.top, size, viewport.height);
    else ctx.rect(viewport.left, start, viewport.width, size);
    return true;
};

export const appendControlRect = (
    ctx: CanvasRenderingContext2D,
    left: number,
    top: number,
    width: number,
    height: number,
    radius: number
): void => {
    if (radius) ctx.roundRect(left, top, width, height, radius);
    else ctx.rect(left, top, width, height);
};

export const insetRadii = (radii: BoundCurves['radii'], inset: number) =>
    radii.map(([x, y]) => (x > inset && y > inset ? { x: x - inset, y: y - inset } : 0));

export const appendRoundRect = (
    ctx: CanvasRenderingContext2D,
    { left, top, width, height }: Box,
    radii: BoundCurves['radii'],
    inset = 0
): void => {
    ctx.roundRect(left + inset, top + inset, width - 2 * inset, height - 2 * inset, insetRadii(radii, inset));
};

export const formatCanvasPath = (ctx: CanvasRenderingContext2D, paths: readonly Path[]): void => {
    paths.forEach((point, index) => {
        const start: Vector = isBezierCurve(point) ? point.start : point;
        if (index === 0) {
            ctx.moveTo(start.x, start.y);
        } else {
            ctx.lineTo(start.x, start.y);
        }

        if (isBezierCurve(point)) {
            ctx.bezierCurveTo(
                point.startControl.x,
                point.startControl.y,
                point.endControl.x,
                point.endControl.y,
                point.end.x,
                point.end.y
            );
        }
    });
};

export const createCanvasPath = (ctx: CanvasRenderingContext2D, paths: readonly Path[]): void => {
    ctx.beginPath();
    formatCanvasPath(ctx, paths);
    ctx.closePath();
};
