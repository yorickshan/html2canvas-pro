import { afterEach, describe, expect, it, vi } from 'vitest';
import { FEATURES } from '../../../core/features';
import { DIRECTION } from '../../../css/property-descriptors/direction';
import { LIST_STYLE_TYPE } from '../../../css/property-descriptors/list-style-type';
import { TEXT_ALIGN } from '../../../css/property-descriptors/text-align';
import { WHITE_SPACE } from '../../../css/property-descriptors/white-space';
import { WRITING_MODE } from '../../../css/property-descriptors/writing-mode';
import { LIST_STYLE_POSITION } from '../../../css/property-descriptors/list-style-position';
import { Context } from '../../../core/context';
import { CSSParsedDeclaration } from '../../../css';
import { Bounds } from '../../../css/layout/bounds';
import type { CSSLinearGradientImage } from '../../../css/types/image-types';
import { CSSImageType, CSSURLImage } from '../../../css/types/image';
import { ElementContainer } from '../../../dom/element-container';
import { ElementPaint } from '../../stacking-context';
import { ListMarker, measureListMarkers, renderListMarker } from '../list-marker';
import { TextRenderer } from '../text-renderer';
import { mockRangeLayout } from '../../../css/layout/__mocks__/range';

mockRangeLayout();

const fixture = (match: () => Promise<HTMLImageElement>, listValue = '•') => {
    const ctx = { save: vi.fn(), restore: vi.fn(), drawImage: vi.fn() } as unknown as CanvasRenderingContext2D;
    const context = { cache: { match }, logger: { error: vi.fn() } } as unknown as Context;
    const text = { applyFont: () => ({ baseline: 16, height: 20 }) } as unknown as TextRenderer;
    const styles = new CSSParsedDeclaration(context, {
        display: 'list-item',
        fontSize: '20px',
        lineHeight: '20px',
        listStyleType: 'disc'
    } as CSSStyleDeclaration);
    const marker: CSSURLImage = { type: CSSImageType.URL, url: 'dot.png', resolution: 2 };
    styles.listStyleImage = marker;
    const container = {
        bounds: new Bounds(100, 40, 80, 20),
        elements: [],
        textNodes: [],
        styles
    } as unknown as ElementContainer;
    const item = { container, listValue } as ElementPaint;
    const markers = new WeakMap<ElementContainer, ListMarker>();
    const measure = (signal?: AbortSignal, scale = 1) =>
        measureListMarkers(ctx, context, text, [item], markers, scale, signal);
    return { ctx, context, text, measure, layout: () => markers.get(container), styles, container };
};

describe('aligned disclosure markers', () => {
    afterEach(() => vi.restoreAllMocks());

    it('keeps text-align-last off a marker left alone on the first line', async () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const { container, styles, measure, layout } = fixture(async () => new Image(), '▾ ');
        Object.assign(styles, {
            listStyleImage: null,
            listStyleType: LIST_STYLE_TYPE.DISCLOSURE_OPEN,
            listStylePosition: LIST_STYLE_POSITION.INSIDE,
            textAlign: TEXT_ALIGN.START
        });
        Object.assign(container, {
            markerOnOwnLine: true,
            markerRun: new Bounds(110, 60, 50, 32),
            lineMetrics: { baseline: 16, ascent: 16, lineHeight: 20, markerAdvance: 18 }
        });
        await measure();
        const marker = layout();
        if (marker?.kind !== 'shape') throw new Error('missing first-line marker');
        expect(marker.box.left).toBe(100);
    });

    it('shapes a zoomed glyph at display size and snaps the baseline in page coordinates', async () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const { container, styles, measure, layout, ctx, text } = fixture(async () => new Image(), '▾ ');
        Object.assign(styles, {
            listStyleImage: null,
            listStyleType: LIST_STYLE_TYPE.DISCLOSURE_OPEN,
            listStylePosition: LIST_STYLE_POSITION.INSIDE,
            direction: DIRECTION.RTL,
            letterSpacing: 0
        });
        container.layoutZoom = { x: 0, y: 0.25, scale: 1.25 };
        container.lineMetrics = { baseline: 16.25, ascent: 16, lineHeight: 20 };
        ctx.measureText = () => ({ width: ctx.font === '25px -moz-bullet-font' ? 30 : 22 }) as TextMetrics;
        await measure();
        const marker = layout();
        if (marker?.kind !== 'text') throw new Error('missing zoomed marker');
        expect(marker.font).toBe('25px -moz-bullet-font');
        expect(marker.run.bounds.left).toBe(180 - 30 / 1.25);
        expect(marker.run.bounds.top + marker.baseline).toBeCloseTo((71 - 0.25) / 1.25);
        const draw = vi.fn();
        text.renderTextWithLetterSpacing = draw;
        renderListMarker(ctx, text, styles, marker);
        expect(draw).toHaveBeenCalledWith(marker.run, 0, marker.baseline, styles.writingMode, 1 / 1.25);
    });

    it('resolves a wrapped RTL space on the physical layout grid despite CSSOM readback error', async () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const { container, styles, measure, layout } = fixture(async () => new Image(), '▾ ');
        Object.assign(styles, {
            listStyleImage: null,
            listStyleType: LIST_STYLE_TYPE.DISCLOSURE_OPEN,
            listStylePosition: LIST_STYLE_POSITION.INSIDE,
            direction: DIRECTION.RTL,
            whiteSpace: WHITE_SPACE.NORMAL,
            textAlign: TEXT_ALIGN.LEFT
        });
        Object.assign(container, {
            bounds: new Bounds(100, 40, 17, 46),
            blinkGrid: 2,
            layoutZoom: { scale: 1.25, x: 0, y: 0 },
            textNodes: [{ text: '\u00a0', textBounds: [] }],
            markerRun: new Bounds(125, 79, 7, 28),
            lineMetrics: { baseline: 18.4, ascent: 18.4, lineHeight: 23.2, markerAdvance: Math.fround(16.4) }
        });
        await measure();
        expect(layout()).toBeUndefined();
        container.layoutZoom!.x = 0.125;
        await measure();
        const marker = layout();
        if (marker?.kind !== 'shape') throw new Error('missing fractional marker');
        expect(marker.box.left).toBeCloseTo(100 + 4 / 1.25);
        expect(marker.box.width).toBeCloseTo(16.5 / 1.25, 6);
    });

    it('projects zoomed Blink triangles once without changing a rotated canvas', async () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const { container, ctx, text, styles, measure, layout } = fixture(async () => new Image(), '▾ ');
        Object.assign(styles, {
            listStyleImage: null,
            listStyleType: LIST_STYLE_TYPE.DISCLOSURE_OPEN,
            listStylePosition: LIST_STYLE_POSITION.INSIDE
        });
        Object.assign(container, {
            bounds: new Bounds(99.99994, 40, 80, 20),
            blinkGrid: 2,
            layoutZoom: { scale: 1.25, x: 0, y: 0 }
        });
        await measure();
        const marker = layout();
        if (marker?.kind !== 'shape') throw new Error('missing triangle');
        expect(marker.box.left).toBe(100);
        const matrix = { a: 2.5, b: 0, c: 0, d: 2.5, e: 1, f: -10 };
        Object.assign(ctx, {
            getTransform: () => matrix,
            resetTransform: vi.fn(),
            beginPath: vi.fn(),
            closePath: vi.fn(),
            moveTo: vi.fn(),
            lineTo: vi.fn(),
            fill: vi.fn()
        });
        renderListMarker(ctx, text, styles, marker);
        expect(ctx.moveTo).toHaveBeenLastCalledWith(251, marker.box.top * 2.5 - 10);
        expect(ctx.lineTo).toHaveBeenCalledWith(284, marker.box.top * 2.5 - 10);
        Object.assign(matrix, { a: 0, b: 2.5, c: -2.5, d: 0 });
        renderListMarker(ctx, text, styles, marker);
        expect(ctx.moveTo).toHaveBeenLastCalledWith(100, marker.box.top);
        expect(ctx.resetTransform).toHaveBeenCalledOnce();
        expect(ctx.restore).toHaveBeenCalledTimes(3);
    });

    it('preserves the fractional origin of the legacy summary under zoom', async () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const { container, measure, layout } = fixture(async () => new Image(), '▸ ');
        Object.assign(container, {
            summaryMarker: LIST_STYLE_TYPE.DISCLOSURE_CLOSED,
            bounds: new Bounds(100, 40.4, 45, 24),
            layoutZoom: { scale: 1.25, x: 0, y: 0 },
            lineMetrics: { baseline: 18.4, ascent: 18.4, lineHeight: 23.2 }
        });
        await measure();
        const marker = layout();
        if (marker?.kind !== 'shape') throw new Error('missing summary');
        expect(marker.box.top).toBeCloseTo(40.4 + (23 - 17) / 1.25, 6);
        expect(marker.box.height).toBeCloseTo(16.5 / 1.25, 6);
    });

    it.each([TEXT_ALIGN.START, TEXT_ALIGN.RIGHT])(
        'matches Blink on an empty first RTL line (%i)',
        async (textAlign) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
            const { styles, container, measure, layout } = fixture(async () => new Image(), '▾ ');
            Object.assign(styles, {
                listStyleImage: null,
                listStyleType: LIST_STYLE_TYPE.DISCLOSURE_OPEN,
                listStylePosition: LIST_STYLE_POSITION.INSIDE,
                direction: DIRECTION.RTL,
                whiteSpace: WHITE_SPACE.NORMAL,
                textAlign
            });
            // With negative leading the second run can start above the line boundary.
            const part = { bounds: new Bounds(10, 57, 170, 26) };
            Object.assign(container, { textNodes: [{ textBounds: [part] }] });
            await measure();
            expect(layout()).toBeUndefined();
            Object.assign(container, { bounds: new Bounds(100.125, 40, 80, 20) });
            await measure();
            const marker = layout();
            if (marker?.kind !== 'shape') throw new Error('missing fractional RTL marker');
            expect(marker.box.left).toBe(180.125);
            Object.assign(container, { bounds: new Bounds(100, 40, 80, 20) });
            part.bounds = new Bounds(122, 37, 38, 26);
            await measure();
            const first = layout();
            if (first?.kind !== 'shape') throw new Error('missing first-line marker');
            expect(first.box.left + first.box.width).toBe(180);
        }
    );

    it('truncates the centered offset to a layout unit before painting at the output scale', async () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const { styles, container, measure, layout } = fixture(async () => new Image(), '▾ ');
        Object.assign(styles, {
            listStyleImage: null,
            listStyleType: LIST_STYLE_TYPE.DISCLOSURE_OPEN,
            listStylePosition: LIST_STYLE_POSITION.INSIDE,
            textAlign: TEXT_ALIGN.CENTER
        });
        const bounds = new Bounds(100, 60, 200, 20);
        Object.assign(container, {
            markerRun: bounds,
            blinkGrid: 2,
            textNodes: [{ textBounds: [{ bounds }] }],
            lineMetrics: { markerAdvance: 17.1953125, baseline: 16, ascent: 16, lineHeight: 20 }
        });
        await measure();
        const marker = layout();
        if (marker?.kind !== 'shape') throw new Error('missing centered marker');
        expect(marker.box.left).toBe(100 + Math.floor((80 - 17.1953125) * 64) / 128);
    });

    it.each([
        [DIRECTION.LTR, TEXT_ALIGN.CENTER, 130],
        [DIRECTION.LTR, TEXT_ALIGN.END, 160],
        [DIRECTION.RTL, TEXT_ALIGN.END, 120],
        [DIRECTION.RTL, TEXT_ALIGN.CENTER, 150 + 13.1875 / 2]
    ] as const)(
        'aligns an isolated marker independently of a long second line (%i, %i)',
        async (direction, textAlign, expected) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
            const { styles, container, measure, layout } = fixture(async () => new Image(), '▾ ');
            Object.assign(styles, {
                listStyleImage: null,
                listStyleType: LIST_STYLE_TYPE.DISCLOSURE_OPEN,
                listStylePosition: LIST_STYLE_POSITION.INSIDE,
                direction,
                textAlign
            });
            const bounds = new Bounds(100, 60, 200, 20);
            Object.assign(container, {
                markerRun: bounds,
                textNodes: [{ textBounds: [{ bounds }] }],
                lineMetrics: { markerAdvance: 20, baseline: 16, ascent: 16, lineHeight: 20 }
            });
            await measure();
            const marker = layout();
            if (marker?.kind !== 'shape') throw new Error('missing triangle');
            expect(marker.box.left + (direction === DIRECTION.RTL ? marker.box.width : 0)).toBeCloseTo(expected);
            expect(marker.box.top + marker.box.height / 2).toBeCloseTo(40 + 16 - 13.1875 / 2);
        }
    );

    it.each([
        [DIRECTION.LTR, 300, 130],
        [DIRECTION.RTL, 240, 150],
        [DIRECTION.LTR, 208, 100],
        [DIRECTION.RTL, 358, 180]
    ] as const)(
        'positions the marker against the zoomed run or falls back at the edge (%i, %i)',
        async (direction, left, expected) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
            const { styles, container, measure, layout } = fixture(async () => new Image(), '▾ ');
            styles.listStyleImage = null;
            styles.listStyleType = LIST_STYLE_TYPE.DISCLOSURE_OPEN;
            styles.listStylePosition = LIST_STYLE_POSITION.INSIDE;
            styles.direction = direction;
            Object.assign(container, {
                markerRun: new Bounds(left, 80, 20, 40),
                layoutZoom: { x: 0, y: 0, scale: 2 },
                lineMetrics: { markerAdvance: 20, baseline: 16, lineHeight: 20 }
            });
            await measure(undefined, 2);
            const marker = layout();
            expect(marker?.kind).toBe('shape');
            if (marker?.kind === 'shape')
                expect(marker.box.left + (direction === DIRECTION.RTL ? marker.box.width : 0)).toBeCloseTo(expected);
        }
    );
});

describe('WebKit disclosure markers', () => {
    afterEach(() => vi.restoreAllMocks());

    const disclosure = (
        mode: 'fixed' | 'text' | 'system',
        width = 12,
        options: Partial<typeof FEATURES.WEBKIT_DISCLOSURE> = {},
        markerRun?: Bounds
    ) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        vi.spyOn(FEATURES, 'WEBKIT_DISCLOSURE', 'get').mockReturnValue({
            symbols: mode,
            outsideGap: mode !== 'system',
            clockwise: mode !== 'system',
            rtlInheritsFont: false,
            ...options
        });
        const { ctx, styles, container, measure, layout } = fixture(async () => new Image(), '▾ ');
        if (markerRun)
            Object.assign(container, { markerRun, lineMetrics: { markerAdvance: 12, baseline: 16, lineHeight: 20 } });
        styles.listStyleImage = null;
        styles.listStyleType = LIST_STYLE_TYPE.DISCLOSURE_OPEN;
        ctx.measureText = vi.fn(
            (text: string) =>
                ({
                    width: text === ' ' ? 4 : width,
                    fontBoundingBoxAscent: 17,
                    fontBoundingBoxDescent: 5
                }) as TextMetrics
        );
        return async (
            direction: DIRECTION,
            position: LIST_STYLE_POSITION,
            scale = 1,
            writingMode = WRITING_MODE.HORIZONTAL_TB
        ) => {
            Object.assign(styles, { direction, listStylePosition: position, writingMode });
            await measure(undefined, scale);
            const marker = layout();
            if (marker?.kind !== 'text') throw new Error('missing triangle');
            return marker;
        };
    };

    it('rounds an aligned RTL origin on the WebKit layout grid before resolving a pixel tie', async () => {
        const place = disclosure('text', 12, {}, new Bounds(100.503, 40, 12, 20));
        const marker = await place(DIRECTION.RTL, LIST_STYLE_POSITION.INSIDE);
        expect(marker.run.bounds.left).toBe(112);
    });

    it.each([
        [DIRECTION.LTR, LIST_STYLE_POSITION.OUTSIDE, 12.259, 2, 83],
        [DIRECTION.RTL, LIST_STYLE_POSITION.INSIDE, 12.25, 2, 167.5],
        [DIRECTION.RTL, LIST_STYLE_POSITION.INSIDE, 12.5, 1, 167]
    ] as const)(
        'rounds layout ties in the inline direction (%i, %i, %f, %ix)',
        async (dir, position, width, scale, x) => {
            const marker = await disclosure('text', width)(dir, position, scale);
            expect(marker.run.bounds.left).toBe(x);
            expect(marker.run.bounds.width).toBe(width);
        }
    );

    it.each([
        [WRITING_MODE.VERTICAL_RL, DIRECTION.LTR, '◂', 160, 11, 40],
        [WRITING_MODE.VERTICAL_LR, DIRECTION.RTL, '▸', 100, 69, 40],
        [WRITING_MODE.SIDEWAYS_RL, DIRECTION.RTL, '◂', 160, 69, 48],
        [WRITING_MODE.SIDEWAYS_LR, DIRECTION.LTR, '▸', 100, 65, 44],
        [WRITING_MODE.SIDEWAYS_LR, DIRECTION.RTL, '▸', 100, 33, 44]
    ] as const)('places a disclosure on the inline axis (%i, %i)', async (mode, dir, glyph, x, outside, inside) => {
        const place = disclosure('text');
        for (const position of [LIST_STYLE_POSITION.OUTSIDE, LIST_STYLE_POSITION.INSIDE]) {
            const marker = await place(dir, position, 1, mode);
            expect(marker.run.text).toBe(glyph);
            expect(marker.run.bounds.left).toBe(x);
            expect(marker.run.bounds.top).toBe(position === LIST_STYLE_POSITION.OUTSIDE ? outside : inside);
            expect(marker.ink.top).toBeLessThan(marker.run.bounds.top);
        }
    });

    it.each([
        [WRITING_MODE.VERTICAL_RL, DIRECTION.LTR, '◀', 159, 24, 40],
        // The 4px suffix is adjacent to the outside edge. The inside
        // glyph occupies its 12px advance up to the edge at y=60.
        [WRITING_MODE.VERTICAL_LR, DIRECTION.RTL, '▶', 99, 64, 48],
        [WRITING_MODE.SIDEWAYS_LR, DIRECTION.LTR, '▶', 99, 64, 48],
        [WRITING_MODE.SIDEWAYS_LR, DIRECTION.RTL, '▶', 99, 24, 40]
    ] as const)('uses the system glyph on the inline axis (%i, %i)', async (mode, dir, glyph, x, outside, inside) => {
        const place = disclosure('system');
        for (const position of [LIST_STYLE_POSITION.OUTSIDE, LIST_STYLE_POSITION.INSIDE]) {
            const marker = await place(dir, position, 1, mode);
            expect(marker.run.text).toBe(glyph);
            expect(marker.run.bounds.left).toBe(x);
            expect(marker.run.bounds.top).toBe(position === LIST_STYLE_POSITION.OUTSIDE ? outside : inside);
            expect(marker.run.bounds.width).toBe(22);
            expect(marker.run.bounds.height).toBe(12);
            expect(marker.font).toBe('20px system-ui');
            expect(marker.mode).toBe(mode);
            expect(marker.baseline).toBe(17);
        }
    });

    it('resolves the outside gap and rotation independently of the font', async () => {
        const place = disclosure('system', 12, { outsideGap: true, clockwise: true });
        const ltr = await place(DIRECTION.LTR, LIST_STYLE_POSITION.OUTSIDE, 1, WRITING_MODE.SIDEWAYS_LR);
        expect(ltr.mode).toBe(WRITING_MODE.SIDEWAYS_RL);
        expect(ltr.run.bounds.top).toBe(65);
        expect(ltr.font).toBe('20px system-ui');
        expect((await place(DIRECTION.RTL, LIST_STYLE_POSITION.OUTSIDE)).run.bounds.left).toBe(185);
    });

    it('uses the item face for inherited RTL markers only', async () => {
        const place = disclosure('system', 12, { clockwise: true, rtlInheritsFont: true });
        const ltr = await place(DIRECTION.LTR, LIST_STYLE_POSITION.INSIDE, 1, WRITING_MODE.SIDEWAYS_LR);
        const rtl = await place(DIRECTION.RTL, LIST_STYLE_POSITION.INSIDE, 1, WRITING_MODE.SIDEWAYS_LR);
        expect(ltr.mode).toBe(WRITING_MODE.SIDEWAYS_RL);
        expect(ltr.font).toBe('20px system-ui');
        expect(rtl.mode).toBe(WRITING_MODE.SIDEWAYS_LR);
        expect(rtl.font).toBeUndefined();
        expect(rtl.run.bounds.height).toBe(12);
        expect(rtl.run.bounds.top).toBe(40);
    });

    it.each([
        ['fixed', undefined, 83, 185],
        ['text', undefined, 83, 185],
        ['system', '20px system-ui', 88, 180]
    ] as const)('uses the %s font and outside gap on both sides', async (style, font, left, right) => {
        const place = disclosure(style);
        for (const dir of [DIRECTION.LTR, DIRECTION.RTL]) {
            const outside = await place(dir, LIST_STYLE_POSITION.OUTSIDE);
            const inside = await place(dir, LIST_STYLE_POSITION.INSIDE);
            expect(outside.font).toBe(font);
            expect(outside.run.bounds.left).toBe(dir === DIRECTION.RTL ? right : left);
            expect(inside.run.bounds.left).toBe(dir === DIRECTION.RTL ? 168 : 100);
        }
    });
});

describe('list markers', () => {
    it('uses half the layout-pixel ascent to size a Blink gradient, independent of capture scale', async () => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        try {
            const { styles, measure, layout, container } = fixture(vi.fn());
            const gradient: CSSLinearGradientImage = { type: CSSImageType.LINEAR_GRADIENT, angle: 0, stops: [] };
            styles.listStyleImage = gradient;
            Object.assign(container, { blinkGrid: 2, lineMetrics: { baseline: 14.5, ascent: 12.5, lineHeight: 20 } });
            for (const scale of [1, 2]) {
                await measure(undefined, scale);
                expect(layout()?.ink).toEqual(new Bounds(90.5, 48.5, 6, 6));
            }
        } finally {
            model.mockRestore();
        }
    });

    it.each([
        ['dot.svg', 1, true],
        ['dot.svg', 2, false],
        ['dot.png', 1, false]
    ] as const)('clips %s to the Blink output grid at %sx only when needed', async (src, scale, clipped) => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        try {
            const image = { naturalWidth: 48, naturalHeight: 20, src } as HTMLImageElement;
            const { ctx, text, styles, measure, layout, container } = fixture(async () => image);
            Object.assign(container, { blinkGrid: 2 });
            Object.assign(ctx, { beginPath: vi.fn(), rect: vi.fn(), clip: vi.fn() });
            await measure(undefined, scale);
            const marker = layout();
            if (!marker) throw new Error('missing image');
            renderListMarker(ctx, text, styles, marker);
            expect(ctx.drawImage).toHaveBeenCalledWith(image, 72.5, 46, 24, 10);
            expect(ctx.clip).toHaveBeenCalledTimes(clipped ? 1 : 0);
            if (clipped) expect(ctx.rect).toHaveBeenCalledWith(73, 46, 24, 10);
        } finally {
            model.mockRestore();
        }
    });

    it.each(['', 'AZ'])('uses explicit disclosure content %j instead of a triangle', async (markerText) => {
        const { ctx, measure, styles, container, layout } = fixture(async () => new Image(), '▾ ');
        styles.listStyleType = LIST_STYLE_TYPE.DISCLOSURE_OPEN;
        styles.listStyleImage = null;
        Object.assign(container, { markerText });
        ctx.measureText = vi.fn(() => ({ width: 24 }) as TextMetrics);
        await measure();
        if (markerText === '') expect(layout()).toBeUndefined();
        else expect(layout()).toMatchObject({ kind: 'text', run: { text: markerText } });
    });

    it('uses the intrinsic image-set density once for both measurement and painting', async () => {
        const image = { naturalWidth: 48, naturalHeight: 20 } as HTMLImageElement;
        const { ctx, text, styles, measure, layout } = fixture(async () => image);
        await measure();
        const marker = layout();
        if (!marker || marker.kind !== 'image') throw new Error('missing marker');
        expect(marker.ink).toEqual(new Bounds(69, 46, 24, 10));
        renderListMarker(ctx, text, styles, marker);
        expect(ctx.drawImage).toHaveBeenCalledWith(image, 69, 46, 24, 10);
        expect(ctx.restore).toHaveBeenCalledTimes(2);
    });

    it.each([true, false])(
        'matches WebKit inside gradient and image-set sizing (font-sized markers %s)',
        async (small) => {
            const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            const mode = vi.spyOn(FEATURES, 'FONT_SIZED_MARKERS', 'get').mockReturnValue(small);
            try {
                const image = { naturalWidth: 48, naturalHeight: 20 } as HTMLImageElement;
                const { measure, layout, styles } = fixture(async () => image);
                await measure();
                expect(layout()?.ink).toEqual(small ? new Bounds(69, 46, 24, 10) : new Bounds(45, 40, 48, 20));
                styles.listStylePosition = LIST_STYLE_POSITION.INSIDE;
                const gradient: CSSLinearGradientImage = { type: CSSImageType.LINEAR_GRADIENT, angle: 0, stops: [] };
                styles.listStyleImage = gradient;
                await measure();
                expect(layout()?.ink).toEqual(small ? new Bounds(100, 48, 8, 8) : new Bounds(100, 40, 80, 16));
            } finally {
                model.mockRestore();
                mode.mockRestore();
            }
        }
    );

    it('uses the geometric fallback on failure without sending a second resource error', async () => {
        const { context, measure, layout } = fixture(async () => {
            throw new Error('unavailable');
        });
        await measure();
        expect(layout()?.kind).toBe('shape');
        expect(context.logger.error).toHaveBeenCalledOnce();
    });

    it('cancels waiting for a pending marker without cancelling its shared load or dispatching an error', async () => {
        let resolve!: (image: HTMLImageElement) => void;
        const work = new Promise<HTMLImageElement>((done) => {
            resolve = done;
        });
        const { ctx, context, measure, layout } = fixture(() => work);
        const controller = new AbortController();
        const pending = measure(controller.signal);
        controller.abort();
        await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
        expect(ctx.restore).toHaveBeenCalledOnce();
        expect(context.logger.error).not.toHaveBeenCalled();
        expect(layout()).toBeUndefined();
        resolve({ naturalWidth: 48, naturalHeight: 20 } as HTMLImageElement);
        await measure();
        expect(layout()?.kind).toBe('image');
    });
});
