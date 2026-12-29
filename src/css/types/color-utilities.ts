import { Context } from '../../core/context';
import { CSSValue, isIdentWithValue, nonFunctionArgSeparator } from '../syntax/parser';
import { rgb2rgbLinear, rgbLinear2xyz, srgbLinear2rgb, xyz2rgbLinear } from './color-spaces/srgb';
import { TokenType } from '../syntax/tokenizer';
import { angle, angleRadians, deg } from './angle';
import { getAbsoluteValue, isLengthPercentage } from './length-percentage';
import { clamp, multiplyMatrices, RGB3, RGBA4 } from './color-math';

type Color = number;

export const isTransparent = (color: Color): boolean => (0xff & color) === 0;

export const asString = (color: Color): string => {
    const alpha = 0xff & color;
    const blue = 0xff & (color >> 8);
    const green = 0xff & (color >> 16);
    const red = 0xff & (color >> 24);
    return alpha < 255 ? `rgba(${red},${green},${blue},${alpha / 255})` : `rgb(${red},${green},${blue})`;
};

export const unpackSrgb = (color: Color): RGB3 => [
    (0xff & (color >> 24)) / 255,
    (0xff & (color >> 16)) / 255,
    (0xff & (color >> 8)) / 255
];

export const pack = (r: number, g: number, b: number, a: number): Color =>
    ((clamp(r, 0, 255) << 24) |
        (clamp(g, 0, 255) << 16) |
        (clamp(b, 0, 255) << 8) |
        (Math.round(clamp(a, 0, 1) * 255) << 0)) >>>
    0;

export const getTokenColorValue = (token: CSSValue, i: number): number => {
    if (token.type === TokenType.NUMBER_TOKEN) {
        return token.number;
    }

    if (token.type === TokenType.PERCENTAGE_TOKEN) {
        const max = i === 3 ? 1 : 255;
        return i === 3 ? (token.number / 100) * max : Math.round((token.number / 100) * max);
    }

    return 0;
};

export const isRelativeTransform = (tokens: CSSValue[]): boolean => {
    const first = tokens[0];
    return (first && first.type === TokenType.IDENT_TOKEN ? first.value : 'unknown') === 'from';
};

// Re-export from color-math to maintain backward compatibility
export { clamp, multiplyMatrices };

// Clamp once, in pack(), after rounding the encoded sRGB channels.
const packUnitRgb = (rgb: RGB3 | RGBA4, alpha: number): Color =>
    pack(Math.round(rgb[0] * 255), Math.round(rgb[1] * 255), Math.round(rgb[2] * 255), alpha);

export const packSrgb = (args: RGBA4): Color => packUnitRgb(args, args[3]);
export const packSrgbLinear = ([r, g, b, a]: RGBA4): Color => packUnitRgb(srgbLinear2rgb([r, g, b]), a);

export const packViaXyz = (xyz: RGB3, alpha: number): Color => packUnitRgb(srgbLinear2rgb(xyz2rgbLinear(xyz)), alpha);

export const packXYZ = ([x, y, z, alpha]: RGBA4): Color => packViaXyz([x, y, z], alpha);

export const packLab = (context: Context, args: CSSValue[]): Color => packXYZ(labToXyz(context, args));
export const packOkLab = (context: Context, args: CSSValue[]): Color => packXYZ(oklabToXyz(context, args));
export const packOkLch = (context: Context, args: CSSValue[]): Color => packXYZ(oklchToXyz(context, args));
export const packLch = (context: Context, args: CSSValue[]): Color => packXYZ(lchToXyz(context, args));

export const extractHslComponents = (context: Context, args: CSSValue[]): RGBA4 => {
    const tokens = args.filter(nonFunctionArgSeparator),
        hue = tokens[0],
        saturation = tokens[1],
        lightness = tokens[2],
        // hsl() accepts both the legacy comma syntax (alpha at index 3) and
        // the modern space/slash syntax (alpha at index 4, after the `/`).
        slash = tokens[3],
        alpha =
            slash !== undefined && slash.type === TokenType.DELIM_TOKEN && slash.value === '/' ? tokens[4] : tokens[3],
        // `none` is a valid hue (CSS Color 4 "missing component") and means 0.
        // Chrome 157+ serializes powerless hues this way, e.g. the computed
        // value of `color-mix(in hsl, #121212 64%, transparent)` is
        // `hsl(none 0% 7.05882% / 0.64)`; passing it to angle.parse threw.
        h =
            hue && !isIdentWithValue(hue, 'none')
                ? (hue.type === TokenType.NUMBER_TOKEN ? deg(hue.number) : angle.parse(context, hue)) / (Math.PI * 2)
                : 0,
        s = saturation !== undefined && isLengthPercentage(saturation) ? saturation.number / 100 : 0,
        l = lightness !== undefined && isLengthPercentage(lightness) ? lightness.number / 100 : 0,
        a = colorAlpha(alpha);
    return [h, s, l, a];
};

export const packHSL = (context: Context, args: CSSValue[]): number => {
    if (isRelativeTransform(args)) {
        throw new Error('Relative color not supported for hsl()');
    }
    const [h, s, l, a] = extractHslComponents(context, args),
        rgb = hsl2rgb([h, s, l]);
    return pack(rgb[0] * 255, rgb[1] * 255, rgb[2] * 255, a);
};

export const colorChannel = (token: CSSValue | undefined, range = 1): number => {
    if (token?.type === TokenType.PERCENTAGE_TOKEN) return (token.number / 100) * range;
    return token?.type === TokenType.NUMBER_TOKEN ? token.number : 0;
};

// An omitted alpha is opaque. Explicit "none" is a missing channel,
// which resolves to zero when painting a standalone color.
export const colorAlpha = (alpha?: CSSValue): number => {
    if (!alpha) return 1;
    if (isIdentWithValue(alpha, 'none')) return 0;
    return isLengthPercentage(alpha) ? getAbsoluteValue(alpha, 1) : 1;
};

const hueDegrees = (token?: CSSValue): number => {
    if (token?.type === TokenType.NUMBER_TOKEN) return token.number;
    if (token?.type !== TokenType.DIMENSION_TOKEN) return 0;
    if (token.unit === 'deg') return token.number;
    return ((angleRadians(token) ?? 0) * 180) / Math.PI;
};

// CSS Color 4 gives each space its own percentage reference ranges.
// Use the same unquantized channels for solid colors, gradients and XYZ.
// https://drafts.csswg.org/css-color-4/#lab-colors
const labChannels = (args: CSSValue[], space: 'lab' | 'lch' | 'oklab' | 'oklch'): RGBA4 => {
    const tokens = args.filter(nonFunctionArgSeparator);
    if (isRelativeTransform(tokens)) throw new Error(`Relative color not supported for ${space}()`);
    const ok = space === 'oklab' || space === 'oklch';
    const polar = space === 'lch' || space === 'oklch';
    const alpha = tokens[4];
    return [
        colorChannel(tokens[0], ok ? 1 : 100),
        colorChannel(tokens[1], ok ? 0.4 : polar ? 150 : 125),
        polar ? hueDegrees(tokens[2]) : colorChannel(tokens[2], ok ? 0.4 : 125),
        colorAlpha(alpha)
    ];
};

export const extractLabComponents = (args: CSSValue[]): RGBA4 => labChannels(args, 'lab');
export const extractLchComponents = (args: CSSValue[]): RGBA4 => labChannels(args, 'lch');
export const extractOkLabComponents = (args: CSSValue[]): RGBA4 => labChannels(args, 'oklab');
export const extractOkLchComponents = (args: CSSValue[]): RGBA4 => labChannels(args, 'oklch');

/**
 * Convert D65 to D50
 *
 * @param xyz
 */
export const d65toD50 = (xyz: [number, number, number]): [number, number, number] => {
    return multiplyMatrices(
        [
            1.0479297925449969, 0.022946870601609652, -0.05019226628920524, 0.02962780877005599, 0.9904344267538799,
            -0.017073799063418826, -0.009243040646204504, 0.015055191490298152, 0.7518742814281371
        ],
        xyz
    );
};

/**
 * Convert D50 to D65
 *
 * @param xyz
 */
export const d50toD65 = (xyz: [number, number, number]): [number, number, number] => {
    return multiplyMatrices(
        [
            0.955473421488075, -0.02309845494876471, 0.06325924320057072, -0.0283697093338637, 1.0099953980813041,
            0.021041441191917323, 0.012314014864481998, -0.020507649298898964, 1.330365926242124
        ],
        xyz
    );
};

export const hue2rgb = (t1: number, t2: number, hue: number): number => {
    if (hue < 0) {
        hue += 1;
    }
    if (hue >= 1) {
        hue -= 1;
    }

    if (hue < 1 / 6) {
        return (t2 - t1) * hue * 6 + t1;
    } else if (hue < 1 / 2) {
        return t2;
    } else if (hue < 2 / 3) {
        return (t2 - t1) * 6 * (2 / 3 - hue) + t1;
    } else {
        return t1;
    }
};

/** Gamma sRGB (0..1) → HSL with hue in turns (0..1), matching hsl2rgb input. */
export const rgbToHslTurns = (rgb: RGB3): RGB3 => {
    const r = rgb[0],
        g = rgb[1],
        b = rgb[2];
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    const l = (max + min) / 2;
    if (max === min) {
        return [0, 0, l];
    }
    const d = max - min;
    const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    let h: number;
    if (max === r) {
        h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    } else if (max === g) {
        h = ((b - r) / d + 2) / 6;
    } else {
        h = ((r - g) / d + 4) / 6;
    }
    return [h, s, l];
};

export const hsl2rgb = ([h, s, l]: [number, number, number]): [number, number, number] => {
    // Achromatic: return the 0..1 grey like every other branch — callers
    // scale by 255. (Returning l*255 here double-scaled the channels.)
    if (s === 0) {
        return [l, l, l];
    }
    const t2 = l <= 0.5 ? l * (s + 1) : l + s - l * s,
        t1 = l * 2 - t2,
        r = hue2rgb(t1, t2, h + 1 / 3),
        g = hue2rgb(t1, t2, h),
        b = hue2rgb(t1, t2, h - 1 / 3);

    return [r, g, b];
};

/**
 * Convert lch to OKLab
 *
 * @param l
 * @param c
 * @param h
 */
export const lch2lab = ([l, c, h]: [number, number, number]): [number, number, number] => {
    if (c < 0) {
        c = 0;
    }
    if (isNaN(h)) {
        h = 0;
    }
    return [l, c * Math.cos((h * Math.PI) / 180), c * Math.sin((h * Math.PI) / 180)];
};

/**
 * Convert OKLab to XYZ relative to D65
 *
 * @param lab
 */
export const oklab2xyz = (lab: [number, number, number]): [number, number, number] => {
    const LMSg = multiplyMatrices(
            [
                1, 0.3963377773761749, 0.2158037573099136, 1, -0.1055613458156586, -0.0638541728258133, 1,
                -0.0894841775298119, -1.2914855480194092
            ],
            lab
        ),
        LMS: RGB3 = [LMSg[0] ** 3, LMSg[1] ** 3, LMSg[2] ** 3];

    return multiplyMatrices(
        [
            1.2268798758459243, -0.5578149944602171, 0.2813910456659647, -0.0405757452148008, 1.112286803280317,
            -0.0717110580655164, -0.0763729366746601, -0.4214933324022432, 1.5869240198367816
        ],
        LMS
    );
};

/**
 * Convert Lab to D50-adapted XYZ
 *
 * @param lab
 */
export const lab2xyz = (lab: [number, number, number]): [number, number, number] => {
    const fy = (lab[0] + 16) / 116,
        fx = lab[1] / 500 + fy,
        fz = fy - lab[2] / 200,
        k = 24389 / 27,
        e = 24 / 116,
        xyz: RGB3 = [
            ((fx > e ? fx ** 3 : (116 * fx - 16) / k) * 0.3457) / 0.3585,
            lab[0] > 8 ? fy ** 3 : lab[0] / k,
            ((fz > e ? fz ** 3 : (116 * fz - 16) / k) * (1.0 - 0.3457 - 0.3585)) / 0.3585
        ];

    return d50toD65([xyz[0], xyz[1], xyz[2]]);
};

// Legacy rgba(r,g,b,a) and modern rgb(r g b / a) share the same
// channels whether painted directly or used as a relative color origin.
export const rgbChannels = (args: CSSValue[]): RGBA4 | undefined => {
    const tokens = args.filter(nonFunctionArgSeparator);
    if (isRelativeTransform(tokens)) throw new Error('Relative color not supported for rgb()');
    const [r, g, b, fourth, fifth] = tokens;
    if (!r || !g || !b || tokens.length > 5) return;
    if (fifth && !(fourth?.type === TokenType.DELIM_TOKEN && fourth.value === '/')) return;
    const alpha = fifth ?? fourth;
    return [
        getTokenColorValue(r, 0),
        getTokenColorValue(g, 1),
        getTokenColorValue(b, 2),
        alpha ? getTokenColorValue(alpha, 3) : 1
    ];
};

export const rgbaToXyz = ([r, g, b, alpha]: RGBA4): RGBA4 => {
    const [x, y, z] = rgbLinear2xyz(rgb2rgbLinear([r / 255, g / 255, b / 255]));
    return [x, y, z, alpha];
};

export const rgbToXyz = (_context: Context, args: CSSValue[]): RGBA4 => {
    const channels = rgbChannels(args);
    return channels ? rgbaToXyz(channels) : [0, 0, 0, 1];
};

/**
 * HSL to XYZ
 *
 * @param context
 * @param args
 */
export const hslToXyz = (context: Context, args: CSSValue[]): [number, number, number, number] => {
    const [h, s, l, a] = extractHslComponents(context, args),
        rgb_linear = rgb2rgbLinear(hsl2rgb([h, s, l])),
        [x, y, z] = rgbLinear2xyz([rgb_linear[0], rgb_linear[1], rgb_linear[2]]);

    return [x, y, z, a];
};

/**
 * LAB to XYZ
 *
 * @param _context
 * @param args
 */
export const labToXyz = (_context: Context, args: CSSValue[]): [number, number, number, number] => {
    const [l, a, b, alpha] = extractLabComponents(args),
        [x, y, z] = lab2xyz([l, a, b]);
    return [x, y, z, alpha];
};

/**
 * LCH to XYZ
 *
 * @param _context
 * @param args
 */
export const lchToXyz = (_context: Context, args: CSSValue[]): [number, number, number, number] => {
    const [l, c, h, alpha] = extractLchComponents(args),
        [x, y, z] = lab2xyz(lch2lab([l, c, h]));
    return [x, y, z, alpha];
};

/**
 * OKLch to XYZ
 *
 * @param _context
 * @param args
 */
export const oklchToXyz = (_context: Context, args: CSSValue[]): [number, number, number, number] => {
    const [l, c, h, alpha] = extractOkLchComponents(args),
        [x, y, z] = oklab2xyz(lch2lab([l, c, h]));
    return [x, y, z, alpha];
};

/**
 * OKLab to XYZ
 *
 * @param _context
 * @param args
 */
export const oklabToXyz = (_context: Context, args: CSSValue[]): [number, number, number, number] => {
    const [l, a, b, alpha] = extractOkLabComponents(args),
        [x, y, z] = oklab2xyz([l, a, b]);
    return [x, y, z, alpha];
};

/**
 * XYZ-50 to XYZ
 *
 * @param args
 */
export const xyz50ToXYZ = (args: RGBA4 | RGB3): RGB3 => {
    return d50toD65([args[0], args[1], args[2]]);
};

/**
 * Does nothing, required for SUPPORTED_COLOR_SPACES_FROM_XYZ in the _color() function
 *
 * @param args
 */
export const xyzFromXYZ = (args: [number, number, number, number]): [number, number, number, number] => {
    return args;
};

/**
 * XYZ-65 to XYZ-50
 *
 * @param args
 */
export const xyz50FromXYZ = (args: [number, number, number, number]): [number, number, number, number] => {
    const [x, y, z] = d65toD50([args[0], args[1], args[2]]);
    return [x, y, z, args[3]];
};

/**
 * Convert XYZ to SRGB and Pack
 *
 * @param args
 */
export const convertXyz = (args: RGBA4): number => {
    return packXYZ([args[0], args[1], args[2], args[3]]);
};

/**
 * Convert XYZ-50 to SRGB and Pack
 *
 * @param args
 */
export const convertXyz50 = (args: RGBA4): number => {
    const xyz = xyz50ToXYZ([args[0], args[1], args[2]]);
    return packXYZ([xyz[0], xyz[1], xyz[2], args[3]]);
};
