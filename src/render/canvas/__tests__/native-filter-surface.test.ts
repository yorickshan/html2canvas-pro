import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMockContext } from '../../__mocks__/canvas';

function pixels(data: number[]): ImageData {
    return { data: new Uint8ClampedArray(data) } as ImageData;
}

describe('native filter surface', () => {
    let helper: typeof import('../filter-surface');
    let source: HTMLCanvasElement;
    let contexts: Map<HTMLCanvasElement, CanvasRenderingContext2D>;
    let initialize: (context: CanvasRenderingContext2D, canvas: HTMLCanvasElement) => void;

    beforeEach(async () => {
        vi.resetModules();
        helper = await import('../filter-surface');
        contexts = new Map();
        initialize = () => {};
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
            let context = contexts.get(this);
            if (!context) {
                context = createMockContext();
                vi.mocked(context.getImageData).mockImplementation((x: number) =>
                    pixels(x === 6 ? [255, 255, 255, 30] : [255, 0, 0, 128])
                );
                initialize(context, this);
                contexts.set(this, context);
            }
            return context;
        });
        vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,test');
        Object.defineProperty(HTMLImageElement.prototype, 'decode', {
            value: () => Promise.resolve(),
            configurable: true
        });
        source = document.createElement('canvas');
        source.width = source.height = 100;
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('checks pixels for both blur and colored shadow and releases the probes', () => {
        expect(helper.supportsNativeFilters()).toBe(true);
        expect(contexts.size).toBe(2);
        for (const canvas of contexts.keys()) expect(canvas.width * canvas.height).toBe(0);
        expect(helper.supportsNativeFilters()).toBe(true);
        expect(contexts.size).toBe(2);
        expect(helper.supportsNativeFilters(document.implementation.createHTMLDocument())).toBe(true);
        expect(contexts.size).toBe(4);
    });

    it('rejects missing filter support before creating an expando', () => {
        initialize = (context) => {
            Reflect.deleteProperty(context, 'filter');
        };
        expect(helper.supportsNativeFilters()).toBe(false);
        for (const context of contexts.values()) expect('filter' in context).toBe(false);
    });

    it.each(['blur', 'shadow', 'readback'])('rejects a broken %s implementation', (broken) => {
        initialize = (context) => {
            vi.mocked(context.getImageData).mockImplementation((x: number) => {
                if (broken === 'readback') throw new Error('readback unavailable');
                return pixels(
                    x === 6 ? [255, 255, 255, broken === 'blur' ? 0 : 30] : [255, 0, 0, broken === 'shadow' ? 0 : 128]
                );
            });
        };
        expect(helper.supportsNativeFilters()).toBe(false);
        for (const canvas of contexts.keys()) expect(canvas.width * canvas.height).toBe(0);
    });

    it('prefers a verified native filter for a complete inversion', async () => {
        const out = await helper.renderFilterSurface(source, helper.parseFilterChain('invert(1)')!, 1, 1);
        expect(contexts.has(source)).toBe(false);
        expect(out.getContext('2d')!.drawImage).toHaveBeenCalledExactlyOnceWith(source, 0, 0);
        expect(source.toDataURL).not.toHaveBeenCalled();
    });

    describe('complete inversion without native filters', () => {
        beforeEach(() => {
            initialize = (ctx) => {
                Reflect.deleteProperty(ctx, 'filter');
            };
        });

        it.each(['invert(1)', 'invert(100%)', 'invert(1.5)'])(
            'complements byte colours and preserves alpha without encoding for %s',
            async (css) => {
                source.width = source.height = 256;
                const input = source.getContext('2d')!;
                const data = new Uint8ClampedArray(256 * 256 * 4);
                data.set([0, 8, 255, 255, 246, 129, 6, 128]);
                const image = { data } as ImageData;
                vi.mocked(input.getImageData).mockReturnValue(image);
                const out = await helper.renderFilterSurface(source, helper.parseFilterChain(css)!, 1, 2);
                expect(out).not.toBe(source);
                expect([out.width, out.height, source.width, source.height]).toEqual([256, 256, 256, 256]);
                expect(input.getImageData).toHaveBeenCalledExactlyOnceWith(0, 0, 256, 256);
                expect(input.putImageData).not.toHaveBeenCalled();
                expect(out.getContext('2d')!.putImageData).toHaveBeenCalledExactlyOnceWith(image, 0, 0);
                expect(Array.from(data.slice(0, 8))).toEqual([255, 247, 0, 255, 9, 126, 249, 128]);
                expect(data[data.length - 1]).toBe(0);
                expect(source.toDataURL).not.toHaveBeenCalled();
            }
        );

        it.each([
            ['invert(0.999)', 1, 100],
            ['invert(1) grayscale(0.5)', 1, 100],
            ['invert(1)', 0.5, 100],
            ['invert(1)', 1, 257]
        ] as const)('uses SVG for %s at opacity %s and width %s', async (css, opacity, width) => {
            source.width = width;
            source.height = 256;
            const input = source.getContext('2d')!;
            const out = await helper.renderFilterSurface(source, helper.parseFilterChain(css)!, opacity, 1);
            expect(input.getImageData).not.toHaveBeenCalled();
            expect(source.toDataURL).toHaveBeenCalledOnce();
            expect(out.getContext('2d')!.globalAlpha).toBe(opacity);
        });

        it('keeps the recoverable error on a tainted source', async () => {
            const blocked = () => {
                throw new DOMException('blocked', 'SecurityError');
            };
            const input = source.getContext('2d')!;
            vi.mocked(input.getImageData).mockImplementation(blocked);
            vi.mocked(source.toDataURL).mockImplementation(blocked);
            await expect(
                helper.renderFilterSurface(source, helper.parseFilterChain('invert(1)')!, 1, 1)
            ).rejects.toBeInstanceOf(helper.FilterSurfaceError);
            expect(input.getImageData).toHaveBeenCalledOnce();
            expect(source.toDataURL).toHaveBeenCalledOnce();
            expect(source.width).toBe(100);
        });

        it.each(['abort', 'write'])('releases a failed inversion on %s', async (mode) => {
            const controller = new AbortController();
            initialize = (ctx) => {
                Reflect.deleteProperty(ctx, 'filter');
                vi.mocked(ctx.putImageData).mockImplementation(() => {
                    if (mode === 'abort') controller.abort();
                    else throw new Error('write failed');
                });
            };
            const pending = helper.renderFilterSurface(
                source,
                helper.parseFilterChain('invert(1)')!,
                1,
                1,
                controller.signal
            );
            if (mode === 'abort') {
                await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
                expect(source.toDataURL).not.toHaveBeenCalled();
            } else {
                await expect(pending).resolves.toMatchObject({ width: 100, height: 100 });
                expect(source.toDataURL).toHaveBeenCalledOnce();
            }
            const failed = [...contexts].filter(([, ctx]) => vi.mocked(ctx.putImageData).mock.calls.length);
            expect(failed).toHaveLength(1);
            expect(failed[0]![0]).toMatchObject({ width: 0, height: 0 });
            expect(source.width).toBe(100);
        });
    });

    it('filters at full alpha, scales lengths and applies opacity only in the final pass', async () => {
        helper.supportsNativeFilters();
        const draws: Array<{ image: CanvasImageSource; filter: string; alpha: number }> = [];
        initialize = (context) => {
            vi.mocked(context.drawImage).mockImplementation((image: CanvasImageSource) => {
                draws.push({ image, filter: context.filter, alpha: context.globalAlpha });
            });
        };
        const result = await helper.renderFilterSurface(
            source,
            {
                functions: [
                    { kind: 'blur', value: 4 },
                    { kind: 'drop-shadow', x: -12, y: 8, blur: 6, color: 'rgba(0,0,0,0.5)' }
                ]
            },
            0.25,
            2
        );
        expect(draws).toHaveLength(2);
        expect(draws[0]).toEqual({
            image: source,
            filter: 'blur(8px) drop-shadow(-24px 16px 12px rgba(0,0,0,0.5))',
            alpha: 1
        });
        expect(draws[1]?.filter).toBe('none');
        expect(draws[1]?.alpha).toBe(0.25);
        expect((draws[1]?.image as HTMLCanvasElement).width).toBe(0);
        expect(result.width).toBe(100);
        expect(source.width).toBe(100);
        expect(source.toDataURL).not.toHaveBeenCalled();
    });

    it('returns a clean filtered surface without a second copy at full opacity', async () => {
        helper.supportsNativeFilters();
        contexts.clear();
        const result = await helper.renderFilterSurface(source, { functions: [{ kind: 'blur', value: 3 }] }, 1, 1);
        expect(result).not.toBe(source);
        expect(result.width).toBe(source.width);
        expect(contexts.get(result)?.filter).toBe('none');
        expect(contexts.get(result)?.drawImage).toHaveBeenCalledWith(source, 0, 0);
        expect(contexts.size).toBe(1);
    });

    it('skips probing and serialization for opacity-only layers', async () => {
        const result = await helper.renderFilterSurface(source, { functions: [] }, 0.5, 1);
        expect(contexts.size).toBe(1);
        expect(contexts.get(result)?.globalAlpha).toBe(0.5);
        expect(source.toDataURL).not.toHaveBeenCalled();
    });

    it('falls back to SVG after a native drawing failure and clears temporary canvases', async () => {
        helper.supportsNativeFilters();
        let fail = true;
        initialize = (context) => {
            vi.mocked(context.drawImage).mockImplementation(() => {
                if (context.filter !== 'none' && fail) {
                    fail = false;
                    throw new Error('native allocation lost');
                }
            });
        };
        const result = await helper.renderFilterSurface(source, { functions: [{ kind: 'blur', value: 4 }] }, 0.5, 1);
        expect(fail).toBe(false);
        expect(source.toDataURL).toHaveBeenCalledTimes(1);
        for (const canvas of contexts.keys()) if (canvas !== result) expect(canvas.width * canvas.height).toBe(0);
        expect(source.width).toBe(100);
    });

    it('falls back when the actual filter assignment is rejected', async () => {
        helper.supportsNativeFilters();
        initialize = (context) => {
            Object.defineProperty(context, 'filter', { get: () => 'none', set: () => {} });
        };
        const result = await helper.renderFilterSurface(source, { functions: [{ kind: 'blur', value: 4 }] }, 0.5, 1);
        expect(source.toDataURL).toHaveBeenCalledTimes(1);
        for (const canvas of contexts.keys()) if (canvas !== result) expect(canvas.width * canvas.height).toBe(0);
    });

    it('does not convert cancellation during a native draw into SVG fallback', async () => {
        helper.supportsNativeFilters();
        const controller = new AbortController();
        initialize = (context) => {
            vi.mocked(context.drawImage).mockImplementation(() => controller.abort());
        };
        await expect(
            helper.renderFilterSurface(source, { functions: [{ kind: 'blur', value: 4 }] }, 0.5, 1, controller.signal)
        ).rejects.toMatchObject({
            name: 'AbortError'
        });
        expect(source.toDataURL).not.toHaveBeenCalled();
        for (const canvas of contexts.keys()) expect(canvas.width * canvas.height).toBe(0);
        expect(source.width).toBe(100);
    });

    it('honors a pre-aborted signal before probing or allocating', async () => {
        const controller = new AbortController();
        controller.abort();
        await expect(
            helper.renderFilterSurface(source, { functions: [{ kind: 'blur', value: 4 }] }, 1, 1, controller.signal)
        ).rejects.toMatchObject({
            name: 'AbortError'
        });
        expect(contexts.size).toBe(0);
    });

    describe('embedded PNG readiness without Canvas filters', () => {
        const blur = { functions: [{ kind: 'blur' as const, value: 2 }] };

        beforeEach(() => {
            vi.useFakeTimers();
            vi.stubGlobal('CanvasRenderingContext2D', class {});
        });

        afterEach(() => {
            vi.useRealTimers();
            vi.unstubAllGlobals();
        });

        const readyImage = () => {
            vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true);
            vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(source.width);
            vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(source.height);
        };

        it.each(['centre', 'corner'])(
            'finishes a decoded small PNG with ink at the %s before the first timer',
            async (site) => {
                source.width = 256;
                source.height = 256;
                readyImage();
                initialize = (context) => {
                    vi.mocked(context.getImageData).mockImplementation((_x, _y, width, height) => {
                        const data = new Uint8ClampedArray(width * height * 4);
                        if (site === 'centre' || width === source.width) data[data.length - 1] = 1;
                        return { data } as ImageData;
                    });
                };
                const pending = helper.renderSvgFilterSurface(source, blur, 0.5, 1);
                await vi.advanceTimersByTimeAsync(0);
                expect(vi.getTimerCount()).toBe(0);
                const output = await pending;
                const ctx = contexts.get(output)!;
                expect(ctx.globalAlpha).toBe(0.5);
                expect(ctx.drawImage).toHaveBeenCalledTimes(1);
                expect(ctx.getImageData).toHaveBeenCalledTimes(site === 'centre' ? 1 : 2);
                expect(contexts.has(source)).toBe(false);
                expect(source.toDataURL).toHaveBeenCalledTimes(1);
            }
        );

        it.each(['loading', 'width', 'height', 'large'])('does not try to draw early for %s', async (kind) => {
            if (kind === 'large') source.width = 656;
            readyImage();
            if (kind === 'loading') vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(false);
            if (kind === 'width') source.width++;
            if (kind === 'height') source.height++;
            const pending = helper.renderSvgFilterSurface(source, blur, 1, 1);
            await vi.advanceTimersByTimeAsync(3);
            expect(contexts.size).toBe(0);
            await vi.advanceTimersByTimeAsync(1);
            expect(contexts.get(await pending)?.drawImage).toHaveBeenCalledTimes(1);
            expect(vi.getTimerCount()).toBe(0);
        });

        it.each(['transparent', 'readback', 'draw'])('keeps the 4ms draw on a %s miss', async (kind) => {
            readyImage();
            const times: number[] = [];
            const alpha: number[] = [];
            const start = Date.now();
            initialize = (context, canvas) => {
                if (canvas === source) return;
                vi.mocked(context.drawImage).mockImplementation(() => {
                    times.push(Date.now() - start);
                    alpha.push(context.globalAlpha);
                    if (kind === 'draw' && times.length === 1) throw new Error('Not ready');
                });
                vi.mocked(context.getImageData).mockImplementation(() => {
                    if (kind === 'readback') throw new DOMException('Denied', 'SecurityError');
                    return pixels([0, 0, 0, times.length === 1 ? 0 : 128]);
                });
            };
            const [output] = await Promise.all([
                helper.renderSvgFilterSurface(source, blur, 0.5, 1),
                vi.runAllTimersAsync()
            ]);
            expect(times).toEqual([0, 4]);
            expect(alpha).toEqual([0.5, 0.5]);
            expect(contexts.get(output)?.clearRect).toHaveBeenCalledTimes(kind === 'draw' ? 0 : 1);
            for (const canvas of contexts.keys())
                if (canvas !== source && canvas !== output) expect(canvas.width * canvas.height).toBe(0);
            expect(source.width * source.height).toBe(10000);
            expect(source.toDataURL).toHaveBeenCalledTimes(1);
            expect(vi.getTimerCount()).toBe(0);
        });

        it.each(['empty', 'ink', 'blocked'])('uses a confirmed %s source to decide whether to wait', async (kind) => {
            readyImage();
            initialize = (context, canvas) => {
                vi.mocked(context.getImageData).mockImplementation(() => {
                    if (canvas === source && kind === 'blocked') throw new DOMException('Denied', 'SecurityError');
                    return pixels([0, 0, 0, canvas === source && kind === 'ink' ? 128 : 0]);
                });
            };
            const pending = helper.renderSvgFilterSurface(source, blur, 1, 1);
            await vi.advanceTimersByTimeAsync(0);
            const early = vi.getTimerCount();
            await vi.runAllTimersAsync();
            const output = await pending;
            expect(early === 0).toBe(kind === 'empty');
            expect(contexts.get(output)?.drawImage).toHaveBeenCalledTimes(
                kind === 'empty' ? 1 : kind === 'ink' ? 5 : 2
            );
            expect(vi.getTimerCount()).toBe(0);
        });

        it('retains the complete retry window after a blank early draw', async () => {
            readyImage();
            const start = Date.now();
            const times: number[] = [];
            initialize = (context, canvas) => {
                if (canvas === source) return;
                vi.mocked(context.drawImage).mockImplementation(() => {
                    times.push(Date.now() - start);
                });
                vi.mocked(context.getImageData).mockReturnValue(pixels([0, 0, 0, 0]));
            };
            const pending = helper.renderSvgFilterSurface(source, blur, 1, 1);
            await vi.runAllTimersAsync();
            const output = await pending;
            expect(times).toEqual([0, 4, 12, 28, 60]);
            expect(contexts.get(output)?.clearRect).toHaveBeenCalledTimes(4);
            expect(contexts.get(source)?.getImageData).toHaveBeenCalledTimes(1);
            expect(vi.getTimerCount()).toBe(0);
        });

        it.each(['draw', 'readback', 'wait'])(
            'clears the early output and timers on cancellation during %s',
            async (kind) => {
                readyImage();
                const controller = new AbortController();
                const remove = vi.spyOn(controller.signal, 'removeEventListener');
                initialize = (context, canvas) => {
                    if (canvas === source) return;
                    vi.mocked(context.drawImage).mockImplementation(() => {
                        if (kind === 'draw') controller.abort();
                    });
                    vi.mocked(context.getImageData).mockImplementation(() => {
                        if (kind === 'readback') controller.abort();
                        return pixels([0, 0, 0, 0]);
                    });
                };
                const pending = helper.renderSvgFilterSurface(source, blur, 1, 1, controller.signal);
                const check = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
                await vi.advanceTimersByTimeAsync(0);
                const earlyAbort = controller.signal.aborted;
                if (!earlyAbort) controller.abort();
                await check;
                expect(earlyAbort).toBe(kind !== 'wait');
                expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
                expect([...contexts.keys()].filter((canvas) => canvas !== source)).toHaveLength(1);
                for (const canvas of contexts.keys())
                    if (canvas !== source) expect(canvas.width * canvas.height).toBe(0);
                expect(source.width * source.height).toBe(10000);
                expect(vi.getTimerCount()).toBe(0);
            }
        );

        it('retries a late bitmap without serializing, allocating or applying alpha twice', async () => {
            const draws: number[] = [];
            initialize = (context, canvas) => {
                if (canvas === source) return;
                vi.mocked(context.drawImage).mockImplementation(() => {
                    draws.push(context.globalAlpha);
                });
                vi.mocked(context.getImageData).mockImplementation(() =>
                    pixels([0, 0, 0, draws.length >= 3 ? 128 : 0])
                );
            };
            const pending = helper.renderSvgFilterSurface(source, blur, 0.5, 1);
            await vi.runAllTimersAsync();
            const output = await pending;
            expect(draws).toEqual([0.5, 0.5, 0.5]);
            expect(contexts.get(output)?.clearRect).toHaveBeenCalledTimes(2);
            expect(contexts.get(source)?.getImageData).toHaveBeenCalledTimes(1);
            expect([...contexts.keys()].filter((canvas) => canvas !== source)).toEqual([output]);
            expect(source.toDataURL).toHaveBeenCalledTimes(1);
            expect(vi.getTimerCount()).toBe(0);
        });

        it('keeps sparse ink outside the centre without reading the whole surface at once', async () => {
            source.width = 1024;
            source.height = 512;
            let found = false;
            initialize = (context) => {
                vi.mocked(context.getImageData).mockImplementation((x, y, w, h) => {
                    if (x + w === source.width && y + h === source.height) found = true;
                    return pixels([0, 0, 0, found ? 1 : 0]);
                });
            };
            const pending = helper.renderSvgFilterSurface(source, blur, 1, 1);
            await vi.runAllTimersAsync();
            const context = contexts.get(await pending)!;
            expect(found).toBe(true);
            expect(context.drawImage).toHaveBeenCalledTimes(1);
            for (const [, , w, h] of vi.mocked(context.getImageData).mock.calls) {
                expect(w * h).toBeLessThanOrEqual(65536);
            }
        });

        it('stops polling and releases the incomplete output when cancelled between draws', async () => {
            const controller = new AbortController();
            const remove = vi.spyOn(controller.signal, 'removeEventListener');
            initialize = (context, canvas) => {
                if (canvas === source) return;
                vi.mocked(context.getImageData).mockReturnValue(pixels([0, 0, 0, 0]));
                vi.mocked(context.drawImage).mockImplementation(() => {
                    queueMicrotask(() => controller.abort());
                });
            };
            const pending = helper.renderSvgFilterSurface(source, blur, 1, 1, controller.signal);
            const done = expect(pending).rejects.toMatchObject({ name: 'AbortError' });
            await Promise.all([done, vi.runAllTimersAsync()]);
            expect(controller.signal.aborted).toBe(true);
            expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
            expect(source.width).toBe(100);
            for (const [canvas, context] of contexts) {
                if (canvas !== source) {
                    expect(canvas.width * canvas.height).toBe(0);
                    expect(context.drawImage).toHaveBeenCalledTimes(1);
                }
            }
            expect(vi.getTimerCount()).toBe(0);
        });

        it('releases a failed retry and preserves the input surface', async () => {
            initialize = (context, canvas) => {
                if (canvas === source) return;
                vi.mocked(context.getImageData).mockReturnValue(pixels([0, 0, 0, 0]));
                vi.mocked(context.drawImage)
                    .mockImplementationOnce(() => {})
                    .mockImplementation(() => {
                        throw new Error('canvas lost');
                    });
            };
            const pending = helper.renderSvgFilterSurface(source, blur, 1, 1);
            await Promise.all([
                expect(pending).rejects.toBeInstanceOf(helper.FilterSurfaceError),
                vi.runAllTimersAsync()
            ]);
            for (const canvas of contexts.keys()) {
                if (canvas !== source) expect(canvas.width * canvas.height).toBe(0);
            }
            expect(source.width).toBe(100);
            expect(vi.getTimerCount()).toBe(0);
        });

        it('keeps a transparent result after a bounded number of draws', async () => {
            initialize = (context, canvas) => {
                if (canvas !== source) vi.mocked(context.getImageData).mockReturnValue(pixels([0, 0, 0, 0]));
            };
            const pending = helper.renderSvgFilterSurface(source, blur, 1, 1);
            await vi.runAllTimersAsync();
            const output = await pending;
            expect(output.width).toBe(100);
            expect(contexts.get(output)?.drawImage).toHaveBeenCalledTimes(4);
            expect(contexts.get(source)?.getImageData).toHaveBeenCalledTimes(1);
            expect(vi.getTimerCount()).toBe(0);
        });

        it('avoids readback for a filter with explicit zero opacity', async () => {
            initialize = (context, canvas) => {
                if (canvas !== source) vi.mocked(context.getImageData).mockReturnValue(pixels([0, 0, 0, 0]));
            };
            const pending = helper.renderSvgFilterSurface(
                source,
                { functions: [{ kind: 'unitless', name: 'opacity', value: 0 }] },
                1,
                1
            );
            await vi.runAllTimersAsync();
            const output = await pending;
            expect(output.width).toBe(100);
            expect(contexts.get(output)?.drawImage).toHaveBeenCalledTimes(1);
            expect(contexts.get(output)?.getImageData).not.toHaveBeenCalled();
            expect(vi.getTimerCount()).toBe(0);
        });

        it.each(['empty', 'blocked', 'blocked source', 'native', 'zero'])('does not retry when %s', async (mode) => {
            if (mode === 'native')
                vi.stubGlobal(
                    'CanvasRenderingContext2D',
                    class {
                        get filter() {
                            return 'none';
                        }
                    }
                );
            initialize = (context, canvas) => {
                vi.mocked(context.getImageData).mockImplementation(() => {
                    if (mode === 'blocked' || (mode === 'blocked source' && canvas === source))
                        throw new DOMException('Denied', 'SecurityError');
                    return pixels([0, 0, 0, 0]);
                });
            };
            const pending = helper.renderSvgFilterSurface(source, blur, mode === 'zero' ? 0 : 1, 1);
            await vi.runAllTimersAsync();
            const result = contexts.get(await pending)!;
            expect(result.drawImage).toHaveBeenCalledTimes(1);
            if (mode === 'native' || mode === 'zero') expect(result.getImageData).not.toHaveBeenCalled();
            expect(vi.getTimerCount()).toBe(0);
        });
    });

    describe('url() references', () => {
        const SVG_NS = 'http://www.w3.org/2000/svg';
        const reference = () => {
            const element = document.createElementNS(SVG_NS, 'filter') as SVGFilterElement;
            element.setAttribute('filterUnits', 'userSpaceOnUse');
            element.appendChild(document.createElementNS(SVG_NS, 'feOffset')).setAttribute('dx', '6');
            return { element, region: { x: -10, y: -10, width: 120, height: 120 }, outset: 10 };
        };
        let markup: string[];

        beforeEach(() => {
            markup = [];
            const serialize = XMLSerializer.prototype.serializeToString;
            vi.spyOn(XMLSerializer.prototype, 'serializeToString').mockImplementation(function (
                this: XMLSerializer,
                node: Node
            ) {
                const value = serialize.call(this, node);
                markup.push(value);
                return value;
            });
        });

        it('waits for embedded contents even when a reference can paint its own pixels', async () => {
            vi.useFakeTimers();
            vi.stubGlobal('CanvasRenderingContext2D', class {});
            try {
                vi.spyOn(HTMLImageElement.prototype, 'complete', 'get').mockReturnValue(true);
                vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(source.width);
                vi.spyOn(HTMLImageElement.prototype, 'naturalHeight', 'get').mockReturnValue(source.height);
                const ref = reference();
                ref.element.appendChild(document.createElementNS(SVG_NS, 'feFlood'));
                const pending = helper.renderFilterSurface(
                    source,
                    { functions: [{ kind: 'url', ref: '#inner' }] },
                    1,
                    1,
                    undefined,
                    {
                        references: new Map([['#inner', ref]]),
                        origin: { x: 0, y: 0 }
                    }
                );
                await vi.advanceTimersByTimeAsync(3);
                expect(contexts.size).toBe(0);
                await vi.advanceTimersByTimeAsync(1);
                const output = await pending;
                expect(contexts.get(output)?.drawImage).toHaveBeenCalledTimes(1);
                expect(vi.getTimerCount()).toBe(0);
            } finally {
                vi.useRealTimers();
                vi.unstubAllGlobals();
            }
        });

        it('runs each reference as an SVG pass in user space and the rest natively, in order', async () => {
            helper.supportsNativeFilters();
            const draws: Array<{ image: CanvasImageSource; filter: string; alpha: number }> = [];
            initialize = (context) => {
                vi.mocked(context.drawImage).mockImplementation((image: CanvasImageSource) => {
                    draws.push({ image, filter: context.filter, alpha: context.globalAlpha });
                });
            };
            const references = new Map([['#inner', reference()]]);
            const result = await helper.renderFilterSurface(
                source,
                {
                    functions: [
                        { kind: 'url', ref: '#inner' },
                        { kind: 'blur', value: 1 },
                        { kind: 'drop-shadow', x: 4, y: 4, blur: 4, color: 'black' }
                    ]
                },
                0.5,
                2,
                undefined,
                { references, origin: { x: 15, y: 20 } }
            );

            // The SVG viewBox is in CSS pixels, so the referenced filter's user
            // units scale with the capture instead of staying device pixels.
            expect(markup).toHaveLength(1);
            const svg = new DOMParser().parseFromString(markup[0] as string, 'image/svg+xml').documentElement;
            expect(svg.getAttribute('width')).toBe('100');
            expect(svg.getAttribute('viewBox')).toBe('0 0 50 50');
            const filter = svg.querySelector('filter');
            expect(filter?.getAttribute('id')).toBe('composited-reference');
            expect(filter?.querySelector('feOffset')?.getAttribute('dx')).toBe('6');
            expect(svg.querySelector('g')?.getAttribute('transform')).toBe('translate(15 20)');
            const image = svg.querySelector('image');
            expect([image?.getAttribute('x'), image?.getAttribute('y'), image?.getAttribute('width')]).toEqual([
                '-15',
                '-20',
                '50'
            ]);
            expect(image?.getAttribute('filter')).toBe('url(#composited-reference)');

            // SVG pass at alpha 1, then the native pass filters its output at
            // alpha 1 and applies opacity once, after the whole chain.
            expect(draws.map(({ filter, alpha }) => [filter, alpha])).toEqual([
                ['none', 1],
                ['blur(2px) drop-shadow(8px 8px 8px black)', 1],
                ['none', 0.5]
            ]);
            expect(draws[1]?.image).not.toBe(source);
            for (const canvas of contexts.keys()) if (canvas !== result) expect(canvas.width * canvas.height).toBe(0);
            expect(source.width).toBe(100);
        });

        it('rejects an unresolved reference so the caller keeps the legacy renderer', async () => {
            await expect(
                helper.renderFilterSurface(source, { functions: [{ kind: 'url', ref: '#missing' }] }, 1, 1, undefined, {
                    references: new Map(),
                    origin: { x: 0, y: 0 }
                })
            ).rejects.toBeInstanceOf(helper.FilterSurfaceError);
            expect(source.toDataURL).not.toHaveBeenCalled();
        });

        it.each(['invert(1) url(#inner)', 'url(#inner) invert(1)'])(
            'keeps the SVG colour pipeline throughout %s without native filters',
            async (css) => {
                initialize = (context) => {
                    Reflect.deleteProperty(context, 'filter');
                };
                const result = await helper.renderFilterSurface(
                    source,
                    helper.parseFilterChain(css)!,
                    1,
                    2,
                    undefined,
                    {
                        references: new Map([['#inner', reference()]]),
                        origin: { x: 0, y: 0 }
                    }
                );
                expect(markup).toHaveLength(2);
                expect(markup[css.startsWith('invert') ? 0 : 1]).toContain('feComponentTransfer');
                for (const context of contexts.values()) expect(context.putImageData).not.toHaveBeenCalled();
                expect(result.width).toBe(source.width);
            }
        );

        it('renders standard functions after a reference without native filters, in order', async () => {
            initialize = (context) => {
                Reflect.deleteProperty(context, 'filter');
            };
            const filter = helper.parseFilterChain(
                'url(#inner) brightness(2) contrast(1.5) saturate(2) hue-rotate(45deg) grayscale(1) sepia(0.5) invert(0.3) opacity(0.2)'
            );
            if (!filter) throw Error('Invalid test filter');
            const result = await helper.renderFilterSurface(source, filter, 0.75, 1, undefined, {
                references: new Map([['#inner', reference()]]),
                origin: { x: 0, y: 0 }
            });
            expect(markup).toHaveLength(2);
            const svg = new DOMParser().parseFromString(markup[1]!, 'image/svg+xml');
            const steps = Array.from(svg.querySelector('filter')!.children);
            expect(steps.map((step) => step.getAttribute('type') ?? step.localName)).toEqual([
                'feComponentTransfer',
                'feComponentTransfer',
                'saturate',
                'hueRotate',
                'matrix',
                'matrix',
                'feComponentTransfer',
                'feComponentTransfer'
            ]);
            expect(steps[0]?.querySelector('feFuncB')?.getAttribute('slope')).toBe('2');
            expect(steps[1]?.querySelector('feFuncR')?.getAttribute('intercept')).toBe('-0.25');
            expect(steps[2]?.getAttribute('values')).toBe('2');
            expect(steps[3]?.getAttribute('values')).toBe('45');
            expect(steps[4]?.getAttribute('values')?.split(' ').slice(0, 3)).toEqual(['0.2126', '0.7152', '0.0722']);
            expect(steps[5]?.getAttribute('values')?.split(' ')[0]).toBe('0.6965');
            expect(steps[6]?.querySelector('feFuncG')?.getAttribute('slope')).toBe('0.4');
            expect(steps[7]?.querySelector('feFuncA')?.getAttribute('slope')).toBe('0.2');
            expect(contexts.get(result)?.globalAlpha).toBe(0.75);
            expect(result.width).toBe(100);
            for (const canvas of contexts.keys()) if (canvas !== result) expect(canvas.width * canvas.height).toBe(0);
        });

        it('rejects and cleans up if neither backend can filter the standard part of the chain', async () => {
            initialize = (context) => {
                Reflect.deleteProperty(context, 'filter');
            };
            vi.mocked(HTMLCanvasElement.prototype.toDataURL)
                .mockReturnValueOnce('data:image/png;base64,test')
                .mockReturnValueOnce('data:,');
            await expect(
                helper.renderFilterSurface(
                    source,
                    {
                        functions: [
                            { kind: 'url', ref: '#inner' },
                            { kind: 'unitless', name: 'brightness', value: 2 }
                        ]
                    },
                    1,
                    1,
                    undefined,
                    { references: new Map([['#inner', reference()]]), origin: { x: 0, y: 0 } }
                )
            ).rejects.toBeInstanceOf(helper.FilterSurfaceError);
            for (const canvas of contexts.keys()) expect(canvas.width * canvas.height).toBe(0);
        });

        it('returns the reference pass directly when there is no opacity to apply', async () => {
            const result = await helper.renderFilterSurface(
                source,
                { functions: [{ kind: 'url', ref: '#inner' }] },
                1,
                1,
                undefined,
                { references: new Map([['#inner', reference()]]), origin: { x: 0, y: 0 } }
            );
            expect(result).not.toBe(source);
            expect(result.width).toBe(100);
            expect(source.toDataURL).toHaveBeenCalledTimes(1);
        });

        it('applies opacity on the last use of a repeated reference without a copy pass', async () => {
            const alphas: number[] = [];
            initialize = (context) => {
                vi.mocked(context.drawImage).mockImplementation(() => {
                    alphas.push(context.globalAlpha);
                });
            };
            const filter = helper.parseFilterChain('url(#inner) url(#inner)')!;
            const result = await helper.renderFilterSurface(source, filter, 0.4, 1, undefined, {
                references: new Map([['#inner', reference()]]),
                origin: { x: 0, y: 0 }
            });
            expect(alphas).toEqual([1, 0.4]);
            expect(markup).toHaveLength(2);
            expect(contexts.size).toBe(2);
            expect(result.width).toBe(100);
            expect(source.width).toBe(100);
            for (const canvas of contexts.keys()) if (canvas !== result) expect(canvas.width * canvas.height).toBe(0);
        });
    });
});
