import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRealContext } from '../../../core/__mocks__/render-context';
import { FEATURES } from '../../../core/features';
import { Bounds } from '../../../css/layout/bounds';
import { DIRECTION } from '../../../css/property-descriptors/direction';
import { TEXT_ALIGN } from '../../../css/property-descriptors/text-align';
import { SelectElementContainer, type SelectRow } from '../../../dom/elements/select-element-container';
import { createMockContext } from '../../__mocks__/canvas';
import { paintListBox, paintMenu } from '../select';
import { TextRenderer } from '../text-renderer';

const context = createRealContext();
function field(model: typeof FEATURES.CSS_PAINT_MODEL, css = '', list = false) {
    vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
    const select = document.createElement('select');
    select.multiple = list;
    select.style.cssText =
        'appearance:auto;border:0;border-radius:0px;padding:0;font:16px Arial;color:black;background:white;' + css;
    document.body.appendChild(select);
    try {
        const menu = new SelectElementContainer(context, select);
        menu.bounds = new Bounds(10, 20, 120, 24);
        return menu;
    } finally {
        select.remove();
    }
}

afterEach(() => vi.restoreAllMocks());

describe('closed select indicator and label box', () => {
    it.each([
        [false, 'light', 15, 117, 'rgb(46,52,54)'],
        [true, 'dark', 31, 23, 'rgb(238,238,236)']
    ] as const)('uses a fixed Adwaita arrow and reserves the end inset (rtl %s)', (rtl, scheme, left, x, color) => {
        vi.spyOn(FEATURES, 'ADWAITA_CONTROLS', 'get').mockReturnValue(true);
        const ctx = createMockContext();
        const menu = field('webkit', 'color:red;color-scheme:' + scheme);
        expect(paintMenu(ctx, menu, menu.bounds, rtl)).toEqual(new Bounds(left, 20, 94, 24));
        expect(ctx.moveTo).toHaveBeenCalledWith(x - 5, 30);
        expect(ctx.lineTo).toHaveBeenCalledWith(x + 5, 30);
        expect(ctx.lineTo).toHaveBeenCalledWith(x, 35);
        expect(ctx.fillStyle).toBe(color);
        expect(ctx.fill).toHaveBeenCalledOnce();
    });

    it.each([
        ['blink', false, 14, 104],
        ['blink', true, 22, 104],
        ['gecko', false, 10, 102],
        ['gecko', true, 28, 102],
        ['webkit', false, 18, 88],
        ['webkit', true, 34, 88]
    ] as const)('reserves the %s indicator space on the end side (rtl %s)', (model, rtl, left, width) => {
        const ctx = createMockContext();
        const menu = field(model);
        const box = paintMenu(ctx, menu, menu.bounds, rtl);
        expect(box).toEqual(new Bounds(left, 20, width, 24));
        expect(ctx.rect).toHaveBeenCalledWith(10, 20, 120, 24);
        expect(ctx.clip).toHaveBeenCalledOnce();
        expect(model === 'gecko' ? ctx.fill : ctx.stroke).toHaveBeenCalledOnce();
        expect(ctx.restore).toHaveBeenCalledOnce();
    });

    it('lets trailing padding cover the Gecko arrow and scales it down in short fields', () => {
        const ctx = createMockContext();
        const menu = field('gecko');
        const box = new Bounds(10, 23, 100, 9);
        expect(paintMenu(ctx, menu, box, false)).toEqual(box);
        expect(ctx.translate).toHaveBeenCalledWith(121, 27.5);
        expect(ctx.scale).toHaveBeenCalledWith(0.5, 0.5);
        paintMenu(ctx, menu, box.add(0, 0, 0, -9), false);
        expect(ctx.fill).toHaveBeenCalledOnce();
    });

    it.each([
        [18, 12],
        [22, 16],
        [28, 24]
    ] as const)('paints the WebKit system button in a %ipx menu', (height, size) => {
        const ctx = createMockContext();
        const menu = field('webkit', 'font-family:-apple-system');
        menu.bounds = new Bounds(10, 20, 120, height);
        expect(menu.systemMenu).toBe(true);
        const box = paintMenu(ctx, menu, menu.bounds, false);
        expect(box).toEqual(new Bounds(18, 20, 89, height));
        const frame = [130 - size - (size === 24 ? 1 : 3), 20 + height / 2 - size / 2, size, size];
        expect(ctx.roundRect).toHaveBeenCalledWith(...frame, size / 5);
        expect(vi.mocked(ctx.rect).mock.calls).toEqual([[10, 20, 120, height]]);
        expect(ctx.strokeStyle).toBe('white');
        expect(ctx.restore).toHaveBeenCalledOnce();
    });

    it('does not paint a collapsed frame', () => {
        const ctx = createMockContext();
        const menu = field('blink');
        menu.bounds = new Bounds(10, 20, 0, 24);
        expect(paintMenu(ctx, menu, menu.bounds, true)).toEqual(menu.bounds);
        expect(ctx.save).not.toHaveBeenCalled();
    });
});

function list(model: typeof FEATURES.CSS_PAINT_MODEL) {
    const menu = field(model, '', true);
    const ctx = createMockContext();
    const text = new TextRenderer({ ctx, options: { scale: 2 } });
    vi.spyOn(text, 'applyFont').mockReturnValue({ baseline: 9, height: 12 });
    const painted = vi.spyOn(text, 'renderTextWithLetterSpacing').mockImplementation(() => undefined);
    const row = (top: number, label = 'abc'): SelectRow => ({
        bounds: new Bounds(10, top, 120, 16),
        group: false,
        nested: false,
        label,
        styles: {
            ...menu.styles,
            canvasTextRendering: menu.styles.canvasTextRendering,
            color: 0xff,
            direction: DIRECTION.LTR,
            textAlign: TEXT_ALIGN.START,
            backgroundColor: 0
        }
    });
    return { ctx, menu, painted, row, draw: (rows: SelectRow[]) => paintListBox(ctx, text, menu, rows, 2) };
}

describe('list box rows', () => {
    it('uses the physical left for end-aligned WebKit list labels', () => {
        const { row, draw, painted } = list('webkit');
        const end = row(20);
        end.styles.textAlign = TEXT_ALIGN.END;
        draw([end]);
        expect(painted.mock.calls[0]?.[0].bounds.left).toBe(12);
    });

    it.each(['0px', ''])('confines additional word spacing to one justified option (%s)', (initial) => {
        const { ctx, painted, row, draw } = list('blink');
        const first = row(20, 'ab cd ef');
        first.styles.textAlign = TEXT_ALIGN.JUSTIFY;
        ctx.wordSpacing = initial;
        const values: string[] = [];
        painted.mockImplementation(() => {
            values.push(ctx.wordSpacing);
        });
        draw([first, row(36, 'other label')]);
        expect(values).toHaveLength(2);
        expect(parseFloat(values[0]!)).toBeGreaterThan(0);
        expect(values[1]).toBe('0px');
        expect(ctx.wordSpacing).toBe('0px');
    });

    it('clips whole rows in WebKit and indents nested options from the logical start', () => {
        const { menu, ctx, painted, row, draw } = list('webkit');
        menu.bounds = new Bounds(10, 20, 120, 60);
        const right = row(36);
        right.nested = true;
        right.styles.direction = DIRECTION.RTL;
        draw([row(12), { ...row(20), nested: true }, right, row(52), row(70)]);
        expect(ctx.rect).toHaveBeenCalledWith(10, 20, 120, 60);
        expect(painted.mock.calls.map(([run]) => run.bounds.left)).toEqual([30, 60, 12]);
        expect(ctx.measureText).toHaveBeenCalledOnce();
        expect(ctx.restore).toHaveBeenCalledOnce();
    });

    it('uses local zoom coordinates for selected row fills, including empty options', () => {
        const { menu, ctx, painted, row, draw } = list('blink');
        menu.layoutZoom = { x: 5, y: 7, scale: 2 };
        const empty = row(47, '');
        empty.bounds = new Bounds(25, 47, 240, 32);
        empty.styles.backgroundColor = 0xff0000ff;
        draw([empty]);
        expect(ctx.fillRect).toHaveBeenCalledWith(10, 20, 120, 16);
        expect(painted).not.toHaveBeenCalled();
    });

    it('accounts for native or fallback letter spacing during alignment', () => {
        const { ctx, painted, row, draw } = list('gecko');
        const item = row(20.4);
        item.styles.letterSpacing = 2;
        item.styles.textAlign = TEXT_ALIGN.CENTER;
        draw([item]);
        expect(painted.mock.calls[0]?.[0].bounds).toEqual(new Bounds(42, 22.5, 0, 0));
        expect(painted.mock.calls[0]?.[1]).toBe(2);
        ctx.letterSpacing = '0px';
        item.styles.textAlign = TEXT_ALIGN.RIGHT;
        draw([item]);
        expect(ctx.letterSpacing).toBe('2px');
        expect(painted.mock.calls[1]?.[0].bounds.left).toBe(80);
        expect(painted.mock.calls[1]?.[1]).toBe(0);
    });

    it('restores the clipping region when an option fails to paint', () => {
        const { ctx, painted, row, draw } = list('blink');
        painted.mockImplementationOnce(() => {
            throw new Error('paint failed');
        });
        expect(() => draw([{ ...row(20), group: true }])).toThrow('paint failed');
        expect(ctx.restore).toHaveBeenCalledOnce();
    });
});
