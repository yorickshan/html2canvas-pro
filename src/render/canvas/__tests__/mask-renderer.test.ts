import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMockContext } from '../../__mocks__/canvas';
import { paintMaskLayers, type MaskLayerStyles } from '../mask-renderer';
import { BACKGROUND_REPEAT } from '../../../css/property-descriptors/background-repeat';
import {
    CSSImageType,
    type CSSURLImage,
    type CSSLinearGradientImage,
    type CSSRadialGradientImage
} from '../../../css/types/image';
import { FIFTY_PERCENT, ZERO_LENGTH } from '../../../css/types/length-percentage';

const ctx = createMockContext;

const styles = (overrides: Partial<MaskLayerStyles> = {}): MaskLayerStyles => ({
    maskPosition: [[ZERO_LENGTH, ZERO_LENGTH]],
    maskRepeat: [BACKGROUND_REPEAT.NO_REPEAT],
    maskSize: [],
    ...overrides
});

describe('paintMaskLayers', () => {
    afterEach(() => vi.restoreAllMocks());

    it('draws a URL image once for no-repeat with natural sizing', async () => {
        const c = ctx();
        const img = { naturalWidth: 64, naturalHeight: 32, width: 64, height: 32 } as HTMLImageElement;
        await paintMaskLayers(
            c,
            [{ url: 'x.png', type: CSSImageType.URL } as CSSURLImage],
            styles(),
            { left: 0, top: 0, width: 200, height: 100 },
            async () => img
        );
        expect(c.drawImage).toHaveBeenCalledWith(img, 0, 0, 64, 32);
    });

    it('uses the selected image-set density for centred natural sizing', async () => {
        const c = ctx();
        const img = { width: 80, height: 40 } as HTMLImageElement;
        await paintMaskLayers(
            c,
            [{ url: 'mask', type: CSSImageType.URL, resolution: 2 } as CSSURLImage],
            styles({ maskPosition: [[FIFTY_PERCENT, FIFTY_PERCENT]] }),
            { left: 0, top: 0, width: 100, height: 40 },
            async () => img
        );
        expect(c.drawImage).toHaveBeenCalledWith(img, 30, 10, 40, 20);
    });

    it('tiles repeating images across the whole area', async () => {
        const c = ctx();
        const img = { naturalWidth: 50, naturalHeight: 50, width: 50, height: 50 } as HTMLImageElement;
        await paintMaskLayers(
            c,
            [{ url: 'x.png', type: CSSImageType.URL } as CSSURLImage],
            styles({ maskRepeat: [BACKGROUND_REPEAT.REPEAT] }),
            { left: 0, top: 0, width: 200, height: 100 },
            async () => img
        );
        expect(c.drawImage).not.toHaveBeenCalled();
        expect(c.createPattern).toHaveBeenCalledWith(img, 'repeat');
        expect(c.fillRect).toHaveBeenCalledWith(-0, -0, 200, 100);
        expect(c.restore).toHaveBeenCalledOnce();
    });

    it('skips zero-sized tiles and bounds work for very small URL tiles', async () => {
        const c = ctx();
        const img = { width: 100, height: 50 } as HTMLImageElement;
        const layer = { url: 'logo.png', type: CSSImageType.URL } as CSSURLImage;
        const tiny = { ...FIFTY_PERCENT, number: 0.001 };
        Object.defineProperty(c, 'canvas', { value: document.createElement('canvas') });
        const tile = createMockContext();
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => tile);
        await paintMaskLayers(
            c,
            [layer, layer],
            styles({
                maskSize: [
                    [ZERO_LENGTH, ZERO_LENGTH],
                    [tiny, tiny]
                ],
                maskRepeat: [BACKGROUND_REPEAT.REPEAT_X],
                maskPosition: []
            }),
            { left: 0, top: 0, width: 100, height: 100 },
            async () => img
        );
        expect(c.createPattern).toHaveBeenCalledExactlyOnceWith(expect.any(HTMLCanvasElement), 'repeat-x');
        expect(tile.drawImage).toHaveBeenCalledWith(img, 0, 0, 0.001, 0.001);
        const pattern = vi.mocked(c.createPattern).mock.results[0]!.value as CanvasPattern;
        expect(pattern.setTransform).toHaveBeenCalledWith({ a: 0.001, d: 0.001 });
        expect(c.fillRect).toHaveBeenCalledOnce();
        expect(c.drawImage).not.toHaveBeenCalled();
    });

    it('scales percentage mask-size', async () => {
        const c = ctx();
        const img = { naturalWidth: 100, naturalHeight: 100, width: 100, height: 100 } as HTMLImageElement;
        await paintMaskLayers(
            c,
            [{ url: 'x.png', type: CSSImageType.URL } as CSSURLImage],
            styles({ maskSize: [[{ type: 16, number: 50, flags: 4, unit: '%' } as never]] }),
            { left: 0, top: 0, width: 200, height: 100 },
            async () => img
        );
        expect(c.drawImage).toHaveBeenCalledWith(img, 0, 0, 100, 100);
    });

    it('fills the area for gradient layers', async () => {
        const c = ctx();
        await paintMaskLayers(
            c,
            [
                {
                    type: CSSImageType.LINEAR_GRADIENT,
                    angle: 0,
                    stops: [
                        { color: 0, stop: ZERO_LENGTH },
                        { color: 0xffffffff, stop: null }
                    ]
                } as CSSLinearGradientImage
            ],
            styles(),
            { left: 10, top: 20, width: 200, height: 100 },
            async () => undefined
        );
        expect(c.fillRect).toHaveBeenCalledWith(10, 20, 200, 100);
    });

    it('resolves percentage mask positions', async () => {
        const c = ctx();
        const img = { naturalWidth: 100, naturalHeight: 100, width: 100, height: 100 } as HTMLImageElement;
        await paintMaskLayers(
            c,
            [{ url: 'x.png', type: CSSImageType.URL } as CSSURLImage],
            styles({ maskPosition: [[FIFTY_PERCENT, ZERO_LENGTH]] }),
            { left: 0, top: 0, width: 300, height: 100 },
            async () => img
        );
        // 50% of leftover space (300-100)/2 = 100
        expect(c.drawImage).toHaveBeenCalledWith(img, 100, 0, 100, 100);
    });

    it('keeps the size and position index after a none layer, clipping oversized gradients', async () => {
        const c = ctx();
        const twice = { ...FIFTY_PERCENT, number: 200 };
        const gradient = {
            type: CSSImageType.LINEAR_GRADIENT,
            angle: 0,
            stops: [
                { color: 0xff, stop: null },
                { color: 0xff, stop: null }
            ]
        } as CSSLinearGradientImage;
        await paintMaskLayers(
            c,
            [{ type: CSSImageType.NONE }, gradient],
            styles({
                maskSize: [[ZERO_LENGTH], [twice, FIFTY_PERCENT]],
                maskPosition: [[FIFTY_PERCENT, FIFTY_PERCENT]]
            }),
            { left: 20, top: 10, width: 80, height: 40 },
            async () => undefined
        );
        expect(c.rect).toHaveBeenCalledWith(20, 10, 80, 40);
        expect(c.clip).toHaveBeenCalledOnce();
        expect(c.fillRect).toHaveBeenCalledWith(-20, 20, 160, 20);
        expect(c.restore).toHaveBeenCalledOnce();
    });

    it('paints radial masks once so transparent centres stay clear', async () => {
        const c = createMockContext();
        await paintMaskLayers(
            c,
            [
                {
                    type: CSSImageType.RADIAL_GRADIENT,
                    shape: 0 /* CIRCLE */,
                    size: 0 /* CLOSEST_SIDE */,
                    position: [],
                    stops: [
                        { color: 0, stop: ZERO_LENGTH },
                        { color: 0xffffffff, stop: null }
                    ]
                } as unknown as CSSRadialGradientImage
            ],
            styles(),
            { left: 0, top: 0, width: 200, height: 100 },
            async () => undefined
        );
        expect(c.createRadialGradient).toHaveBeenCalledWith(0, 0, 0, 0, 0, 50);
        expect(c.translate).toHaveBeenCalledWith(100, 50);
        expect(c.fillRect).toHaveBeenCalledTimes(1);
        expect(c.fillRect).toHaveBeenCalledWith(-100, -50, 200, 100);
        expect(c.drawImage).not.toHaveBeenCalled();
    });
});
