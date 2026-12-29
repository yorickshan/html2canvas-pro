import { afterEach, describe, expect, it, vi } from 'vitest';
import { FEATURES } from '../../core/features';
import { createRealContext } from '../../core/__mocks__/render-context';
import { Bounds } from '../../css/layout/bounds';
import { BORDER_STYLE } from '../../css/property-descriptors/border-style';
import { ElementContainer } from '../element-container';
import { darkControlScheme, resolveControlBorders, type ControlBorder } from '../control-border';

const context = createRealContext();

function control(
    type: 'input' | 'submit' | 'search' | 'button' | 'textarea' | 'select' | 'listbox',
    border: string,
    background: string,
    disabled = false
) {
    const field = document.createElement(
        type === 'listbox' ? 'select' : type === 'search' || type === 'submit' ? 'input' : type
    );
    if (type === 'search' || type === 'submit') field.setAttribute('type', type);
    if (type === 'listbox') field.setAttribute('multiple', '');
    field.disabled = disabled;
    const computed = {
        appearance: 'auto',
        color: '#000',
        backgroundColor: background,
        borderRadius: '0px'
    } as CSSStyleDeclaration;
    for (const side of ['Top', 'Right', 'Bottom', 'Left'] as const) {
        computed[`border${side}Style`] = type === 'button' || type === 'submit' ? 'outset' : 'inset';
        computed[`border${side}Width`] = type === 'listbox' ? '1px' : '2px';
        computed[`border${side}Color`] = border;
    }
    const parse = (controlBorders?: ControlBorder[]) =>
        new ElementContainer(context, field, { controlBorders }, computed);
    return { field, computed, parse };
}

describe('control theme painting', () => {
    afterEach(() => vi.restoreAllMocks());

    it.each([
        ['search', '#fff', false, 0xffffffff, 0x0000000c],
        ['input', '#fff', true, 0xffffff80, 0x0000000c],
        ['search', '#1e1e1e', true, 0x1e1e1e80, 0xffffff0c],
        ['textarea', '#1e1e1e', false, 0x1e1e1eff, 0xffffff0c]
    ] as const)('preserves the CSS insets for a vector %s (%s, disabled %s)', (type, bg, disabled, fill, border) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        vi.spyOn(FEATURES, 'WEBKIT_VECTOR_CONTROLS', 'get').mockReturnValue(true);
        const { parse, field } = control(type, '#808080', bg, disabled);
        const { controlFrame, styles } = parse();
        expect(controlFrame).toMatchObject({ fill, border });
        expect(styles.borderTopWidth).toBe(2);
        expect(styles.backgroundColor).toBe(0);
        field.style.borderColor = '#808080';
        expect(parse().controlFrame).toBeUndefined();
    });

    it.each(['applied', 'blocked'])('resolves ambiguous cell colours in one batch when the sheet is %s', (mode) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        vi.spyOn(FEATURES, 'GRAY_TABLE_BORDER', 'get').mockReturnValue(true);
        const queue: ControlBorder[] = [];
        const table = document.body.appendChild(document.createElement('table'));
        const row = table.insertRow();
        const original = document.head.innerHTML;
        const probe = 'rgb(4, 5, 6)';
        const parse = (tag: 'td' | 'th', followsColor: boolean) => {
            const cell = row.appendChild(document.createElement(tag));
            const { computed } = control('input', '#000', 'transparent');
            computed.display = 'table-cell';
            computed.appearance = 'none';
            if (followsColor) {
                Object.defineProperty(computed, 'borderTopColor', {
                    get: () => cell.style.color || computed.color
                });
            }
            return new ElementContainer(context, cell, { controlBorders: queue }, computed).styles;
        };
        try {
            const td = parse('td', true);
            const th = parse('th', false);
            expect(queue).toHaveLength(2);
            const insert = vi.spyOn(document.head, 'prepend').mockImplementation((item) => {
                const marker = item as HTMLStyleElement;
                document.head.appendChild(marker);
                if (mode === 'blocked') throw new Error('sheet blocked');
                Object.defineProperty(marker, 'sheet', { value: { cssRules: [{}] } });
                queue.forEach(({ computed }) => (computed.color = probe));
            });
            resolveControlBorders(document, queue, 'test-nonce');
            expect(insert).toHaveBeenCalledOnce();
            const marker = insert.mock.calls[0]![0] as HTMLStyleElement;
            expect(marker.nonce).toBe('test-nonce');
            expect(marker.textContent).toContain(':where(td,th)');
            expect(td.borderTopColor).toBe(0xeeeeeeff);
            expect(th.borderTopColor).toBe(0x000000ff);
            expect(table.querySelector('[style]')).toBeNull();
            expect(document.head.innerHTML).toBe(original);
        } finally {
            table.remove();
        }
    });

    it.each(['collision', 'detached', 'shadow', 'separate'])('keeps %s cells out of the colour batch', (reason) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        vi.spyOn(FEATURES, 'GRAY_TABLE_BORDER', 'get').mockReturnValue(reason !== 'separate');
        const queue: ControlBorder[] = [];
        const host = document.createElement('div');
        const cell = document.createElement('td');
        const parent = reason === 'shadow' ? host.attachShadow({ mode: 'open' }) : host;
        parent.appendChild(cell);
        if (reason !== 'detached') document.body.appendChild(host);
        try {
            const color = reason === 'collision' ? 'rgb(4, 5, 6)' : '#000';
            const { computed } = control('input', color, 'transparent');
            Object.assign(computed, { color, display: 'table-cell', appearance: 'none', borderCollapse: 'separate' });
            const container = new ElementContainer(context, cell, { controlBorders: queue }, computed);
            expect(queue).toHaveLength(0);
            expect(container.styles.borderTopColor).toBe(reason === 'collision' ? 0x040506ff : 0x000000ff);
            expect(cell.hasAttribute('style')).toBe(false);
        } finally {
            host.remove();
        }
    });

    it.each([
        ['input', 1, undefined],
        ['input', 2, 0.5],
        ['input', 4, 0.25],
        ['textarea', 1, 0],
        ['textarea', 2, 0.5],
        ['search', 2, undefined]
    ] as const)('insets the %s UA background for a %ix document', (type, density, inset) => {
        vi.spyOn(FEATURES, 'ADWAITA_CONTROLS', 'get').mockReturnValue(true);
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const { computed, parse } = control(type, '#808080', '#fff');
        computed.borderRadius = '5px';
        if (type === 'textarea') {
            for (const side of ['Top', 'Right', 'Bottom', 'Left'] as const) {
                computed[`border${side}Style`] = 'solid';
                computed[`border${side}Width`] = '1px';
            }
        }
        const original = Object.getOwnPropertyDescriptor(window, 'devicePixelRatio')!;
        try {
            Object.defineProperty(window, 'devicePixelRatio', { configurable: true, value: density });
            const frame = parse().controlFrame;
            expect(frame?.border).toBe(0x00000032);
            expect(frame?.base).toEqual(inset === undefined ? undefined : { color: 0xffffffff, inset });
        } finally {
            Object.defineProperty(window, 'devicePixelRatio', original);
        }
    });

    it.each([
        ['input', false, false, 0xffffffff, 0x00000032],
        ['input', true, true, 0x252525ff, 0xffffff19],
        ['search', true, false, 0x2d2d2dff, 0xffffff32],
        ['search', false, true, 0xffffff80, 0x00000019],
        ['button', false, true, 0xf4f4f480, 0x00000019],
        ['select', true, false, 0x343434ff, 0xffffff32],
        ['listbox', false, false, 0xffffffff, 0xe6e6e6ff],
        ['listbox', true, false, 0x252525ff, 0x343434ff],
        ['textarea', true, false, 0x2d2d2dff, 0xffffff32]
    ] as const)(
        'keeps the Adwaita %s frame independent of CSS insets (dark %s, disabled %s)',
        (type, dark, disabled, fill, border) => {
            vi.spyOn(FEATURES, 'ADWAITA_CONTROLS', 'get').mockReturnValue(true);
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            const button = type === 'button';
            const solid = type === 'textarea' || type === 'select';
            const { field, parse, computed } = control(
                type,
                button ? '#c0c0c0' : solid ? '#000' : '#808080',
                button ? '#c0c0c0' : dark ? '#1e1e1e' : '#fff',
                disabled
            );
            computed.colorScheme = dark ? 'dark' : 'light';
            if (!button && type !== 'listbox') computed.borderRadius = '5px';
            if (solid) {
                for (const side of ['Top', 'Right', 'Bottom', 'Left'] as const) {
                    computed[`border${side}Style`] = 'solid';
                    computed[`border${side}Width`] = '1px';
                }
            }
            const container = parse();
            expect(container.controlFrame).toEqual(
                type === 'textarea' ? { fill, border, base: { color: 0x1e1e1eff, inset: 0 } } : { fill, border }
            );
            expect(container.styles.backgroundColor).toBe(0);
            expect(container.styles.borderTopStyle).toBe(BORDER_STYLE.NONE);
            expect(container.styles.borderTopWidth).toBe(solid || type === 'listbox' ? 1 : 2);
            computed.appearance = 'none';
            expect(parse().controlFrame).toBeUndefined();
            computed.appearance = 'auto';
            field.style.background = 'blue';
            expect(parse().controlFrame).toBeUndefined();
        }
    );

    it.each([
        ['blink', '#000', '#efefef', 0x767676ff],
        ['gecko', '#817f84', '#e9e9ed', 0x817f84ff],
        ['webkit', '#808080', '#fff', 0x00000014],
        ['webkit', '#808080', '#1e1e1e', 0]
    ] as const)('recognises a %s color well and preserves custom borders', (model, edge, face, border) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
        const { field, computed, parse } = control('input', edge, face);
        field.setAttribute('type', 'color');
        for (const side of ['Top', 'Right', 'Bottom', 'Left'] as const) {
            if (model === 'webkit') {
                if (side === 'Top' || side === 'Bottom') {
                    computed[`border${side}Style`] = 'none';
                    computed[`border${side}Width`] = '0px';
                }
            } else {
                computed[`border${side}Style`] = model === 'blink' ? 'solid' : 'outset';
                computed[`border${side}Width`] = model === 'blink' ? '1px' : '2px';
            }
        }
        expect(parse().controlBorder).toBe(border);
        computed.borderLeftColor = '#f00';
        expect(parse().controlBorder).toBeUndefined();
        computed.borderLeftColor = edge;
        computed.appearance = 'none';
        expect(parse().controlBorder).toBeUndefined();
    });

    it.each([
        [19, 2, 16],
        [17, 3, 13]
    ] as const)(
        'insets fixed-height WebKit search boxes after measuring the %ipx layout box',
        (height, top, inside) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            const { field, parse } = control('search', '#000', '#fff');
            const root = document.createElement('div').attachShadow({ mode: 'open' });
            root.append(field);
            vi.spyOn(field, 'getBoundingClientRect').mockReturnValue(new DOMRect(2, 4, 100, height));
            const queue: ControlBorder[] = [];
            const container = parse(queue);
            expect(queue).toHaveLength(0);
            expect(container.bounds).toEqual(new Bounds(2, 4, 100, height));
            expect(container.controlBorder).toBe(0);
            expect(container.controlBounds).toEqual(new Bounds(3, 4 + top, 98, inside));
            expect(container.controlFrame).toMatchObject({
                search: true,
                radius: height === 17 ? 3 : 4,
                fill: 0xffffffff
            });
            expect(container.styles.backgroundColor).toBe(0);
        }
    );

    it.each([
        ['blink', 'button', '#000', '#efefef', false, 0x767676ff, 0xefefefff],
        ['blink', 'submit', '#fff', '#6b6b6b', false, 0x6b6b6bff, 0x6b6b6bff],
        ['blink', 'input', '#858585', '#3b3b3b', false, 0x858585ff, 0x3b3b3bff],
        ['blink', 'input', '#7676764d', '#efefef4d', true, 0x70707066, 0xf5f5f5ad],
        ['blink', 'button', '#7676764d', '#efefef4d', true, 0x1010104d, 0xd8d8d870],
        ['blink', 'input', '#7676764d', '#3b3b3b4d', true, 0x626262ff, 0x3a3a3aad],
        ['blink', 'input', '#c3c3c34d', '#1301014d', true, 0x363636ff, 0x363636ff],
        ['gecko', 'input', '#817f84', '#fff', false, 0x817f84ff, 0xffffffff],
        ['gecko', 'button', '#817f84', '#e9e9ed', false, 0x817f84ff, 0xe9e9edff],
        ['gecko', 'textarea', '#949297', '#2b2a33', false, 0x949297ff, 0x2b2a33ff],
        ['gecko', 'select', '#817f84', '#ffffff80', true, 0x817f8438, 0xe9e9ed80],
        ['gecko', 'textarea', '#949297', '#2b2a3380', true, 0x94929738, 0x2b2a3380],
        ['webkit', 'listbox', '#808080', '#fff', false, 0x999999ff, 0xffffffff],
        ['webkit', 'textarea', '#808080', '#fff', false, 0xd5d5d5ff, 0xffffffff],
        ['webkit', 'input', '#808080', '#fff', true, 0xecececff, 0xffffffff],
        ['webkit', 'input', '#808080', '#1e1e1e', false, 0x1e1e1eff, 0x292929ff],
        ['webkit', 'input', '#808080', '#1e1e1e', true, 0x1e1e1eff, 0x232323ff],
        ['webkit', 'search', '#000', '#1e1e1e', true, 0xffffff0e, 0xffffff06],
        ['webkit', 'search', '#000', '#1e1e1e', false, 0xffffff0e, 0xffffff0d],
        ['webkit', 'search', '#000', '#fff', true, 0, 0xffffff80]
    ] as const)(
        'matches the %s %s palette with edge %s face %s disabled %s',
        (model, type, edge, face, disabled, border, fill) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
            const container = control(type, edge, face, disabled).parse();
            expect(container.styles.borderTopStyle).toBe(BORDER_STYLE.SOLID);
            expect(container.controlBorder).toBe(border);
            expect(container.styles.backgroundColor).toBe(fill);
        }
    );

    it('only consults the user preference when the control offers both schemes', () => {
        const matchMedia = vi.fn().mockReturnValue({ matches: false });
        const view = { matchMedia } as unknown as Window;
        const check = (colorScheme: string) => darkControlScheme({ colorScheme } as CSSStyleDeclaration, view);
        expect(check('normal')).toBe(false);
        expect(check('only dark')).toBe(true);
        expect(matchMedia).not.toHaveBeenCalled();
        expect(check('light dark')).toBe(false);
        matchMedia.mockReturnValue({ matches: true });
        expect(check('light dark')).toBe(true);
    });

    it.each([
        ['webkit', 'button', '#808080', '#fff'],
        ['webkit', 'input', '#808080', '#ffeebb'],
        ['webkit', 'textarea', '#777', '#fff'],
        ['gecko', 'input', '#817f84', '#ffeebb'],
        ['gecko', 'input', '#ff0000', '#fff'],
        ['blink', 'input', '#ff0000', '#fff']
    ] as const)('preserves custom %s %s colours %s %s', (model, type, edge, face) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
        const { parse, field } = control(type, edge, face);
        expect(parse().controlBorder).toBeUndefined();
        if (edge === '#ff0000') {
            field.disabled = true;
            expect(parse().controlBorder).toBeUndefined();
        }
    });

    it('retains CSS relief, shadow, image and mixed edges in place of a theme border', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const { computed, parse } = control('input', '#767676', '#fff');
        for (const change of [
            { borderBottomWidth: '3px' },
            { borderLeftColor: 'red' },
            { borderRightStyle: 'solid' },
            { borderRadius: '7px' },
            { backgroundImage: 'linear-gradient(red, blue)' },
            { boxShadow: '1px 1px red' }
        ]) {
            const original = { ...computed };
            Object.assign(computed, change);
            expect(parse().controlBorder).toBeUndefined();
            for (const name of Object.keys(change)) Reflect.deleteProperty(computed, name);
            Object.assign(computed, original);
        }
        expect(parse().controlBorder).toBe(0x767676ff);
    });

    it('uses the inline fallback when the host disables a readable probe sheet', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const queue: ControlBorder[] = [];
        const native = control('input', '#767676', '#fff');
        document.body.appendChild(native.field);
        const original = document.head.innerHTML;
        try {
            const container = native.parse(queue);
            expect(queue).toHaveLength(1);
            vi.spyOn(document.head, 'prepend').mockImplementation((node) => {
                const marker = node as HTMLStyleElement;
                document.head.appendChild(marker);
                Object.defineProperty(marker, 'sheet', { value: { cssRules: [{}], disabled: true } });
            });
            resolveControlBorders(document, queue);
            expect(container.controlBorder).toBe(0x767676ff);
            expect(document.head.innerHTML).toBe(original);
        } finally {
            native.field.remove();
        }
    });

    it('batches live style probes and distinguishes a matching author border from an implicit theme', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const queue: ControlBorder[] = [];
        const native = control('input', '#767676', '#fff');
        const custom = control('input', '#767676', '#fff');
        const relief = control('input', '#000', '#fff');
        document.body.append(native.field, custom.field, relief.field);
        try {
            const normal = native.parse(queue);
            const author = custom.parse(queue);
            const current = relief.parse(queue);
            expect(queue).toHaveLength(3);
            expect(normal.controlBorder).toBeUndefined();
            const insert = vi.spyOn(document.head, 'prepend').mockImplementation((marker) => {
                const probe = marker as HTMLStyleElement;
                Object.defineProperty(probe, 'sheet', { value: { cssRules: [{}] } });
                document.head.appendChild(probe);
                Object.assign(native.computed, {
                    border: '3px solid rgb(1, 2, 3)',
                    backgroundColor: 'rgb(3, 2, 1)',
                    borderRadius: '1px'
                });
                Object.assign(relief.computed, { color: 'rgb(4, 5, 6)', borderTopColor: 'rgb(4, 5, 6)' });
            });
            resolveControlBorders(document, queue, 'one-use');
            expect(insert).toHaveBeenCalledTimes(1);
            const marker = insert.mock.calls[0]![0] as HTMLStyleElement;
            expect(marker.isConnected).toBe(false);
            expect(marker.nonce).toBe('one-use');
            expect(normal.controlBorder).toBe(0x767676ff);
            expect(author.controlBorder).toBeUndefined();
            expect(author.styles.borderTopStyle).toBe(BORDER_STYLE.INSET);
            expect(current.styles.borderTopColor).toBe(0xeeeeeeff);
            expect(relief.field.hasAttribute('style')).toBe(false);
        } finally {
            native.field.remove();
            custom.field.remove();
            relief.field.remove();
        }
    });
});
