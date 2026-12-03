/**
 * Regression tests for issue #253: input/textarea text alignment must be
 * applied exactly once. Between 2.3.8 and 2.6.5 the per-line wrap offset
 * (added for #228) was applied on top of ctx.textAlign and a textBounds x
 * shift, so centered values landed on the right edge and right-aligned
 * values were clipped away entirely.
 */
import { describe, expect, it, vi } from 'vitest';
import { renderFormElements } from '../content-renderer';
import { TextRenderer } from '../text-renderer';
import { InputElementContainer } from '../../../dom/replaced-elements/input-element-container';
import { Context } from '../../../core/context';
import { Html2CanvasConfig } from '../../../config';
import { Bounds } from '../../../css/layout/bounds';
import { TEXT_ALIGN } from '../../../css/property-descriptors/text-align';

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
    const textAlignValues: CanvasTextAlign[] = [];
    const ctx = {
        fillStyle: '',
        font: '',
        textBaseline: 'alphabetic' as CanvasTextBaseline,
        save: vi.fn(),
        restore: vi.fn(),
        beginPath: vi.fn(),
        clip: vi.fn(),
        fill: vi.fn(),
        fillText(text: string, x: number, y: number) {
            fillCalls.push({ text, x, y });
        },
        measureText(text: string) {
            return { width: text.length * CHAR_WIDTH };
        },
        set textAlign(value: CanvasTextAlign) {
            textAlignValues.push(value);
        },
        get textAlign() {
            return textAlignValues[textAlignValues.length - 1] ?? 'left';
        }
    } as unknown as CanvasRenderingContext2D;
    return { ctx, fillCalls, textAlignValues };
};

const createInput = (textAlign: string): InputElementContainer => {
    const context = createRealContext();
    const input = document.createElement('input');
    input.type = 'text';
    input.value = '1234';
    input.style.display = 'block';
    input.style.width = '120px';
    input.style.height = '30px';
    input.style.padding = '0';
    input.style.border = '0';
    input.style.font = '20px Arial, sans-serif';
    input.style.textAlign = textAlign;
    // jsdom 31 returns an empty computed style for detached elements, which
    // would parse every property as its fallback; attach before parsing.
    document.body.appendChild(input);
    const container = new InputElementContainer(context, input);
    container.bounds = new Bounds(0, 0, 120, 30);
    input.remove();
    return container;
};

describe('renderFormElements text alignment (issue #253)', () => {
    it.each([
        ['left', TEXT_ALIGN.LEFT],
        ['center', TEXT_ALIGN.CENTER],
        ['right', TEXT_ALIGN.RIGHT]
    ])('aligns a 40px "1234" in a 120px input with text-align: %s exactly once', (_label, expectedAlign) => {
        const { ctx, fillCalls, textAlignValues } = createMockCtx();
        const container = createInput(_label);
        const renderer = new TextRenderer({ ctx, options: { scale: 1 } });

        renderFormElements(ctx, renderer, () => {}, container, container.styles);

        expect(fillCalls).toHaveLength(1);
        expect(fillCalls[0]?.text).toBe('1234');

        // The single alignment step places the 40px value inside the 120px box:
        // left -> x=0, center -> x=40, right -> x=80 (relative to content box).
        const expectedX = expectedAlign === TEXT_ALIGN.CENTER ? 40 : expectedAlign === TEXT_ALIGN.RIGHT ? 80 : 0;
        expect(fillCalls[0]?.x).toBe(expectedX);

        // fillText must never run while ctx.textAlign is centered/right, or the
        // canvas would shift the coordinates again (the #253 double-apply).
        expect(textAlignValues[0]).toBe('left');
    });
});
