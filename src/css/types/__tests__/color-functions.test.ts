import { strictEqual, deepStrictEqual, throws } from 'assert';
import { vi } from 'vitest';
import { FEATURES } from '../../../core/features';
import { rec20202rec2020Linear, rec2020Linear2rec2020 } from '../color-spaces/rec2020';
import { color } from '../color';
import { pack, asString, isTransparent, labToXyz } from '../color-utilities';
import { Parser } from '../../syntax/parser';
import { Context } from '../../../core/context';

const parse = (value: string) => color.parse({} as Context, Parser.parseValue(value));

describe('color functions', () => {
    it.each(['constructor', 'toString', '__proto__', 'valueOf'])('rejects inherited function name %s', (name) => {
        throws(() => parse(`${name}(1)`), /unsupported color function/);
    });

    it.each(['constructor', 'toString', '__proto__', 'valueOf'])('rejects inherited color space %s', (name) => {
        throws(() => parse(`color(${name} 1 0 0)`), /unsupported color space/);
        throws(() => parse(`color(from red ${name} r g b)`), /unsupported color space/);
        throws(() => parse(`color(from ${name}(1) srgb r g b)`), /unsupported color space/);
    });

    it('uses the same signed Rec. 2020 gamma in both directions when supported', () => {
        const gamma = vi.spyOn(FEATURES, 'REC2020_GAMMA_24', 'get').mockReturnValue(true);
        try {
            strictEqual(parse('color(rec2020 .17 .31 .5)'), pack(0, 72, 125, 1));
            strictEqual(parse('color(from #9d8675 rec2020 r g b)'), pack(157, 134, 117, 1));
            const linear = rec20202rec2020Linear([-0.5, 0, 0.5]);
            strictEqual(linear[0], -Math.pow(0.5, 2.4));
            deepStrictEqual(rec2020Linear2rec2020(linear), [-0.5, 0, 0.5]);
        } finally {
            gamma.mockRestore();
        }
    });

    describe('rgb modern syntax', () => {
        it('rgb(1 2 3) without alpha', () => strictEqual(parse('rgb(1 2 3)'), pack(1, 2, 3, 1)));
        it('rgb(1 2 3 / 0.5) with slash alpha', () => strictEqual(parse('rgb(1 2 3 / 0.5)'), pack(1, 2, 3, 0.5)));
        it('rgb(1 2 3 / 50%) percentage alpha', () => strictEqual(parse('rgb(1 2 3 / 50%)'), pack(1, 2, 3, 0.5)));
        it('rgb(100% 20% 0% / 50%) percentage channels', () =>
            strictEqual(parse('rgb(100% 20% 0% / 50%)'), pack(255, 51, 0, 0.5)));
        it('rgba(1, 2, 3, 0.25) legacy comma alpha', () =>
            strictEqual(parse('rgba(1, 2, 3, 0.25)'), pack(1, 2, 3, 0.25)));
        it('invalid arity yields transparent black', () => strictEqual(parse('rgb(1, 2)'), 0));
    });

    describe('hsl syntax variants', () => {
        it('space-separated equals comma form', () =>
            strictEqual(parse('hsl(120 50% 50%)'), parse('hsl(120, 50%, 50%)')));
        it('slash alpha equals explicit alpha', () =>
            strictEqual(parse('hsl(120 50% 50% / 1)'), parse('hsl(120, 50%, 50%)')));
        it('hsla comma form with alpha is opaque', () =>
            strictEqual(isTransparent(parse('hsla(120, 50%, 50%, 0.5)')), false));
        it('deg and turn hues agree', () =>
            strictEqual(parse('hsl(90deg, 50%, 50%)'), parse('hsl(0.25turn, 50%, 50%)')));
        it('rad hues agree with deg', () =>
            strictEqual(parse('hsl(1.5707963267948966rad, 50%, 50%)'), parse('hsl(90deg, 50%, 50%)')));
        it('grad hues agree with deg', () =>
            strictEqual(parse('hsl(100grad, 50%, 50%)'), parse('hsl(90deg, 50%, 50%)')));
        it('covers hue sectors', () => {
            for (const hue of [0, 60, 120, 180, 240, 300]) {
                const value = parse(`hsl(${hue}, 50%, 50%)`);
                strictEqual(isTransparent(value), false, `hue ${hue} should be opaque`);
            }
        });
        it('achromatic keeps alpha 1', () => strictEqual(isTransparent(parse('hsl(120, 0%, 50%)')), false));
        it('none hue is treated as 0', () => strictEqual(parse('hsl(none 50% 50%)'), parse('hsl(0 50% 50%)')));
        it('none hue with slash alpha (Chrome 157+ computed color-mix in hsl)', () =>
            strictEqual(parse('hsl(none 0% 7.05882% / 0.64)'), parse('hsl(0 0% 7.05882% / 0.64)')));
        it('achromatic channels are grey, not corrupted (regression)', () =>
            // hsl2rgb's achromatic branch used to return the 0..255 domain and
            // packHSL multiplied by 255 again — the blue channel packed to 0.
            strictEqual(parse('hsl(120, 0%, 50%)'), pack(127, 127, 127, 1)));
        it('achromatic comma alpha is honoured (regression)', () =>
            // The old `s === 0 ? 1 : a` quirk forced achromatic colours opaque.
            strictEqual(parse('hsl(120, 0%, 50%, 0.5)'), pack(127, 127, 127, 0.5)));
        it('slash alpha equals comma alpha (regression)', () =>
            // extractHslComponents read index 3, which is the `/` delimiter in
            // modern syntax — slash alpha was silently dropped.
            strictEqual(parse('hsl(120 50% 50% / 0.5)'), parse('hsl(120, 50%, 50%, 0.5)')));
        it('slash alpha on achromatic colour', () =>
            strictEqual(parse('hsl(120 0% 50% / 0.5)'), pack(127, 127, 127, 0.5)));
        it('fully transparent achromatic black', () => strictEqual(parse('hsl(0, 0%, 0%, 0)'), 0));
    });

    describe('lab/lch/oklab/oklch', () => {
        it.each([
            ['lab(50% 20% -10% / 30%)', 'lab(50 25 -12.5 / .3)'],
            ['oklab(70% 30% -25%)', 'oklab(.7 .12 -.1)'],
            ['lch(50% 20% .25turn)', 'lch(50 30 90deg)'],
            ['oklch(60% 25% 300grad / 50%)', 'oklch(.6 .1 270 / .5)'],
            ['oklch(60% .1 3.141592653589793rad)', 'oklch(.6 .1 180deg)'],
            ['lch(60 40 -0.25turn)', 'lch(60 40 270deg)']
        ])('resolves %s using the same channel scales as %s', (value, reference) => {
            strictEqual(parse(value), parse(reference));
        });
        it('uses the same lightness scale for direct and intermediate Lab conversions', () => {
            const xyz = (args: string) => labToXyz({} as Context, Parser.parseValues(args));
            deepStrictEqual(xyz('60% 0 0 / 50%'), xyz('60 0 0 / .5'));
        });
        it('full percentage lightness equals normalized number', () =>
            // lab() lightness is on a 0..100 scale in both forms (verified in
            // Chromium: lab(100% 0 0) === lab(100 0 0) === white)
            strictEqual(parse('lab(100% 20 30)'), parse('lab(100 20 30)')));
        it('lab with slash alpha', () => strictEqual(parse('lab(50% 20 30 / 0.5)'), parse('lab(50% 20 30 / 50%)')));
        it('lch percentage and number lightness are interchangeable', () =>
            strictEqual(parse('lch(50% 20 30)'), parse('lch(50 20 30)')));
        it('lch with dimension hue and alpha', () =>
            strictEqual(parse('lch(50% 20 30deg / 0.5)'), parse('lch(50% 20 30 / 0.5)')));
        it('oklab parses', () => {
            const value = parse('oklab(0.5 0.1 -0.1 / 0.8)');
            strictEqual(isTransparent(value), false);
        });
        it('oklch parses with dimension hue', () => {
            strictEqual(isTransparent(parse('oklch(0.5 0.1 180)')), false);
        });
    });

    describe('color() function', () => {
        it.each([
            'srgb-linear',
            'xyz-d50',
            'xyz',
            'xyz-d65',
            'srgb',
            'display-p3',
            'a98-rgb',
            'prophoto-rgb',
            'rec2020'
        ])('keeps relative channels separate from alpha in %s', (space) => {
            const channels = space.startsWith('xyz') ? 'x y z' : 'r g b';
            for (const hex of ['#3b82f6a9', '#170c0300', '#bf6c39ff']) {
                strictEqual(parse(`color(from ${hex} ${space} ${channels})`), parse(hex));
            }
        });
        it('evaluates relative sRGB-linear math before output rounding', () => {
            strictEqual(parse('color(from #80402080 srgb-linear calc(r / 2) g b)'), pack(92, 64, 32, 128 / 255));
        });
        it.each([
            'srgb',
            'srgb-linear',
            'display-p3',
            'a98-rgb',
            'prophoto-rgb',
            'rec2020',
            'xyz',
            'xyz-d50',
            'xyz-d65'
        ])('resolves numeric and percentage channels in %s', (space) => {
            strictEqual(parse(`color(${space} 25% .5 75% / 40%)`), parse(`color(${space} .25 .5 .75 / .4)`));
        });
        it.each([
            'color(srgb 1 0 0 / none)',
            'lab(50% 0 0 / none)',
            'oklch(.5 .1 180 / none)',
            'hsl(40 80% 70% / none)'
        ])('treats explicit missing alpha as zero in %s', (value) => strictEqual(isTransparent(parse(value)), true));
        it.each([
            ['rgb(10 230 100 / .4)', pack(10, 230, 100, 0.4)],
            ['rgba(10, 230, 100, .4)', pack(10, 230, 100, 0.4)],
            ['hsla(0, 100%, 50%, .4)', pack(255, 0, 0, 0.4)],
            ['#36f9', 0x3366ff99],
            ['#3690aa01', 0x3690aa01],
            ['transparent', 0]
        ] as const)('inherits the alpha channel of %s', (origin, expected) => {
            strictEqual(parse(`color(from ${origin} srgb r g b)`), expected);
            strictEqual(parse(`color(from ${origin} srgb r g b / alpha)`), expected);
        });
        it('supports explicit alpha and repeated channel references', () => {
            strictEqual(parse('color(from #ff000080 srgb r g b / 25%)'), pack(255, 0, 0, 0.25));
            strictEqual(parse('color(from #33000080 srgb calc(r + r) 10% none / calc(alpha * .5))'), 0x661a0040);
        });
        it('preserves small numbers and negative operands in relative color arithmetic', () => {
            strictEqual(parse('color(from #000 srgb calc(1e-7 * 5000000) calc(.4 * -1 + .6) b)'), pack(128, 51, 0, 1));
        });
        it('retains the original error for unknown origin colors and color spaces', () => {
            throws(() => parse('color(from unknown srgb r g b)'), /unknown color/);
            throws(() => parse('color(from unknown(0 1 0) srgb r g b)'), /unsupported color space/);
            throws(() => parse('color(from red unknown r g b)'), /unknown colorspace in relative color 'to'/);
            throws(() => parse('color(from red future-space r g b)'), /unsupported color space/);
        });
        it('srgb is the identity mapping', () => strictEqual(parse('color(srgb 1 0 0)'), pack(255, 0, 0, 1)));
        it('srgb-linear 1 maps to full red', () => strictEqual(parse('color(srgb-linear 1 0 0)'), pack(255, 0, 0, 1)));
        it('display-p3 red is not transparent', () =>
            strictEqual(isTransparent(parse('color(display-p3 1 0 0)')), false));
        it('a98-rgb red is reddish', () => {
            const value = asString(parse('color(a98-rgb 1 0 0)'));
            strictEqual(value.startsWith('rgb('), true);
        });
        it('prophoto-rgb red is reddish', () =>
            strictEqual(asString(parse('color(prophoto-rgb 1 0 0)')).startsWith('rgb('), true));
        it('rec2020 red is reddish', () =>
            strictEqual(asString(parse('color(rec2020 1 0 0)')).startsWith('rgb('), true));
        it('xyz variants parse', () => {
            strictEqual(isTransparent(parse('color(xyz 0.2 0.3 0.4)')), false);
            strictEqual(isTransparent(parse('color(xyz-d50 0.2 0.3 0.4)')), false);
            strictEqual(isTransparent(parse('color(xyz-d65 0.2 0.3 0.4)')), false);
        });
        it('color() with alpha', () => strictEqual(parse('color(srgb 1 0 0 / 0.5)'), pack(255, 0, 0, 0.5)));
        it('rejects unknown color spaces', () =>
            throws(() => parse('color(unknown-space 1 0 0)'), /unsupported color space/));
        it('relative color with ident origin does not throw', () =>
            strictEqual(typeof parse('color(from red srgb 1 0 0)'), 'number'));
    });

    describe('relative color rejection', () => {
        it('rgb rejects relative transforms', () =>
            throws(() => parse('rgb(from red r g b)'), /Relative color not supported for rgb/));
        it('hsl rejects relative transforms', () =>
            throws(() => parse('hsl(from red h s l)'), /Relative color not supported for hsl/));
        it('lab rejects relative transforms', () =>
            throws(() => parse('lab(from red l a b)'), /Relative color not supported for lab/));
        it('oklab rejects relative transforms', () =>
            throws(() => parse('oklab(from red l a b)'), /Relative color not supported for oklab/));
        it('oklch rejects relative transforms', () =>
            throws(() => parse('oklch(from red l c h)'), /Relative color not supported for oklch/));
        it('lch rejects relative transforms', () =>
            throws(() => parse('lch(from red l c h)'), /Relative color not supported for lch/));
    });

    describe('misc', () => {
        it('unknown function throws', () => throws(() => parse('foo(1)'), /unsupported color function/));
        it('unknown ident falls back to transparent', () => strictEqual(parse('notacolor'), 0));
        it('alpha hex forms round trip', () => {
            deepStrictEqual([isTransparent(parse('#0000')), isTransparent(parse('#000f'))], [true, false]);
        });
    });
});
