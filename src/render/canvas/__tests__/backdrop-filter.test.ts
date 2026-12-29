import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Context } from '../../../core/context';
import { Bounds } from '../../../css/layout/bounds';
import type { ElementPaint } from '../../stacking-context';
import { Vector } from '../../vector';
import { createMockContext } from '../../__mocks__/canvas';
import { paintBackdrop } from '../backdrop-filter';
import * as surfaces from '../filter-surface';
import { MAX_SURFACE_PIXELS } from '../surface-bounds';

const setup = (remaining = MAX_SURFACE_PIXELS) => {
    const context = { resourceDocument: document, logger: { info: vi.fn() } } as unknown as Context;
    const paint = {
        container: { styles: { backdropFilter: 'blur(2px)' }, bounds: new Bounds(10, 5, 20, 10) },
        curves: {
            topLeftBorderBox: new Vector(10, 5),
            topRightBorderBox: new Vector(30, 5),
            bottomRightBorderBox: new Vector(30, 15),
            bottomLeftBorderBox: new Vector(10, 15)
        }
    } as unknown as ElementPaint;
    const target = createMockContext();
    Object.assign(target.canvas, { width: 40, height: 20 });
    const budget = { pixels: MAX_SURFACE_PIXELS - remaining };
    const controller = new AbortController();
    const render = () =>
        paintBackdrop(target, target, paint, { scale: 1, x: 0, y: 0, signal: controller.signal }, context, budget);
    const sizes: number[][] = [];
    const canvases: HTMLCanvasElement[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
        canvases.push(this);
        const ctx = createMockContext();
        Object.defineProperty(ctx, 'canvas', { value: this });
        return ctx;
    });
    const filter = vi.spyOn(surfaces, 'renderFilterSurface').mockImplementation(async (source) => {
        sizes.push([source.width, source.height, budget.pixels]);
        const output = document.createElement('canvas');
        output.width = source.width;
        output.height = source.height;
        canvases.push(output);
        return output;
    });
    const released = () => {
        expect(budget.pixels).toBe(MAX_SURFACE_PIXELS - remaining);
        for (const canvas of canvases) expect([canvas.width, canvas.height]).toEqual([0, 0]);
    };
    return { render, target, sizes, released, filter, controller };
};

describe('backdrop-filter', () => {
    afterEach(() => vi.restoreAllMocks());

    it('reserves the mirror margin, clips in layout space and draws from the padded origin', async () => {
        const { render, sizes, target, released } = setup();
        await render();
        expect(sizes).toEqual([[32, 22, 32 * 22 * 4]]);
        expect(target.clip).toHaveBeenCalledOnce();
        expect(target.drawImage).toHaveBeenCalledExactlyOnceWith(expect.anything(), 4, -1);
        released();
    });

    it('keeps the unpadded filter when only the border box fits', async () => {
        const { render, sizes, released } = setup(20 * 10 * 4);
        await render();
        expect(sizes).toEqual([[20, 10, MAX_SURFACE_PIXELS]]);
        released();
    });

    it('leaves the underlying content untouched when no surface fits', async () => {
        const { render, target, filter, released } = setup(0);
        await render();
        expect(filter).not.toHaveBeenCalled();
        expect(target.drawImage).not.toHaveBeenCalled();
        released();
    });

    it('skips a rejected optional filter and releases the input', async () => {
        const { render, target, filter, released } = setup();
        filter.mockRejectedValueOnce(new surfaces.FilterSurfaceError('unavailable'));
        await render();
        expect(target.drawImage).not.toHaveBeenCalled();
        released();
    });

    it('releases both buffers on cancellation while the result is pending', async () => {
        const { render, target, controller, released } = setup();
        const pending = render();
        controller.abort();
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        expect(target.drawImage).not.toHaveBeenCalled();
        released();
    });

    it('restores the target and releases both buffers if the final draw throws', async () => {
        const { render, target, released } = setup();
        vi.mocked(target.drawImage).mockImplementation(() => {
            throw new Error('paint failed');
        });
        await expect(render()).rejects.toThrow('paint failed');
        expect(target.restore).toHaveBeenCalledOnce();
        released();
    });
});
