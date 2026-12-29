/**
 * `disclosure-open` and `disclosure-closed` markers (the default markers of
 * `<summary>`) are triangles, not list numbers.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type ListMarker, measureListMarkers, renderListMarker } from '../list-marker';
import { FEATURES } from '../../../core/features';
import { TextRenderer } from '../text-renderer';
import { ElementPaint } from '../../stacking-context';
import { ElementContainer } from '../../../dom/element-container';
import { createRealContext } from '../../../core/__mocks__/render-context';
import { Bounds } from '../../../css/layout/bounds';
import { mockRangeLayout } from '../../../css/layout/__mocks__/range';

mockRangeLayout();

const LEFT = 100;
const TOP = 50;
const WIDTH = 200;
const ASCENT = 40;
const DESCENT = 10;
// font-size: 50px
const SIZE = 33;
const GAP = 8;

const render = async (style: string, marker = '', color?: string) => {
    const context = createRealContext();
    vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
    const computedStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((target, pseudo) =>
        pseudo === '::marker'
            ? ({ content: marker || 'normal', color } as CSSStyleDeclaration)
            : computedStyle(target, pseudo)
    );
    const points: [number, number][] = [];
    const fillText = vi.fn();
    const ctx = {
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        closePath: vi.fn(),
        fill: vi.fn(),
        moveTo: (x: number, y: number) => points.push([x, y]),
        lineTo: (x: number, y: number) => points.push([x, y]),
        fillText,
        measureText: () => ({ width: 10, fontBoundingBoxAscent: ASCENT, fontBoundingBoxDescent: DESCENT })
    } as unknown as CanvasRenderingContext2D;

    const element = document.createElement('div');
    element.style.cssText = `display: list-item; font-size: 50px; line-height: ${ASCENT + DESCENT}px; ${style}`;
    document.body.appendChild(element);
    const container = new ElementContainer(context, element);
    container.bounds = new Bounds(LEFT, TOP, WIDTH, 60);
    const paint = new ElementPaint(container, null);
    paint.listValue = '1. ';
    const text = new TextRenderer({ ctx, options: { scale: 1 } });
    const markers = new WeakMap<ElementContainer, ListMarker>();
    await measureListMarkers(ctx, context, text, [paint], markers, 1);
    const layout = markers.get(container);
    if (layout) renderListMarker(ctx, text, container.styles, layout);

    if (color) {
        expect(container.styles.color).toBe(0x0000ffff);
        expect(ctx.fillStyle).toBe(color);
    }
    if (marker) {
        expect(ctx.fill).not.toHaveBeenCalled();
        return fillText.mock.calls;
    }
    expect(fillText).not.toHaveBeenCalled();
    expect(ctx.fill).toHaveBeenCalledTimes(1);
    return points.map((point) => point.map((value) => Math.round(value * 100) / 100));
};

describe('disclosure list markers', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        document.body.replaceChildren();
    });

    const bottom = TOP + ASCENT;
    const top = bottom - SIZE;

    it('points a closed marker to the right, inside the content box', async () => {
        expect(await render('list-style: inside disclosure-closed; padding: 0 0 0 8px; border: 0')).toEqual([
            [LEFT + 8, top],
            [LEFT + 8, bottom],
            [LEFT + 8 + 28.38, top + SIZE / 2]
        ]);
    });

    it('points an open marker down', async () => {
        expect(await render('list-style: inside disclosure-open')).toEqual([
            [LEFT, top + 2.31],
            [LEFT + SIZE, top + 2.31],
            [LEFT + SIZE / 2, top + 30.69]
        ]);
    });

    it('places an outside marker before the border box', async () => {
        const [first] = await render('list-style: outside disclosure-closed; padding: 0 0 0 8px; border: 0');
        expect(first).toEqual([LEFT - GAP - SIZE, top]);
    });

    it('mirrors a closed marker in right-to-left text', async () => {
        expect(await render('list-style: inside disclosure-closed; direction: rtl')).toEqual([
            [LEFT + WIDTH, top],
            [LEFT + WIDTH, bottom],
            [LEFT + WIDTH - 28.38, top + SIZE / 2]
        ]);
    });

    it('centres the marker line in a fixed line height', async () => {
        const [first] = await render('list-style: inside disclosure-closed; line-height: 70px');
        expect(first).toEqual([LEFT, top + 10]);
    });

    it.each(['', '"AZ"'])('uses the authored marker color independently of the item for %j', async (content) => {
        await render('list-style: inside disclosure-open; color:blue', content, 'rgb(221,0,0)');
    });

    it('draws no triangle when ::marker has empty content', async () => {
        const calls = await render('list-style: inside disclosure-closed', '""');
        expect(calls.filter(([text]) => text !== '')).toEqual([]);
    });

    it('draws the text of ::marker instead of the triangle', async () => {
        expect(await render('list-style: inside disclosure-closed', '"+ "')).toEqual([['+ ', LEFT, bottom]]);
    });
});
