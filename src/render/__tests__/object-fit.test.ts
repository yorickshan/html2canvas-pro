import { deepStrictEqual } from 'assert';
import { Context } from '../../core/context';
import { Parser } from '../../css/syntax/parser';
import { objectPosition } from '../../css/property-descriptors/object-position';
import { OBJECT_FIT } from '../../css/property-descriptors/object-fit';
import { calculateObjectFitRendering, geckoImageBox, objectFitBounds } from '../object-fit';

describe('Gecko image anchors', () => {
    const center = objectPosition.parse({} as Context, Parser.parseValues('50% 50%'));
    it('rounds the negative offset before projecting the anchor back into the source', () => {
        const content = { left: 0, top: 0, width: 100, height: 100 };
        const object = objectFitBounds(49, 43, content, OBJECT_FIT.COVER, center);
        const box = geckoImageBox(content, object, center, 49, 43, 1);
        expect(box).toMatchObject({ left: -7, top: 0, width: 114, height: 100 });
        expect(box?.sampleLeft).toBeCloseTo(49 - (24 * 114) / 49);
        const fractional = { left: 6, top: 6, width: 55.5, height: 39.25 };
        const fitted = objectFitBounds(34, 21, fractional, OBJECT_FIT.COVER, center);
        expect(geckoImageBox(fractional, fitted, center, 34, 21, 2)?.sampleLeft).toBe(2.25);
    });

    it('fills a gap under one CSS pixel for contain without enlarging a small scale-down resource', () => {
        const content = { left: 0, top: 0, width: 55.5, height: 39.25 };
        const place = (w: number, h: number, fit: number) =>
            geckoImageBox(content, objectFitBounds(w, h, content, fit, center), center, w, h, 2);
        expect(place(110, 76, OBJECT_FIT.CONTAIN)).toMatchObject({ width: 111 / 2, height: 79 / 2 });
        expect(place(110, 76, OBJECT_FIT.SCALE_DOWN)).toMatchObject({ width: 111 / 2, height: 79 / 2 });
        expect(place(55, 39, OBJECT_FIT.SCALE_DOWN)).toMatchObject({ width: 55, height: 39 });
        expect(place(110, 76, OBJECT_FIT.FILL)).toBeUndefined();
    });

    it('uses the density-corrected size of a scale-down image even when the raw source is larger', () => {
        const content = { left: 0, top: 0, width: 80, height: 40 };
        const object = objectFitBounds(50, 20, content, OBJECT_FIT.SCALE_DOWN, center);
        expect(geckoImageBox(content, object, center, 200, 80, 2)).toMatchObject({
            left: 15,
            top: 10,
            width: 50,
            height: 20
        });
    });
});

describe('calculateObjectFitRendering', () => {
    const box = { left: 10, top: 20, width: 100, height: 50 };

    it('should preserve fill rendering by default', () => {
        deepStrictEqual(calculateObjectFitRendering(200, 100, box, OBJECT_FIT.FILL), {
            sx: 0,
            sy: 0,
            sw: 200,
            sh: 100,
            dx: 10,
            dy: 20,
            dw: 100,
            dh: 50
        });
    });

    it('should calculate contain destination rectangle', () => {
        deepStrictEqual(calculateObjectFitRendering(100, 100, box, OBJECT_FIT.CONTAIN), {
            sx: 0,
            sy: 0,
            sw: 100,
            sh: 100,
            dx: 35,
            dy: 20,
            dw: 50,
            dh: 50
        });
    });

    it('should calculate cover source rectangle', () => {
        deepStrictEqual(calculateObjectFitRendering(100, 100, box, OBJECT_FIT.COVER), {
            sx: 0,
            sy: 25,
            sw: 100,
            sh: 50,
            dx: 10,
            dy: 20,
            dw: 100,
            dh: 50
        });
    });

    it('should calculate none with centered clipping', () => {
        deepStrictEqual(calculateObjectFitRendering(200, 100, box, OBJECT_FIT.NONE), {
            sx: 50,
            sy: 25,
            sw: 100,
            sh: 50,
            dx: 10,
            dy: 20,
            dw: 100,
            dh: 50
        });
    });

    it('should scale down using contain logic when image is larger than box', () => {
        deepStrictEqual(calculateObjectFitRendering(200, 50, box, OBJECT_FIT.SCALE_DOWN), {
            sx: 0,
            sy: 0,
            sw: 200,
            sh: 50,
            dx: 10,
            dy: 32.5,
            dw: 100,
            dh: 25
        });
    });

    it('should scale down using none logic when image is smaller than box', () => {
        deepStrictEqual(calculateObjectFitRendering(60, 30, box, OBJECT_FIT.SCALE_DOWN), {
            sx: 0,
            sy: 0,
            sw: 60,
            sh: 30,
            dx: 30,
            dy: 30,
            dw: 60,
            dh: 30
        });
    });

    it('should keep the intrinsic size for a small image in a wide box (regression)', () => {
        // scale-down compares the concrete rendered sizes: contain would
        // upscale the 10×10 image to 50×50, so `none` (10×10) is smaller and
        // wins. The old width-only comparison against max(sw, dw) picked
        // contain and grew the image.
        deepStrictEqual(calculateObjectFitRendering(10, 10, box, OBJECT_FIT.SCALE_DOWN), {
            sx: 0,
            sy: 0,
            sw: 10,
            sh: 10,
            dx: 55,
            dy: 40,
            dw: 10,
            dh: 10
        });
    });

    it('shrinks the entire source when the image and box have the same aspect ratio', () => {
        deepStrictEqual(calculateObjectFitRendering(200, 100, box, OBJECT_FIT.SCALE_DOWN), {
            sx: 0,
            sy: 0,
            sw: 200,
            sh: 100,
            dx: 10,
            dy: 20,
            dw: 100,
            dh: 50
        });
    });

    const position = (value: string) => objectPosition.parse({} as Context, Parser.parseValues(value));

    it('resolves pixel offsets independently of the available space', () => {
        deepStrictEqual(calculateObjectFitRendering(60, 30, box, OBJECT_FIT.NONE, position('10px 4px')), {
            sx: 0,
            sy: 0,
            sw: 60,
            sh: 30,
            dx: 20,
            dy: 24,
            dw: 60,
            dh: 30
        });
    });

    it('clips the shifted image to the content box in both axes', () => {
        deepStrictEqual(calculateObjectFitRendering(200, 100, box, OBJECT_FIT.FILL, position('10px -5px')), {
            sx: 0,
            sy: 10,
            sw: 180,
            sh: 90,
            dx: 20,
            dy: 20,
            dw: 90,
            dh: 45
        });
    });

    it('uses negative free space for calculated offsets when covering a box', () => {
        const offset = position('0% calc(100% - 4px)');
        deepStrictEqual(calculateObjectFitRendering(200, 200, box, OBJECT_FIT.COVER, offset), {
            sx: 0,
            sy: 108,
            sw: 200,
            sh: 92,
            dx: 10,
            dy: 20,
            dw: 100,
            dh: 46
        });
    });

    it('produces an empty draw for a fully displaced or zero-size object', () => {
        deepStrictEqual(calculateObjectFitRendering(20, 10, box, OBJECT_FIT.NONE, position('100px 0')).dw, 0);
        deepStrictEqual(calculateObjectFitRendering(0, 10, box, OBJECT_FIT.COVER), {
            sx: 0,
            sy: 0,
            sw: 0,
            sh: 0,
            dx: 10,
            dy: 20,
            dw: 0,
            dh: 0
        });
    });
});
