import { afterEach, describe, expect, it, vi } from 'vitest';
import { Html2CanvasConfig } from '../../../config';
import { Bounds } from '../../../css/layout/bounds';
import { IMAGE_RENDERING } from '../../../css/property-descriptors/image-rendering';
import { ImageElementContainer } from '../../../dom/replaced-elements/image-element-container';
import { Context } from '../../../core/context';
import { createMockContext } from '../../__mocks__/canvas';
import { CanvasRenderer } from '../canvas-renderer';
import * as filterSurface from '../filter-surface';
import * as stacking from '../../stacking-context';
import { ElementContainer } from '../../../dom/element-container';

describe('CanvasRenderer', () => {
    afterEach(() => vi.restoreAllMocks());

    it.each([false, true])('preserves drawing state for unavailable or broken images (loaded=%s)', async (loaded) => {
        const ctx = createMockContext();
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ctx);
        const bounds = new Bounds(0, 0, 100, 40);
        const context = new Context(
            { logging: false, imageTimeout: 0, useCORS: false, allowTaint: false },
            bounds,
            new Html2CanvasConfig({ window })
        );
        const image = document.createElement('img');
        const container = new ImageElementContainer(context, image);
        container.bounds = bounds;
        container.intrinsicWidth = bounds.width;
        container.intrinsicHeight = bounds.height;
        container.styles.imageRendering = IMAGE_RENDERING.PIXELATED;
        vi.spyOn(context.cache, 'match').mockResolvedValue(loaded ? image : undefined);
        const renderer = new CanvasRenderer(context, {
            backgroundColor: null,
            width: 100,
            height: 40,
            x: 0,
            y: 0,
            scale: 1
        });
        let smoothingDuringDraw: boolean | undefined;
        vi.mocked(ctx.drawImage).mockImplementationOnce(() => {
            smoothingDuringDraw = ctx.imageSmoothingEnabled;
            throw new Error('Broken image');
        });
        await renderer.renderNodeContent(new stacking.ElementPaint(container, null));
        expect(ctx.drawImage).toHaveBeenCalledTimes(loaded ? 1 : 0);
        expect(smoothingDuringDraw).toBe(loaded ? false : undefined);
        expect(ctx.imageSmoothingEnabled).toBe(true);
        expect(ctx.save).toHaveBeenCalledTimes(loaded ? 1 : 0);
        expect(ctx.restore).toHaveBeenCalledTimes(loaded ? 1 : 0);
    });

    it('rounds the filtered backdrop on its own surface and draws it unclipped', async () => {
        const ctx = createMockContext();
        const filteredCtx = createMockContext();
        const filtered = document.createElement('canvas');
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
            return this === filtered ? filteredCtx : ctx;
        });
        vi.spyOn(filterSurface, 'renderFilterSurface').mockResolvedValue(filtered);
        const bounds = new Bounds(10.5, 5.5, 80.25, 20.25);
        const context = new Context(
            { logging: false, imageTimeout: 0, useCORS: false, allowTaint: false },
            bounds,
            new Html2CanvasConfig({ window })
        );
        const element = document.createElement('div');
        element.style.borderTopLeftRadius = '20px 10px';
        document.body.appendChild(element);
        const container = new ElementContainer(context, element);
        element.remove();
        container.bounds = bounds;
        container.styles.backdropFilter = 'blur(4px)';
        const renderer = new CanvasRenderer(context, {
            backgroundColor: null,
            width: 100,
            height: 40,
            x: 0,
            y: 0,
            scale: 2
        });
        await renderer.renderNodeBackgroundAndBorders(new stacking.ElementPaint(container, null));
        // The path fills the whole surface, which is rounded up to 161 x 41 pixels.
        expect(filteredCtx.setTransform).toHaveBeenCalledWith(161 / 80.25, 0, 0, 41 / 20.25, 0, 0);
        expect(filteredCtx.translate).toHaveBeenCalledWith(-10.5, -5.5);
        expect(filteredCtx.moveTo).toHaveBeenCalledWith(10.5, 15.5);
        expect(filteredCtx.bezierCurveTo).toHaveBeenCalledOnce();
        expect(filteredCtx.globalCompositeOperation).toBe('destination-in');
        expect(filteredCtx.fill).toHaveBeenCalledOnce();
        expect(ctx.clip).not.toHaveBeenCalled();
        expect(ctx.drawImage).toHaveBeenLastCalledWith(filtered, 10.5, 5.5, 80.25, 20.25);
    });

    it.each([false, true])(
        'releases failed internal captures without clearing caller canvases: supplied=%s',
        async (supplied) => {
            vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => createMockContext());
            vi.spyOn(stacking, 'parseStackingContexts').mockReturnValue({} as stacking.StackingContext);
            vi.spyOn(CanvasRenderer.prototype, 'renderStack').mockRejectedValue(new Error('Render failed'));
            const canvas = supplied ? document.createElement('canvas') : undefined;
            if (canvas) {
                canvas.width = 400;
                canvas.height = 300;
            }
            const renderer = new CanvasRenderer(
                { logger: { debug: vi.fn() }, resourceDocument: document } as unknown as Context,
                {
                    backgroundColor: null,
                    canvas,
                    width: 400,
                    height: 300,
                    x: 0,
                    y: 0,
                    scale: 1
                }
            );
            await expect(renderer.render({} as ElementContainer)).rejects.toThrow('Render failed');
            if (supplied) {
                expect(renderer.ctx.save).toHaveBeenCalledOnce();
                expect(renderer.ctx.restore).toHaveBeenCalledOnce();
            }
            expect(renderer.canvas.width).toBe(supplied ? 400 : 0);
            expect(renderer.canvas.height).toBe(supplied ? 300 : 0);
        }
    );
});
