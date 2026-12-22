/**
 * Regression tests for issue #260: native widgets that never show their
 * value as text must not be painted through the text-input path. Text,
 * password, placeholder, checkbox, radio, textarea and select keep their
 * existing behaviour.
 */
import { describe, expect, it, vi } from 'vitest';
import { renderFormElements } from '../content-renderer';
import { TextRenderer } from '../text-renderer';
import { InputElementContainer } from '../../../dom/replaced-elements/input-element-container';
import { TextareaElementContainer } from '../../../dom/elements/textarea-element-container';
import { SelectElementContainer } from '../../../dom/elements/select-element-container';
import { Context } from '../../../core/context';
import { Html2CanvasConfig } from '../../../config';
import { Bounds } from '../../../css/layout/bounds';
import { ElementContainer } from '../../../dom/element-container';

const createRealContext = (): Context => {
    const config = new Html2CanvasConfig({ window: window as unknown as Window });
    return new Context(
        { logging: false, imageTimeout: 15000, useCORS: false, allowTaint: false },
        { left: 0, top: 0, width: 800, height: 600 } as never,
        config
    );
};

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
        beginPath: vi.fn(),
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

describe('renderFormElements input values (issue #260)', () => {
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
});

describe('renderFormElements value position (issue #264)', () => {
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
