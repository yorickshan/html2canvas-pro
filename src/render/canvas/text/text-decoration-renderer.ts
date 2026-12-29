/**
 * Text Decoration Renderer
 *
 * Handles rendering of text-decoration lines:
 * - underline, overline, line-through
 * - solid, double, dotted, dashed, wavy styles
 * Extracted from TextRenderer to reduce file size.
 */
import { FEATURES } from '../../../core/features';
import { isWebKit, isGecko, paintModel } from '../../../core/paint-model';
import { Bounds } from '../../../css/layout/bounds';
import { CSSParsedDeclaration } from '../../../css';
import { TEXT_DECORATION_LINE } from '../../../css/property-descriptors/text-decoration-line';
import { TEXT_DECORATION_STYLE } from '../../../css/property-descriptors/text-decoration-style';
import { DISPLAY } from '../../../css/property-descriptors/display';
import { isSidewaysWritingMode, WRITING_MODE } from '../../../css/property-descriptors/writing-mode';
import { fitDashes } from '../border-pattern';
import { fontKey } from '../font-utils';
import { inverseTransformBoundsToAabb } from '../../matrix';
import { asString } from '../../../css/types/color-utilities';
import {
    ARIAL,
    TIMES,
    blinkUnder,
    fontUnderline,
    geckoAutomaticRule,
    geckoAutomaticStrike,
    geckoThickness,
    matchingSubstitute,
    ruleFont,
    type FontRule,
    type UnderlineProbe
} from './underline-metrics';

// A sideways run keeps its alphabetic baseline. In upright lines the
// decorating box chooses a physical side, independent of inline direction.
const underlineOnRight = (styles: CSSParsedDeclaration): boolean => {
    if (isSidewaysWritingMode(styles.writingMode)) return styles.writingMode === WRITING_MODE.SIDEWAYS_LR;
    const position = styles.textUnderlinePosition;
    if (position?.includes('right')) return true;
    if (position?.includes('left') || isWebKit()) return false;
    return /^(ja|ko)(-|$)/i.test(styles.language ?? '');
};

// A double rule or a wave can extend by up to four stroke widths.
// Underline offsets are signed, and can be much larger than the font.
export const decorationOutset = (styles: CSSParsedDeclaration, above: boolean): number => {
    let outset = 0;
    for (let box: CSSParsedDeclaration | undefined = styles; box; box = box.decorationParent) {
        if (!box.textDecorationLine?.length) continue;
        const width = box.textDecorationThickness;
        const offset = box.textUnderlineOffset;
        const size = Math.max(styles.fontSize.number, box.fontSize.number);
        const thickness = Math.max(1, Math.ceil(typeof width === 'number' ? width : size / 10));
        const shift =
            typeof offset === 'number' && box.textDecorationLine.includes(TEXT_DECORATION_LINE.UNDERLINE) ? offset : 0;
        const margin = box === styles ? 0 : size;
        // For a vertical line, "above" is the physical left edge.
        const negative = styles.writingMode && shift ? underlineOnRight(box) === above : above;
        outset = Math.max(outset, Math.max(0, negative ? -shift : shift) + 4 * thickness + margin + 2);
    }
    return outset;
};

type Phase = 'shadow' | 'below' | 'above';
type RuleMetrics = UnderlineProbe & {
    key: string;
    height: number;
    ink: TextMetrics;
    low?: FontRule;
    automatic?: FontRule;
    strike?: FontRule;
};
type Decoration = { style: CSSParsedDeclaration; size: number; ascent?: number; metrics?: RuleMetrics };

// Common OS/2 strikeout metrics in a 2048-unit em. Rounding the
// thickness to 5% before flooring adds a pixel at 40px and 60px.
const STRIKE_WIDTH = 102 / 2048;
const STRIKE_POSITION = 530 / 2048;

// WebKit computes the centre and the stroke origin as separate floats.
// At 3x a last-bit difference can move ceil() to the next device pixel.
const webkitStrike = (top: number, ascent: number, auto: number, width: number, grid: number): number => {
    const f32 = Math.fround;
    const center = f32(f32((2 * ascent) / 3) + f32(auto) / 2);
    const origin = f32(f32(top) + f32(center - f32(width) / 2));
    return Math.ceil(f32(origin * grid)) / grid;
};

export class TextDecorationRenderer {
    // Resolve the in-flow path once for all words, phases and shadow layers.
    private inherited?: { owner: CSSParsedDeclaration; layers: Decoration[] };
    private probes?: Map<string, RuleMetrics>;
    private overflow?: RuleMetrics;

    constructor(
        private readonly ctx: CanvasRenderingContext2D,
        private readonly scale = 1,
        private readonly measureAscent?: (style: CSSParsedDeclaration) => number
    ) {}

    private ruleMetrics(styles: CSSParsedDeclaration): RuleMetrics | undefined {
        const model = paintModel();
        if (model === 'webkit') return;
        const { textDecorationLine: lines, textDecorationThickness: width, language } = styles;
        const position = styles.textUnderlinePosition;
        const positioned =
            (position?.includes('under') || position?.includes('from-font')) &&
            lines.includes(TEXT_DECORATION_LINE.UNDERLINE);
        if (model === 'blink' && (!positioned || (styles.writingMode && !isSidewaysWritingMode(styles.writingMode))))
            return;
        if (
            !positioned &&
            !styles.writingMode &&
            !lines.includes(TEXT_DECORATION_LINE.OVERLINE) &&
            !(width === 'auto' && lines.includes(TEXT_DECORATION_LINE.LINE_THROUGH)) &&
            (!lines.includes(TEXT_DECORATION_LINE.UNDERLINE) ||
                (typeof styles.textUnderlineOffset === 'number' && typeof width === 'number'))
        )
            return;
        const { ctx, overflow } = this;
        const key = fontKey(ctx.font, language);
        if (overflow && overflow.key === key) return overflow;
        const probes = (this.probes ??= new Map());
        const cached = probes.get(key);
        if (cached) return cached;
        const metrics = ctx.measureText('_');
        const size = styles.fontSize.number;
        const top = -metrics.actualBoundingBoxAscent;
        const bottom = metrics.actualBoundingBoxDescent;
        const descent = metrics.fontBoundingBoxDescent;
        const snapped = Number.isInteger(top) && Number.isInteger(bottom);
        let low: FontRule | undefined;
        // An underscore is independent of the underline. Use its ink
        // only if it sits entirely in the lower half of the descent.
        if (top >= size / 5 && top >= descent / 2 && bottom > top && bottom <= descent + 0.5) {
            low = { offset: top, thickness: bottom - top };
        } else if (snapped && descent > size / 4 && metrics.emHeightDescent > bottom && metrics.width === size / 2) {
            // Half-em Latin fallback in a deep CJK font box. The rule
            // clears the Latin ink and follows the bottom of the em.
            low = { offset: metrics.emHeightDescent, thickness: size * STRIKE_WIDTH };
        }
        const probe = {
            key,
            snapped,
            substitute: snapped
                ? matchingSubstitute(size, metrics.width, metrics.fontBoundingBoxAscent + descent)
                : undefined,
            height: metrics.fontBoundingBoxAscent + descent,
            ink: metrics,
            low
        };
        // Keep the first faces through long cycles of styles. A single
        // overflow slot also covers every word of a later continuous run.
        if (probes.size < 32) probes.set(key, probe);
        else this.overflow = probe;
        return probe;
    }

    private ancestors(styles: CSSParsedDeclaration): Decoration[] {
        if (this.inherited?.owner === styles) return this.inherited.layers;
        const layers: Decoration[] = [];
        let font = styles;
        this.ctx.save();
        try {
            for (let box = styles.decorationParent; box; box = box.decorationParent) {
                // For block descendants Blink and WebKit use the font of
                // the anonymous inline that wraps the text. Gecko keeps
                // the original decorating font across block boundaries.
                if (isGecko() || font.display & (DISPLAY.INLINE | DISPLAY.CONTENTS)) font = box;
                if (!box.textDecorationLine.length) continue;
                // Core Graphics keeps a fractional DOM ascent for the same
                // face. Skia rounds each size independently, so measure the
                // decorating font once instead of scaling a rounded value.
                const sameFace =
                    font === styles ||
                    (isWebKit() &&
                        styles.fontSize.number > 0 &&
                        (font.fontSize.number === styles.fontSize.number || !FEATURES.WEBKIT_SKIA) &&
                        font.fontWeight === styles.fontWeight &&
                        font.fontStyle === styles.fontStyle &&
                        font.language === styles.language &&
                        font.fontFamily.join(',') === styles.fontFamily.join(','));
                const ascent = sameFace ? undefined : this.measureAscent?.(font);
                layers.push({ style: box, size: font.fontSize.number, ascent, metrics: this.ruleMetrics(box) });
            }
        } finally {
            this.ctx.restore();
        }
        this.inherited = { owner: styles, layers };
        return layers;
    }

    render(bounds: Bounds, styles: CSSParsedDeclaration, baseline: number, phase?: Phase, shift = 0): void {
        if (!styles.writingMode) return this.renderLines(bounds, styles, baseline, phase, shift);
        // Use line-relative coordinates for solid rules, patterns and
        // their clips. The shadow offset remains in device coordinates.
        const { left, top, width, height } = bounds;
        const reverse = styles.writingMode === WRITING_MODE.SIDEWAYS_LR;
        // Gecko starts its pattern at physical top even on an upward line.
        const upward = reverse && !isGecko();
        this.ctx.save();
        try {
            this.ctx.transform(0, upward ? -1 : 1, reverse ? 1 : -1, 0, 0, 0);
            const line = new Bounds(upward ? -top - height : top, reverse ? left : -left - width, height, width);
            this.renderLines(line, styles, baseline, phase, shift);
        } finally {
            this.ctx.restore();
        }
    }

    private renderLines(
        bounds: Bounds,
        styles: CSSParsedDeclaration,
        baseline: number,
        phase: Phase | undefined,
        shift: number
    ): void {
        if (styles.decorationParent) {
            const layers = this.ancestors(styles);
            for (let i = layers.length - 1; i >= 0; i--) {
                const line = layers[i]!;
                const ascent =
                    line.ascent ??
                    (styles.fontSize.number ? baseline * (line.size / styles.fontSize.number) : baseline);
                const y = isWebKit() && styles.display === DISPLAY.CONTENTS ? ascent : baseline;
                this.paint(bounds, line.style, y, phase, shift, line.size, ascent, line.metrics);
            }
        }
        if (styles.textDecorationLine.length)
            this.paint(
                bounds,
                styles,
                baseline,
                phase,
                shift,
                styles.fontSize.number,
                baseline,
                this.ruleMetrics(styles)
            );
    }

    private paint(
        bounds: Bounds,
        styles: CSSParsedDeclaration,
        baseline: number,
        phase: Phase | undefined,
        shift: number,
        size: number,
        ascent: number,
        metrics?: RuleMetrics
    ): void {
        // Definedness fallback, not `||`: Color is a number and transparent
        // is 0x00000000, which `||` would treat as missing and paint the
        // decoration in the text colour instead of leaving it invisible.
        const model = paintModel();
        const shadow = phase === 'shadow';
        this.ctx.fillStyle =
            shadow && model !== 'webkit' ? '#000' : asString(styles.textDecorationColor ?? styles.color);
        const value = styles.textDecorationThickness;
        const offset = styles.textUnderlineOffset;
        let automatic: FontRule | undefined;
        if (
            metrics &&
            !styles.writingMode &&
            styles.textUnderlinePosition === 'auto' &&
            (styles.textDecorationLine.includes(TEXT_DECORATION_LINE.UNDERLINE) ||
                styles.textDecorationLine.includes(TEXT_DECORATION_LINE.OVERLINE))
        ) {
            automatic = metrics.automatic ??= geckoAutomaticRule(styles, metrics.ink, metrics.snapped, metrics.low);
        }
        const low = automatic ?? metrics?.low;
        const explicit = typeof value === 'number';
        if (explicit && (!(value > 0) || !Number.isFinite(value))) return;

        // Canvas does not expose OpenType underline/strike metrics. Estimate
        // font-derived widths from the em square. Keep fractional widths for
        // placement until the final snap to the engine's painting grid.
        const grid = model === 'webkit' ? Math.max(1, this.scale) : 1;
        const baselineY = bounds.top + baseline;
        const fontTop = baselineY - ascent;
        let thickness: number;
        let underline: number;
        let overline: number;
        let strike: number;
        let step: number;

        const mode = styles.writingMode;
        const central = mode && !isSidewaysWritingMode(mode);
        const flip = central && underlineOnRight(styles);
        const distance = typeof offset === 'number' ? offset : 0;
        const fromFont = styles.textUnderlinePosition?.includes('from-font');
        const belowBox = styles.textUnderlinePosition?.includes('under');
        const fontGap = fromFont ? fontUnderline(styles, size, bounds.height, ascent, metrics) : 0;
        const column = mode && model === 'webkit';
        const axis = column && mode !== WRITING_MODE.SIDEWAYS_LR ? -grid : grid;
        const wave = model === 'webkit' && styles.textDecorationStyle === TEXT_DECORATION_STYLE.WAVY;
        if (model === 'webkit') {
            const auto = Math.ceil((size / 16) * grid) / grid;
            thickness = explicit ? Math.max(1, Math.ceil(value * grid)) / grid : auto;
            const gap = Math.ceil(size / 32);
            const center = (2 * ascent) / 3 + (auto - thickness) / 2;
            if (mode) {
                // WebKit snaps the text box before rotating it. The original
                // inline origin still enters the rotation, so a fractional
                // start can move a vertical rule across a physical pixel.
                const start = axis < 0 ? bounds.left : -bounds.left;
                const height = bounds.height;
                const top =
                    Math.round((fontTop + height) * axis) / axis + (Math.round((start - height) * grid) / grid - start);
                let under: number;
                if (flip) under = -gap - distance;
                else if (fromFont) under = ascent + fontGap + distance;
                else if (central || belowBox) under = Math.max(ascent, height + gap + distance);
                else under = ascent + (typeof offset === 'number' ? offset : gap);
                const over = flip ? height + gap : central ? -gap : 0;
                underline = top + Math.round(under * grid) / grid;
                overline = top + Math.round(over * grid) / grid + auto - thickness;
                strike = top + center;
            } else {
                if (fromFont) underline = baselineY + fontGap + distance;
                else if (belowBox) underline = Math.max(baselineY, bounds.top + bounds.height + gap + distance);
                else underline = baselineY + (typeof offset === 'number' ? offset : gap);
                overline = fontTop + auto - thickness;
                strike = wave ? fontTop + center : webkitStrike(fontTop, ascent, auto, thickness, grid);
            }
            step = 2 * thickness;
        } else if (model === 'gecko') {
            const positioned = !central && (belowBox || fromFont);
            const family = mode || positioned ? styles.fontFamily[0] : undefined;
            const font = family ? ruleFont(family, !positioned || !!metrics?.snapped) : undefined;
            const raw =
                automatic?.thickness ??
                (positioned
                    ? geckoThickness(font, styles, size, ascent, !!metrics?.snapped)
                    : font === ARIAL
                      ? (size * 150) / 2048
                      : size / 20);
            const base = Math.max(1, Math.round(raw));
            let gap = low?.offset ?? size / 10;
            if (font === ARIAL || font === TIMES)
                gap = (size * (metrics?.snapped ? font.regular : font.position)) / 2048;
            thickness = Math.max(1, Math.floor(explicit ? value : raw));
            // Gecko rounds the baseline and the signed line-upwards offset
            // independently, including for negative half-pixel values.
            const center = Math.round(bounds.top + bounds.height / 2);
            const strikeWidth = Math.max(1, Math.round(mode ? size * STRIKE_WIDTH : size / 20));
            if (central) {
                // Both edges of the em get half the usual underline gap.
                const space = typeof offset === 'number' ? offset : gap / 2;
                underline = center - Math.round(-size / 2 - (flip ? gap / 2 : space));
                overline = center - Math.round(size / 2 + (flip ? space : gap / 2) - base + thickness);
                strike = center - Math.round((thickness - strikeWidth) / 2);
            } else {
                // A fallback glyph can expand the range beyond the
                // decorating font's own box.
                const origin =
                    mode && metrics?.height && Math.abs(bounds.height - metrics.height) > 1
                        ? center - metrics.height / 2
                        : fontTop;
                // Round in physical coordinates so a half-pixel tie does
                // not change direction when the text runs upwards.
                const sign = mode === WRITING_MODE.SIDEWAYS_LR ? 1 : -1;
                const top = mode ? sign * Math.round(sign * origin) : origin;
                const y = Math.round(mode ? top + ascent : baselineY);
                if (fromFont) {
                    underline = y - Math.round(-(Math.max(1, fontGap) + distance));
                } else if (belowBox) {
                    // Under uses the content edge and half the usual gap.
                    const space =
                        typeof offset === 'number'
                            ? offset
                            : fontUnderline(styles, size, bounds.height, ascent, metrics) / 2;
                    underline = top + (metrics?.height || bounds.height) - Math.round(-space);
                } else {
                    if (mode && styles.textUnderlinePosition === 'auto') gap = Math.max(gap, size / 16);
                    underline = y - Math.round(-(typeof offset === 'number' ? offset : gap));
                }
                overline = top + base - thickness;
                // FreeType snaps the font's own line before Gecko
                // compensates for a different author-specified width.
                const position =
                    mode && metrics?.snapped && explicit
                        ? Math.round(
                              size * (font === TIMES ? 420 / 2048 : STRIKE_POSITION) +
                                  (strikeWidth - size * STRIKE_WIDTH) / 2
                          )
                        : size / 4;
                strike = y - Math.round(position + (explicit ? (thickness - strikeWidth) / 2 : 0));
            }
            step = thickness + Math.max(1, Math.round(thickness / 2));
        } else {
            const raw = explicit ? Math.max(1, Math.round(value)) : size / (value === 'from-font' ? 20 : 10);
            thickness = Math.max(1, Math.floor(raw));
            if (central) {
                // Leave a pixel outside the em. The two half-leading
                // values round in opposite directions for an odd font box.
                const half = (bounds.height - size) / 2;
                underline = bounds.top + bounds.height - Math.ceil(half) + 1 + (flip ? 0 : distance);
                overline = bounds.top - thickness + (flip ? Math.floor(half) - 1 - distance : -(bounds.height % 2));
            } else {
                let space: number;
                if (fromFont) space = Math.round(fontGap + distance);
                else if (belowBox)
                    space = blinkUnder(styles, size, bounds.height, ascent, distance, metrics?.substitute);
                else space = typeof offset === 'number' ? offset : Math.ceil(raw / 2);
                underline = baselineY + space;
                overline = bounds.top - thickness;
            }
            strike = bounds.top + (2 * ascent) / 3 - raw / 2;
            step = Math.round(raw + 1);
        }

        if (!(thickness > 0) || !Number.isFinite(thickness)) return;
        if (flip && !column) {
            const lower = underline;
            underline = overline;
            overline = lower;
        }
        const standard = thickness;
        for (const line of styles.textDecorationLine) {
            const through = line === TEXT_DECORATION_LINE.LINE_THROUGH;
            if ((phase === 'below' && through) || (phase === 'above' && !through)) continue;
            if (shadow && model === 'webkit' && through) continue;
            if (model === 'gecko' && !explicit) {
                if (through && !mode && metrics && value === 'auto') {
                    const rule = (metrics.strike ??= geckoAutomaticStrike(styles, metrics.ink, metrics.snapped));
                    thickness = rule.thickness;
                    strike = Math.round(baselineY) - rule.offset;
                } else if (through) {
                    // With integer ink bounds, FreeType snaps the automatic
                    // width and compensates the position to keep it centred.
                    const raw = size * STRIKE_WIDTH;
                    const snapped = metrics?.snapped && value === 'auto';
                    thickness = Math.max(1, snapped ? Math.round(raw) : Math.floor(raw));
                    if (snapped && !central)
                        strike = Math.round(baselineY) - Math.round(size * STRIKE_POSITION + (thickness - raw) / 2);
                } else {
                    thickness =
                        line === TEXT_DECORATION_LINE.UNDERLINE && low
                            ? Math.max(1, Math.floor(low.thickness))
                            : standard;
                }
                step = thickness + Math.max(1, Math.round(thickness / 2));
            }
            let y: number;
            switch (line) {
                case TEXT_DECORATION_LINE.UNDERLINE:
                    y = underline;
                    break;
                case TEXT_DECORATION_LINE.OVERLINE:
                    y = overline;
                    break;
                case TEXT_DECORATION_LINE.LINE_THROUGH:
                    y = strike;
                    if (model === 'gecko' && styles.textDecorationStyle === TEXT_DECORATION_STYLE.DOUBLE)
                        y -= Math.round((step + thickness) / 2) - thickness;
                    break;
                default:
                    continue;
            }
            const upper = flip ? line === TEXT_DECORATION_LINE.UNDERLINE : line === TEXT_DECORATION_LINE.OVERLINE;
            const stepY = upper && model !== 'webkit' ? -step : step;
            const style = styles.textDecorationStyle;
            const patterned =
                style === TEXT_DECORATION_STYLE.WAVY ||
                style === TEXT_DECORATION_STYLE.DASHED ||
                style === TEXT_DECORATION_STYLE.DOTTED;
            // Blink preserves fractional endpoints for filled lines. Its
            // dashed stroke uses the integral part of the available length.
            const snap = patterned || model !== 'blink';
            // WebKit aligns a column's physical start outwards and snaps
            // the advance separately. Rounding both ends shifts the dots.
            // A wave's path and its clip share the fractional origin.
            const x =
                wave && column
                    ? bounds.left
                    : column
                      ? (mode === WRITING_MODE.SIDEWAYS_LR ? Math.floor : Math.ceil)(bounds.left * grid) / grid
                      : snap
                        ? Math.round(bounds.left * grid) / grid
                        : bounds.left;
            const width = column
                ? Math.round(bounds.width * grid) / grid
                : snap
                  ? Math.round((bounds.left + bounds.width) * grid) / grid - x
                  : bounds.width;
            if (!wave || (!column && !through)) y = Math.round(y * axis) / axis;
            if (!patterned) {
                this.ctx.fillRect(x, y, width, thickness);
                if (style === TEXT_DECORATION_STYLE.DOUBLE) this.ctx.fillRect(x, y + stepY, width, thickness);
                continue;
            }
            if (width <= 0 || !Number.isFinite(width)) continue;
            const { ctx } = this;
            ctx.save();
            try {
                ctx.beginPath();
                ctx.lineWidth = thickness;
                ctx.lineCap = 'butt';
                ctx.lineJoin = 'miter';
                ctx.strokeStyle = ctx.fillStyle;
                if (style === TEXT_DECORATION_STYLE.WAVY) {
                    // WebKit clips the wave and its shadow together. Apply
                    // that clip at the original transform, before moving
                    // the shadow source off the bitmap.
                    if (shadow && model === 'webkit') {
                        const { a, b, c, d, e, f } = ctx.getTransform();
                        ctx.setTransform(a, b, c, d, e + shift, f);
                        this.clip(x, y + thickness / 2, width, size / 8 + thickness / 2);
                        ctx.setTransform(a, b, c, d, e, f);
                    }
                    if (!shadow) this.clip(x, y, width, size + 8 * thickness);
                    ctx.setLineDash([]);
                    this.traceWave(x, y, width, thickness, line, stepY, size, shadow, mode);
                } else {
                    const length = model === 'blink' ? Math.floor(bounds.width) || width : width;
                    const dotted = style === TEXT_DECORATION_STYLE.DOTTED;
                    if (model === 'gecko' && dotted && thickness > 2 && !shadow) this.clip(x, y, length, thickness);
                    this.traceDashes(x, y + thickness / 2, length, thickness, dotted);
                }
                ctx.stroke();
            } finally {
                ctx.restore();
            }
        }
    }

    private clip(x: number, y: number, width: number, margin: number): void {
        this.ctx.rect(x, y - margin, width, margin * 2);
        this.ctx.clip();
        this.ctx.beginPath();
    }

    private traceDashes(x: number, y: number, width: number, thickness: number, dotted: boolean): void {
        const { ctx } = this;
        const model = paintModel();
        let end = x + width;
        if (model === 'blink' && !dotted) {
            ctx.setLineDash(fitDashes(width, thickness, false) ?? []);
        } else if (dotted && model === 'blink' && thickness > 3 && width > thickness) {
            // Centre the end dots just inside the path. Keep the final
            // zero-length dash inside the endpoint despite roundoff.
            const pattern = fitDashes(width, thickness, true);
            const period = pattern ? pattern[0] + pattern[1] : 2 * thickness;
            x += thickness / 2;
            end -= thickness / 2;
            ctx.lineCap = 'round';
            ctx.setLineDash([0, period - 0.01]);
        } else if (dotted && model === 'gecko' && thickness > 2) {
            ctx.lineCap = 'round';
            ctx.setLineDash([0, 2 * thickness]);
        } else {
            const dash = dotted ? thickness : thickness * (model === 'webkit' ? 2 : 3);
            ctx.setLineDash([dash, dash]);
        }
        ctx.moveTo(x, y);
        ctx.lineTo(end, y);
    }

    private traceWave(
        x: number,
        y: number,
        width: number,
        thickness: number,
        line: TEXT_DECORATION_LINE,
        step: number,
        size: number,
        shadow: boolean,
        mode: WRITING_MODE
    ): void {
        const { ctx } = this;
        const model = paintModel();
        const through = line === TEXT_DECORATION_LINE.LINE_THROUGH;
        if (!Number.isFinite(x + y + size) || width > Number.MAX_SAFE_INTEGER) return;
        if (model === 'gecko') {
            // Gecko joins diagonal segments with short flat crests.
            const height = thickness * (thickness > 2 ? 4 : 3);
            const rise = height - thickness;
            const flat = Math.max(1, 2 * (thickness - 1));
            const period = 2 * (rise + flat);
            const top = y + thickness / 2 + (through ? thickness - Math.round(height / 2) : step < 0 ? -rise : 0);
            // Like the dash phase, the first crest always starts on the
            // physical right. The caller owns the saved stroke transform.
            if (mode === WRITING_MODE.SIDEWAYS_LR) ctx.transform(1, 0, 0, -1, 0, 2 * top + rise);
            const [start, end] = this.waveRange(x, width, period, thickness, shadow);
            ctx.moveTo(x + start - (shadow ? 0 : thickness), top);
            for (let i = start + thickness / 2; i < end + thickness; i += period) {
                // End the un-clipped shadow at the same point on the
                // diagonal, without adding a vertical stroke at the edge.
                const left = i + rise + flat;
                if (shadow && i >= width) {
                    ctx.lineTo(x + width, top);
                    break;
                }
                ctx.lineTo(x + i, top);
                if (shadow && i + rise >= width) {
                    ctx.lineTo(x + width, top + width - i);
                    break;
                }
                ctx.lineTo(x + i + rise, top + rise);
                if (shadow && left >= width) {
                    ctx.lineTo(x + width, top + rise);
                    break;
                }
                ctx.lineTo(x + left, top + rise);
                if (shadow && left + rise >= width) {
                    ctx.lineTo(x + width, top + rise - (width - left));
                    break;
                }
                ctx.lineTo(x + left + rise, top);
            }
            return;
        }

        // One cubic per period. Blink derives the wave from the snapped
        // stroke, while WebKit uses the font size independently of width.
        const webkit = model === 'webkit';
        const period = webkit ? Math.max(1, (2 * size) / 4.5) : 1 + 2 * Math.round(2 * thickness + 0.5);
        const control = webkit ? (size * 1.5) / 16 : 0.5 + Math.round(3 * thickness + 0.5);
        const center = webkit
            ? y + (through ? 0 : line === TEXT_DECORATION_LINE.UNDERLINE ? 1 : -1) + (thickness % 2) / 2
            : y + (through ? 0 : step) + 0.5;
        const [start, end] = this.waveRange(x, width, period, thickness, shadow);
        ctx.moveTo(x + start, center);
        for (let i = start; i < end; i += period) {
            const length = shadow && !webkit ? Math.min(width - i, period) : period;
            const half = x + i + length / 2;
            ctx.bezierCurveTo(half, center + control, half, center - control, x + i + length, center);
        }
    }

    // Cropping a very long unwrapped line should cost only the waves
    // that intersect the bitmap. Start at a whole period so panning the
    // crop never changes the shape. Include device-space shadow bleed.
    private waveRange(x: number, width: number, period: number, thickness: number, shadow: boolean): [number, number] {
        const { ctx } = this;
        if (width <= 1024 * period) return [0, width];
        const { a, b, c, d, e, f } = ctx.getTransform();
        const pad = shadow ? 3 * ctx.shadowBlur + 1 : 1;
        const bounds = inverseTransformBoundsToAabb(
            [a, b, c, d, e + (shadow ? ctx.shadowOffsetX : 0), f + (shadow ? ctx.shadowOffsetY : 0)],
            new Bounds(-pad, -pad, ctx.canvas.width + 2 * pad, ctx.canvas.height + 2 * pad)
        );
        if (!bounds) return [0, 0];
        const left = bounds.left - x;
        const start = Math.max(0, Math.floor((left - thickness) / period) - 1) * period;
        return [start, Math.min(width, left + bounds.width + thickness + period)];
    }
}
