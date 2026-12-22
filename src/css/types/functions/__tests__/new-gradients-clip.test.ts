import { describe, expect, it } from 'vitest';
// Import the image descriptor module first: it owns the SUPPORTED_IMAGE_FUNCTIONS
// table, and a function module imported ahead of it would re-enter it circularly
// mid-initialisation, leaving the conic table entries undefined in this graph.
import { CSSImageType, image } from '../../image';
import { conicGradient, repeatingConicGradient } from '../conic-gradient';
import { processColorStops } from '../gradient';
import { linearGradient } from '../linear-gradient';
import { getAbsoluteValue, getAbsoluteValueForTuple, parsePosition } from '../../length-percentage';
import { repeatingRadialGradient } from '../repeating-radial-gradient';
import { radialGradient } from '../radial-gradient';
import { clipPath } from '../../../property-descriptors/clip-path';
import { CLIP_PATH_TYPE } from '../../../property-descriptors/clip-path';
import { Context } from '../../../../core/context';
import { Html2CanvasConfig } from '../../../../config';
import { Parser } from '../../../syntax/parser';

const context = (() => {
    const config = new Html2CanvasConfig({ window: window as unknown as Window });
    return new Context(
        { logging: false, imageTimeout: 15000, useCORS: false, allowTaint: false },
        { left: 0, top: 0, width: 800, height: 600 } as never,
        config
    );
})();

describe('gradient coordinates and color transitions', () => {
    const linear = (text: string) => linearGradient(context, Parser.parseValues(text));

    it.each([
        ['top', 50, 0],
        ['right', 100, 20],
        ['bottom left', 0, 40],
        ['center 5px', 50, 5],
        ['10% calc(50% + 2px)', 10, 22]
    ] as const)('resolves both axes of %s', (text, x, y) => {
        expect(getAbsoluteValueForTuple(parsePosition(Parser.parseValues(text)), 100, 40)).toEqual([x, y]);
    });

    it('preserves a positioned first stop when there is no radial prelude', () => {
        const gradient = radialGradient(context, Parser.parseValues('red 0% 25%, blue 25% 50%'));
        expect(processColorStops(gradient.stops, 100).map((s) => s.stop)).toEqual([0, 0.25, 0.25, 0.5]);
    });

    it('resolves calc positions and stops against their own dimensions', () => {
        const gradient = radialGradient(
            context,
            Parser.parseValues('at calc(100% - 10px) calc(100% - 5px),red calc(50% - 4px),blue')
        );
        expect(getAbsoluteValue(gradient.position[0]!, 100)).toBe(90);
        expect(getAbsoluteValue(gradient.position[1]!, 40)).toBe(35);
        expect(processColorStops(gradient.stops, 40)[0]?.stop).toBe(0.4);
    });

    it('samples the halfway color at the hint without inserting a transparent stop', () => {
        const gradient = linear('red, 25%, blue');
        const stops = processColorStops(gradient.stops, 100);
        expect(stops.find((s) => s.stop === 0.25)?.color).toBe(0x800080ff);
        expect(stops.every((s) => (s.color & 255) === 255)).toBe(true);
        expect(processColorStops(linear('red, 50%, blue').stops, 100)).toHaveLength(2);
    });

    it('keeps the colors on both sides of an endpoint hint', () => {
        expect(processColorStops(linear('red, 0%, blue').stops, 10).map((s) => s.stop)).toEqual([0, 0, 1]);
        expect(processColorStops(linear('red, 100%, blue').stops, 10).map((s) => s.stop)).toEqual([0, 1, 1]);
    });

    it('resolves angle hints before conic interpolation', () => {
        const gradient = conicGradient(context, Parser.parseValues('red, 90deg, blue'));
        expect(processColorStops(gradient.stops, 1).find((s) => s.stop === 0.25)?.color).toBe(0x800080ff);
    });

    it('uses the selected space independently of the direction clause order', () => {
        const gradient = linear('in oklab to right, red, blue');
        expect(gradient).toEqual(linear('to right in oklab, red, blue'));
        expect(gradient.angle).toBeCloseTo(Math.PI / 2);
        const stops = processColorStops(gradient.stops, 1, gradient.interpolation);
        expect(stops.find((s) => s.stop === 0.5)?.color).toBe(0x8c53a2ff);
    });

    it('preserves OKLab components outside the sRGB gamut before interpolation', () => {
        const gradient = linear('oklch(0.6 0.14 20), oklch(0.5 0.17 240)');
        expect(gradient.interpolation?.space).toBe('oklab');
        expect(gradient.stops[1]?.oklab?.[1]).toBeCloseTo(-0.085);
        expect(linear('in srgb, oklab(0.5 0 0),white').interpolation?.space).toBe('srgb');
        expect(linear('red,blue').interpolation).toBeUndefined();
    });

    it('limits interpolation work on long stop lists', () => {
        const gradient = linear('in oklab, ' + Array(1000).fill('red, blue').join(', '));
        const stops = processColorStops(gradient.stops, 100, gradient.interpolation);
        expect(stops.length).toBeLessThanOrEqual(gradient.stops.length + 4096);
        expect(stops.at(-1)?.color).toBe(0x0000ffff);
    });
});

describe('conic-gradient', () => {
    it('parses plain color stops', () => {
        const image = conicGradient(context, Parser.parseValues('red, blue'));
        expect(image.type).toBe(CSSImageType.CONIC_GRADIENT);
        expect(image.angle).toBe(0);
        expect(image.stops).toHaveLength(2);
    });

    it('parses the from angle in radians', () => {
        const image = conicGradient(context, Parser.parseValues('from 90deg, red, blue'));
        expect(image.angle).toBeCloseTo(Math.PI / 2, 5);
    });

    it('parses the at position', () => {
        const image = conicGradient(context, Parser.parseValues('at 30% 60%, red, blue'));
        expect(image.position).toHaveLength(2);
    });

    it('does not mistake the at clause for a color stop', () => {
        const image = conicGradient(context, Parser.parseValues('from 0deg at center, red, blue'));
        expect(image.stops).toHaveLength(2);
    });

    it.each([
        ['deg', 'red 0deg, red 90deg, blue 90deg, blue 270deg, lime 270deg', [0, 0.25, 0.25, 0.75, 0.75]],
        ['turn', 'red 0turn, blue .25turn, lime .5turn', [0, 0.25, 0.5]],
        ['grad', 'red 0grad, blue 100grad, lime 200grad', [0, 0.25, 0.5]],
        ['rad', `red 0rad, blue ${Math.PI / 2}rad, lime ${Math.PI}rad`, [0, 0.25, 0.5]],
        ['mixed with percentages', 'red 10%, blue 90deg, lime 50%', [0.1, 0.25, 0.5]]
    ])('places color stops given as angles (%s)', (_unit, value, expected) => {
        const image = conicGradient(context, Parser.parseValues(value));
        const stops = processColorStops(image.stops, 1).map(({ stop }) => stop);
        expect(stops).toHaveLength(expected.length);
        stops.forEach((stop, i) => expect(stop).toBeCloseTo(expected[i]!, 10));
    });
});

describe('repeating-radial-gradient', () => {
    it('shares the radial grammar with a repeating image type', () => {
        const repeating = repeatingRadialGradient(context, Parser.parseValues('red, blue 50px'));
        const plain = radialGradient(context, Parser.parseValues('red, blue 50px'));
        expect(repeating.type).toBe(CSSImageType.REPEATING_RADIAL_GRADIENT);
        expect(plain.type).toBe(CSSImageType.RADIAL_GRADIENT);
        expect(repeating.stops).toEqual(plain.stops);
        expect(repeating.shape).toEqual(plain.shape);
        expect(repeating.size).toEqual(plain.size);
    });
});

describe('repeating-conic-gradient', () => {
    it('shares the conic grammar with a repeating image type', () => {
        const gradient = repeatingConicGradient(
            context,
            Parser.parseValues('from 45deg at 60% 40%, #e74c3c, #f1c40f 20%')
        );
        expect(gradient.type).toBe(CSSImageType.REPEATING_CONIC_GRADIENT);
        expect(gradient.angle).toBeCloseTo(Math.PI / 4, 5);
        expect(gradient.stops).toHaveLength(2);
    });

    it('takes the length of a cycle from a stop given as an angle', () => {
        const gradient = repeatingConicGradient(context, Parser.parseValues('red 0deg, blue 36deg'));
        expect(processColorStops(gradient.stops, 1)[1]!.stop).toBeCloseTo(0.1, 10);
    });

    it('is registered as a supported image function (no longer throws)', () => {
        const gradient = image.parse(
            context,
            Parser.parseValues('repeating-conic-gradient(#e74c3c 0 10%, #f1c40f 0 20%)')[0]!
        );
        expect(gradient.type).toBe(CSSImageType.REPEATING_CONIC_GRADIENT);
    });
});

describe('clip-path xywh() and rect()', () => {
    it('parses xywh into an xywh shape', () => {
        const result = clipPath.parse(context, Parser.parseValues('xywh(0 0 100% 50%)'));
        expect(result.type).toBe(CLIP_PATH_TYPE.XYWH);
    });

    it('rejects xywh with fewer than four values', () => {
        const result = clipPath.parse(context, Parser.parseValues('xywh(0 0 100%)'));
        expect(result.type).toBe(CLIP_PATH_TYPE.NONE);
    });

    it('ignores the round clause', () => {
        const result = clipPath.parse(context, Parser.parseValues('xywh(10px 20px 30px 40px round 4px)'));
        expect(result.type).toBe(CLIP_PATH_TYPE.XYWH);
    });

    it('parses rect() into an inset shape', () => {
        const result = clipPath.parse(context, Parser.parseValues('rect(10px 20px 30px 40px)'));
        expect(result.type).toBe(CLIP_PATH_TYPE.INSET);
    });

    it('resolves rect() auto keywords per edge', () => {
        const result = clipPath.parse(context, Parser.parseValues('rect(auto auto auto auto)'));
        expect(result.type).toBe(CLIP_PATH_TYPE.INSET);
        if (result.type === CLIP_PATH_TYPE.INSET) {
            expect(result.top.number).toBe(0);
            expect(result.left.number).toBe(0);
            expect(result.right.number).toBe(100);
            expect(result.bottom.number).toBe(100);
        }
    });

    it('rejects rect() with the wrong value count', () => {
        const result = clipPath.parse(context, Parser.parseValues('rect(10px 20px 30px)'));
        expect(result.type).toBe(CLIP_PATH_TYPE.NONE);
    });
});
