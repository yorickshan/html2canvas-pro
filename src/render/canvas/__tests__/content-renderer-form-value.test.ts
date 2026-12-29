/**
 * Regression tests for issue #260: native widgets that never show their
 * value as text must not be painted through the text-input path. Text,
 * password, placeholder, checkbox, radio, textarea and select keep their
 * existing behaviour.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FEATURES } from '../../../core/features';
import { createMockContext } from '../../__mocks__/canvas';
import { renderFormElements } from '../content-renderer';
import { paintInputWidget } from '../input-widget';
import { MAX_SURFACE_PIXELS } from '../surface-bounds';
import { TextRenderer } from '../text-renderer';
import { InputElementContainer } from '../../../dom/replaced-elements/input-element-container';
import { TextareaElementContainer } from '../../../dom/elements/textarea-element-container';
import { SelectElementContainer } from '../../../dom/elements/select-element-container';
import { createRealContext } from '../../../core/__mocks__/render-context';
import { Bounds } from '../../../css/layout/bounds';
import { TextBounds } from '../../../css/layout/text';
import { ElementContainer } from '../../../dom/element-container';
import { mockRangeLayout } from '../../../css/layout/__mocks__/range';

mockRangeLayout();

interface FillCall {
    text: string;
    x: number;
    y: number;
}

const CHAR_WIDTH = 10;

const createMockCtx = () => {
    const fillCalls: FillCall[] = [];
    const ctx = {
        fillStyle: '',
        font: '',
        textBaseline: 'alphabetic' as CanvasTextBaseline,
        textAlign: 'left' as CanvasTextAlign,
        save: vi.fn(),
        restore: vi.fn(),
        translate: vi.fn(),
        scale: vi.fn(),
        rotate: vi.fn(),
        strokeRect: vi.fn(),
        beginPath: vi.fn(),
        rect: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        stroke: vi.fn(),
        clip: vi.fn(),
        fill: vi.fn(),
        arc: vi.fn(),
        fillText(text: string, x: number, y: number) {
            fillCalls.push({ text, x, y });
        },
        measureText(text: string) {
            return { width: text.length * CHAR_WIDTH };
        }
    } as unknown as CanvasRenderingContext2D;
    return { ctx, fillCalls };
};

const attach = <T extends HTMLElement>(el: T): T => {
    document.body.appendChild(el);
    return el;
};

const render = (container: ElementContainer) => {
    const { ctx, fillCalls } = createMockCtx();
    const renderer = new TextRenderer({ ctx, options: { scale: 1 } });
    renderFormElements(ctx, renderer, () => {}, container, container.styles);
    return fillCalls;
};

const createInput = (type: string, value: string, extra?: (input: HTMLInputElement) => void): InputElementContainer => {
    const context = createRealContext();
    const input = document.createElement('input');
    input.type = type;
    input.value = value;
    input.style.display = 'block';
    input.style.width = '200px';
    input.style.height = '24px';
    input.style.padding = '0';
    input.style.border = '0';
    extra?.(input);
    attach(input);
    const container = new InputElementContainer(context, input);
    container.bounds = new Bounds(0, 0, 200, 24);
    input.remove();
    return container;
};

describe('Adwaita controls', () => {
    beforeEach(() => {
        vi.spyOn(FEATURES, 'ADWAITA_CONTROLS', 'get').mockReturnValue(true);
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
    });
    afterEach(() => vi.restoreAllMocks());

    const paint = (field: InputElementContainer, ctx = createMockContext()) => {
        renderFormElements(ctx, new TextRenderer({ ctx, options: { scale: 1 } }), () => {}, field, field.styles);
        expect(ctx.restore).toHaveBeenCalledOnce();
        return ctx;
    };

    it.each([1, 0.6])('paints the Adwaita face once at group alpha %f', (alpha) => {
        const field = createInput('checkbox', 'yes', (input) => {
            input.checked = true;
            input.style.accentColor = '#ed1740';
            vi.spyOn(input, 'getBoundingClientRect').mockReturnValue(new DOMRect(34.25, 24, 14.5, 30));
        });
        const ctx = createMockContext();
        ctx.globalAlpha = alpha;
        const layers: unknown[] = [];
        vi.mocked(ctx.fill).mockImplementation(() => {
            layers.push(ctx.fillStyle);
        });
        vi.mocked(ctx.clip).mockImplementation(() => {
            layers.push('clip');
        });
        paint(field, ctx);
        expect(field.controlBounds).toEqual(new Bounds(34, 31.5, 15, 15));
        expect(ctx.globalAlpha).toBe(alpha);
        if (alpha === 1) {
            expect(layers).toEqual(['rgb(237,23,64)', 'rgb(255,255,255)']);
            expect(ctx.rect).not.toHaveBeenCalled();
        } else {
            expect(layers).toEqual(['clip', 'rgb(255,255,255)', 'rgb(237,23,64)']);
            expect(ctx.rect).toHaveBeenCalledWith(-1, -1, 16, 16);
            expect(ctx.fill).toHaveBeenLastCalledWith('evenodd');
        }
    });

    it('scales the radio mark to two fifths of the Adwaita face diameter', () => {
        const field = createInput('radio', 'yes', (input) => {
            input.checked = true;
            vi.spyOn(input, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 28, 28));
        });
        const ctx = paint(field);
        expect(ctx.scale).toHaveBeenCalledWith(2, 2);
        expect(ctx.arc).toHaveBeenCalledWith(7, 7, 2.8, 0, Math.PI * 2);
        expect(ctx.clip).not.toHaveBeenCalled();
    });

    it.each(['success', 'failure', 'full', 'rotated', 'dense'] as const)(
        'keeps the mark and face together and releases the layer on %s',
        (mode) => {
            const dense = mode === 'dense';
            const field = createInput('checkbox', 'yes', (input) => {
                input.indeterminate = true;
                input.disabled = !dense;
                vi.spyOn(input, 'getBoundingClientRect').mockReturnValue(new DOMRect(4, 8, 32, 32));
            });
            const ctx = createMockContext();
            const tile = createMockContext();
            const scale = dense ? 5 : 2;
            ctx.canvas.width = 100 * scale;
            ctx.canvas.height = 40 * scale;
            Object.defineProperty(ctx.canvas, 'ownerDocument', { value: document });
            const scratch = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
                this: HTMLCanvasElement
            ) {
                Object.defineProperty(tile, 'canvas', { value: this });
                return tile;
            });
            vi.mocked(ctx.getTransform).mockReturnValue({
                a: scale,
                b: mode === 'rotated' ? 1 : 0,
                c: 0,
                d: scale,
                e: 0,
                f: 0
            } as DOMMatrix);
            const pixels = mode === 'full' ? MAX_SURFACE_PIXELS : 11;
            const budget = { pixels };
            ctx.globalAlpha = 0.8;
            if (mode === 'failure') {
                vi.mocked(ctx.drawImage).mockImplementation(() => {
                    throw new Error('copy');
                });
                expect(() => paintInputWidget(ctx, field, budget)).toThrow('copy');
            } else
                renderFormElements(
                    ctx,
                    new TextRenderer({ ctx, options: { scale } }),
                    () => {},
                    field,
                    field.styles,
                    scale,
                    budget
                );
            expect(budget.pixels).toBe(pixels);
            expect(ctx.restore).toHaveBeenCalledOnce();
            if (mode === 'full' || mode === 'rotated') {
                expect(scratch).not.toHaveBeenCalled();
                expect(ctx.fill).toHaveBeenCalledWith('evenodd');
            } else {
                expect(ctx.drawImage).toHaveBeenCalledWith(expect.any(HTMLCanvasElement), 4, 8, 32, 32);
                expect(ctx.globalAlpha).toBe(dense ? 0.8 : 0.4);
                const canvas = scratch.mock.instances[0];
                if (!(canvas instanceof HTMLCanvasElement)) throw new Error('Expected a temporary canvas');
                expect([canvas.width, canvas.height]).toEqual([0, 0]);
            }
        }
    );

    it.each([
        ['checkbox', false, false],
        ['checkbox', true, true],
        ['radio', false, true]
    ] as const)(
        'centres the native %s mark without changing CSS opacity (mixed %s, disabled %s)',
        (type, mixed, disabled) => {
            const field = createInput(type, 'yes', (input) => {
                input.checked = !mixed;
                input.indeterminate = mixed;
                input.disabled = disabled;
                input.style.opacity = '0.8';
                input.style.accentColor = '#ed1740';
                vi.spyOn(input, 'getBoundingClientRect').mockReturnValue(new DOMRect(30, 10, 36, 20));
            });
            expect(field.styles.opacity).toBe(0.8);
            expect(field.controlBounds).toEqual(new Bounds(38, 10, 20, 20));
            expect(field.mark).toEqual({ mixed, color: 0xffffffff });
            expect(field.toggle).toMatchObject({ fill: 0xed1740ff, disabled });
            expect(field.styles.borderTopWidth).toBe(0);
            const ctx = paint(field);
            expect(ctx.translate).toHaveBeenCalledWith(38, 10);
            if (disabled) expect(ctx.fill).toHaveBeenLastCalledWith('evenodd');
            else expect(vi.mocked(ctx.fill).mock.calls).toEqual([[], []]);
            if (type === 'radio') expect(ctx.arc).toHaveBeenCalled();
            else if (mixed) expect(ctx.roundRect).toHaveBeenCalledTimes(2);
            else expect(ctx.lineTo).toHaveBeenCalled();
        }
    );

    it.each([
        ['auto', 'dark', 0x3484e4ff, 0xffffffff],
        ['#ddd', 'light', 0xddddddff, 0x2c2c2cff],
        ['transparent', 'light', 0xffffffff, 0x333333ff],
        ['transparent', 'dark', 0x1e1e1eff, 0xffffffff]
    ] as const)('flattens %s in a %s control before choosing the contrasting mark', (accent, scheme, fill, color) => {
        const field = createInput('checkbox', 'yes', (input) => {
            input.checked = true;
            input.style.accentColor = accent;
            input.style.colorScheme = scheme;
        });
        expect(field.toggle?.fill).toBe(fill);
        expect(field.mark?.color).toBe(color);
    });

    it('uses the native radius for both the indeterminate checkbox and its mark', () => {
        const field = createInput('checkbox', 'yes', (input) => {
            input.indeterminate = true;
            vi.spyOn(input, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 20, 20));
        });
        const ctx = createMockContext();
        paint(field, ctx);
        expect(ctx.roundRect).toHaveBeenCalledTimes(2);
        expect(ctx.roundRect).toHaveBeenLastCalledWith(2, 5, 10, 4, 2);
        expect(ctx.rect).not.toHaveBeenCalled();
        expect(vi.mocked(ctx.fill).mock.calls).toEqual([[], []]);
    });

    it('keeps the clear face separate from the outline of an unchecked radio', () => {
        const field = createInput('radio', 'yes', (input) => {
            input.style.colorScheme = 'dark';
            vi.spyOn(input, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 20, 20));
        });
        expect(field.mark).toBeUndefined();
        const ctx = createMockContext();
        const fills: unknown[] = [];
        vi.mocked(ctx.fill).mockImplementation(() => {
            fills.push(ctx.fillStyle);
        });
        paint(field, ctx);
        expect(fills).toEqual(['rgb(45,45,45)', `rgba(255,255,255,${50 / 255})`]);
    });

    it.each([false, true])('spans the entire track but keeps thumb travel inside the content box (rtl %s)', (rtl) => {
        const field = createInput('range', '25', (input) => {
            input.style.cssText +=
                ';appearance:auto;border-left:8px solid red;padding-right:12px;background:linear-gradient(red,blue)';
            input.dir = rtl ? 'rtl' : 'ltr';
            input.style.direction = input.dir;
        });
        expect(field.styles.borderLeftWidth).toBe(8);
        expect(field.styles.borderLeftColor).toBe(0);
        expect(field.styles.backgroundImage).toEqual([]);
        const ctx = paint(field);
        expect(ctx.arc).toHaveBeenCalledWith(50, 0, 10, 0, 2 * Math.PI);
        expect(ctx.moveTo).toHaveBeenCalledWith(rtl ? -9 : -5, 0);
        expect(ctx.lineTo).toHaveBeenCalledWith(rtl ? 185 : 189, 0);
    });

    it.each([false, true])('paints the active and inactive slider track and dark thumb (disabled %s)', (disabled) => {
        const field = createInput('range', '25', (input) => {
            input.style.appearance = 'auto';
            input.style.colorScheme = 'dark';
            input.disabled = disabled;
        });
        expect(field.slider).toEqual({ fraction: 0.25, disabled, fill: 0x3484e4ff, dark: true });
        const ctx = paint(field);
        expect(ctx.arc).toHaveBeenCalledWith(55, 0, 10, 0, 2 * Math.PI);
        expect(ctx.lineTo).toHaveBeenCalledWith(55, 0);
        expect(ctx.lineWidth).toBe(6);
        expect(ctx.fillStyle).toBe(disabled ? '#969696' : '#d2d2d2');
    });
});

describe('renderFormElements input values (issue #260)', () => {
    it.each([
        [1, 25],
        [2, 24.5],
        [3, 74 / 3]
    ] as const)('centers the natural editor line before snapping at %ix', (scale, y) => {
        const field = createInput('text', 'abcd');
        field.bounds = new Bounds(0, 0, 100, 40);
        field.lineMetrics = { baseline: 11, lineHeight: 13, centered: true };
        const { ctx, fillCalls } = createMockCtx();
        const renderer = new TextRenderer({ ctx, options: { scale } });
        const snaps = Object.getOwnPropertyDescriptor(FEATURES, 'SNAPS_LINE_BOXES')!;
        Object.defineProperty(FEATURES, 'SNAPS_LINE_BOXES', { value: true, configurable: true });
        try {
            renderFormElements(ctx, renderer, () => {}, field, field.styles, scale);
            expect(fillCalls).toHaveLength(1);
            expect(fillCalls[0]?.y).toBeCloseTo(y, 8);
        } finally {
            Object.defineProperty(FEATURES, 'SNAPS_LINE_BOXES', snaps);
        }
    });

    it('reflects a vertical RTL slider without leaking the canvas transform', () => {
        const field = createInput('range', '25', (input) => {
            input.style.cssText += '; appearance:auto;writing-mode:vertical-rl;direction:rtl';
        });
        field.bounds = new Bounds(20, 30, 24, 120);
        const { ctx, fillCalls } = createMockCtx();
        renderFormElements(ctx, new TextRenderer({ ctx, options: { scale: 1 } }), () => {}, field, field.styles);
        expect(ctx.rotate).toHaveBeenCalledWith(Math.PI / 2);
        expect(ctx.scale).toHaveBeenCalledWith(-1, 1);
        expect(ctx.arc).toHaveBeenCalled();
        expect(ctx.save).toHaveBeenCalledOnce();
        expect(ctx.restore).toHaveBeenCalledOnce();
        expect(fillCalls).toEqual([]);
    });

    it.each([
        ['-20', '80', '5', 0.25],
        ['10', '10', '10', 0],
        ['invalid', '', '35', 0.35],
        ['0', '2', '100', 1]
    ] as const)('uses live values on a native slider with bounds %s to %s', (min, max, value, fraction) => {
        const field = createInput('range', '42', (input) => {
            input.style.appearance = 'auto';
            input.min = min;
            input.max = max;
            input.value = value;
            input.disabled = true;
        });
        expect(field.slider).toMatchObject({ fraction, disabled: true });
        expect(field.paintsText).toBe(false);
    });

    it('retains a live color swatch without writing the value as text', () => {
        const field = createInput('color', '#000000', (input) => {
            input.style.appearance = 'auto';
            input.value = '#e72b69';
        });
        expect(field.swatch).toBe(0xe72b69ff);
        expect(field.paintsText).toBe(false);
    });

    it.each(['color', 'range'])('keeps author styling on %s with appearance none', (type) => {
        const field = createInput(type, type === 'color' ? '#123456' : '25', (input) => {
            input.style.appearance = 'none';
            input.style.backgroundColor = 'red';
        });
        expect(field.slider).toBeUndefined();
        // Removing the outer theme leaves the inner color swatch intact.
        expect(field.swatch).toBe(type === 'color' ? 0x123456ff : undefined);
        expect(field.styles.backgroundColor).toBe(0xff0000ff);
        expect(render(field)).toEqual([]);
    });

    it('does not paint the numeric value of a range input as text', () => {
        const container = createInput('range', '42', (input) => {
            input.min = '0';
            input.max = '100';
        });

        expect(container.type).toBe('range');
        expect(container.value).toBe('42');
        expect(render(container)).toEqual([]);
    });

    it('does not paint the hex value of a color input as text', () => {
        const container = createInput('color', '#ff0000');

        expect(container.type).toBe('color');
        expect(container.value.toLowerCase()).toBe('#ff0000');
        expect(render(container)).toEqual([]);
    });

    it('paints a text input value', () => {
        const fillCalls = render(createInput('text', 'hello'));
        expect(fillCalls).toHaveLength(1);
        expect(fillCalls[0]?.text).toBe('hello');
    });

    it('paints a password input as bullets', () => {
        const fillCalls = render(createInput('password', 'secret'));
        expect(fillCalls).toHaveLength(1);
        expect(fillCalls[0]?.text).toBe('\u2022\u2022\u2022\u2022\u2022\u2022');
    });

    it('paints the placeholder when the value is empty', () => {
        const fillCalls = render(
            createInput('text', '', (input) => {
                input.placeholder = 'Type here';
            })
        );
        expect(fillCalls).toHaveLength(1);
        expect(fillCalls[0]?.text).toBe('Type here');
    });

    it('applies text-transform to the displayed value without expanding password masks', () => {
        const upper = (input: HTMLInputElement) => (input.style.textTransform = 'uppercase');
        expect(render(createInput('text', 'Straße', upper))[0]?.text).toBe('STRASSE');
        expect(render(createInput('password', 'Straße', upper))[0]?.text).toBe('••••••');
    });

    it('uses a multiline placeholder only until the user enters a value', () => {
        const context = createRealContext();
        const field = attach(document.createElement('textarea'));
        field.placeholder = 'Type\nhere';
        field.style.cssText = 'display:block;border:0;padding:0;white-space:pre-wrap;text-transform:uppercase';
        const draw = () => {
            const container = new TextareaElementContainer(context, field);
            container.bounds = new Bounds(0, 0, 200, 60);
            return render(container).map((call) => call.text);
        };
        try {
            expect(draw()).toEqual(['TYPE', 'HERE']);
            field.value = 'notes';
            expect(draw()).toEqual(['NOTES']);
            expect(field.value).toBe('notes');
        } finally {
            field.remove();
        }
    });

    it('paints a submit button value', () => {
        const fillCalls = render(createInput('submit', 'Submit'));
        expect(fillCalls).toHaveLength(1);
        expect(fillCalls[0]?.text).toBe('Submit');
    });

    it('does not paint checkbox or radio values as text', () => {
        expect(render(createInput('checkbox', 'on')).some((call) => call.text === 'on')).toBe(false);
        expect(render(createInput('radio', 'on')).some((call) => call.text === 'on')).toBe(false);
    });

    it('paints a textarea value', () => {
        const context = createRealContext();
        const textarea = attach(document.createElement('textarea'));
        textarea.value = 'notes';
        textarea.style.display = 'block';
        textarea.style.width = '200px';
        textarea.style.height = '40px';
        const container = new TextareaElementContainer(context, textarea);
        container.bounds = new Bounds(0, 0, 200, 40);
        textarea.remove();

        const fillCalls = render(container);
        expect(fillCalls).toHaveLength(1);
        expect(fillCalls[0]?.text).toBe('notes');
    });

    it.each([
        ['ltr', 'justify', 'auto', 0],
        ['rtl', 'justify', 'auto', 170],
        ['ltr', 'left', 'center', 85],
        ['rtl', 'right', 'end', 0],
        ['ltr', 'justify', 'right', 170]
    ] as const)('uses the last-line alignment of single-line controls (%s %s %s)', (dir, align, last, x) => {
        const style = `appearance:none;border:0;padding:0;text-align:${align};direction:${dir};text-align-last:${last}`;
        const input = createInput('text', '123', (field) => {
            field.style.cssText = style;
        });
        const select = attach(document.createElement('select'));
        select.style.cssText = style;
        select.innerHTML = '<option>123</option>';
        try {
            const menu = new SelectElementContainer(createRealContext(), select);
            menu.bounds = input.bounds;
            expect(render(input)[0]?.x).toBe(x);
            expect(render(menu)[0]?.x).toBe(x);
        } finally {
            select.remove();
        }
    });

    it.each([
        ['ltr', 'end', 0],
        ['ltr', 'center', 0],
        ['rtl', 'end', -80],
        ['rtl', 'center', -80]
    ] as const)(
        'anchors overflowing %s fields at inline-start before applying %s and scroll',
        (direction, align, start) => {
            const input = createInput('text', '1234567890', (field) => {
                field.style.textAlign = align;
                field.style.direction = direction;
                field.scrollLeft = direction === 'rtl' ? -12 : 12;
            });
            input.bounds = new Bounds(0, 0, 20, 30);
            expect(render(input)[0]?.x).toBe(start - input.scrollLeft);
        }
    );

    it.each(['button', 'reset', 'submit'])('never paints a placeholder as a %s label', (type) => {
        const field = createInput(type, '', (el) => {
            el.placeholder = 'hidden';
        });
        expect(field.isPlaceholder).toBe(false);
        expect(render(field).some((run) => run.text === 'hidden')).toBe(false);
    });

    it.each([
        ['blink', 1, 43],
        ['blink', 2, 43],
        ['gecko', 2, 42.5],
        ['webkit', 2, 42.5]
    ] as const)('preserves the shaped advance while clipping next to a %s stepper at %ix', (engine, scale, right) => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(engine);
        try {
            const field = createInput('number', '123', (el) => {
                el.style.textAlign = 'right';
            });
            field.bounds = new Bounds(0, 0, 53.5, 24);
            field.endInset = 11;
            const { ctx, fillCalls } = createMockCtx();
            const renderer = new TextRenderer({ ctx, options: { scale } });
            const edges: number[] = [];
            renderFormElements(
                ctx,
                renderer,
                (path) => edges.push(...path.map((p) => p.x)),
                field,
                field.styles,
                scale
            );
            expect(edges).toEqual([0, right, right, 0]);
            expect(fillCalls[0]?.x).toBe(12.5);
        } finally {
            model.mockRestore();
        }
    });

    it('paints a select value', () => {
        const context = createRealContext();
        const select = attach(document.createElement('select'));
        const option = document.createElement('option');
        option.text = 'Second';
        option.selected = true;
        select.appendChild(option);
        const container = new SelectElementContainer(context, select);
        container.bounds = new Bounds(0, 0, 200, 24);
        select.remove();

        const fillCalls = render(container);
        expect(fillCalls).toHaveLength(1);
        expect(fillCalls[0]?.text).toBe('Second');
    });

    it('restores the drawing state when an empty native menu fails to paint', () => {
        const select = attach(document.createElement('select'));
        select.style.cssText = 'appearance:auto;border:0;padding:0';
        try {
            const container = new SelectElementContainer(createRealContext(), select);
            container.bounds = new Bounds(0, 0, 180, 24);
            const { ctx } = createMockCtx();
            const renderer = new TextRenderer({ ctx, options: { scale: 1 } });
            vi.mocked(ctx.clip).mockImplementationOnce(() => {
                throw new Error('menu clip failed');
            });
            expect(() => renderFormElements(ctx, renderer, () => {}, container, container.styles)).toThrow(
                'menu clip failed'
            );
            expect(ctx.save).toHaveBeenCalledTimes(1);
            expect(ctx.restore).toHaveBeenCalledTimes(1);
        } finally {
            select.remove();
        }
    });

    it.each([
        ['ltr', 'right', 0],
        ['ltr', 'center', 0],
        ['rtl', 'left', -40],
        ['rtl', 'center', -40]
    ] as const)('clips long %s select labels from the start even with text-align:%s', (dir, align, x) => {
        const select = attach(document.createElement('select'));
        select.style.cssText = `appearance:none;border:0;padding:0;text-align:${align};direction:${dir}`;
        select.innerHTML = '<option>abcdef</option>';
        try {
            const container = new SelectElementContainer(createRealContext(), select);
            container.bounds = new Bounds(0, 0, 20, 30);
            expect(render(container)[0]?.x).toBe(x);
        } finally {
            select.remove();
        }
    });
});

describe('zoomed textarea paint', () => {
    afterEach(() => vi.restoreAllMocks());

    const paint = (
        engine: 'gecko' | 'webkit' | 'blink',
        scale: number,
        spacing = 0,
        advance = 30 * (11.25 / 11.2),
        ascent?: number
    ) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(engine);
        const field = attach(document.createElement('textarea'));
        try {
            field.style.cssText = 'display:block;padding:0;border:none;font:14px/22px Arial;white-space:pre-wrap';
            field.style.letterSpacing = spacing + 'px';
            field.value = 'a.b';
            const box = new TextareaElementContainer(createRealContext(), field);
            box.bounds = new Bounds(0, 0, 160, 80);
            if (scale !== 1) box.layoutZoom = { scale, x: 4, y: 2 };
            if (ascent !== undefined) box.lineMetrics = { ascent, baseline: 12, lineHeight: 22 };
            box.textBounds = [new TextBounds(field.value, new Bounds(18, 20, 30, 14))];
            const ctx = createMockContext();
            ctx.letterSpacing = '0px';
            vi.mocked(ctx.measureText).mockReturnValue({
                width: advance,
                fontBoundingBoxAscent: 11,
                fontBoundingBoxDescent: 3
            } as TextMetrics);
            renderFormElements(ctx, new TextRenderer({ ctx, options: { scale: 2 } }), () => {}, box, box.styles);
            expect(ctx.restore).toHaveBeenCalledTimes(vi.mocked(ctx.save).mock.calls.length);
            return ctx;
        } finally {
            field.remove();
        }
    };

    it.each([
        [true, 1.5, 11.5, 12, 8, true, 'b'],
        [true, 1.5, 11.5, 12, 7.9, false, 'b'],
        [true, 1.5, 11.95, 12, 8, false, 'b'],
        [true, 0.75, 11.5, 12, 16, false, 'b'],
        [false, 1.5, 11.5, 12, 8, false, 'b'],
        [true, 1.5, 11.5, 12, 8, false, '字'],
        [true, 1.5, 11.5, 12, 8, false, 'ج'],
        [true, 1.5, 11.5, 12, 8, false, '✌️']
    ] as const)(
        'paints a primary face independently of emoji on unscaled rects=%s zoom=%f width=%f measured=%f local=%f adjusted=%s for %s',
        (unscaled, scale, shown, width, local, corrected, word) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
            vi.spyOn(FEATURES, 'UNSCALED_ZOOM_RECTS', 'get').mockReturnValue(unscaled);
            const field = attach(document.createElement('textarea'));
            try {
                field.style.cssText =
                    'display:block;padding:0;border:none;font:14px/22px system-ui;white-space:pre-wrap';
                const family = '👨‍👩‍👧‍👦';
                field.value = family + '\t' + word + '\t✌️';
                const box = new TextareaElementContainer(createRealContext(), field);
                box.bounds = new Bounds(0, 0, 160, 80);
                box.layoutZoom = { scale, x: 0, y: 0 };
                box.textBounds = [
                    new TextBounds(family, new Bounds(6, 6, 35, 22)),
                    new TextBounds(word, new Bounds(48, 6, width, 22)),
                    new TextBounds('✌️', new Bounds(72, 6, 22, 22))
                ];
                const ctx = createMockContext();
                const fonts: string[] = [];
                vi.mocked(ctx.save).mockImplementation(() => {
                    fonts.push(ctx.font);
                });
                vi.mocked(ctx.restore).mockImplementation(() => {
                    ctx.font = fonts.pop()!;
                });
                vi.mocked(ctx.measureText).mockImplementation(
                    (value) =>
                        ({
                            width:
                                value === word
                                    ? ctx.font.includes('14px')
                                        ? local
                                        : shown
                                    : value === family
                                      ? 35
                                      : 22,
                            fontBoundingBoxAscent: 11,
                            fontBoundingBoxDescent: 3
                        }) as TextMetrics
                );
                const ink: Array<[string, number, boolean]> = [];
                vi.mocked(ctx.fillText).mockImplementation((s, x) => {
                    ink.push([s, x, ctx.font.includes('14px')]);
                });
                renderFormElements(ctx, new TextRenderer({ ctx, options: { scale: 2 } }), () => {}, box, box.styles);
                expect(ink).toEqual([
                    [family, 6, false],
                    [word, corrected ? 32 : 48, corrected],
                    ['✌️', 72, false]
                ]);
                expect(fonts).toHaveLength(0);
            } finally {
                field.remove();
            }
        }
    );

    it('uses measured leading when the zoomed ascent differs from the integer canvas metric', () => {
        const ctx = paint('blink', 1.5, 0, 30, 7.5);
        expect(ctx.fillText).toHaveBeenCalledWith('a.b', 18, 31.25);
    });

    it('fits a fractional Gecko advance even when the measured baseline is unchanged', () => {
        const ctx = paint('gecko', 0.8);
        const ratio = 11.2 / 11.25;
        expect(vi.mocked(ctx.transform).mock.calls).toEqual([
            [1.25, 0, 0, 1.25, -5, -2.5],
            [ratio, 0, 0, ratio, 18, 31]
        ]);
        expect(ctx.fillText).toHaveBeenCalledWith('a.b', 0, 0);
    });

    it.each([30, 29.5])('preserves a closer fallback advance (%f)', (width) => {
        const ctx = paint('gecko', 0.8, 0, width);
        expect(ctx.transform).toHaveBeenCalledTimes(1);
        expect(ctx.fillText).toHaveBeenCalledWith('a.b', 18, 31);
    });

    it.each([
        ['gecko', 1, 0],
        ['gecko', 0.75, 0],
        ['gecko', 1.5, 0],
        ['gecko', 0.8, 1],
        ['webkit', 0.8, 0]
    ] as const)('keeps the original advance for %s at %f with spacing %f', (engine, scale, spacing) => {
        const ctx = paint(engine, scale, spacing);
        expect(ctx.transform).toHaveBeenCalledTimes(scale === 1 ? 0 : 1);
        expect(ctx.fillText).toHaveBeenCalledWith('a.b', 18, 31);
    });
});

describe('renderFormElements value position (issue #264)', () => {
    it.each([
        ['left', 'right', [0, 60, 60]],
        ['center', 'end', [5, 60, 60]],
        ['right', 'center', [10, 30, 30]],
        ['justify', 'auto', [0, 0, 0]]
    ] as const)('aligns long %s paragraphs with %s last lines', (align, last, positions) => {
        const field = attach(document.createElement('textarea'));
        field.style.cssText = `display:block;padding:0;border:none;font:16px/20px Arial;white-space:pre-wrap;text-align:${align};text-align-last:${last}`;
        field.value = 'one two ab\ncd\n'.repeat(400);
        try {
            const box = new TextareaElementContainer(createRealContext(), field);
            box.bounds = new Bounds(0, 0, 80, 48);
            expect(box.layout).toBeUndefined();
            expect(
                render(box)
                    .slice(0, 3)
                    .map(({ x }) => x)
            ).toEqual(positions);
        } finally {
            field.remove();
        }
    });

    it.each(['0px', ''])('does not carry justification into the next paragraph (%s)', (initial) => {
        const field = attach(document.createElement('textarea'));
        field.style.cssText =
            'display:block;padding:0;border:none;font:16px/20px Arial;white-space:pre-wrap;text-align:justify';
        field.value = 'one two ab\ncd\n'.repeat(400);
        try {
            const box = new TextareaElementContainer(createRealContext(), field);
            box.bounds = new Bounds(0, 0, 80, 48);
            const { ctx } = createMockCtx();
            ctx.wordSpacing = initial;
            const offsets: string[] = [];
            ctx.fillText = () => offsets.push(ctx.wordSpacing);
            renderFormElements(ctx, new TextRenderer({ ctx, options: { scale: 1 } }), () => {}, box, box.styles);
            expect(offsets.slice(0, 4)).toEqual(['10px', '0px', '0px', '10px']);
            expect(ctx.wordSpacing).toBe('0px');
        } finally {
            field.remove();
        }
    });

    it.each([
        ['ltr', 'end', 0],
        ['ltr', 'center', 0],
        ['rtl', 'left', -20],
        ['rtl', 'center', -20]
    ] as const)('shows the start of an unwrapped %s line even with %s last alignment', (dir, last, left) => {
        const field = attach(document.createElement('textarea'));
        field.style.cssText = `display:block;border:none;padding:0;white-space:pre;direction:${dir};text-align-last:${last}`;
        field.value = '1234567890\n'.repeat(400);
        try {
            const box = new TextareaElementContainer(createRealContext(), field);
            box.bounds = new Bounds(0, 0, 80, 48);
            expect(render(box)[0]?.x).toBe(left);
        } finally {
            field.remove();
        }
    });

    it('keeps first-line indentation separate from hanging spaces on right-aligned lines', () => {
        const field = attach(document.createElement('textarea'));
        field.style.cssText =
            'display:block;padding:0;border:0;font:16px/20px Arial;white-space:pre-wrap;text-indent:20px;text-align:right';
        field.value = 'one two aa';
        try {
            const container = new TextareaElementContainer(createRealContext(), field);
            container.bounds = new Bounds(0, 0, 80, 60);
            expect(render(container).map(({ text, x }) => [text.trim(), x])).toEqual([
                ['one', 50],
                ['two aa', 20]
            ]);
        } finally {
            field.remove();
        }
    });

    it('stops measuring and drawing clipped lines without losing a partly visible row', () => {
        const field = attach(document.createElement('textarea'));
        field.style.cssText = 'display:block;padding:0;border:0;font:16px/20px Arial;white-space:pre-wrap';
        field.value = Array.from({ length: 1000 }, (_, i) => 'Line ' + i).join('\n');
        field.scrollTop = 385;
        try {
            const container = new TextareaElementContainer(createRealContext(), field);
            container.bounds = new Bounds(0, 0, 160, 40);
            const { ctx, fillCalls } = createMockCtx();
            const measures = vi.spyOn(ctx, 'measureText');
            renderFormElements(
                ctx,
                new TextRenderer({ ctx, options: { scale: 1 } }),
                () => {},
                container,
                container.styles
            );
            expect(fillCalls.filter((c) => c.y > 0 && c.y < 60).map((c) => c.text)).toEqual([
                'Line 19',
                'Line 20',
                'Line 21'
            ]);
            expect(fillCalls.length).toBeLessThan(12);
            expect(measures.mock.calls.length).toBeLessThan(40);
        } finally {
            field.remove();
        }
    });

    it('keeps a long input on one line even when the computed white-space is normal', () => {
        const text = 'This is a long value in a single-line input';
        expect(
            render(createInput('text', text, (input) => (input.style.whiteSpace = 'normal'))).map((c) => c.text)
        ).toEqual([text]);
    });

    it.each([
        ['start', 160],
        ['end', 0],
        ['left', 0],
        ['right', 160]
    ] as const)('resolves %s for right-to-left fields without changing physical alignment', (align, x) => {
        const input = createInput('text', 'سلام', (el) => {
            el.style.direction = 'rtl';
            el.style.textAlign = align;
        });
        const calls = render(input);
        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({ text: 'سلام', x });
    });

    it.each(['bottom', 'alphabetic'] as const)(
        'does not depend on a %s baseline left on the canvas',
        (textBaseline) => {
            const { ctx, fillCalls } = createMockCtx();
            ctx.textBaseline = textBaseline;
            // Browsers report the font box relative to the current textBaseline.
            ctx.measureText = (text: string) =>
                ({
                    width: text.length * CHAR_WIDTH,
                    fontBoundingBoxAscent: ctx.textBaseline === 'alphabetic' ? 13 : 16,
                    fontBoundingBoxDescent: ctx.textBaseline === 'alphabetic' ? 3 : 0
                }) as TextMetrics;
            const container = createInput('number', '100');

            renderFormElements(
                ctx,
                new TextRenderer({ ctx, options: { scale: 1 } }),
                () => {},
                container,
                container.styles
            );

            // (24px box - 16px font) / 2 + 13px ascent
            expect(fillCalls).toEqual([{ text: '100', x: 0, y: 17 }]);
        }
    );
});
