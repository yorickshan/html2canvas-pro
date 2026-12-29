import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMockContext } from '../../__mocks__/canvas';
import { paintControlFrame } from '../control-frame';
import { MAX_SURFACE_PIXELS } from '../surface-bounds';

it('restores the large radio clip even if the theme cannot be painted', () => {
    const ctx = createMockContext();
    vi.mocked(ctx.fill).mockImplementation(() => {
        throw new Error('theme');
    });
    expect(() =>
        paintControlFrame(
            ctx,
            { left: 3, top: 2, width: 16, height: 16 },
            {
                fill: 0x288fffff,
                border: 0x288fffff,
                end: 0x017bffff,
                radius: 8,
                toggle: { shadow: 0x007affff, trimRight: 0, trimTop: 0, limit: 15 }
            }
        )
    ).toThrow('theme');
    expect(ctx.clip).toHaveBeenCalledOnce();
    expect(ctx.save).toHaveBeenCalledOnce();
    expect(ctx.restore).toHaveBeenCalledOnce();
});

describe('native search frame', () => {
    afterEach(() => vi.restoreAllMocks());
    it.each(['normal', 'dark backdrop', 'full', 'limited', 'fraction', 'null', 'draw error'] as const)(
        'preserves the CSS box and releases the theme rasters on %s',
        (mode) => {
            const scale = mode === 'normal' ? 2 : 3;
            const ctx = createMockContext();
            Object.defineProperty(ctx.canvas, 'ownerDocument', { value: document });
            vi.mocked(ctx.getTransform).mockReturnValue({
                a: scale,
                d: scale,
                e: mode === 'fraction' ? 0.5 : 0,
                f: 0,
                b: 0,
                c: 0
            } as DOMMatrix);
            const get = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
                this: HTMLCanvasElement
            ) {
                const layer = createMockContext();
                Object.defineProperty(layer, 'canvas', { value: this });
                return layer;
            });
            if (mode === 'null') get.mockReturnValueOnce(null);
            if (mode === 'draw error')
                vi.mocked(ctx.drawImage).mockImplementation(() => {
                    throw new Error('draw error');
                });
            const box = { left: 1, top: 2, width: 98, height: 16 };
            const pixels =
                mode === 'full'
                    ? MAX_SURFACE_PIXELS
                    : mode === 'limited'
                      ? MAX_SURFACE_PIXELS - 100 * 18 * 3 * 3 * 4
                      : 21;
            const budget = { pixels };
            const paint = () =>
                paintControlFrame(ctx, box, { search: true, radius: 4, fill: 0xffffffff, border: 20 }, budget);
            if (mode === 'draw error') expect(paint).toThrow('draw error');
            else paint();
            if (mode === 'draw error' || mode === 'dark backdrop') {
                expect(ctx.drawImage).toHaveBeenCalledWith(expect.any(HTMLCanvasElement), 0, 1, 100, 18);
                expect(get).toHaveBeenCalledTimes(2);
            } else {
                expect(ctx.drawImage).not.toHaveBeenCalled();
                expect(ctx.roundRect).toHaveBeenCalledWith(1, 2, 98, 16, 4);
                expect(ctx.fill).toHaveBeenCalledWith('evenodd');
                if (mode === 'normal' || mode === 'fraction' || mode === 'full') expect(get).not.toHaveBeenCalled();
            }
            expect(budget.pixels).toBe(pixels);
            for (const instance of get.mock.instances) {
                if (!(instance instanceof HTMLCanvasElement)) throw new Error('Expected a temporary canvas');
                expect([instance.width, instance.height]).toEqual([0, 0]);
            }
        }
    );
});
