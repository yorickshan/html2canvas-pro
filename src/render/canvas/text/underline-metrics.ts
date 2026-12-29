import type { CSSParsedDeclaration } from '../../../css';
import { FEATURES } from '../../../core/features';
import { isGecko, isWebKit } from '../../../core/paint-model';
import { geckoCanvasSize } from '../font-utils';

// OpenType 'post' underline metrics in a 2048-unit em, followed by the
// normalized OS/2 typo descents. Liberation faces match the advances of
// the original fonts but use different offsets, especially in bold.
export const ARIAL = {
    position: 217,
    regular: 67,
    bold: 2,
    thickness: 150,
    boldThickness: 215,
    descent: 431 / 1922,
    boldDescent: 431 / 1922
};
export const TIMES = {
    position: 223,
    regular: 123,
    bold: 28,
    thickness: 100,
    boldThickness: 195,
    descent: 442 / 1862,
    boldDescent: 442 / 1829
};
const COURIER = {
    position: 477,
    regular: 393,
    bold: 272,
    thickness: 84,
    boldThickness: 205,
    descent: 386 / 1641,
    boldDescent: 428 / 1725
};
type Face = typeof ARIAL;

const PINGFANG = /^'?pingfang /i;
const VERDANA = /^'?verdana'?$/i;
const SYSTEM = /^(system-ui|-apple-system)$/i;
const MENLO = /^'?menlo'?$/i;
const MONACO = /^'?monaco'?$/i;

// A hinted half-em underscore can also belong to a deep CJK fallback
// such as WenQuanYi Zen Hei (a 1024-unit em).
const CJK_GAP = 230 / 1024;

const matchesZenHei = (ascent: number, descent: number, size: number) =>
    ascent === Math.ceil((size * 986) / 1024) && descent === Math.ceil((size * 304) / 1024);

export const ruleFont = (family: string | undefined, substitutes = true) => {
    if (!family) return;
    if (/^'?arial'?$/i.test(family)) return ARIAL;
    if (/^'?times new roman'?$/i.test(family)) return TIMES;
    if (/^'?courier new'?$/i.test(family)) return COURIER;
    if (substitutes) {
        if (/^'?liberation sans'?$/i.test(family)) return ARIAL;
        if (/^'?liberation serif'?$/i.test(family)) return TIMES;
        if (/^'?liberation mono'?$/i.test(family)) return COURIER;
    }
};

// The first specified family may be missing. A matching advance and
// font box provide a fallback without requesting a new font or DOM node.
export const matchingSubstitute = (size: number, width: number, height: number): Face | undefined => {
    if (height > size * 1.18) return;
    if (Math.abs(width - (size * 1139) / 2048) < 1 / 64) return ARIAL;
    if (Math.abs(width - size / 2) < 1 / 64) return TIMES;
};

export type UnderlineProbe = { snapped: boolean; substitute?: Face };

// Canvas has no intrinsic underline position. Prefer a matching 'post'
// table and only use the descent for a compatible fallback font box.
export const fontUnderline = (
    styles: CSSParsedDeclaration,
    size: number,
    height: number,
    ascent: number,
    probe?: UnderlineProbe,
    fallback = size * 0.075
): number => {
    const family = styles.fontFamily[0] ?? '';
    const webkit = isWebKit();
    const hinted = webkit ? FEATURES.WEBKIT_SKIA : !!probe?.snapped;
    const descent = height - ascent;
    let font = ruleFont(family, hinted) ?? probe?.substitute;
    if (webkit && hinted && !font) {
        if (/^'?helvetica'?$/i.test(family)) font = ARIAL;
        else if (/^'?times'?$/i.test(family)) font = TIMES;
    }
    if (font) {
        const position = hinted ? (styles.fontWeight >= 600 ? font.bold : font.regular) : font.position;
        return (size * position) / 2048;
    }
    if (hinted) {
        if (descent > size / 4 && height > size * 1.18) return size * CJK_GAP;
    } else {
        if (SYSTEM.test(family)) return (size * 310) / 2048;
        if (VERDANA.test(family)) return (size * (styles.fontWeight >= 600 ? 139 : 180)) / 2048;
        if (MONACO.test(family)) return (size * 77) / 2048;
        if (MENLO.test(family)) return (size * 130) / 2048;
        if (PINGFANG.test(family) && descent > size / 4) {
            // CoreText synthesizes the position from the rounded descent
            // for PingFang SC, TC and HK, across regular and bold faces.
            return webkit ? Math.ceil(descent) * 0.4723 : isGecko() ? 0 : size / 6;
        }
    }
    return fallback;
};

export function geckoThickness(
    font: Face | undefined,
    styles: CSSParsedDeclaration,
    size: number,
    ascent: number,
    snapped: boolean
): number {
    const bold = styles.fontWeight >= 600;
    if (font) return (size * (bold ? font.boldThickness : font.thickness)) / 2048;
    if (!snapped) {
        const family = styles.fontFamily[0] ?? '';
        if (SYSTEM.test(family)) return (size * 120) / 2048;
        if (VERDANA.test(family)) return (size * (bold ? 211 : 120)) / 2048;
        if (ascent > size && PINGFANG.test(family)) return 1;
    }
    return size / 20;
}

export type FontRule = { offset: number; thickness: number };

type RuleUnits = [thickness: number, offset: number];

// SF's MVAR table uses the same stroke for both rules and distinct
// offsets. Its weight axis runs from 1 to 1000 with a default of 400.
// Allow the half-step error of Gecko's seven-bit Canvas font size.
function systemUnits(styles: CSSParsedDeclaration, metrics: TextMetrics, strike: boolean): RuleUnits | undefined {
    const top = (styles.fontSize.number * 100) / 2048;
    if (!(Math.abs(-metrics.actualBoundingBoxAscent - top) <= top / 128)) return;
    const weight = styles.fontWeight;
    const heavy = weight > 400;
    const delta = (weight - 400) / (heavy ? 600 : 399);
    const offset = strike ? 620 + delta * (heavy ? 80 : 50) : 310 - delta * (heavy ? 60 : 40);
    return [120 + delta * (heavy ? 140 : 82), offset];
}

// OS/2 yStrikeoutSize and yStrikeoutPosition, in a 2048-unit em.
// The line is often a different weight from the 'post' underline.
function strikeUnits(family: string, bold: boolean): RuleUnits | undefined {
    if (ruleFont(family, false) || MENLO.test(family) || /^'?arial narrow'?$/i.test(family)) return [102, 530];
    if (VERDANA.test(family)) return bold ? [211, 773] : [120, 679];
    if (MONACO.test(family)) return [50, 250];
    if (/^'?georgia'?$/i.test(family)) return bold ? [122, 618] : [101, 594];
    if (/^'?tahoma'?$/i.test(family)) return [bold ? 201 : 130, 689];
    if (/^'?trebuchet ms'?$/i.test(family)) return [bold ? 200 : 127, 530];
    if (/^'?helvetica'?$/i.test(family)) return [102, 512];
    if (/^'?times'?$/i.test(family)) return [80, 530];
}

export function geckoAutomaticStrike(styles: CSSParsedDeclaration, metrics: TextMetrics, snapped: boolean): FontRule {
    const size = styles.fontSize.number;
    const scale = size / 2048;
    const family = styles.fontFamily[0] ?? '';
    const bold = styles.fontWeight >= 600;
    if (snapped) {
        // FreeType centres the rounded stroke on the original line.
        // Liberation Serif Regular has a lower strike than its bold face.
        const serif = !bold && ruleFont(family) === TIMES;
        const raw = (serif ? 100 : 102) * scale;
        const thickness = Math.max(1, Math.round(raw));
        return { thickness, offset: Math.round((serif ? 420 : 530) * scale + (thickness - raw) / 2) };
    }
    const units = SYSTEM.test(family) ? systemUnits(styles, metrics, true) : strikeUnits(family, bold);
    if (!units) return { thickness: Math.max(1, Math.floor(scale * 102)), offset: Math.round(size / 4) };
    const raw = units[0] * scale;
    const position = units[1] * scale;
    // CoreText keeps fractional metrics. Gecko floors the paint width
    // but uses the rounded default width to centre the stroke.
    const thickness = Math.max(1, Math.floor(raw));
    return { thickness, offset: Math.round(position + (thickness - Math.max(1, Math.round(raw))) / 2) };
}

// Resolve once per font, before snapping the signed offset and stroke
// independently. The automatic position stays inside the descent, with
// a minimum gap of 1/16 em. A CSS offset bypasses that minimum.
export function geckoAutomaticRule(
    styles: CSSParsedDeclaration,
    metrics: TextMetrics,
    snapped: boolean,
    low?: FontRule
): FontRule {
    const size = styles.fontSize.number;
    const family = styles.fontFamily[0] ?? '';
    const font = ruleFont(family, snapped);
    const ascent = metrics.fontBoundingBoxAscent;
    let descent = metrics.fontBoundingBoxDescent;
    let thickness = geckoThickness(font, styles, size, ascent, snapped);
    let offset = size / 10;
    if (font || !snapped) offset = fontUnderline(styles, size, ascent + descent, ascent, { snapped }, offset);
    if (!font) {
        if (snapped) {
            // Match both hinted hhea edges of WenQuanYi before using its
            // post table. A half-em advance also occurs in Latin faces.
            if (
                matchesZenHei(ascent, descent, size) ||
                (!Number.isInteger(size) && matchesZenHei(ascent, descent, geckoCanvasSize(size)))
            ) {
                offset = size * CJK_GAP;
                thickness = (size * 51) / 1024;
                descent = Math.ceil((size * 304) / 1024);
            } else if (low && low.offset === -metrics.actualBoundingBoxAscent) return low;
        } else {
            const top = -metrics.actualBoundingBoxAscent;
            const bottom = metrics.actualBoundingBoxDescent;
            // On CoreText the underscore follows the rule in Georgia and
            // Tahoma. Times and Helvetica also have identifiable outlines.
            // The descent check rejects a glyph from a fallback face.
            const standard =
                descent <= Math.ceil(size / 4) &&
                ((top === (size * 155) / 2048 && bottom === size / 8) ||
                    (top === (size * 136) / 2048 && bottom === (size * 275) / 2048));
            if (
                (standard || /^'?(georgia|tahoma)'?$/i.test(family)) &&
                top >= size / 16 &&
                bottom > top &&
                bottom <= descent
            )
                return { offset: top, thickness: bottom - top };
            if (low) return low;
            if (SYSTEM.test(family)) {
                const units = systemUnits(styles, metrics, false);
                if (units) {
                    thickness = (size * units[0]) / 2048;
                    offset = (size * units[1]) / 2048;
                    // Clamp to the CSS descent, before Canvas quantization.
                    descent = Math.ceil((size * 432) / 2048);
                }
            } else if (MENLO.test(family)) thickness = (size * 90) / 2048;
            else if (MONACO.test(family)) thickness = (size * 155) / 2048;
        }
    }
    if (descent > 0) offset = Math.min(offset, descent - Math.max(1, thickness));
    return { offset: Math.max(1, size / 16, offset), thickness };
}

// For "under", Blink positions the line at the bottom of the normalized
// em. Its fallback normalizes the measured ascent and descent together.
function typoDescent(
    styles: CSSParsedDeclaration,
    size: number,
    height: number,
    ascent: number,
    substitute?: Face
): number {
    const family = styles.fontFamily[0] ?? '';
    const font = ruleFont(family) ?? substitute;
    if (font) return styles.fontWeight >= 600 ? font.boldDescent : font.descent;
    if (SYSTEM.test(family)) return height - ascent <= size / 4 ? 432 / 2412 : 0.2;
    if (height > size * 1.25 && PINGFANG.test(family)) return 0.14;
    if (height > size * 1.16 && VERDANA.test(family)) return 423 / 1989;
    return ascent > 0 && ascent < height ? (height - ascent) / height : 0.225;
}

export const blinkUnder = (
    styles: CSSParsedDeclaration,
    size: number,
    height: number,
    ascent: number,
    offset: number,
    substitute?: Face
): number => {
    // Resolve the font distance and author offset independently in
    // 1/64px layout units, then leave one pixel below the em.
    const descent = size * typoDescent(styles, size, height, ascent, substitute);
    return Math.floor((Math.round(64 * descent) + Math.round(64 * offset)) / 64) + 1;
};
