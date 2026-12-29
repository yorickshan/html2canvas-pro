import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRealContext } from '../../../core/__mocks__/render-context';
import { FEATURES } from '../../../core/features';
import { createMockContext } from '../../__mocks__/canvas';
import { CanvasRenderer } from '../canvas-renderer';
import { ForeignObjectRenderer } from '../foreignobject-renderer';
import { FilterSurfaceError } from '../filter-surface';
import { createRenderTarget } from '../render-target';

const options = { x: 1, y: 2, width: 18.3, height: 9.7, scale: 1.5, backgroundColor: null };

describe('render target allocation', () => {
    afterEach(() => vi.restoreAllMocks());

    it('requests CPU rasterization for small WebKit Skia captures', () => {
        vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(true);
        const get = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(createMockContext());
        createRenderTarget(document, { ...options, width: 128, height: 128, scale: 2 }, 'canvas');
        expect(get).toHaveBeenCalledExactlyOnceWith('2d', { willReadFrequently: true });
    });

    it('leaves large outputs and compositing surfaces eligible for acceleration', () => {
        vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(true);
        const get = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(createMockContext());
        createRenderTarget(document, { ...options, width: 129, height: 128, scale: 2 }, 'canvas');
        createRenderTarget(document, options, 'surface');
        expect(get.mock.calls).toEqual([['2d'], ['2d']]);
    });

    it('preserves the requested context for supplied canvases and foreign objects', () => {
        vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(true);
        const get = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(createMockContext());
        createRenderTarget(document, { ...options, canvas: document.createElement('canvas') }, 'canvas');
        createRenderTarget(document, options, 'foreignObject');
        expect(get.mock.calls).toEqual([['2d'], ['2d']]);
    });

    it('reserves whole surface pixels but floors output dimensions', () => {
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(createMockContext());
        const group = createRenderTarget(document, options, 'surface').canvas;
        const output = createRenderTarget(document, options, 'foreignObject').canvas;
        expect(group.height).toBe(15);
        expect(output.height).toBe(14);
        expect(output.style.height).toBe('9.7px');
        expect(group.style.height).toBe(output.style.height);
    });

    it('releases a partially sized filter target and reports a recoverable failure', () => {
        let target: HTMLCanvasElement | undefined;
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(createMockContext());
        vi.spyOn(HTMLCanvasElement.prototype, 'height', 'set').mockImplementationOnce(function (
            this: HTMLCanvasElement
        ) {
            target = this;
            throw new Error('allocation failed');
        });
        expect(() => createRenderTarget(document, options, 'surface')).toThrow(FilterSurfaceError);
        expect(target?.width).toBe(0);
        expect(target?.height).toBe(0);
    });
});

describe.each([CanvasRenderer, ForeignObjectRenderer])('$name render target', (Renderer) => {
    afterEach(() => vi.restoreAllMocks());

    it.each([
        [false, false],
        [false, true],
        [true, false],
        [true, true]
    ] as const)(
        'releases only owned canvases when context creation fails (supplied=%s, throws=%s)',
        (supplied, throws) => {
            const context = createRealContext();
            const canvas = supplied ? document.createElement('canvas') : undefined;
            let target: HTMLCanvasElement | undefined;
            vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
                target = this;
                if (throws) throw new Error('context lost');
                return null;
            });
            expect(() => new Renderer(context, { ...options, canvas })).toThrow(
                throws ? 'context lost' : 'Failed to get 2D'
            );
            expect(target?.width).toBe(supplied ? 300 : 0);
            expect(target?.height).toBe(supplied ? 150 : 0);
        }
    );

    it('preserves the initial size and CSS of a supplied canvas', () => {
        const canvas = document.createElement('canvas');
        canvas.width = 42;
        canvas.style.width = '33%';
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(createMockContext());
        expect(new Renderer(createRealContext(), { ...options, canvas }).canvas).toBe(canvas);
        expect(canvas.width).toBe(42);
        expect(canvas.style.width).toBe('33%');
    });
});
