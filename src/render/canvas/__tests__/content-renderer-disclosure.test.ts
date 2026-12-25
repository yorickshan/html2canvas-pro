/**
 * `disclosure-open` and `disclosure-closed` markers (the default markers of
 * `<summary>`) are triangles, not list numbers.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderListMarker } from '../content-renderer';
import { TextRenderer } from '../text-renderer';
import { ElementPaint } from '../../stacking-context';
import { ElementContainer } from '../../../dom/element-container';
import { Context } from '../../../core/context';
import { Html2CanvasConfig } from '../../../config';
import { Bounds } from '../../../css/layout/bounds';

const LEFT = 100;
const TOP = 50;
const WIDTH = 200;
const ASCENT = 40;
const DESCENT = 10;
// font-size: 50px
const SIZE = 33;
const GAP = 8;

const render = async (style: string, marker = '') => {
    const context = new Context(
        { logging: false, imageTimeout: 15000, useCORS: false, allowTaint: false },
        new Bounds(0, 0, 800, 600),
        new Html2CanvasConfig({ window })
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
    element.style.cssText = `display: list-item; font-size: 50px; line-height: normal; ${style}`;
    element.id = 'item';
    const sheet = document.createElement('style');
    sheet.textContent = `#item::marker { ${marker} }`;
    document.body.append(sheet, element);
    const container = new ElementContainer(context, element);
    container.bounds = new Bounds(LEFT, TOP, WIDTH, 60);
    const paint = new ElementPaint(container, null);
    paint.listValue = '1. ';
    await renderListMarker(
        ctx,
        context,
        new TextRenderer({ ctx, options: { scale: 1 } }),
        paint,
        container,
        container.styles
    );

    if (marker) {
        expect(ctx.fill).not.toHaveBeenCalled();
        return fillText.mock.calls;
    }
    expect(fillText).not.toHaveBeenCalled();
    expect(ctx.fill).toHaveBeenCalledTimes(1);
    return points.map((point) => point.map((value) => Math.round(value * 100) / 100));
};

describe('disclosure list markers', () => {
    afterEach(() => document.body.replaceChildren());

    const bottom = TOP + ASCENT;
    const top = bottom - SIZE;

    it('points a closed marker to the right, inside the content box', async () => {
        expect(await render('list-style: inside disclosure-closed; padding: 0 0 0 8px; border: 0')).toEqual([
            [LEFT + 8, top],
            [LEFT + 8 + 28.38, top + SIZE / 2],
            [LEFT + 8, bottom]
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
            [LEFT + WIDTH - 28.38, top + SIZE / 2],
            [LEFT + WIDTH, bottom]
        ]);
    });

    it('centres the marker line in a fixed line height', async () => {
        const [first] = await render('list-style: inside disclosure-closed; line-height: 70px');
        expect(first).toEqual([LEFT, top + 10]);
    });

    it('draws no triangle when ::marker has empty content', async () => {
        const calls = await render('list-style: inside disclosure-closed', 'content: ""');
        expect(calls.filter(([text]) => text !== '')).toEqual([]);
    });

    it('draws the text of ::marker instead of the triangle', async () => {
        expect(await render('list-style: inside disclosure-closed', 'content: "+ "')).toEqual([['+ ', LEFT, bottom]]);
    });
});
