import { ok } from 'assert';
import { afterEach, expect, vi } from 'vitest';
import { FEATURES } from '../../../core/features';
import { Bounds } from '../../../css/layout/bounds';
import { BORDER_STYLE } from '../../../css/property-descriptors/border-style';
import { OUTLINE_STYLE } from '../../../css/property-descriptors/outline';
import { ZERO_LENGTH } from '../../../css/types/length-percentage';
import type { ElementContainer } from '../../../dom/element-container';
import { createMockContext } from '../../__mocks__/canvas';
import { BoundCurves } from '../../bound-curves';
import type { ElementPaint } from '../../stacking-context';
import { Vector } from '../../vector';
import { reserveSurface, type SurfaceBudget } from '../surface-bounds';
import { BorderRenderer, BorderRendererDependencies, PathCallbacks } from '../border-renderer';
import { borderShades } from '../border-relief';

describe('BorderRenderer', () => {
    afterEach(() => vi.restoreAllMocks());

    function border(model: typeof FEATURES.CSS_PAINT_MODEL, length: number, width: number, joined = false, radius = 0) {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
        const ctx = createMockContext();
        ctx.lineCap = 'square';
        ctx.lineDashOffset = 17;
        const path = vi.fn();
        const renderer = new BorderRenderer({ ctx }, { path, formatPath: vi.fn() });
        const corner = [{ ...ZERO_LENGTH, number: radius }];
        const container = {
            bounds: new Bounds(0, 0, length, 40),
            styles: {
                borderTopLeftRadius: corner,
                borderTopRightRadius: corner,
                borderBottomLeftRadius: corner,
                borderBottomRightRadius: corner,
                borderTopWidth: width,
                borderRightWidth: joined ? width : 0,
                borderBottomWidth: joined ? width : 0,
                borderLeftWidth: joined ? width : 0
            }
        } as ElementContainer;
        const paint = { container, curves: new BoundCurves(container, 1) } as ElementPaint;
        return {
            ctx,
            renderer,
            container,
            paint,
            path,
            render: (style = BORDER_STYLE.DOTTED, color = 0xff000080, scale = 1) =>
                renderer.render(
                    paint,
                    [0, 1, 2, 3].map((i) => ({ style, color, width: joined || !i ? width : 0 })),
                    scale
                )
        };
    }

    it.each(['blink', 'gecko', 'webkit'] as const)(
        'limits negative outline offsets independently on each axis in %s',
        (model) => {
            const { renderer, ctx, paint, container } = border(model, 100, 0);
            Object.assign(container.styles, {
                outlineStyle: OUTLINE_STYLE.SOLID,
                outlineWidth: 4,
                outlineOffset: -45,
                outlineColor: null,
                color: 0xff0000ff
            });
            renderer.renderOutline(paint, 1);
            if (model === 'webkit') {
                expect(ctx.fill).not.toHaveBeenCalled();
            } else {
                expect(ctx.rect).toHaveBeenCalledExactlyOnceWith(41, 16, 18, 8);
                expect(ctx.fill).toHaveBeenCalledExactlyOnceWith('evenodd');
                expect(ctx.fillStyle).toBe('rgb(255,0,0)');
            }
        }
    );

    it.each([
        ['webkit', 1, 2, 1, 0, true],
        ['webkit', 1, 3, 1, 0, false],
        ['webkit', 1, 2, 1, 7, false],
        ['gecko', 2, 2, 1, 0, true],
        ['blink', 1, 3, 1, 0, true],
        ['blink', 1, 1, 3, 0, false]
    ] as const)(
        'resolves a thin %s double outline of width %i at scale %i on grid %i with radius %i',
        (model, width, scale, grid, radius, solid) => {
            const { renderer, ctx, paint, container } = border(model, 84, 0, false, radius);
            const draw = vi.spyOn(renderer, 'render').mockImplementation(() => {});
            Object.assign(container, { blinkGrid: grid });
            Object.assign(container.styles, {
                outlineStyle: OUTLINE_STYLE.DOUBLE,
                outlineWidth: width,
                outlineOffset: 0,
                outlineColor: 0xff0000ff
            });
            renderer.renderOutline(paint, scale);
            if (!solid) expect(draw).toHaveBeenCalledOnce();
            else {
                expect(draw).not.toHaveBeenCalled();
                expect(ctx.rect).toHaveBeenNthCalledWith(2, 0, 0, 84, 40);
                expect(ctx.fill).toHaveBeenCalledExactlyOnceWith('evenodd');
            }
        }
    );

    it('preserves an explicitly transparent outline even when currentColor is visible', () => {
        const { renderer, ctx, paint, container } = border('blink', 100, 0);
        Object.assign(container.styles, {
            outlineStyle: OUTLINE_STYLE.SOLID,
            outlineWidth: 4,
            outlineOffset: -6,
            outlineColor: 0,
            color: 0xff0000ff
        });
        renderer.renderOutline(paint, 1);
        expect(ctx.beginPath).not.toHaveBeenCalled();
    });

    it.each([
        [OUTLINE_STYLE.DASHED, BORDER_STYLE.DASHED],
        [OUTLINE_STYLE.DOTTED, BORDER_STYLE.DOTTED],
        [OUTLINE_STYLE.DOUBLE, BORDER_STYLE.DOUBLE]
    ] as const)('uses the matching border pattern for outline style %i', (outlineStyle, style) => {
        const { renderer, paint, container } = border('gecko', 100, 0, true, 12);
        const draw = vi.spyOn(renderer, 'render').mockImplementation(() => {});
        Object.assign(container.styles, { outlineStyle, outlineColor: 0xff0000ff, outlineWidth: 4, outlineOffset: -8 });
        renderer.renderOutline(paint, 2);
        expect(draw).toHaveBeenCalledExactlyOnceWith(
            expect.objectContaining({
                container: expect.objectContaining({ bounds: new Bounds(4, 4, 92, 32) }),
                curves: expect.objectContaining({ radii: Array(4).fill([8, 8]) })
            }),
            Array(4).fill({ style, width: 4, color: 0xff0000ff }),
            2
        );
        expect(paint.curves.radii).toEqual(Array(4).fill([12, 12]));
    });

    it.each(['plain', 'legend', 'replaced', 'mixed', 'rounded'] as const)(
        'paints unequal solid sides of a %s box without dropping per-side geometry',
        (kind) => {
            const { ctx, container } = border('webkit', 60, 3, true, kind === 'rounded' ? 8 : 0);
            Object.assign(container.styles, { borderRightWidth: 7, borderBottomWidth: 4, borderLeftWidth: 2 });
            if (kind === 'legend') Object.assign(container, { legendBounds: new Bounds(9, 0, 20, 12) });
            if (kind === 'replaced') Object.assign(container, { intrinsicWidth: 60 });
            const paint = { container, curves: new BoundCurves(container, 1) } as ElementPaint;
            const renderer = new BorderRenderer({ ctx }, { path: vi.fn(), formatPath: vi.fn() });
            const sides = [3, 7, 4, 2].map((width, i) => ({
                width,
                style: BORDER_STYLE.SOLID,
                color: kind === 'mixed' && !i ? 0x00ff0080 : 0xff000080
            }));
            renderer.render(paint, sides);
            if (kind === 'plain') expect(ctx.fill).toHaveBeenCalledExactlyOnceWith('evenodd');
            else expect(ctx.fill).toHaveBeenCalledTimes(4);
        }
    );

    it('fills a translucent rounded Blink border once, with an inset hole', () => {
        const { ctx, render, path } = border('blink', 60, 4, true, 8);
        render(BORDER_STYLE.SOLID);
        expect(ctx.roundRect).toHaveBeenNthCalledWith(1, 0, 0, 60, 40, Array(4).fill({ x: 8, y: 8 }));
        expect(ctx.roundRect).toHaveBeenNthCalledWith(2, 4, 4, 52, 32, Array(4).fill({ x: 4, y: 4 }));
        expect(ctx.fill).toHaveBeenCalledExactlyOnceWith('evenodd');
        expect(ctx.fillStyle).toBe('rgba(255,0,0,0.5019607843137255)');
        expect(path).not.toHaveBeenCalled();
    });

    it.each([
        ['blink', 1, 8, 0],
        ['blink', 4, 20, 0],
        ['blink', 4, 8, 0.5],
        ['webkit', 4, 8, 0],
        ['gecko', 4, 8, 0]
    ] as const)('preserves individual sides for %s width %i, radius %i, offset %f', (model, width, radius, offset) => {
        const { ctx, render, path } = border(model, 60, width, true, radius);
        vi.mocked(ctx.getTransform).mockReturnValue({ a: 1, b: 0, c: 0, d: 1, e: offset, f: 0 } as DOMMatrix);
        render(BORDER_STYLE.SOLID);
        expect(ctx.roundRect).not.toHaveBeenCalled();
        expect(path).toHaveBeenCalledTimes(4);
        expect(ctx.fill).toHaveBeenCalledTimes(4);
    });

    it('restores a legend cutout if the first side throws', () => {
        const { ctx, render, path, container } = border('blink', 60, 4, true, 8);
        Object.assign(container, { legendBounds: new Bounds(9, 0, 20, 12) });
        path.mockImplementationOnce(() => {
            throw new Error('bad path');
        });
        expect(() => render(BORDER_STYLE.SOLID)).toThrow('bad path');
        expect(ctx.rect).toHaveBeenCalledWith(0, 0, 9, 40);
        expect(ctx.rect).toHaveBeenCalledWith(29, 0, 31, 40);
        expect(ctx.clip).toHaveBeenCalledOnce();
        expect(ctx.restore).toHaveBeenCalledOnce();
    });

    it.each([
        [0, 1, -1, 0],
        [1, 0, 0.25, 1]
    ])('keeps all four cubic border paths under a transform (%s, %s, %s, %s)', (a, b, c, d) => {
        const { ctx, render, path } = border('blink', 60, 4, true, 8);
        vi.mocked(ctx.getTransform).mockReturnValue({ a, b, c, d, e: 0, f: 0 } as DOMMatrix);
        render(BORDER_STYLE.SOLID);
        expect(ctx.roundRect).not.toHaveBeenCalled();
        expect(path).toHaveBeenCalledTimes(4);
        expect(ctx.fill).toHaveBeenCalledTimes(4);
    });

    it('squares off the inner corners when the inset consumes the radius', () => {
        const { ctx, render } = border('blink', 60, 4, true, 3);
        vi.mocked(ctx.getTransform).mockReturnValue({ a: 2, b: 0, c: 0, d: 2, e: -6, f: 4 } as DOMMatrix);
        render(BORDER_STYLE.SOLID, 0xff, 2);
        expect(ctx.roundRect).toHaveBeenLastCalledWith(4, 4, 52, 32, [0, 0, 0, 0]);
        expect(ctx.fill).toHaveBeenCalledExactlyOnceWith('evenodd');
    });

    it.each([
        [0x000000ff, 'rgb(0,0,0)', 'rgb(84,84,84)'],
        [0x008000ff, 'rgb(0,44,0)', 'rgb(0,128,0)'],
        [0xff0000ff, 'rgb(171,0,0)', 'rgb(255,0,0)']
    ] as const)('uses contrast-based relief highlights on gray-table Blink for %i', (color, low, high) => {
        const { ctx, render } = border('blink', 60, 4, true);
        vi.spyOn(FEATURES, 'GRAY_TABLE_BORDER', 'get').mockReturnValue(true);
        const fills: unknown[] = [];
        vi.mocked(ctx.fill).mockImplementation(() => {
            fills.push(ctx.fillStyle);
        });
        render(BORDER_STYLE.INSET, color);
        expect(fills).toEqual([low, high, high, low]);
    });

    it.each([
        [0x000000ff, 0x000000ff, 0x545454ff],
        [0x20202080, 0x20202080, 0x74747480],
        [0x212121ff, 0x000000ff, 0x757575ff],
        [0x080919ff, 0x080919ff, 0x23276dff]
    ])('preserves very dark shadows on early WebKit for %i', (color, dark, light) => {
        vi.spyOn(FEATURES, 'WEBKIT_SINGLE_HIGHLIGHT', 'get').mockReturnValue(true);
        expect(borderShades(color, false, true)).toEqual([dark, light]);
    });

    it.each([
        ['blink', 84, 168],
        ['webkit', 84, 168],
        ['gecko', 76, 178]
    ] as const)('reverses the two relief bands at the bottom and left in %s', (model, dark, light) => {
        const { ctx, render } = border(model, 60, 4, true);
        const low = `rgb(${dark},${dark},${dark})`;
        const high = `rgb(${light},${light},${light})`;
        const fills: unknown[] = [];
        vi.mocked(ctx.fill).mockImplementation(() => {
            fills.push(ctx.fillStyle);
        });
        render(BORDER_STYLE.GROOVE, 0xff);
        expect(fills).toEqual([low, high, high, low, high, low, low, high]);
        fills.length = 0;
        render(BORDER_STYLE.RIDGE, 0xff);
        expect(fills).toEqual([high, low, low, high, low, high, high, low]);
    });

    it.each([
        ['blink', 2, 1],
        ['gecko', 1, 1],
        ['webkit', 1, 1],
        ['webkit', 2, 8]
    ] as const)('resolves a 1px groove in %s at %ix to %i fills', (model, scale, expected) => {
        const { ctx, render } = border(model, 60, 1, true);
        render(BORDER_STYLE.GROOVE, 0xff, scale);
        expect(ctx.fill).toHaveBeenCalledTimes(expected);
        if (expected === 1) expect(ctx.fill).toHaveBeenCalledWith('evenodd');
    });

    it.each([
        [2, 1],
        [3, 2]
    ])('uses %ipx for a double edge with %i band(s)', (width, count) => {
        const { ctx, render, path } = border('blink', 60, width, false, 8);
        render(BORDER_STYLE.DOUBLE);
        expect(path).toHaveBeenCalledTimes(count);
        expect(ctx.fill).toHaveBeenCalledTimes(count);
        if (count === 2) expect(path.mock.calls[0]).not.toEqual(path.mock.calls[1]);
    });

    it.each([
        ['blink', 4, 1, 0xff, [0, 1, 3, 4]],
        ['gecko', 5, 2, 0xff, [0, 2, 3, 5]],
        ['webkit', 4, 1, 0xff, [0, 4]],
        ['webkit', 5, 1, 0x80, [0, 1, 4, 5]],
        ['webkit', 4, 3, 0x80, [0, 1, 8 / 3, 4]]
    ] as const)('aligns uniform %s double stripes at width %i and scale %i', (model, width, scale, color, insets) => {
        const { ctx, render, path } = border(model, 60, width, true);
        render(BORDER_STYLE.DOUBLE, color, scale);
        expect(vi.mocked(ctx.rect).mock.calls).toEqual(insets.map((i) => [i, i, 60 - i * 2, 40 - i * 2]));
        expect(ctx.fill).toHaveBeenCalledExactlyOnceWith('evenodd');
        expect(path).not.toHaveBeenCalled();
    });

    it('splits three Blink layout pixels into two bands at an export scale of two', () => {
        const { ctx, container, render } = border('blink', 60, 1.5, true);
        Object.assign(container, { blinkGrid: 2 });
        render(BORDER_STYLE.DOUBLE, 0xff, 2);
        expect(vi.mocked(ctx.rect).mock.calls.map(([left]) => left)).toEqual([0, 0.5, 1, 1.5]);
        expect(ctx.fill).toHaveBeenCalledExactlyOnceWith('evenodd');
    });

    it('keeps both stripe centres when the export is coarser than the layout grid', () => {
        const { ctx, container, render } = border('blink', 60, 4, true);
        Object.assign(container, { blinkGrid: 2 });
        render(BORDER_STYLE.DOUBLE);
        expect(ctx.scale).toHaveBeenCalledExactlyOnceWith(0.5, 0.5);
        expect(ctx.strokeRect).toHaveBeenNthCalledWith(1, 1.5, 1.5, 117, 77);
        expect(ctx.strokeRect).toHaveBeenNthCalledWith(2, 6.5, 6.5, 107, 67);
        expect(ctx.restore).toHaveBeenCalledOnce();
    });

    it('restores stroke state after a failed fractional stripe', () => {
        const { ctx, container, render } = border('blink', 60, 4, true);
        Object.assign(container, { blinkGrid: 2 });
        vi.mocked(ctx.strokeRect).mockImplementationOnce(() => {
            throw new Error('stroke failed');
        });
        expect(() => render(BORDER_STYLE.DOUBLE)).toThrow('stroke failed');
        expect(ctx.restore).toHaveBeenCalledOnce();
    });

    it('avoids inverted strokes when the inner sides meet', () => {
        const { ctx, container, render } = border('blink', 6, 4, true);
        Object.assign(container, { blinkGrid: 2 });
        render(BORDER_STYLE.DOUBLE);
        expect(ctx.strokeRect).not.toHaveBeenCalled();
        expect(ctx.fill).toHaveBeenCalledExactlyOnceWith('evenodd');
    });

    it('counts layout zoom once when deciding whether two bands fit', () => {
        const { ctx, container, render } = border('blink', 60, 1, true);
        Object.assign(container, { blinkGrid: 1, layoutZoom: { x: 0, y: 0, scale: 3 } });
        render(BORDER_STYLE.DOUBLE, 0xff);
        expect(vi.mocked(ctx.rect).mock.calls.map(([left]) => left)).toEqual([0, 1 / 3, 1 - 1 / 3, 1]);
        expect(ctx.fill).toHaveBeenCalledExactlyOnceWith('evenodd');
    });

    it('keeps a single band under fractional zoom', () => {
        const { ctx, container, render } = border('blink', 60, 1.6, true);
        Object.assign(container, { blinkGrid: 2, layoutZoom: { x: 0, y: 0, scale: 0.625 } });
        render(BORDER_STYLE.DOUBLE, 0xff, 2);
        expect(vi.mocked(ctx.rect).mock.calls.map(([left]) => left)).toEqual([0, 1.6]);
    });

    it('subtracts the actual stripe inset from both radii', () => {
        const { ctx, render } = border('blink', 60, 8, true, 10);
        render(BORDER_STYLE.DOUBLE);
        expect(ctx.roundRect).toHaveBeenNthCalledWith(2, 3, 3, 54, 34, Array(4).fill({ x: 7, y: 7 }));
        expect(ctx.roundRect).toHaveBeenNthCalledWith(3, 5, 5, 50, 30, Array(4).fill({ x: 5, y: 5 }));
        expect(ctx.fill).toHaveBeenCalledExactlyOnceWith('evenodd');
    });

    it('keeps the per-side WebKit joins at high density and snaps each stripe to device pixels', () => {
        const { path, render } = border('webkit', 60, 4, true);
        render(BORDER_STYLE.DOUBLE, 0xff, 2);
        expect(path).toHaveBeenCalledTimes(8);
        expect(path).toHaveBeenNthCalledWith(1, [
            new Vector(0, 0),
            new Vector(60, 0),
            new Vector(58.5, 1.5),
            new Vector(1.5, 1.5)
        ]);
        expect(path).toHaveBeenNthCalledWith(2, [
            new Vector(2.5, 2.5),
            new Vector(57.5, 2.5),
            new Vector(56, 4),
            new Vector(4, 4)
        ]);
    });

    it('keeps scaled square Gecko edges separate at unit density', () => {
        const { ctx, render, path } = border('gecko', 60, 7, true);
        vi.mocked(ctx.getTransform).mockReturnValue({ a: 0.85, b: 0, c: 0, d: 0.85, e: 4.5, f: 3 } as DOMMatrix);
        render(BORDER_STYLE.DOUBLE);
        expect(path).toHaveBeenCalledTimes(8);
    });

    it('aligns the translated Gecko stripes to one shared edge', () => {
        const { ctx, render } = border('gecko', 60, 4, true);
        vi.mocked(ctx.getTransform).mockReturnValue({ a: 1, b: 0, c: 0, d: 1, e: 0.25, f: 0.75 } as DOMMatrix);
        render(BORDER_STYLE.DOUBLE);
        expect(ctx.rect).toHaveBeenNthCalledWith(1, -0.25, 0.25, 60, 40);
        expect(ctx.rect).toHaveBeenNthCalledWith(2, 0.75, 1.25, 58, 38);
    });

    it('paints both rounded double bands with one even-odd fill', () => {
        const { ctx, render, path } = border('blink', 60, 5, true, 10);
        render(BORDER_STYLE.DOUBLE);
        expect(path).not.toHaveBeenCalled();
        expect(ctx.roundRect).toHaveBeenCalledTimes(4);
        for (const inset of [0, 2, 3, 5]) {
            const radii = Array(4).fill({ x: 10 - inset, y: 10 - inset });
            expect(ctx.roundRect).toHaveBeenCalledWith(inset, inset, 60 - 2 * inset, 40 - 2 * inset, radii);
        }
        expect(ctx.fill).toHaveBeenCalledOnce();
        expect(ctx.fill).toHaveBeenCalledWith('evenodd');
    });

    it('collapses a sub-three-pixel WebKit band after layout-unit conversion', () => {
        const { path, render } = border('webkit', 60, 2.4, true);
        render(BORDER_STYLE.DOUBLE, 0xff, 1.25);
        expect(path).toHaveBeenCalledTimes(4);
    });

    it('preserves fractional rounded Gecko edges at high density', () => {
        const { container, ctx, render } = border('gecko', 60, 4, true, 8);
        Object.assign(container, { bounds: new Bounds(0, 0.25, 60, 40) });
        render(BORDER_STYLE.DOUBLE, 0xff, 2);
        expect(ctx.roundRect).toHaveBeenNthCalledWith(2, 1, 1.25, 58, 38, Array(4).fill({ x: 7, y: 7 }));
    });

    it('aligns both WebKit stripes from their original half-pixel position', () => {
        const { container, path, render } = border('webkit', 60, 1, true);
        Object.assign(container, { bounds: new Bounds(0, 0.5, 60, 40) });
        render(BORDER_STYLE.DOUBLE, 0xff, 3);
        expect(path).toHaveBeenCalledTimes(8);
        const top: Vector[] = path.mock.calls[1]?.[0];
        expect(top.map((p) => p.y)).toEqual([1, 1, 4 / 3, 4 / 3]);
    });

    it.each([
        [2, 1, 1, 0.5, 0.5],
        [1, 2, 1.5, 1, 0.5],
        [1.5, 1, 1.33333, 2 / 3, 2 / 3],
        [2, 2, 1.25, 0.75, 0.5]
    ])(
        'places the two bands on a %sx grid with %sx zoom and %spx CSS width',
        (blinkGrid, zoom, width, leading, trailing) => {
            const { container, path, render } = border('blink', 60, width, true);
            Object.assign(container, { blinkGrid, layoutZoom: { scale: zoom } });
            render(BORDER_STYLE.GROOVE, 0x00800080, 3);
            expect(path).toHaveBeenCalledTimes(8);
            // Top starts with the outer band, right and bottom with the inner one.
            const top: Vector[] = path.mock.calls[0]![0];
            const right: Vector[] = path.mock.calls[2]![0];
            const bottom: Vector[] = path.mock.calls[4]![0];
            expect(top[3]!.y).toBeCloseTo(leading, 8);
            expect(right[0]!.x).toBeCloseTo(60 - trailing, 8);
            expect(bottom[0]!.y).toBeCloseTo(40 - trailing, 8);
        }
    );

    it('keeps the curved midpoint and paints the outer arc first on a dense Blink display', () => {
        const { container, path, render } = border('blink', 60, 1.5, true, 8);
        Object.assign(container, { blinkGrid: 2 });
        render(BORDER_STYLE.RIDGE, 0x008000ff);
        expect(path).toHaveBeenCalledTimes(8);
        expect(path.mock.calls[0]![0][2]).toMatchObject({ end: { y: 0.75 } });
        expect(path.mock.calls[2]![0][0]).toMatchObject({ end: { x: 60 } });
    });

    it.each([BORDER_STYLE.GROOVE, BORDER_STYLE.RIDGE])(
        'meets each opaque band at a hard and a shaded join (%s)',
        (style) => {
            const { ctx, container, render, path } = border('blink', 60, 5, true);
            Object.assign(container, { blinkGrid: 1 });
            const fills: unknown[] = [];
            vi.mocked(ctx.fillRect).mockImplementation(() => {
                fills.push(ctx.fillStyle);
            });
            render(style, 0x008000ff);
            expect(path).not.toHaveBeenCalled();
            expect(vi.mocked(ctx.fillRect).mock.calls).toEqual([
                [0, 0, 60, 3],
                [0, 3, 60, 2],
                [0, 35, 60, 3],
                [0, 38, 60, 2],
                [0, 0, 3, 40],
                [3, 0, 2, 40],
                [55, 0, 3, 40],
                [58, 0, 2, 40]
            ]);
            expect(new Set(fills).size).toBe(2);
            expect(fills).toEqual(Array(4).fill(fills.slice(0, 2)).flat());
            expect(fills[style === BORDER_STYLE.GROOVE ? 0 : 1]).toBe('rgb(0,44,0)');
            expect(ctx.save).toHaveBeenCalledTimes(2);
            expect(ctx.restore).toHaveBeenCalledTimes(2);
        }
    );

    it('restores the relief clip on an interrupted side', () => {
        const { ctx, container, render } = border('blink', 60, 1, true);
        Object.assign(container, { blinkGrid: 2 });
        vi.mocked(ctx.clip).mockImplementationOnce(() => {
            throw new Error('join');
        });
        expect(() => render(BORDER_STYLE.GROOVE, 0xff)).toThrow('join');
        expect(ctx.restore).toHaveBeenCalledOnce();
    });

    it.each(['alpha', 'rotated', 'oversize', 'collapsed', 'legend'])('keeps the side paths for a %s relief', (kind) => {
        const { ctx, container, render, path } = border('blink', 60, kind === 'collapsed' ? 21 : 4, true);
        Object.assign(container, { blinkGrid: 2 });
        if (kind === 'rotated')
            vi.mocked(ctx.getTransform).mockReturnValue({ a: 0, b: 1, c: -1, d: 0, e: 0, f: 0 } as DOMMatrix);
        if (kind === 'oversize')
            vi.mocked(ctx.getTransform).mockReturnValue({ a: 100, b: 0, c: 0, d: 100, e: 0, f: 0 } as DOMMatrix);
        if (kind === 'legend') Object.assign(container, { legendBounds: new Bounds(10, 0, 12, 10) });
        render(BORDER_STYLE.RIDGE, kind === 'alpha' ? 0x00800080 : 0x008000ff);
        expect(ctx.fillRect).not.toHaveBeenCalled();
        expect(path).toHaveBeenCalledTimes(8);
    });

    it.each([1, 2, 3])('shares the image layout grid with its solid frame at %sx output', (scale) => {
        const { ctx, container, render, paint } = border('blink', 42, 1, true);
        Object.assign(container, { bounds: new Bounds(3.5, 2.5, 42, 22), intrinsicWidth: 200, blinkGrid: 2 });
        Object.assign(paint, { curves: new BoundCurves(container, 2) });
        render(BORDER_STYLE.SOLID, 0x00ff00ff, scale);
        if (scale === 2) {
            expect(ctx.rect).toHaveBeenCalledWith(3.5, 2.5, 42, 22);
            expect(ctx.rect).toHaveBeenCalledWith(4.5, 3.5, 40, 20);
            expect(ctx.fill).toHaveBeenCalledWith('evenodd');
        } else {
            expect(ctx.strokeRect).toHaveBeenCalledExactlyOnceWith(4, 3, 41, 21);
            expect(ctx.setLineDash).toHaveBeenCalledWith([]);
            expect(ctx.lineWidth).toBe(1);
            expect(ctx.fill).not.toHaveBeenCalled();
        }
    });

    it('uses the same snapped image border on a 1x display with layout zoom', () => {
        const { ctx, container, render, paint } = border('blink', 42, 1, true);
        Object.assign(container, {
            bounds: new Bounds(3.5, 2.5, 42, 22),
            intrinsicWidth: 200,
            layoutZoom: { scale: 2, x: 0, y: 0 },
            blinkGrid: 1
        });
        Object.assign(paint, { curves: new BoundCurves(container, 1) });
        render(BORDER_STYLE.SOLID, 0x00ff00ff, 1);
        expect(ctx.rect).toHaveBeenCalledWith(3.5, 2.5, 42, 22);
        expect(ctx.rect).toHaveBeenCalledWith(4.5, 3.5, 40, 20);
    });

    it('restores the stroke style after a failed image border', () => {
        const { ctx, container, render } = border('blink', 42, 1, true);
        Object.assign(container, { intrinsicWidth: 200, blinkGrid: 2 });
        vi.mocked(ctx.strokeRect).mockImplementationOnce(() => {
            throw new Error('border stroke');
        });
        expect(() => render(BORDER_STYLE.SOLID)).toThrow('border stroke');
        expect(ctx.restore).toHaveBeenCalledOnce();
    });

    it('uses circular four-pixel dots on a two-pixel display at 1x export', () => {
        const { ctx, container, render } = border('blink', 60, 2, true);
        Object.assign(container, { blinkGrid: 2 });
        render(BORDER_STYLE.DOTTED, 0xff0000ff);
        expect(ctx.scale).toHaveBeenCalledWith(0.5, 0.5);
        expect(ctx.lineCap).toBe('round');
        expect(ctx.moveTo).toHaveBeenCalledWith(2, 2);
        expect(ctx.lineWidth).toBe(4);
        expect(ctx.transform).toHaveBeenCalledTimes(2);
    });

    it('keeps one full tile per capture, repaints on a changed key and releases on demand', () => {
        const { ctx, container, paint } = border('blink', 60, 2, true);
        Object.assign(container, { blinkGrid: 2 });
        const scratch = createMockContext();
        const budget: SurfaceBudget = { pixels: 7 };
        const tile = document.createElement('canvas');
        Object.assign(tile, { getContext: () => scratch });
        const createElement = vi
            .fn((): HTMLCanvasElement => Object.assign(document.createElement('canvas'), { getContext: () => scratch }))
            .mockReturnValueOnce(tile);
        Object.assign(ctx.canvas, { ownerDocument: { createElement }, width: 300, height: 200 });
        const renderer = new BorderRenderer({ ctx, budget }, { path: vi.fn(), formatPath: vi.fn() });
        const paintRow = (color: number, x: number) => {
            vi.mocked(ctx.getTransform).mockReturnValue({ a: 2, b: 0, c: 0, d: 2, e: x, f: 0 } as DOMMatrix);
            renderer.render(
                paint,
                Array.from({ length: 4 }, () => ({ style: BORDER_STYLE.DOTTED, color, width: 2 })),
                2
            );
        };
        paintRow(0xff000080, 0);
        expect(budget.pixels).toBe(7 + 4 * 120 * 80);
        paintRow(0xff000040, 120);
        expect(scratch.stroke).toHaveBeenCalledTimes(4);
        expect(ctx.drawImage).toHaveBeenNthCalledWith(2, tile, 120, 0);
        paintRow(0x00ff0080, 0);
        expect(scratch.clearRect).not.toHaveBeenCalled();
        expect([tile.width, tile.height]).toEqual([0, 0]);
        expect(scratch.stroke).toHaveBeenCalledTimes(8);
        expect(createElement).toHaveBeenCalledTimes(2);
        const previous = budget.sample?.bitmap;
        Object.assign(container, { blinkGrid: 3 });
        paintRow(0x00ff0080, 0);
        expect(scratch.stroke).toHaveBeenCalledTimes(12);
        expect(createElement).toHaveBeenCalledTimes(3);
        expect([previous?.width, previous?.height]).toEqual([0, 0]);
        const nextTile = budget.sample?.bitmap;
        expect(reserveSurface(budget, 1, 1)).toBe(4);
        expect([budget.pixels, nextTile?.width, nextTile?.height]).toEqual([11, 0, 0]);
        expect(budget.sample).toBeUndefined();

        paintRow(0x00ff0080, 0);
        const cached = budget.sample?.bitmap;
        vi.mocked(ctx.drawImage).mockImplementationOnce(() => {
            throw Error('transfer failed');
        });
        expect(() => paintRow(0x00ff0080, 120)).toThrow('transfer failed');
        expect([budget.pixels, cached?.width, cached?.height]).toEqual([11, 0, 0]);
        expect(budget.sample).toBeUndefined();
    });

    it.each(['ok', 'missing', 'denied', 'stroke', 'draw', 'tilted'] as const)(
        'composites translucent dotted corners once and releases a %s surface',
        (mode) => {
            const { ctx, container, paint } = border('blink', 60, 2, true);
            Object.assign(container, { blinkGrid: 2 });
            const m = { a: 2, b: mode === 'tilted' ? 0.1 : 0, c: 0, d: 2, e: -30, f: 10 } as DOMMatrix;
            vi.mocked(ctx.getTransform).mockReturnValue(m);
            const offscreen = createMockContext();
            const buffer = document.createElement('canvas');
            const budget = { pixels: mode === 'denied' ? Number.MAX_SAFE_INTEGER : 0 };
            const start = budget.pixels;
            const createElement = vi.fn(() => buffer);
            const getContext = vi.fn(() => {
                expect(buffer.width).toBe(72);
                expect(buffer.height).toBe(40);
                expect(budget.pixels).toBeGreaterThan(start);
                return mode === 'missing' ? null : offscreen;
            });
            Object.assign(buffer, { getContext });
            Object.assign(ctx.canvas, { ownerDocument: { createElement }, width: 72, height: 50 });
            const renderer = new BorderRenderer({ ctx, budget }, { path: vi.fn(), formatPath: vi.fn() });
            const run = () =>
                renderer.render(
                    paint,
                    [0, 1, 2, 3].map(() => ({ style: BORDER_STYLE.DOTTED, color: 0xff000080, width: 2 })),
                    2
                );
            if (mode === 'stroke' || mode === 'draw') {
                vi.mocked(mode === 'stroke' ? offscreen.stroke : ctx.drawImage).mockImplementationOnce(() => {
                    throw Error(mode);
                });
                expect(run).toThrow(mode);
            } else run();
            expect(budget.pixels).toBe(start);
            if (mode === 'denied' || mode === 'tilted') expect(createElement).not.toHaveBeenCalled();
            else {
                expect(createElement).toHaveBeenCalledExactlyOnceWith('canvas');
                expect(buffer.width).toBe(0);
                expect(buffer.height).toBe(0);
            }
            if (mode === 'ok' || mode === 'draw') {
                expect(offscreen.setTransform).toHaveBeenCalledWith(2, 0, 0, 2, -30, 0);
                expect(offscreen.stroke).toHaveBeenCalledTimes(4);
                expect(ctx.drawImage).toHaveBeenCalledExactlyOnceWith(buffer, 0, 10);
                expect(ctx.restore).toHaveBeenCalledOnce();
            } else if (mode !== 'stroke') {
                expect(ctx.drawImage).not.toHaveBeenCalled();
                expect(ctx.stroke).toHaveBeenCalledTimes(4);
            }
        }
    );

    it('fits square dots at both ends without inheriting the caller dash phase', () => {
        const { ctx, render } = border('blink', 100, 2);
        render();
        expect(ctx.rect).toHaveBeenCalledWith(0, 0, 2, 2);
        expect(ctx.rect).toHaveBeenCalledWith(98, 0, 2, 2);
        expect(ctx.lineCap).toBe('butt');
        expect(ctx.lineDashOffset).toBe(0);
        expect(ctx.setLineDash).toHaveBeenCalledWith([2, 2]);
    });

    it('draws one translucent layer at shared corners', () => {
        const { ctx, render } = border('blink', 100, 6, true);
        render();
        expect(ctx.clip).toHaveBeenCalledTimes(2);
        expect(ctx.strokeStyle).toBe('rgba(255,0,0,0.5019607843137255)');
    });

    it.each([
        [true, 1, 1],
        [false, 1, 1.5],
        [true, 2, 1.5]
    ] as const)('aligns WebKit Skia dots for joined=%s at %ix', (joined, scale, phase) => {
        const { ctx, render } = border('webkit', 99, 2, joined);
        vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(true);
        const phases: number[] = [];
        vi.mocked(ctx.stroke).mockImplementation(() => {
            phases.push(ctx.lineDashOffset);
        });
        render(BORDER_STYLE.DOTTED, 0xff0000ff, scale);
        expect(ctx.setLineDash).toHaveBeenNthCalledWith(1, [2, 2]);
        expect(phases[0]).toBe(phase);
    });

    it('preserves the fractional centre of an isolated WebKit Skia dash', () => {
        const { ctx, render } = border('webkit', 40, 3);
        vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(true);
        render(BORDER_STYLE.DASHED);
        expect(ctx.setLineDash).toHaveBeenCalledWith([9, 9]);
        expect(ctx.lineDashOffset).toBe(8.5);
    });

    it('snaps both ends of a short WebKit Skia dash when the sides meet', () => {
        const { ctx, render } = border('webkit', 29, 3, true);
        vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(true);
        render(BORDER_STYLE.DASHED);
        expect(ctx.fillRect).toHaveBeenCalledWith(12, 0, 5, 3);
    });

    it('uses solid pixel-aligned caps if there is no space for an interior dash', () => {
        const { ctx, render } = border('webkit', 35, 11, true);
        vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(true);
        render(BORDER_STYLE.DASHED);
        expect(ctx.fillRect).toHaveBeenNthCalledWith(1, 0, 0, 12, 11);
        expect(ctx.fillRect).toHaveBeenNthCalledWith(2, 23, 0, 12, 11);
    });

    it('keeps the clipped stroke when an ancestor has rotated the dashed border off the pixel grid', () => {
        const { ctx, render } = border('blink', 100, 4, true);
        vi.mocked(ctx.getTransform).mockReturnValue({ a: 0.8, b: 0.6, c: -0.6, d: 0.8, e: 0, f: 0 } as DOMMatrix);
        render(BORDER_STYLE.DASHED);
        expect(ctx.clip).toHaveBeenCalledTimes(4);
        expect(ctx.transform).not.toHaveBeenCalled();
    });

    it('paints isolated Gecko dots with an open interval at either end', () => {
        const { ctx, render } = border('gecko', 100, 10);
        render();
        expect(ctx.arc).toHaveBeenCalledTimes(5);
        expect(ctx.arc).toHaveBeenCalledWith(14, 5, 5, 0, 2 * Math.PI);
        expect(ctx.arc).toHaveBeenCalledWith(86, 5, 5, 0, 2 * Math.PI);
    });

    it('keeps a bounded path on very long dotted rules', () => {
        const { ctx, render } = border('gecko', 1000000, 3);
        render();
        expect(ctx.arc).not.toHaveBeenCalled();
        expect(ctx.stroke).toHaveBeenCalledOnce();
        expect(ctx.moveTo).toHaveBeenCalledWith(expect.any(Number), 1.5);
    });

    it('restores the transform even when a patterned stroke fails', () => {
        const { ctx, render } = border('webkit', 100, 4);
        vi.mocked(ctx.stroke).mockImplementation(() => {
            throw new Error('stroke failed');
        });
        expect(() => render(BORDER_STYLE.DASHED)).toThrow('stroke failed');
        expect(ctx.save).toHaveBeenCalledOnce();
        expect(ctx.restore).toHaveBeenCalledOnce();
    });

    it('should be instantiated', () => {
        const ctx = {
            strokeStyle: '',
            save: () => {},
            restore: () => {}
        } as unknown as CanvasRenderingContext2D;

        const deps: BorderRendererDependencies = {
            ctx
        };

        const pathCallbacks: PathCallbacks = {
            path: () => {},
            formatPath: () => {}
        };

        const renderer = new BorderRenderer(deps, pathCallbacks);
        ok(renderer);
    });
});
