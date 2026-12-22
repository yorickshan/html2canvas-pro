import { deepStrictEqual } from 'assert';
import { Context } from '../../core/context';
import { Parser } from '../../css/syntax/parser';
import { objectPosition } from '../../css/property-descriptors/object-position';
import { OBJECT_FIT } from '../../css/property-descriptors/object-fit';
import { calculateObjectFitRendering } from '../object-fit';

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
