import { describe, expect, it, vi } from 'vitest';
import { FEATURES } from '../../../../core/features';
import { CSSImageType, image } from '../../image';
import { conicGradient, repeatingConicGradient } from '../conic-gradient';
import { processColorStops } from '../gradient';
import { linearGradient } from '../linear-gradient';
import { getAbsoluteValue, getAbsoluteValueForTuple, parsePosition } from '../../length-percentage';
import { repeatingRadialGradient } from '../repeating-radial-gradient';
import { radialGradient } from '../radial-gradient';
import { clipPath, CLIP_PATH_TYPE } from '../../../property-descriptors/clip-path';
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

    it('only consults the default space for modern stops without an explicit interpolation clause', () => {
        const saved = Object.getOwnPropertyDescriptor(FEATURES, 'SRGB_GRADIENT_DEFAULT');
        if (!saved) throw new Error('Missing gradient feature');
        const usesSRGB = vi.fn(() => true);
        Object.defineProperty(FEATURES, 'SRGB_GRADIENT_DEFAULT', { configurable: true, get: usesSRGB });
        try {
            const stops = 'red, oklch(60% 0.14 20), blue';
            expect(linear('red, blue').interpolation).toBeUndefined();
            expect(linear('in oklab, ' + stops).interpolation?.space).toBe('oklab');
            expect(usesSRGB).not.toHaveBeenCalled();
            expect(linear(stops).interpolation).toBeUndefined();
            expect(radialGradient(context, Parser.parseValues(stops)).interpolation).toBeUndefined();
            expect(conicGradient(context, Parser.parseValues(stops)).interpolation).toBeUndefined();
            usesSRGB.mockReturnValue(false);
            expect(linear(stops).interpolation?.space).toBe('oklab');
        } finally {
            Object.defineProperty(FEATURES, 'SRGB_GRADIENT_DEFAULT', saved);
        }
    });

    it('keeps unquantized percentage channels and angle units on OKLab gradient stops', () => {
        const gradient = linear('oklab(50% 25% -10%), oklch(75% 30% .5turn / .5)');
        expect(gradient.stops[0]?.oklab?.[0]).toBeCloseTo(0.5);
        expect(gradient.stops[0]?.oklab?.[1]).toBeCloseTo(0.1);
        expect(gradient.stops[0]?.oklab?.[2]).toBeCloseTo(-0.04);
        expect(gradient.stops[1]?.oklab?.[1]).toBeCloseTo(-0.12);
        expect(gradient.stops[1]?.oklab?.[2]).toBeCloseTo(0);
        expect(gradient.stops[1]?.oklab?.[3]).toBe(0.5);
    });

    it('uses the selected space independently of the direction clause order', () => {
        const gradient = linear('in oklab to right, red, blue');
        expect(gradient).toEqual(linear('to right in oklab, red, blue'));
        expect(gradient.angle).toBeCloseTo(Math.PI / 2);
        const stops = processColorStops(gradient.stops, 1, gradient.interpolation);
        expect(stops.find((s) => s.stop === 0.5)?.color).toBe(0x8c53a2ff);
    });

    it('maps WebKit Skia stops into the destination gamut without mutating the shared gradient', () => {
        const gradient = linear('oklch(0.6 0.14 20), oklch(0.5 0.17 240)');
        const backend = vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get');
        const midpoint = () =>
            processColorStops(gradient.stops, 100, gradient.interpolation).find((s) => s.stop === 0.5)!.color;
        try {
            backend.mockReturnValue(false);
            const extended = midpoint();
            backend.mockReturnValue(true);
            const clipped = processColorStops(
                gradient.stops.map(({ color, stop }) => ({ color, stop })),
                100,
                gradient.interpolation
            );
            expect(midpoint()).toBe(clipped.find((s) => s.stop === 0.5)!.color);
            expect(midpoint()).not.toBe(extended);
            backend.mockReturnValue(false);
            expect(midpoint()).toBe(extended);
        } finally {
            backend.mockRestore();
        }
    });

    it('preserves OKLab components outside the sRGB gamut before interpolation', () => {
        const gradient = linear('oklch(0.6 0.14 20), oklch(0.5 0.17 240)');
        expect(gradient.interpolation?.space).toBe('oklab');
        expect(gradient.stops[1]?.oklab?.[1]).toBeCloseTo(-0.085);
        expect(linear('in srgb, oklab(0.5 0 0),white').interpolation?.space).toBe('srgb');
        expect(linear('red,blue').interpolation).toBeUndefined();
    });

    it('avoids 8-bit quantization of in-gamut OKLab stops and their alpha on WebKit Skia', () => {
        const gradient = linear('oklab(0.615 0.03 0.04), oklch(0.773 0.06 120 / .43)');
        const backend = vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get');
        const sample = () => processColorStops(gradient.stops, 100, gradient.interpolation);
        try {
            backend.mockReturnValue(false);
            const reference = sample();
            expect(reference.find((s) => s.stop === 0.5)?.color).toBe(0xa48f75b6);
            backend.mockReturnValue(true);
            expect(sample()).toEqual(reference);
        } finally {
            backend.mockRestore();
        }
    });

    // Midpoints sampled independently with CSS color-mix(in oklab, …).
    it.each([
        ['color(display-p3 1 0 0),color(display-p3 0 1 0)', 0xceab00ff],
        ['color(rec2020 .91 .43 .1),color(rec2020 .2 .92 .57)', 0xaac05bff],
        ['color(rec2020 .91 .43 .1),color(rec2020 .2 .92 .57)', 0xa7b747ff, true],
        ['color(a98-rgb 1 0 0),color(a98-rgb .31 .89 .2)', 0xc8a600ff],
        ['color(prophoto-rgb 1 0 .1),color(prophoto-rgb .2 .7 .8)', 0xc1928bff],
        ['color(xyz .6 .3 .11),color(xyz .1 .9 .9)', 0x35dd9cff],
        ['color(xyz-d50 .6 .3 .11),color(xyz-d50 .1 .9 .9)', 0x00deb5ff],
        ['color(srgb-linear 1.03 .32 .1),color(srgb-linear .1 .12 1.11)', 0xab8cc2ff],
        ['color(srgb -.2 .61 .1),color(srgb .8 .2 1.3)', 0x7c8bc5ff],
        ['lch(65% 120 270),lch(80% 110 163)', 0x00d9ffff],
        ['lab(72% -75 92),lab(37% 31 -88)', 0x009c9bff]
    ] as const)('mixes extended coordinates before clipping %s to %i', (stops, expected, gamma24: boolean = false) => {
        const gamma = vi.spyOn(FEATURES, 'REC2020_GAMMA_24', 'get').mockReturnValue(gamma24);
        const backend = vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(false);
        try {
            const gradient = linear('in oklab,' + stops);
            const ramp = processColorStops(gradient.stops, 100, gradient.interpolation);
            expect(ramp.find((s) => s.stop === 0.5)?.color).toBe(expected);
        } finally {
            backend.mockRestore();
            gamma.mockRestore();
        }
    });

    it('keeps profile alpha at full precision and duplicates it on a double stop', () => {
        const gradient = linear('color(display-p3 100% 0 0 / 41%) 10% 20%,black');
        expect(gradient.stops[0]?.oklab?.[3]).toBe(0.41);
        expect(gradient.stops[1]?.oklab).toEqual(gradient.stops[0]?.oklab);
        expect(gradient.stops[0]?.color).toBe(0xff000069);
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
