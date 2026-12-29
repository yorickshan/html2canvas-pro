import html2canvas from '../index';
import { createRealContext } from '../core/__mocks__/render-context';
import { FEATURES } from '../core/features';
import { displayedImage, trackResponsiveImage } from '../dom/responsive-images';
import { Logger } from '../core/logger';

import { CanvasRenderer } from '../render/canvas/canvas-renderer';
import { DocumentCloner } from '../dom/document-cloner';
import { COLORS } from '../css/types/color';

vi.mock('../core/logger');
vi.mock('../css/layout/bounds');
vi.mock('../dom/document-cloner');
vi.mock('../dom/node-parser', () => {
    return {
        isBodyElement: () => false,
        isHTMLElement: () => false,
        parseTree: vi.fn().mockImplementation(() => {
            return { styles: {}, restoreTree: vi.fn() };
        })
    };
});

vi.mock('../render/stacking-context');
vi.mock('../render/canvas/canvas-renderer');

describe('html2canvas', () => {
    const element = {
        ownerDocument: {
            defaultView: {
                document: {
                    createElement: () => ({ href: '' })
                },
                location: { href: 'http://localhost/' },
                pageXOffset: 12,
                pageYOffset: 34,
                innerWidth: 800,
                innerHeight: 600
            }
        }
    } as unknown as HTMLElement;

    it('rejects missing input asynchronously like other render failures', async () => {
        const promise = html2canvas(null as unknown as HTMLElement);
        expect(promise).toBeInstanceOf(Promise);
        await expect(promise).rejects.toThrow('document');
    });

    it('honours cancellation from the first progress event before cloning', async () => {
        const controller = new AbortController();
        const mount = vi.spyOn(DocumentCloner.prototype, 'toIFrame');
        await expect(
            html2canvas(element, { signal: controller.signal, onProgress: () => controller.abort() })
        ).rejects.toMatchObject({ name: 'AbortError' });
        expect(mount).not.toHaveBeenCalled();
        mount.mockRestore();
    });

    it('coerces numeric inputs on a copy and rejects invalid crop offsets', async () => {
        const opts = Object.freeze({ maxCacheSize: '3', x: '-7', width: '40' }) as unknown as Parameters<
            typeof html2canvas
        >[1];
        await html2canvas(element, opts);
        expect(opts?.maxCacheSize).toBe('3');
        await expect(html2canvas(element, { y: Infinity })).rejects.toThrow('y must be a finite number');
    });

    it('should render with an element', async () => {
        DocumentCloner.destroy = vi.fn().mockReturnValue(true);
        await html2canvas(element);
        expect(CanvasRenderer).toHaveBeenLastCalledWith(
            expect.objectContaining({
                cache: expect.any(Object),
                logger: expect.any(Object),
                windowBounds: expect.objectContaining({ left: 12, top: 34 })
            }),
            expect.objectContaining({
                backgroundColor: 0xffffffff,
                scale: 1,
                height: 50,
                width: 200,
                x: 0,
                y: 0,
                canvas: undefined
            })
        );
        expect(DocumentCloner.destroy).toBeCalled();
    });

    it('should have transparent background with backgroundColor: null', async () => {
        await html2canvas(element, { backgroundColor: null });
        expect(CanvasRenderer).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({
                backgroundColor: COLORS.TRANSPARENT
            })
        );
    });

    it('should use existing canvas when given as option', async () => {
        const canvas = {} as HTMLCanvasElement;
        await html2canvas(element, { canvas });
        expect(CanvasRenderer).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({
                canvas
            })
        );
    });

    it('should not remove cloned window when removeContainer: false', async () => {
        DocumentCloner.destroy = vi.fn();
        await html2canvas(element, { removeContainer: false });
        expect(CanvasRenderer).toHaveBeenLastCalledWith(
            expect.anything(),
            expect.objectContaining({
                backgroundColor: 0xffffffff,
                scale: 1,
                height: 50,
                width: 200,
                x: 0,
                y: 0,
                canvas: undefined
            })
        );
        expect(DocumentCloner.destroy).not.toBeCalled();
    });

    it.each(['success', 'abort', 'error'])(
        'releases responsive sources even with a retained clone on %s',
        async (exit) => {
            const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
            const cache = createRealContext().cache;
            const views = vi.spyOn(cache, 'forContext');
            const source = document.createElement('img');
            source.src = 'http://localhost/a.png';
            source.srcset = 'http://localhost/b.png 2x';
            const clone = source.cloneNode(false) as HTMLImageElement;
            for (const image of [source, clone]) {
                Object.defineProperties(image, {
                    complete: { value: true },
                    naturalWidth: { value: 24 },
                    naturalHeight: { value: 12 },
                    currentSrc: { value: image === source ? 'http://localhost/b.png' : source.src }
                });
            }
            const controller = new AbortController();
            const mount = vi.spyOn(DocumentCloner.prototype, 'toIFrame');
            if (exit === 'error') mount.mockRejectedValueOnce(new Error('mount failed'));
            try {
                const result = html2canvas(element, { removeContainer: false, cache, signal: controller.signal });
                const context = views.mock.calls[0]![0];
                trackResponsiveImage(context, source, clone);
                expect(displayedImage(context, clone)).toBe(source);
                if (exit === 'abort') {
                    controller.abort();
                    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
                } else if (exit === 'error') {
                    await expect(result).rejects.toThrow('mount failed');
                } else await result;
                expect(displayedImage(context, clone)).toBe(clone);
            } finally {
                mount.mockRestore();
                model.mockRestore();
            }
        }
    );

    it('should propagate a mount rejection (cleanup is owned by the mount itself)', async () => {
        // The mount removes its own iframe when it rejects (load watchdog /
        // abort), because renderElement never receives the reference. This
        // test only pins the rejection reaching the caller; the removal is
        // verified by the mount-failure tests in iframe-mount.test.ts.
        const mock = await import('../dom/document-cloner');
        const original = mock.DocumentCloner.prototype.toIFrame;
        mock.DocumentCloner.prototype.toIFrame = vi
            .fn()
            .mockRejectedValue(new Error('Cloned iframe did not fire its load event'));

        try {
            await expect(html2canvas(element)).rejects.toThrow('did not fire its load event');
        } finally {
            mock.DocumentCloner.prototype.toIFrame = original;
        }
    });

    it('releases a mounted frame without notifying progress after cancellation', async () => {
        const controller = new AbortController();
        const frame = document.createElement('iframe');
        const mount = vi.spyOn(DocumentCloner.prototype, 'toIFrame').mockImplementationOnce(async () => {
            queueMicrotask(() => controller.abort());
            return frame;
        });
        const cleanup = vi.spyOn(DocumentCloner, 'destroy').mockClear();
        const onProgress = vi.fn();
        try {
            await expect(html2canvas(element, { signal: controller.signal, onProgress })).rejects.toMatchObject({
                name: 'AbortError'
            });
            expect(cleanup).toHaveBeenCalledWith(frame);
            expect(onProgress.mock.calls).toEqual([['clone', 10]]);
        } finally {
            cleanup.mockRestore();
            mount.mockRestore();
        }
    });

    it('does not report layout if cancellation wins the empty preload wait', async () => {
        const controller = new AbortController();
        const events: number[] = [];
        await expect(
            html2canvas(element, {
                signal: controller.signal,
                onProgress: (_, progress) => {
                    events.push(progress);
                    if (progress === 50) queueMicrotask(() => controller.abort());
                }
            })
        ).rejects.toMatchObject({ name: 'AbortError' });
        expect(events).toEqual([10, 30, 50]);
    });

    it.each(['paint', 'progress', 'external', 'complete'])('handles cancellation at the end of %s', async (step) => {
        const controller = new AbortController();
        const canvas = document.createElement('canvas');
        const events: number[] = [];
        const paint = vi.mocked(CanvasRenderer.prototype.render);
        paint.mockImplementationOnce(async () => {
            if (step === 'paint') controller.abort();
            return canvas;
        });
        const cleanup = vi.spyOn(DocumentCloner, 'destroy').mockClear();
        try {
            const capture = html2canvas(element, {
                canvas: step === 'external' ? canvas : undefined,
                signal: controller.signal,
                onProgress: (_, progress) => {
                    events.push(progress);
                    if (progress === (step === 'complete' ? 100 : 90)) controller.abort();
                }
            });
            if (step === 'complete') {
                await expect(capture).resolves.toBe(canvas);
                expect(events).toEqual([10, 30, 50, 60, 90, 100]);
            } else {
                await expect(capture).rejects.toMatchObject({ name: 'AbortError' });
                expect(events).toEqual(step === 'paint' ? [10, 30, 50, 60] : [10, 30, 50, 60, 90]);
            }
            expect(cleanup).toHaveBeenCalledTimes(1);
            expect([canvas.width, canvas.height]).toEqual(
                step === 'external' || step === 'complete' ? [300, 150] : [0, 0]
            );
        } finally {
            cleanup.mockRestore();
        }
    });

    it('should emit onProgress milestones through the pipeline', async () => {
        const onProgress = vi.fn();
        await html2canvas(element, { onProgress });

        expect(onProgress).toHaveBeenCalled();
        const events = onProgress.mock.calls as Array<[string, number]>;
        expect(events.map(([phase]) => phase)).toEqual(['clone', 'clone', 'parse', 'layout', 'render', 'render']);
        const progresses = events.map(([, progress]) => progress);
        expect(progresses).toEqual([10, 30, 50, 60, 90, 100]);
    });

    it('isolates an onProgress exception even if the reason has no string conversion', async () => {
        const onProgress = vi.fn(() => {
            throw Object.create(null);
        });
        await html2canvas(element, { onProgress });
        expect(onProgress).toHaveBeenLastCalledWith('render', 100);
    });

    it('observes a shared progress result once with logging disabled and still delivers every update', async () => {
        let finish!: () => void;
        const result = new Promise<void>((resolve) => {
            finish = resolve;
        });
        const subscribe = vi.spyOn(result, 'then');
        let calls = 0;
        const onProgress = () => {
            calls++;
            return result;
        };
        try {
            await html2canvas(element, { logging: false, onProgress });
            await html2canvas(element, { logging: false, onProgress });
            expect(calls).toBe(12);
            expect(subscribe).toHaveBeenCalledTimes(1);
            // A silent observer must never suppress subsequent diagnostics.
            await html2canvas(element, { logging: true, onProgress });
            expect(calls).toBe(18);
            expect(subscribe).toHaveBeenCalledTimes(7);
        } finally {
            subscribe.mockRestore();
            finish();
        }
    });

    it('does not schedule promise reactions for primitive progress values', async () => {
        const value = Symbol('updated');
        const resolve = vi.spyOn(Promise, 'resolve');
        try {
            await html2canvas(element, { onProgress: () => value });
            expect(resolve).not.toHaveBeenCalledWith(value);
        } finally {
            resolve.mockRestore();
        }
    });

    it('adopts a user thenable independently on each notification with logging disabled', async () => {
        const then = vi.fn((accept: () => void) => accept());
        const result = { then };
        await html2canvas(element, { logging: false, onProgress: () => result });
        expect(then).toHaveBeenCalledTimes(6);
    });

    it('reports each late rejection without waiting on an async progress observer', async () => {
        const logged = vi.spyOn(Logger.prototype, 'error');
        try {
            let fail!: (error: Error) => void;
            const result = new Promise<void>((_, reject) => {
                fail = reject;
            });
            const onProgress = vi.fn(() => result);
            await html2canvas(element, { onProgress });
            expect(logged).not.toHaveBeenCalled();
            expect(onProgress).toHaveBeenLastCalledWith('render', 100);
            fail(new Error('late'));
            await Promise.resolve();
            expect(logged).toHaveBeenCalledTimes(onProgress.mock.calls.length);
            expect(logged).toHaveBeenCalledWith('onProgress callback failed: Error: late');
        } finally {
            logged.mockRestore();
        }
    });

    it('should survive a throwing onProgress callback', async () => {
        const onProgress = vi.fn(() => {
            throw new Error('consumer bug');
        });
        await html2canvas(element, { onProgress });
        expect(onProgress).toHaveBeenCalled();
    });
});
