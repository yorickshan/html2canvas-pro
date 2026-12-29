import { OBJECT_FIT } from '../../../css/property-descriptors/object-fit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FEATURES } from '../../../core/features';
import { createRealContext } from '../../../core/__mocks__/render-context';
import { CanvasElementContainer } from '../../../dom/replaced-elements/canvas-element-container';

import { ImageElementContainer } from '../../../dom/replaced-elements/image-element-container';
import { Bounds } from '../../../css/layout/bounds';
import { BoundCurves } from '../../bound-curves';
import { createMockContext } from '../../__mocks__/canvas';
import { MAX_SURFACE_PIXELS, releaseImageSample, reserveSurface, type SurfaceBudget } from '../surface-bounds';
import {
    drawAnchoredImage,
    drawMissingImage,
    drawResampledImage,
    placeReplacedImage,
    resizeGeckoImage
} from '../replaced-image';
import { contentBox, snapBox } from '../../box-sizing';

describe('replaced content', () => {
    afterEach(() => vi.restoreAllMocks());

    it.each([
        [1, 1],
        [1, 2],
        [1.5, 1],
        [2, 2]
    ])('uses the document density %f for a missing WebKit Skia bitmap at scale %f', (dpr, scale) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(true);
        const ctx = createMockContext();
        const img = new ImageElementContainer(createRealContext(), document.createElement('img'));
        img.bounds = new Bounds(4, 4, 80, 30);
        drawMissingImage(ctx, img, new BoundCurves(img, scale), scale, dpr);
        expect(ctx.fillRect).not.toHaveBeenCalled();
        if (dpr > 1) {
            expect(ctx.stroke).not.toHaveBeenCalled();
        } else {
            expect(ctx.rect).toHaveBeenNthCalledWith(1, 4, 4, 80, 30);
            expect(ctx.rect).toHaveBeenNthCalledWith(2, 5, 5, 78, 28);
            expect(ctx.stroke).toHaveBeenCalledOnce();
            expect(ctx.restore).toHaveBeenCalledOnce();
        }
    });

    it('snaps the inside and outside of a missing Gecko image on the device grid', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const ctx = createMockContext();
        vi.mocked(ctx.getTransform).mockReturnValue(new DOMMatrix([2.5, 0, 0, 2.5, -10, 20]));
        const img = new ImageElementContainer(createRealContext(), document.createElement('img'));
        img.bounds = new Bounds(4, 4, 80, 30);
        drawMissingImage(ctx, img, new BoundCurves(img, 2.5), 2.5, 2.5);
        expect(ctx.setTransform).toHaveBeenCalledWith(1, 0, 0, 1, -10, 20);
        expect(vi.mocked(ctx.fillRect).mock.calls).toEqual([
            [10, 10, 198, 3],
            [10, 13, 3, 70],
            [208, 10, 2, 73],
            [10, 83, 200, 2]
        ]);
        expect(ctx.restore).toHaveBeenCalledOnce();
    });

    it('clips the outer edge to the content box even when the painted extent rounds up', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const scale = 5.625;
        const ctx = createMockContext();
        vi.mocked(ctx.getTransform).mockReturnValue(new DOMMatrix([scale, 0, 0, scale, 0, 0]));
        const img = new ImageElementContainer(createRealContext(), document.createElement('img'));
        img.bounds = new Bounds(5.51666259765625, 243.61666870117188, 4.6833343505859375, 15.316665649414062);
        drawMissingImage(ctx, img, new BoundCurves(img, scale), scale, scale);
        const bottom = vi.mocked(ctx.fillRect).mock.calls[3]!;
        expect(bottom[1] + bottom[3]).toBe(1456);
    });

    it('keeps the device translation of an offscreen group out of CSS layout rounding', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const ctx = createMockContext();
        vi.mocked(ctx.getTransform).mockReturnValue(new DOMMatrix([1.75, 0, 0, 1.75, -8, -10]));
        const img = new ImageElementContainer(createRealContext(), document.createElement('img'));
        img.bounds = new Bounds(5, 6, 14, 11);
        drawMissingImage(ctx, img, new BoundCurves(img, 1.75), 1.75, 1.75);
        expect(ctx.setTransform).toHaveBeenCalledWith(1, 0, 0, 1, -8, -10);
        expect(vi.mocked(ctx.fillRect).mock.calls[0]![1]).toBe(11);
    });

    it('uses the canvas scale at a device-pixel tie', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const ctx = createMockContext();
        const axis = Math.fround(1.3);
        vi.mocked(ctx.getTransform).mockReturnValue(new DOMMatrix([axis, 0, 0, axis, 0, 0]));
        const img = new ImageElementContainer(createRealContext(), document.createElement('img'));
        img.bounds = new Bounds(84, 45.25, 14.399993896484375, 13.5);
        drawMissingImage(ctx, img, new BoundCurves(img, 1.3), 1.3, axis);
        expect(vi.mocked(ctx.fillRect).mock.calls[1]![2]).toBe(1);
    });

    it.each([0, 65536])('keeps the inner edge on the same pixel after scrolling by %d', (offset) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const scale = 1.875;
        const ctx = createMockContext();
        const translation = offset === 0 ? 0 : -offset * scale;
        vi.mocked(ctx.getTransform).mockReturnValue(new DOMMatrix([scale, 0, 0, scale, translation, translation]));
        const img = new ImageElementContainer(createRealContext(), document.createElement('img'));
        img.bounds = new Bounds(offset + 45.19999694824219, offset + 246.89999389648438, 19, 17);
        drawMissingImage(ctx, img, new BoundCurves(img, scale), scale, scale, { left: offset, top: offset });
        const right = vi.mocked(ctx.fillRect).mock.calls[2]!;
        expect(right[0] + translation).toBe(118);
        expect(right[2]).toBe(2);
    });

    it.each([
        [3.75, 128.39999389648438, 481],
        [1.2, 128.39999389648438, 154]
    ])('maps the top of the frame to the native grid at %sx', (scale, top, expected) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const ctx = createMockContext();
        const s = Math.fround(scale);
        vi.mocked(ctx.getTransform).mockReturnValue(new DOMMatrix([s, 0, 0, s, 0, 0]));
        const img = new ImageElementContainer(createRealContext(), document.createElement('img'));
        img.bounds = new Bounds(206.39999389648438, top, 15, 18);
        drawMissingImage(ctx, img, new BoundCurves(img, scale), scale, scale);
        expect(vi.mocked(ctx.fillRect).mock.calls[0]![1]).toBe(expected);
    });

    it.each([
        'zoom',
        'rotate',
        'translate',
        'anisotropic',
        'padding',
        'radius',
        'filter',
        'small',
        'integer',
        'offset'
    ])('keeps the CSS-space missing-image frame for %s', (kind) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const ctx = createMockContext();
        const scale = kind === 'integer' ? 2 : 2.5;
        const el = document.createElement('img');
        const matrix = new DOMMatrix([scale, 0, 0, scale, 0, 0]);
        if (kind === 'rotate') matrix.b = 0.5;
        if (kind === 'translate') matrix.e = 0.25;
        if (kind === 'anisotropic') matrix.d = 2;
        if (kind === 'padding') el.style.paddingLeft = '0.5px';
        if (kind === 'radius') el.style.borderRadius = '3.5px';
        if (kind === 'filter') el.style.filter = 'brightness(0.72)';
        vi.mocked(ctx.getTransform).mockReturnValue(matrix);
        document.body.appendChild(el);
        let img: ImageElementContainer;
        try {
            img = new ImageElementContainer(createRealContext(), el);
        } finally {
            el.remove();
        }
        img.bounds = new Bounds(4, 4, 80, kind === 'small' ? 2 : 30);
        if (kind === 'padding') expect(contentBox(img).left).toBe(4.5);
        if (kind === 'offset') img.paintOffset = { scale: 1, x: 0, y: 0, dx: 0.125, dy: 0 };
        if (kind === 'zoom') img.layoutZoom = { scale: 2, x: 0, y: 0 };
        drawMissingImage(ctx, img, new BoundCurves(img, scale), scale, scale);
        expect(ctx.setTransform).not.toHaveBeenCalled();
        expect(ctx.fillRect).toHaveBeenCalledTimes(4);
        expect(vi.mocked(ctx.fillRect).mock.calls[0]?.[3]).toBe(1);
    });

    it('rounds the two edges independently and preserves subpixel objects', () => {
        expect(snapBox({ left: 2.25, top: 6.75, width: 10.25, height: 4.5 }, 1)).toEqual({
            left: 2,
            top: 7,
            width: 11,
            height: 4
        });
        const box = { left: 2.1, top: 1.2, width: 0.3, height: 1 };
        expect(snapBox(box, 1)).toEqual(box);
    });
    it('snaps video pixels relative to the frame, retaining its subpixel position', () => {
        const frame = { left: 8, top: 67.8125, width: 250, height: 140.625 };
        expect(snapBox(frame, 1, frame)).toEqual({ ...frame, height: 141 });
    });

    it.each([
        [1.25, 60, 32, 0, true],
        [1.5, 60, 32, 0, true],
        [1.25, 60.5, 32, 0, false],
        [1.25, 60, 32.5, 0, false],
        [1.25, 60, 32, 0.25, false],
        [2, 60, 32, 0, false]
    ] as const)('keeps the nearest grid at %sx for %s × %s with offset %s', (scale, width, height, offset, direct) => {
        const ctx = createMockContext();
        ctx.imageSmoothingEnabled = false;
        vi.mocked(ctx.getTransform).mockReturnValue(new DOMMatrix([scale, 0, 0, scale, 3, -2]));
        const image = document.createElement('img');
        Object.defineProperties(image, { naturalWidth: { value: 360 }, naturalHeight: { value: 224 } });
        const setTransform = vi.fn();
        vi.mocked(ctx.createPattern).mockReturnValue({ setTransform } as CanvasPattern);
        const box = { left: 12, top: 20, width, height, sampleLeft: 12 + offset, sampleTop: 20 };
        expect(drawAnchoredImage(ctx, image, box, scale)).toBe(true);
        if (direct) {
            expect(ctx.setTransform).toHaveBeenCalledWith(
                (width * scale) / 360,
                0,
                0,
                (height * scale) / 224,
                12 * scale + 3,
                20 * scale - 2
            );
            expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, 360, 224);
            expect(setTransform).not.toHaveBeenCalled();
        } else {
            expect(ctx.setTransform).not.toHaveBeenCalled();
            expect(setTransform).toHaveBeenCalledTimes(1);
            expect(ctx.fillRect).toHaveBeenCalledWith(12, 20, width, height);
        }
        expect(ctx.fillRect).toHaveBeenCalledTimes(1);
        expect(ctx.drawImage).not.toHaveBeenCalled();
    });

    it('restores the background clip if drawing the interior fails', () => {
        const ctx = createMockContext();
        ctx.imageSmoothingEnabled = true;
        vi.mocked(ctx.getTransform).mockReturnValue(new DOMMatrix());
        const image = document.createElement('img');
        Object.defineProperties(image, { naturalWidth: { value: 15 }, naturalHeight: { value: 15 } });
        const box = { left: 1, top: 2, width: 40, height: 40, sampleLeft: 1.25, sampleTop: 2 };
        const failure = new Error('draw failed');
        vi.mocked(ctx.drawImage).mockImplementation((...args) => {
            if (args[3] === 15) throw failure;
        });
        expect(() => drawAnchoredImage(ctx, image, box, 1, 'background')).toThrow(failure);
        expect(ctx.rect).toHaveBeenCalledWith(2, 2, 39, 40);
        expect(ctx.save).toHaveBeenCalledOnce();
        expect(ctx.restore).toHaveBeenCalledOnce();
    });

    it.each(['available', 'rejected', 'legacy'])('clamps a shifted pixelated edge (%s pattern)', (mode) => {
        const ctx = createMockContext();
        ctx.imageSmoothingEnabled = false;
        const image = document.createElement('img');
        Object.defineProperties(image, { naturalWidth: { value: 40 }, naturalHeight: { value: 20 } });
        const pattern = { setTransform: mode === 'legacy' ? undefined : vi.fn() } as CanvasPattern;
        vi.mocked(ctx.createPattern).mockReturnValue(mode === 'rejected' ? null : pattern);
        const box = { left: 1, top: 2, width: 10, height: 10, sampleLeft: 1.75, sampleTop: 2 };
        expect(drawAnchoredImage(ctx, image, box, 1)).toBe(mode === 'available');
        if (mode === 'available') {
            expect(ctx.fillRect).toHaveBeenCalledWith(1, 2, 1, 10);
            expect(ctx.fillRect).toHaveBeenCalledWith(2, 2, 9, 10);
            expect(pattern.setTransform).toHaveBeenLastCalledWith({ a: 0.25, d: 0.5, e: 1.75, f: 2 });
        } else expect(ctx.fillRect).not.toHaveBeenCalled();
        expect(ctx.drawImage).not.toHaveBeenCalled();
    });

    it.each([true, false])('matches the WebKit CSS resizer for a 3:2 reduction (Skia=%s)', (skia) => {
        vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(skia);
        const ctx = createMockContext();
        Object.defineProperty(ctx, 'canvas', { value: document.createElement('canvas') });
        const tile = createMockContext();
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(tile);
        const img = document.createElement('img');
        Object.defineProperties(img, { naturalWidth: { value: 300 }, naturalHeight: { value: 120 } });
        const budget: SurfaceBudget = { pixels: 0 };
        const box = { left: 0, top: 0, width: 200, height: 80 };
        const quality = tile.imageSmoothingQuality;
        expect(drawResampledImage(ctx, img, box, box, 1, budget)).toBe(true);
        expect(tile.imageSmoothingQuality).toBe(skia ? quality : 'high');
        expect(tile.imageSmoothingEnabled).toBe(true);
        releaseImageSample(budget);
        expect(budget.pixels).toBe(0);
        ctx.imageSmoothingQuality = 'high';
        expect(drawResampledImage(ctx, img, box, box, 1, budget)).toBe(false);
        expect(tile.drawImage).toHaveBeenCalledOnce();
    });

    it.each([
        [1, 0, 3.5, 1.5],
        [2, 0, 3.25, 1.25],
        [1, 0.5, 3.75, 1.75]
    ])('snaps a Blink image to the zoomed %sx layout grid at offset %s', (grid, offset, left, top) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const source = document.createElement('canvas');
        const context = createRealContext();
        context.blinkGrid = grid;
        const image = new CanvasElementContainer(context, source);
        image.bounds = new Bounds(3 + 0.5 / grid, 1 + 0.5 / grid, 40, 16);
        image.layoutZoom = { scale: 2, x: offset, y: offset };
        for (const scale of [1, 2, 3]) {
            const placement = placeReplacedImage(image, source, scale)!;
            expect(placement.box).toMatchObject({ left, top, width: 40, height: 16 });
            expect(placement.rect).toMatchObject(placement.box);
        }
    });

    it.each([
        [1, 1.75, 1.14286, 8.875, 6.25, 51.5, 36.25, 47, 33],
        [2, 1.125, 0.888889, 8.625, 6.5, 77.125, 29.625, 151, 55]
    ])(
        'keeps a half-pixel tie with a serialized border at %sx and zoom %s',
        (display, zoom, width, x, y, w, h, px, py) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
            const source = document.createElement('canvas');
            const context = createRealContext();
            context.blinkGrid = display;
            const image = new CanvasElementContainer(context, source);
            image.styles.borderLeftWidth = image.styles.borderRightWidth = width;
            image.styles.borderTopWidth = image.styles.borderBottomWidth = width;
            image.bounds = new Bounds(x, y, w / zoom, h / zoom);
            image.layoutZoom = { scale: zoom, x: x * (1 - zoom), y: y * (1 - zoom) };
            const { box, rect } = placeReplacedImage(image, source, display)!;
            expect(box.width * zoom * display).toBeCloseTo(px);
            expect(box.height * zoom * display).toBeCloseTo(py);
            expect(rect).toMatchObject(box);
        }
    );

    it('anchors a transformed WebKit canvas to its device-aligned layer before snapping CSS pixels', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const canvas = document.createElement('canvas');
        const item = new CanvasElementContainer(createRealContext(), canvas);
        item.bounds = new Bounds(10.25, 3.5, 55.75, 41.625);
        const normal = placeReplacedImage(item, canvas, 2)!.box;
        expect(normal).toMatchObject({ left: 10, top: 4, width: 56, height: 41 });
        item.styles.rotate = 45;
        expect(placeReplacedImage(item, canvas, 2)!.box).toMatchObject({ left: 10.5, top: 3.5, width: 56, height: 42 });
    });

    it.each([true, false])('keeps a single raster sample on oblique WebKit images (Skia=%s)', (skia) => {
        vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(skia);
        const ctx = createMockContext();
        Object.defineProperty(ctx, 'canvas', { value: document.createElement('canvas') });
        const tile = createMockContext();
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(tile);
        const img = document.createElement('img');
        Object.defineProperties(img, { naturalWidth: { value: 124 }, naturalHeight: { value: 56 } });
        const box = { left: 0, top: 0, width: 60, height: 40 };
        const budget: SurfaceBudget = { pixels: 0 };
        const draw = (angle: number, tx = 0, ty = 0) => {
            const x = Math.cos(angle) * 2,
                y = Math.sin(angle) * 2;
            vi.mocked(ctx.getTransform).mockReturnValue({ a: x, b: y, c: -y, d: x, e: tx, f: ty } as DOMMatrix);
            return drawResampledImage(ctx, img, box, box, 2, budget);
        };
        ctx.imageSmoothingEnabled = false;
        expect(draw(Math.PI / 4)).toBe(false);
        expect(budget.pixels).toBe(0);
        expect(draw(Math.PI / 2, 0, 0.5)).toBe(true);
        expect(draw(0, 0, 0.25)).toBe(true);
        expect(tile.imageSmoothingEnabled).toBe(false);
        releaseImageSample(budget);
        vi.mocked(tile.drawImage).mockClear();
        expect(budget.pixels).toBe(0);
        ctx.imageSmoothingEnabled = true;
        expect(draw(-Math.PI / 6)).toBe(!skia);
        expect(draw(0, 0.25, 1)).toBe(!skia);
        expect(draw(Math.PI / 2, 2, -1.5)).toBe(!skia);
        expect(draw(0, 3, 2)).toBe(true);
        expect(draw(Math.PI / 2, -4, 6)).toBe(true);
        expect(draw(Math.PI * 2, 0, 0)).toBe(true);
        expect(tile.drawImage).toHaveBeenCalledOnce();
        expect(draw(Math.PI / 4)).toBe(!skia);
        releaseImageSample(budget);
        expect(budget.pixels).toBe(0);
    });

    it('reuses a whole WebKit sample until another surface needs its pixels', () => {
        const ctx = createMockContext();
        Object.defineProperty(ctx, 'canvas', { value: document.createElement('canvas') });
        const tile = createMockContext();
        const get = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(tile);
        const img = document.createElement('img');
        Object.defineProperties(img, { naturalWidth: { value: 20 }, naturalHeight: { value: 10 } });
        const budget: SurfaceBudget = { pixels: 0 };
        for (const left of [0, 100]) {
            const box = { left, top: 0, width: 100, height: 40 };
            expect(drawResampledImage(ctx, img, box, box, 1, budget)).toBe(true);
            expect(budget.pixels).toBe(16000);
        }
        expect(tile.drawImage).toHaveBeenCalledOnce();
        expect(ctx.drawImage).toHaveBeenCalledTimes(2);
        expect(reserveSurface(budget, 2048, 2048)).toBe(MAX_SURFACE_PIXELS);
        expect(get.mock.contexts[0]).toMatchObject({ width: 0, height: 0 });
        expect(budget.pixels).toBe(MAX_SURFACE_PIXELS);
    });

    it('does not share a smoothed sample with a pixelated copy of the same image', () => {
        const ctx = createMockContext();
        Object.defineProperty(ctx, 'canvas', { value: document.createElement('canvas') });
        const tile = createMockContext();
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(tile);
        const img = document.createElement('img');
        Object.defineProperties(img, { naturalWidth: { value: 200 }, naturalHeight: { value: 80 } });
        const budget: SurfaceBudget = { pixels: 0 };
        const box = { left: 0, top: 0, width: 50, height: 20 };
        for (const smooth of [true, false, false, true]) {
            ctx.imageSmoothingEnabled = smooth;
            expect(drawResampledImage(ctx, img, box, box, 1, budget)).toBe(true);
            expect(tile.imageSmoothingEnabled).toBe(smooth);
            expect(budget.pixels).toBe(4000);
        }
        expect(tile.drawImage).toHaveBeenCalledTimes(3);
        releaseImageSample(budget);
        expect(budget.pixels).toBe(0);
    });

    it.each([
        ['a zoomed filter tile', 1.25, 4, 14, 4.4, 0, 0, 6],
        ['a high-density filter tile', 2.5, 2, 123, 7.4, 0, 0, 19],
        ['the previous layout unit', 2.5, 2, 123, 7.4 - 1 / 60, 0, 0, 18],
        ['a fractional grid', 1.2, 2.5, 123, 125 / 60, 0, 0, 2],
        ['an imprecise client position', 2.5, 2, 490003, 7.4, 0, 0, 18],
        ['a shifted surface', 2.5, 2, 123, 7.4, -4, 0, 14],
        ['a resized image', 2.5, 2, 123, 7.4, 0, 1, 18]
    ] as const)('projects both edges of %s in Firefox', (_, scale, zoom, start, distance, shift, resized, expected) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const canvas = document.createElement('canvas');
        canvas.width = 20;
        canvas.height = 16;
        const item = new CanvasElementContainer(createRealContext(), canvas);
        const x = Math.round((start + distance) * 65536) / 65536;
        const offset = x * (1 - zoom);
        item.bounds = new Bounds(x, x, 20 + resized, 16);
        item.layoutZoom = { scale: zoom, x: offset, y: offset };
        item.paintOffset = { scale: zoom, x: offset - start, y: offset - start, dx: 0, dy: 0 };
        const k = zoom * scale;
        const p = Math.fround((offset - start) * scale) + shift;
        const matrix = { a: k, b: 0, c: 0, d: k, e: p, f: p } as DOMMatrix;
        const origin = { x: -start, y: -start };
        const result = placeReplacedImage(item, canvas, scale, matrix, true, origin)!;
        for (const edge of [result.box, result.rect]) {
            expect(edge.left * k + p).toBeCloseTo(expected);
            expect(edge.top * k + p).toBeCloseTo(expected);
            expect(edge.width).toBeCloseTo(20 + resized);
            expect(edge.height).toBeCloseTo(16);
        }
    });

    it.each([
        ['scale', 2, 0, 0, 2, 0, 0, [1.5, 2.5, 42, 25.5]],
        ['translated', 1, 0, 0, 1, 0.5, 0.25, [1.5, 2.75, 42, 25]],
        ['oblique', 0.8, 0.6, -0.6, 0.8, 0, 0, [1.25, 2.5, 42.125, 25.25]],
        ['reversed', -1, 0, 0, 1, 0, 0, [1, 3, 42, 25]],
        ['exchanged', 0, 1, -1, 0, 0, 0, [1, 3, 42, 25]]
    ] as const)('aligns a transformed Firefox raster to the correct grid (%s)', (_name, a, b, c, d, e, f, values) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const canvas = document.createElement('canvas');
        const item = new CanvasElementContainer(createRealContext(), canvas);
        item.bounds = new Bounds(1.25, 2.5, 42.125, 25.25);
        item.paintOffset = { scale: 1, x: 0, y: 0, dx: 0, dy: 0 };
        const result = placeReplacedImage(item, canvas, 1, { a, b, c, d, e, f } as DOMMatrix)!;
        const [left, top, width, height] = values;
        expect(result.box).toMatchObject({ left, top, width, height });
        expect(result.rect).toMatchObject({ left, top, width, height });
        expect(item.bounds.left).toBe(1.25);
    });

    it.each([
        [OBJECT_FIT.CONTAIN, 22, 20, 1, [12.75, 2.5, 55, 35], [21.75, 2.5, 37, 35, 21.25, 2]],
        [OBJECT_FIT.COVER, 300, 120, 2, [12.25, 3, 56, 34], [-2.75, 3, 85.5, 34, -2.5, 3]]
    ] as const)(
        'aligns the Firefox clip, fitted image and sampling anchor after translation (%s)',
        (fit, sw, sh, scale, clip, object) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
            const image = document.createElement('img');
            Object.defineProperties(image, { naturalWidth: { value: sw }, naturalHeight: { value: sh } });
            const item = new ImageElementContainer(createRealContext(), image);
            item.styles.objectFit = fit;
            item.bounds = new Bounds(12.25, 2.75, 55.75, 34.25);
            item.paintOffset = { scale: 1, x: -0.25, y: 0.25, dx: -0.25, dy: 0.25 };
            const matrix = { a: scale, b: 0, c: 0, d: scale, e: 0.25 * scale, f: 0.5 * scale } as DOMMatrix;
            const result = placeReplacedImage(item, image, scale, matrix)!;
            const [left, top, width, height, sampleLeft, sampleTop] = object;
            expect(result.box).toMatchObject({ left: clip[0], top: clip[1], width: clip[2], height: clip[3] });
            expect(result.rect).toMatchObject({ left, top, width, height, sampleLeft, sampleTop });
            expect(item.bounds.left).toBe(12.25);

            // Caller-selected direct draws do not use the shifted sampling point.
            const direct = placeReplacedImage(item, image, scale, matrix, false)!;
            expect(direct.box).toMatchObject(snapBox(item.bounds, scale, item.paintOffset));
        }
    );

    it('aligns a fractional Firefox object independently of the content clip', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const canvas = document.createElement('canvas');
        canvas.width = 90;
        canvas.height = 90;
        const item = new CanvasElementContainer(createRealContext(), canvas);
        item.styles.objectFit = OBJECT_FIT.CONTAIN;
        item.bounds = new Bounds(0, 0, 50.5, 25);
        const result = placeReplacedImage(item, canvas, 1, new DOMMatrix().scale(2))!;
        expect(result.box).toMatchObject({ left: 0, top: 0, width: 50.5, height: 25 });
        expect(result.rect).toMatchObject({ left: 13, top: 0, width: 25, height: 25 });
    });

    it.each([
        ['rotate', 0, 1, -2, 0, 100, 80],
        ['oblique', 0.3, 0.4, -0.4, 0.3, 50, 20],
        ['reflect', -1.25, 0, 0, 0.75, 125, 30],
        ['scale', 0.5, 0, 0, 0.5, 50, 20],
        ['one enlarged axis', 0.5, 0, 0, 4, 0, 0],
        ['collapsed', 0, 0, 0, 0, 0, 0]
    ] as const)(
        'resizes a single Firefox bitmap at its projected dimensions (%s)',
        async (_name, a, b, c, d, width, height) => {
            const ctx = createMockContext();
            Object.defineProperty(ctx, 'canvas', { value: document.createElement('canvas') });
            vi.mocked(ctx.getTransform).mockReturnValue({ a, b, c, d, e: 13, f: 21 } as DOMMatrix);
            const image = document.createElement('img');
            Object.defineProperties(image, { naturalWidth: { value: 300 }, naturalHeight: { value: 120 } });
            const budget: SurfaceBudget = { pixels: 7 };
            const thumb = { width, height, close: vi.fn() };
            const resize = vi.fn().mockResolvedValue(thumb);
            vi.stubGlobal('createImageBitmap', resize);
            try {
                const draw = () => resizeGeckoImage(ctx, image, 100, 40, 1, budget, undefined, ctx.getTransform());
                if (!width) {
                    expect(await draw()).toBeUndefined();
                    expect(resize).not.toHaveBeenCalled();
                } else {
                    expect(await draw()).toBe(thumb);
                    expect(budget.pixels).toBe(7 + 4 * width * height);
                    expect(await draw()).toBe(thumb);
                    expect(resize).toHaveBeenCalledExactlyOnceWith(image, {
                        resizeWidth: width,
                        resizeHeight: height,
                        resizeQuality: 'high'
                    });
                }
                releaseImageSample(budget);
                expect(thumb.close).toHaveBeenCalledTimes(width ? 1 : 0);
                expect(budget.pixels).toBe(7);
            } finally {
                vi.unstubAllGlobals();
            }
        }
    );

    it('evicts the last Firefox sample after a change in projected dimensions', async () => {
        const ctx = createMockContext();
        Object.defineProperty(ctx, 'canvas', { value: document.createElement('canvas') });
        const image = document.createElement('img');
        Object.defineProperties(image, { naturalWidth: { value: 300 }, naturalHeight: { value: 120 } });
        const budget: SurfaceBudget = { pixels: 11 };
        const initial = { width: 100, height: 40, close: vi.fn() };
        const second = { width: 50, height: 20, close: vi.fn() };
        vi.stubGlobal('createImageBitmap', vi.fn().mockResolvedValueOnce(initial).mockResolvedValueOnce(second));
        try {
            const draw = () => resizeGeckoImage(ctx, image, 100, 40, 1, budget, undefined, ctx.getTransform());
            expect(await draw()).toBe(initial);
            vi.mocked(ctx.getTransform).mockReturnValue(new DOMMatrix().scale(0.5));
            expect(await draw()).toBe(second);
            expect(initial.close).toHaveBeenCalledOnce();
            expect(budget.pixels).toBe(4011);
            releaseImageSample(budget);
            expect(second.close).toHaveBeenCalledOnce();
            expect(budget.pixels).toBe(11);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it.each(['success', 'rejected', 'unsupported', 'budget', 'transform', 'oneAxis', 'abort', 'late', 'throw'])(
        'owns a Firefox thumbnail through %s',
        async (mode) => {
            const ctx = createMockContext();
            const canvas = document.createElement('canvas');
            Object.defineProperty(ctx, 'canvas', { value: canvas });
            const image = document.createElement('img');
            Object.defineProperties(image, { naturalWidth: { value: 300 }, naturalHeight: { value: 120 } });
            const controller = new AbortController();
            const budget: SurfaceBudget = { pixels: mode === 'budget' ? MAX_SURFACE_PIXELS : 0 };
            const start = budget.pixels;
            const close = vi.fn();
            const thumb = { width: mode === 'unsupported' ? 300 : 100, height: 40, close } as unknown as ImageBitmap;
            let resolve!: (bitmap: ImageBitmap) => void;
            const promise = new Promise<ImageBitmap>((done) => {
                resolve = done;
            });
            const resize = vi.fn(() => {
                if (mode === 'throw') throw new Error('Unsupported');
                if (mode === 'rejected') return Promise.reject(new Error('Unavailable'));
                return mode === 'late' ? promise : Promise.resolve(thumb);
            });
            const original = Object.getOwnPropertyDescriptor(window, 'createImageBitmap');
            Object.defineProperty(window, 'createImageBitmap', { value: resize, configurable: true });
            try {
                if (mode === 'transform') vi.mocked(ctx.getTransform).mockReturnValue(new DOMMatrix().scale(2));
                if (mode === 'abort') controller.abort();
                const request = () =>
                    resizeGeckoImage(ctx, image, 100, mode === 'oneAxis' ? 120 : 40, 1, budget, controller.signal);
                const work = request();
                if (mode === 'abort' || mode === 'late') {
                    controller.abort();
                    await expect(work).rejects.toMatchObject({ name: 'AbortError' });
                    resolve(thumb);
                    await Promise.resolve();
                } else if (mode === 'success') {
                    expect(await work).toBe(thumb);
                    expect(await request()).toBe(thumb);
                    expect(resize).toHaveBeenCalledExactlyOnceWith(image, {
                        resizeWidth: 100,
                        resizeHeight: 40,
                        resizeQuality: 'high'
                    });
                    expect(budget.pixels).toBe(16000);
                    expect(close).not.toHaveBeenCalled();
                } else {
                    expect(await work).toBeUndefined();
                }
                if (['budget', 'abort', 'transform', 'oneAxis'].includes(mode)) expect(resize).not.toHaveBeenCalled();
                releaseImageSample(budget);
                releaseImageSample(budget);
                expect(close).toHaveBeenCalledTimes(['success', 'late', 'unsupported'].includes(mode) ? 1 : 0);
                expect(budget.pixels).toBe(start);
            } finally {
                if (original) Object.defineProperty(window, 'createImageBitmap', original);
                else Reflect.deleteProperty(window, 'createImageBitmap');
            }
        }
    );

    it.each(['visible', 'unavailable', 'budget', 'error', 'allocation', 'shear', 'zoom', 'quality'])(
        'bounds and releases an enlarged bitmap (%s)',
        (mode) => {
            const ctx = createMockContext();
            Object.defineProperty(ctx, 'canvas', { value: document.createElement('canvas') });
            const tile = createMockContext();
            const get = vi
                .spyOn(HTMLCanvasElement.prototype, 'getContext')
                .mockReturnValue(mode === 'unavailable' ? null : tile);
            const img = document.createElement('img');
            Object.defineProperties(img, { naturalWidth: { value: 200 }, naturalHeight: { value: 80 } });
            if (mode === 'quality') ctx.imageSmoothingQuality = 'high';
            const matrix = new DOMMatrix();
            matrix.a = matrix.d = mode === 'zoom' ? 4 : 2;
            if (mode === 'shear') matrix.b = 1;
            vi.mocked(ctx.getTransform).mockReturnValue(matrix);
            if (mode === 'allocation')
                vi.spyOn(document, 'createElement').mockImplementationOnce(() => {
                    throw new Error('Allocation failed');
                });
            const budget = { pixels: mode === 'budget' ? MAX_SURFACE_PIXELS : 0 };
            const before = budget.pixels;
            const draw = () =>
                drawResampledImage(
                    ctx,
                    img,
                    { left: -60, top: -8, width: 200, height: 80 },
                    { left: 0, top: 0, width: 100, height: 40 },
                    2,
                    budget
                );
            vi.mocked(tile.drawImage).mockImplementation(() => {
                expect(get.mock.contexts[0]).toMatchObject({ width: 200, height: 80 });
                if (mode === 'error') throw new Error('Source unavailable');
            });
            if (mode === 'error') expect(draw).toThrow('Source unavailable');
            else expect(draw()).toBe(mode === 'visible');
            if (mode === 'visible') {
                expect(tile.drawImage).toHaveBeenCalledWith(img, -120, -16, 400, 160);
                expect(ctx.drawImage).toHaveBeenCalledWith(get.mock.contexts[0], 0, 0, 100, 40);
            } else expect(ctx.drawImage).not.toHaveBeenCalled();
            if (['budget', 'allocation', 'shear', 'zoom', 'quality'].includes(mode)) expect(get).not.toHaveBeenCalled();
            else expect(get.mock.contexts[0]).toMatchObject({ width: 0, height: 0 });
            expect(budget.pixels).toBe(before);
        }
    );
});
