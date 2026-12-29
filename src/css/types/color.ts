import { CSSValue, isIdentToken, nonFunctionArgSeparator, Parser } from '../syntax/parser';
import { HashToken, TokenType } from '../syntax/tokenizer';
import { evaluateCalc } from './safe-eval';
import { ITypeDescriptor } from '../type-descriptor';
import { Context } from '../../core/context';
import { at } from '../../core/util';
import { RGB3, RGBA4 } from './color-math';
import { rgb2rgbLinear, rgbLinear2xyz, srgbFromXYZ, srgbLinearFromXYZ } from './color-spaces/srgb';
import {
    packSrgbLinear,
    packSrgb,
    packHSL,
    packLch,
    packOkLch,
    packOkLab,
    packLab,
    isRelativeTransform,
    pack,
    colorChannel,
    colorAlpha,
    rgbChannels,
    rgbaToXyz,
    packViaXyz,
    xyz50ToXYZ,
    rgbToXyz,
    hslToXyz,
    labToXyz,
    lchToXyz,
    oklabToXyz,
    oklchToXyz,
    xyzFromXYZ,
    xyz50FromXYZ
} from './color-utilities';
import { p3ToXYZ, p3FromXYZ } from './color-spaces/p3';
import { a98FromXYZ, a98ToXYZ } from './color-spaces/a98';
import { proPhotoToXYZ, proPhotoFromXYZ } from './color-spaces/pro-photo';
import { rec2020ToXYZ, rec2020FromXYZ } from './color-spaces/rec2020';
import { colorMix } from './functions/color-mix';

export type Color = number;

export const color: ITypeDescriptor<Color> = {
    name: 'color',
    parse: (context: Context, value: CSSValue): Color => {
        if (value.type === TokenType.FUNCTION) {
            const colorFunction = COLOR_FUNCTIONS.get(value.name)?.parse;
            if (!colorFunction) {
                throw new Error(`Attempting to parse an unsupported color function "${value.name}"`);
            }
            return colorFunction(context, value.values);
        }

        if (value.type === TokenType.HASH_TOKEN) {
            const [r, g, b, a] = hash2rgb(value);
            return pack(r, g, b, a);
        }

        if (value.type === TokenType.IDENT_TOKEN) {
            const namedColor = COLORS[value.value.toUpperCase()];
            if (typeof namedColor !== 'undefined') {
                return namedColor;
            }
        }

        return TRANSPARENT_COLOR;
    }
};

const hash2rgb = ({ value }: HashToken): RGBA4 => {
    const n = value.length;
    if (n === 3 || n === 4) {
        // Replicate the nibble, e.g. #abc becomes #aabbcc.
        return [
            parseInt(value.charAt(0), 16) * 17,
            parseInt(value.charAt(1), 16) * 17,
            parseInt(value.charAt(2), 16) * 17,
            n === 4 ? parseInt(value.charAt(3), 16) / 15 : 1
        ];
    }
    if (n === 6 || n === 8) {
        return [
            parseInt(value.slice(0, 2), 16),
            parseInt(value.slice(2, 4), 16),
            parseInt(value.slice(4, 6), 16),
            n === 8 ? parseInt(value.slice(6), 16) / 255 : 1
        ];
    }
    return [0, 0, 0, 1];
};

const rgb = (_context: Context, args: CSSValue[]): number => {
    const channels = rgbChannels(args);
    return channels ? pack(...channels) : TRANSPARENT_COLOR;
};

const unsupportedSpace = (name: string) =>
    new Error(`Attempting to parse an unsupported color space "${name}" for color() function`);

// Keep the origin's alpha and full-precision channels through conversion.
// In particular, converting named colors to synthetic CSS tokens would
// otherwise require parsing the same color a second time.
const originToXyz = (context: Context, token: CSSValue): RGBA4 => {
    if (token.type === TokenType.HASH_TOKEN) return rgbaToXyz(hash2rgb(token));
    if (isIdentToken(token)) {
        const value = COLORS[token.value.toUpperCase()];
        if (value !== undefined)
            return rgbaToXyz([value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, (value & 255) / 255]);
    }
    if (token.type === TokenType.FUNCTION && token.values.length) {
        const convert = COLOR_FUNCTIONS.get(token.name)?.toXyz;
        if (!convert) throw unsupportedSpace(token.name);
        return convert(context, token.values);
    }
    throw new Error("Attempting to use unknown color in relative color 'from'");
};

const relativeChannel = (origin: RGBA4, token: CSSValue): number => {
    if (token.type === TokenType.NUMBER_TOKEN || token.type === TokenType.PERCENTAGE_TOKEN) return colorChannel(token);
    if (isIdentToken(token)) {
        switch (token.value) {
            case 'r':
            case 'x':
                return origin[0];
            case 'g':
            case 'y':
                return origin[1];
            case 'b':
            case 'z':
                return origin[2];
            case 'alpha':
                return origin[3];
            case 'none':
                return 0;
        }
    }
    if (
        (token.type === TokenType.FUNCTION && token.name === 'calc') ||
        (token.type === TokenType.LEFT_PARENTHESIS_TOKEN && 'values' in token)
    ) {
        return evaluateCalc(token.values, origin, relativeChannel);
    }
    throw new Error('Invalid relative color in color() function');
};

// Resolve absolute and relative channels once. Most colors can be packed
// immediately. Interpolation also needs their unclipped XYZ coordinates.
export const parseColorFunction = (
    context: Context,
    args: CSSValue[],
    onXyz?: (xyz: RGB3, alpha: number) => void
): Color => {
    const tokens = args.filter(nonFunctionArgSeparator);
    const relative = isRelativeTransform(tokens);
    const start = relative ? 2 : 0;
    const space = tokens[start];
    const name = space && isIdentToken(space) ? space.value : 'unknown';
    const target = COLOR_SPACES.get(name);
    const slash = tokens[start + 4];
    const alpha = slash?.type === TokenType.DELIM_TOKEN && slash.value === '/' ? tokens[start + 5] : undefined;

    if (!relative) {
        if (!target) throw unsupportedSpace(name);
        return packProfile(
            target,
            [colorChannel(at(tokens, 1)), colorChannel(at(tokens, 2)), colorChannel(at(tokens, 3)), colorAlpha(alpha)],
            onXyz
        );
    }
    const xyz = originToXyz(context, at(tokens, 1));
    if (name === 'unknown') throw new Error("Attempting to use unknown colorspace in relative color 'to'");
    if (!target) throw unsupportedSpace(name);
    const origin = target.fromXyz(xyz);
    return packProfile(
        target,
        [
            relativeChannel(origin, at(tokens, 3)),
            relativeChannel(origin, at(tokens, 4)),
            relativeChannel(origin, at(tokens, 5)),
            alpha ? relativeChannel(origin, alpha) : origin[3]
        ],
        onXyz
    );
};

interface ColorSpace {
    toXyz: (value: RGB3) => RGB3;
    pack?: (value: RGBA4) => Color;
    fromXyz: (value: RGBA4) => RGBA4;
}

interface ColorFunction {
    parse: (context: Context, args: CSSValue[]) => Color;
    toXyz?: (context: Context, args: CSSValue[]) => RGBA4;
}

const packProfile = (space: ColorSpace, value: RGBA4, onXyz?: (xyz: RGB3, alpha: number) => void): Color => {
    // Avoid rounding a half-integer through two inverse matrices for sRGB.
    if (space.pack && !onXyz) return space.pack(value);
    const xyz = space.toXyz([value[0], value[1], value[2]]);
    onXyz?.(xyz, value[3]);
    return space.pack ? space.pack(value) : packViaXyz(xyz, value[3]);
};

const xyzSpace: ColorSpace = { toXyz: (xyz) => xyz, fromXyz: xyzFromXYZ };
const COLOR_SPACES = new Map<string, ColorSpace>([
    ['srgb', { pack: packSrgb, toXyz: (rgb) => rgbLinear2xyz(rgb2rgbLinear(rgb)), fromXyz: srgbFromXYZ }],
    ['srgb-linear', { pack: packSrgbLinear, toXyz: rgbLinear2xyz, fromXyz: srgbLinearFromXYZ }],
    ['display-p3', { toXyz: p3ToXYZ, fromXyz: p3FromXYZ }],
    ['a98-rgb', { toXyz: a98ToXYZ, fromXyz: a98FromXYZ }],
    ['prophoto-rgb', { toXyz: proPhotoToXYZ, fromXyz: proPhotoFromXYZ }],
    ['xyz', xyzSpace],
    ['xyz-d50', { toXyz: xyz50ToXYZ, fromXyz: xyz50FromXYZ }],
    ['xyz-d65', xyzSpace],
    ['rec2020', { toXyz: rec2020ToXYZ, fromXyz: rec2020FromXYZ }]
]);

const hslFunction: ColorFunction = { parse: packHSL, toXyz: hslToXyz };
const rgbFunction: ColorFunction = { parse: rgb, toXyz: rgbToXyz };
const COLOR_FUNCTIONS = new Map<string, ColorFunction>([
    ['hsl', hslFunction],
    ['hsla', hslFunction],
    ['rgb', rgbFunction],
    ['rgba', rgbFunction],
    ['lch', { parse: packLch, toXyz: lchToXyz }],
    ['oklch', { parse: packOkLch, toXyz: oklchToXyz }],
    ['oklab', { parse: packOkLab, toXyz: oklabToXyz }],
    ['lab', { parse: packLab, toXyz: labToXyz }],
    ['color', { parse: parseColorFunction }],
    ['color-mix', { parse: colorMix }]
]);

export const parseColor = (context: Context, value: string): Color =>
    color.parse(context, Parser.create(value).parseComponentValue());

export const TRANSPARENT_COLOR: Color = 0x00000000;

export const COLORS: { [key: string]: Color } = {
    ALICEBLUE: 0xf0f8ffff,
    ANTIQUEWHITE: 0xfaebd7ff,
    AQUA: 0x00ffffff,
    AQUAMARINE: 0x7fffd4ff,
    AZURE: 0xf0ffffff,
    BEIGE: 0xf5f5dcff,
    BISQUE: 0xffe4c4ff,
    BLACK: 0x000000ff,
    BLANCHEDALMOND: 0xffebcdff,
    BLUE: 0x0000ffff,
    BLUEVIOLET: 0x8a2be2ff,
    BROWN: 0xa52a2aff,
    BURLYWOOD: 0xdeb887ff,
    CADETBLUE: 0x5f9ea0ff,
    CHARTREUSE: 0x7fff00ff,
    CHOCOLATE: 0xd2691eff,
    CORAL: 0xff7f50ff,
    CORNFLOWERBLUE: 0x6495edff,
    CORNSILK: 0xfff8dcff,
    CRIMSON: 0xdc143cff,
    CYAN: 0x00ffffff,
    DARKBLUE: 0x00008bff,
    DARKCYAN: 0x008b8bff,
    DARKGOLDENROD: 0xb8860bff,
    DARKGRAY: 0xa9a9a9ff,
    DARKGREEN: 0x006400ff,
    DARKGREY: 0xa9a9a9ff,
    DARKKHAKI: 0xbdb76bff,
    DARKMAGENTA: 0x8b008bff,
    DARKOLIVEGREEN: 0x556b2fff,
    DARKORANGE: 0xff8c00ff,
    DARKORCHID: 0x9932ccff,
    DARKRED: 0x8b0000ff,
    DARKSALMON: 0xe9967aff,
    DARKSEAGREEN: 0x8fbc8fff,
    DARKSLATEBLUE: 0x483d8bff,
    DARKSLATEGRAY: 0x2f4f4fff,
    DARKSLATEGREY: 0x2f4f4fff,
    DARKTURQUOISE: 0x00ced1ff,
    DARKVIOLET: 0x9400d3ff,
    DEEPPINK: 0xff1493ff,
    DEEPSKYBLUE: 0x00bfffff,
    DIMGRAY: 0x696969ff,
    DIMGREY: 0x696969ff,
    DODGERBLUE: 0x1e90ffff,
    FIREBRICK: 0xb22222ff,
    FLORALWHITE: 0xfffaf0ff,
    FORESTGREEN: 0x228b22ff,
    FUCHSIA: 0xff00ffff,
    GAINSBORO: 0xdcdcdcff,
    GHOSTWHITE: 0xf8f8ffff,
    GOLD: 0xffd700ff,
    GOLDENROD: 0xdaa520ff,
    GRAY: 0x808080ff,
    GREEN: 0x008000ff,
    GREENYELLOW: 0xadff2fff,
    GREY: 0x808080ff,
    HONEYDEW: 0xf0fff0ff,
    HOTPINK: 0xff69b4ff,
    INDIANRED: 0xcd5c5cff,
    INDIGO: 0x4b0082ff,
    IVORY: 0xfffff0ff,
    KHAKI: 0xf0e68cff,
    LAVENDER: 0xe6e6faff,
    LAVENDERBLUSH: 0xfff0f5ff,
    LAWNGREEN: 0x7cfc00ff,
    LEMONCHIFFON: 0xfffacdff,
    LIGHTBLUE: 0xadd8e6ff,
    LIGHTCORAL: 0xf08080ff,
    LIGHTCYAN: 0xe0ffffff,
    LIGHTGOLDENRODYELLOW: 0xfafad2ff,
    LIGHTGRAY: 0xd3d3d3ff,
    LIGHTGREEN: 0x90ee90ff,
    LIGHTGREY: 0xd3d3d3ff,
    LIGHTPINK: 0xffb6c1ff,
    LIGHTSALMON: 0xffa07aff,
    LIGHTSEAGREEN: 0x20b2aaff,
    LIGHTSKYBLUE: 0x87cefaff,
    LIGHTSLATEGRAY: 0x778899ff,
    LIGHTSLATEGREY: 0x778899ff,
    LIGHTSTEELBLUE: 0xb0c4deff,
    LIGHTYELLOW: 0xffffe0ff,
    LIME: 0x00ff00ff,
    LIMEGREEN: 0x32cd32ff,
    LINEN: 0xfaf0e6ff,
    MAGENTA: 0xff00ffff,
    MAROON: 0x800000ff,
    MEDIUMAQUAMARINE: 0x66cdaaff,
    MEDIUMBLUE: 0x0000cdff,
    MEDIUMORCHID: 0xba55d3ff,
    MEDIUMPURPLE: 0x9370dbff,
    MEDIUMSEAGREEN: 0x3cb371ff,
    MEDIUMSLATEBLUE: 0x7b68eeff,
    MEDIUMSPRINGGREEN: 0x00fa9aff,
    MEDIUMTURQUOISE: 0x48d1ccff,
    MEDIUMVIOLETRED: 0xc71585ff,
    MIDNIGHTBLUE: 0x191970ff,
    MINTCREAM: 0xf5fffaff,
    MISTYROSE: 0xffe4e1ff,
    MOCCASIN: 0xffe4b5ff,
    NAVAJOWHITE: 0xffdeadff,
    NAVY: 0x000080ff,
    OLDLACE: 0xfdf5e6ff,
    OLIVE: 0x808000ff,
    OLIVEDRAB: 0x6b8e23ff,
    ORANGE: 0xffa500ff,
    ORANGERED: 0xff4500ff,
    ORCHID: 0xda70d6ff,
    PALEGOLDENROD: 0xeee8aaff,
    PALEGREEN: 0x98fb98ff,
    PALETURQUOISE: 0xafeeeeff,
    PALEVIOLETRED: 0xdb7093ff,
    PAPAYAWHIP: 0xffefd5ff,
    PEACHPUFF: 0xffdab9ff,
    PERU: 0xcd853fff,
    PINK: 0xffc0cbff,
    PLUM: 0xdda0ddff,
    POWDERBLUE: 0xb0e0e6ff,
    PURPLE: 0x800080ff,
    REBECCAPURPLE: 0x663399ff,
    RED: 0xff0000ff,
    ROSYBROWN: 0xbc8f8fff,
    ROYALBLUE: 0x4169e1ff,
    SADDLEBROWN: 0x8b4513ff,
    SALMON: 0xfa8072ff,
    SANDYBROWN: 0xf4a460ff,
    SEAGREEN: 0x2e8b57ff,
    SEASHELL: 0xfff5eeff,
    SIENNA: 0xa0522dff,
    SILVER: 0xc0c0c0ff,
    SKYBLUE: 0x87ceebff,
    SLATEBLUE: 0x6a5acdff,
    SLATEGRAY: 0x708090ff,
    SLATEGREY: 0x708090ff,
    SNOW: 0xfffafaff,
    SPRINGGREEN: 0x00ff7fff,
    STEELBLUE: 0x4682b4ff,
    TAN: 0xd2b48cff,
    TEAL: 0x008080ff,
    THISTLE: 0xd8bfd8ff,
    TOMATO: 0xff6347ff,
    TRANSPARENT: TRANSPARENT_COLOR,
    TURQUOISE: 0x40e0d0ff,
    VIOLET: 0xee82eeff,
    WHEAT: 0xf5deb3ff,
    WHITE: 0xffffffff,
    WHITESMOKE: 0xf5f5f5ff,
    YELLOW: 0xffff00ff,
    YELLOWGREEN: 0x9acd32ff
};
