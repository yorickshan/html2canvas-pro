import { afterEach, describe, expect, it, vi } from 'vitest';
import { createRealContext } from '../../core/__mocks__/render-context';
import { FEATURES } from '../../core/features';
import { Bounds } from '../../css/layout/bounds';
import { SelectElementContainer } from '../elements/select-element-container';

describe('select layout snapshots', () => {
    const host = document.createElement('div');
    afterEach(() => {
        host.remove();
        host.replaceChildren();
        vi.restoreAllMocks();
    });

    function field(html: string, css = '') {
        const select = document.createElement('select');
        select.style.cssText = 'display:block;appearance:auto;font:16px Arial;border:0;border-radius:0px;' + css;
        select.innerHTML = html;
        vi.spyOn(select, 'getBoundingClientRect').mockReturnValue(new DOMRect(30, 40, 200, 80));
        document.body.appendChild(host);
        return host.appendChild(select);
    }
    function row(node: Element, y: number, height = 20) {
        vi.spyOn(node, 'getBoundingClientRect').mockReturnValue(new DOMRect(30, y, 200, height));
    }

    it('retains the Adwaita button above a custom background only for a native menu', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        vi.spyOn(FEATURES, 'ADWAITA_CONTROLS', 'get').mockReturnValue(true);
        const select = field('<option>two</option>', 'background:#ace;color-scheme:dark');
        const context = createRealContext();
        const menu = new SelectElementContainer(context, select);
        expect(menu.controlFrame).toEqual({ fill: 0x343434ff, border: 0xffffff32 });
        expect(menu.styles.backgroundColor).toBe(0xaacceeff);
        select.style.appearance = 'none';
        expect(new SelectElementContainer(context, select).controlFrame).toBeUndefined();
    });

    it('honours the live single selection and uses its label, including text transformations', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const select = field('<option>one</option><option label="two">second</option>', 'text-transform:uppercase');
        const context = createRealContext();
        select.selectedIndex = 1;
        const chosen = new SelectElementContainer(context, select);
        expect(chosen.nativeMenu).toBe(true);
        expect(chosen.hasText).toBe(true);
        expect(chosen.value).toBe('TWO');
        select.selectedIndex = -1;
        const empty = new SelectElementContainer(context, select);
        expect(empty.hasText).toBe(false);
        expect(empty.value).toBe('');
        expect(chosen.value).toBe('TWO');
    });

    it('only parses visible row styles and measures the group header before the first nonempty row', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const select = field(`<option>above</option>
            <optgroup label="fruit" lang="es"><option>empty</option><option>uva</option><option>pera</option></optgroup>
            <option style="opacity:0">transparent</option><option style="visibility:hidden">hidden</option>
            <option style="display:none">none</option><option>below</option>`);
        select.size = 4;
        const group = select.querySelector('optgroup')!;
        row(group, 40, 60);
        [20, 60, 60, 80, 100, 100, 100, 120].forEach((y, i) => row(select.options[i]!, y, i === 1 ? 0 : 20));
        const context = createRealContext();
        context.adjustWindowBounds(5, 7);
        const styles = vi.spyOn(window, 'getComputedStyle');
        const list = new SelectElementContainer(context, select);
        expect(list.value).toBe('');
        expect(list.hasText).toBe(true);
        expect(list.nativeMenu).toBe(false);
        expect(
            list.rows?.map(({ label, group, nested, styles, bounds }) => [
                label,
                group,
                nested,
                styles.language,
                bounds
            ])
        ).toEqual([
            ['fruit', true, false, 'es', new Bounds(35, 47, 200, 20)],
            ['uva', false, true, 'es', new Bounds(35, 67, 200, 20)],
            ['pera', false, true, 'es', new Bounds(35, 87, 200, 20)]
        ]);
        const read = styles.mock.calls.map(([item]) => item);
        for (const index of [0, 1, 7]) expect(read).not.toContain(select.options[index]);
        row(group, 10, 90);
        row(select.options[2]!, 30);
        expect(new SelectElementContainer(context, select).rows?.map((row) => row.label)).toEqual(['uva', 'pera']);
    });

    it.each([
        [false, false, 0xdcdcdcff],
        [false, true, 0x464646ff],
        [true, false, 0x00000026],
        [true, true, 0xffffff26]
    ] as const)('uses the WebKit list font and selection palette (Adwaita %s, dark %s)', (adwaita, dark, fill) => {
        vi.spyOn(FEATURES, 'ADWAITA_CONTROLS', 'get').mockReturnValue(adwaita);
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const select = field(
            '<option selected style="font:24px serif">large</option><option selected disabled>disabled</option>',
            'color-scheme:' + (dark ? 'dark' : 'light')
        );
        select.multiple = true;
        Array.from(select.options).forEach((o, i) => {
            o.selected = true;
            row(o, 40 + 20 * i);
        });
        const list = new SelectElementContainer(createRealContext(), select);
        expect(list.rows).toHaveLength(2);
        expect(list.rows![0]!.styles.fontFamily).toBe(list.styles.fontFamily);
        expect(list.rows![0]!.styles.fontSize.number).toBe(16);
        expect(list.rows![0]!.styles.webkitTextFillColor).toBe(dark ? 0xffffffff : 0xff);
        expect(list.rows?.map((r) => r.styles.backgroundColor)).toEqual([fill, fill]);
        select.style.display = 'none';
        expect(new SelectElementContainer(createRealContext(), select).hasText).toBe(false);
    });

    it('keeps system button colours separate for active and disabled WebKit menus', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const select = field('<option />', 'font-family:-apple-system;background:#1e1e1e;');
        const context = createRealContext();
        const enabled = new SelectElementContainer(context, select);
        expect(enabled.systemMenu).toBe(true);
        expect(enabled.buttonColor).toBe(0x145fceff);
        expect(enabled.styles.backgroundColor).toBe(0xffffff40);
        select.disabled = true;
        const disabled = new SelectElementContainer(context, select);
        expect(disabled.buttonColor).toBeUndefined();
        expect(disabled.styles.backgroundColor).toBe(0xffffff20);
        select.style.backgroundColor = 'white';
        expect(new SelectElementContainer(context, select).styles.backgroundColor).toBe(0xffffff80);
    });
});
