/**
 * Font measurement utility
 *
 * Provides Canvas API-based font measurement that works correctly with webfonts
 * (which may not be loaded in the original document) and system fonts.
 *
 * Use the font box for a consistent baseline across glyphs.
 * For missing or NaN metrics, try the sample's ink bounds, then
 * the caller's estimate. Compute height from a matching ascent
 * and descent pair. Zero is a valid measurement.
 */

import { FEATURES } from '../../core/features';
import type { LRUMap } from '../../core/lru-map';
import { isWebKit } from '../../core/paint-model';

const SAMPLE_TEXT = 'Mg'; // characters with both ascender and descender

// Generic families may resolve to different faces in different languages.
export const fontKey = (font: string, language?: string): string =>
    language === undefined ? font : `${language.length}:${language}${font}`;

// A Canvas shorthand may start with a style or weight. Replace only
// the size, even if a quoted family also contains a pixel dimension.
export const resizedFont = (font: string, size: number): string => font.replace(/[\d.]+px\b/, `${size}px`);

export interface CanvasFontMetrics {
    baseline: number;
    height: number;
    /** Fractional ascent when the integer font box has lost precision. */
    ascentRatio?: number;
    /** Per-paint glyph correction, separate from cached font measurements. */
    glyphScale?: number;
    /** Layout box before Gecko quantized the Canvas font size. */
    layout?: { baseline: number; height: number; scale: number };
}

// Round to seven significant binary digits, ties to even. Gecko stores
// both the original and rounded font sizes in 60ths of a CSS pixel.
export const geckoCanvasSize = (size: number): number => {
    const units = Math.round(size * 60);
    const step = 60 * 2 ** (Math.floor(Math.log2(units / 60)) - 6);
    const value = units / step;
    const nearest = value % 2 === 0.5 ? Math.floor(value) : Math.round(value);
    const painted = Math.round(nearest * step);
    return painted > 0 ? painted / 60 : size;
};

// A zoomed editor can keep the same integer baseline while a different
// Canvas font size shifts every subsequent glyph. Fit the displayed font
// around the measured origin without modifying the shared metrics.
export const geckoEditorMetrics = (metrics: CanvasFontMetrics, size: number): CanvasFontMetrics => {
    if (Number.isInteger(size)) return metrics;
    const layout = Math.round(size * 60) / 60;
    const canvas = geckoCanvasSize(size);
    return layout > 0 && layout !== canvas ? { ...metrics, glyphScale: layout / canvas } : metrics;
};

// Gecko rounds Canvas font sizes to seven bits of precision. The DOM
// keeps 60 layout units per CSS pixel. Probe an unpainted space at a
// power-of-two size and scale the two font edges independently. A fallback
// glyph can also enlarge a range, so require the predicted height to match.
export const geckoBaseline = (
    ctx: CanvasRenderingContext2D,
    metrics: CanvasFontMetrics,
    size: number,
    height: number,
    language?: string,
    faces?: LRUMap<string, TextMetrics>
): number => {
    if (height === metrics.height || Number.isInteger(size) || Math.abs(height - metrics.height) > 2)
        return metrics.baseline;
    if (!metrics.layout) {
        // The reference face is independent of the requested size. Only
        // its scaled and rounded result belongs to the individual run.
        const font = resizedFont(ctx.font, 1024);
        const key = fontKey(font, language);
        let box = faces?.get(key);
        if (!box) {
            ctx.save();
            try {
                ctx.font = font;
                box = ctx.measureText(' ');
                faces?.set(key, box);
            } finally {
                ctx.restore();
            }
        }
        const units = Math.round(size * 60);
        const scale = units / (60 * 1024);
        const baseline = Math.ceil(box.fontBoundingBoxAscent * scale);
        const descent = Math.ceil(box.fontBoundingBoxDescent * scale);
        metrics.layout = { baseline, height: baseline + descent, scale: units / 60 / geckoCanvasSize(size) };
    }
    return Math.abs(height - metrics.layout.height) < 0.01 ? metrics.layout.baseline : metrics.baseline;
};

const isValidMetric = (value: number | undefined): value is number => value !== undefined && !Number.isNaN(value);

/**
 * Measure the baseline ascent and full font box for the currently set font.
 */
export const measureFontMetrics = (ctx: CanvasRenderingContext2D, fallback: number): CanvasFontMetrics => {
    const tm = ctx.measureText(SAMPLE_TEXT);
    const fontMetrics = tm as TextMetrics & {
        fontBoundingBoxAscent?: number;
        fontBoundingBoxDescent?: number;
    };
    const baseline = isValidMetric(fontMetrics.fontBoundingBoxAscent)
        ? fontMetrics.fontBoundingBoxAscent
        : isValidMetric(tm.actualBoundingBoxAscent)
          ? tm.actualBoundingBoxAscent
          : fallback;
    const height =
        isValidMetric(fontMetrics.fontBoundingBoxAscent) && isValidMetric(fontMetrics.fontBoundingBoxDescent)
            ? fontMetrics.fontBoundingBoxAscent + fontMetrics.fontBoundingBoxDescent
            : isValidMetric(tm.actualBoundingBoxAscent) && isValidMetric(tm.actualBoundingBoxDescent)
              ? tm.actualBoundingBoxAscent + tm.actualBoundingBoxDescent
              : fallback;

    // Some implementations report a rounded font box but keep the
    // unrounded ascent/descent ratio in the em square. Others derive
    // both metrics from the same integer box or have no em metrics.
    const ratio = tm.emHeightAscent / (tm.emHeightAscent + tm.emHeightDescent);
    return ratio > 0 &&
        ratio < 1 &&
        // Core Graphics keeps fractional line boxes even when the ratio
        // matches. With integer Skia metrics, reconstructing that same
        // baseline from float em values can break a half-pixel tie.
        ((isWebKit() && !FEATURES.WEBKIT_SKIA) || Math.abs(ratio * height - baseline) > 1e-4) &&
        isValidMetric(fontMetrics.fontBoundingBoxAscent) &&
        isValidMetric(fontMetrics.fontBoundingBoxDescent)
        ? { baseline, height, ascentRatio: ratio }
        : { baseline, height };
};

/**
 * Measure the baseline ascent for the currently set font.
 *
 * @param ctx - Canvas 2D rendering context with ctx.font already set
 * @param fallback - Fallback value when no metrics are available (e.g. fontSize.number)
 * @returns The distance from the text baseline to the top of the bounding box
 */
export const measureBaseline = (ctx: CanvasRenderingContext2D, fallback: number): number => {
    return measureFontMetrics(ctx, fallback).baseline;
};
