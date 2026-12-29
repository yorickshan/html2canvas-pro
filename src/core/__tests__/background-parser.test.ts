import { describe, it, expect, vi } from 'vitest';
import { parseBackgroundColor, documentBackground } from '../background-parser';
import { Context } from '../context';
import { FEATURES } from '../features';
import { Html2CanvasConfig } from '../../config';
import { Bounds } from '../../css/layout/bounds';
import { COLORS } from '../../css/types/color';

/**
 * parseBackgroundColor relies on getComputedStyle for real DOM integration.
 * These tests verify the public API contract — return type, null/undefined
 * override handling, and colour parsing.
 */
describe('parseBackgroundColor', () => {
    let ctx: Context;
    let htmlElement: HTMLElement;
    let bodyElement: HTMLElement;
    let el: HTMLElement;

    beforeEach(() => {
        // Use jsdom's real DOM to satisfy getComputedStyle requirements.
        htmlElement = document.documentElement;
        bodyElement = document.body;
        htmlElement.style.backgroundColor = 'transparent';
        bodyElement.style.backgroundColor = 'transparent';

        const mockWin = {
            location: { href: 'http://example.com' },
            getComputedStyle: (el: Element) => window.getComputedStyle(el),
            document: {
                documentElement: htmlElement,
                body: bodyElement,
                createElement: (_tag: string) => {
                    let _href = '';
                    return {
                        set href(value: string) {
                            _href = value;
                        },
                        get href() {
                            return _href;
                        },
                        get protocol() {
                            return 'http:';
                        },
                        get hostname() {
                            return 'localhost';
                        },
                        get port() {
                            return '';
                        }
                    };
                }
            }
        } as unknown as Window;

        const config = new Html2CanvasConfig({ window: mockWin });
        ctx = new Context(
            { logging: false, imageTimeout: 1000, useCORS: false, allowTaint: false },
            new Bounds(0, 0, 800, 600),
            config
        );

        el = {
            ownerDocument: { documentElement: htmlElement, body: bodyElement }
        } as HTMLElement;
    });

    it('only reads document backgrounds when they can affect the capture', () => {
        const computed = vi.spyOn(window, 'getComputedStyle');
        try {
            expect(parseBackgroundColor(ctx, el, 'blue')).toBe(0x0000ffff);
            expect(computed).not.toHaveBeenCalled();
            htmlElement.style.backgroundColor = 'red';
            bodyElement.style.backgroundColor = 'green';
            expect(parseBackgroundColor(ctx, htmlElement, 'blue')).toBe(0xff0000ff);
            expect(computed).toHaveBeenCalledTimes(1);
            htmlElement.style.backgroundColor = 'transparent';
            expect(parseBackgroundColor(ctx, htmlElement, null)).toBe(0x008000ff);
            bodyElement.style.backgroundColor = 'transparent';
            expect(parseBackgroundColor(ctx, htmlElement, 'blue')).toBe(0x0000ffff);
            expect(parseBackgroundColor(ctx, htmlElement, null)).toBe(COLORS.TRANSPARENT);
        } finally {
            htmlElement.style.backgroundColor = bodyElement.style.backgroundColor = 'transparent';
            computed.mockRestore();
        }
    });

    it.each([
        ['root', 'background-image', 'linear-gradient(red,blue)'],
        ['root', 'contain', 'style'],
        ['body', 'display', 'none'],
        ['body', 'contain', 'layout'],
        ['body', 'container-type', 'inline-size'],
        ['body', 'content-visibility', 'auto']
    ])('keeps a body background local for %s %s', (where, name, value) => {
        const target = where === 'root' ? htmlElement : bodyElement;
        try {
            bodyElement.style.backgroundColor = 'red';
            target.style.setProperty(name, value);
            expect(parseBackgroundColor(ctx, htmlElement, 'blue')).toBe(0x0000ffff);
        } finally {
            target.style.removeProperty(name);
            bodyElement.style.backgroundColor = 'transparent';
        }
    });

    it.each(['blink', 'webkit', 'gecko'] as const)(
        'resolves both sources against the original %s viewport',
        (engine) => {
            const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(engine);
            try {
                htmlElement.style.opacity = '0.5';
                for (const source of [htmlElement, bodyElement]) {
                    source.style.backgroundColor = 'red';
                    for (const top of [true, false]) {
                        const bg = documentBackground(ctx, htmlElement, window, top);
                        expect(bg?.element).toBe(source);
                        expect(bg?.layer?.grouped).toBe(engine === 'blink' || (engine === 'webkit' && !top));
                        expect(bg?.layer?.opacity).toBe(0.5);
                    }
                    source.style.backgroundColor = 'transparent';
                }
                expect(documentBackground(ctx, htmlElement)).toBeNull();
                htmlElement.style.opacity = '1';
                htmlElement.style.backgroundColor = 'red';
                expect(documentBackground(ctx, htmlElement)?.layer).toBeUndefined();
            } finally {
                htmlElement.style.removeProperty('opacity');
                htmlElement.style.backgroundColor = bodyElement.style.backgroundColor = 'transparent';
                model.mockRestore();
            }
        }
    );
    it('uses the body as a backing colour only on a translucent top-level WebKit document', () => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        try {
            htmlElement.style.backgroundColor = 'red';
            htmlElement.style.opacity = '0.8';
            bodyElement.style.backgroundColor = 'blue';
            const documentPaint = documentBackground(ctx, htmlElement, window, true);
            expect(documentPaint?.color).toBe(0xff0000ff);
            const layer = documentPaint?.layer;
            expect(layer).toEqual({ opacity: 0.8, grouped: true, mix: false, bodyBackdrop: 0x0000ffff });
            if (layer?.bodyBackdrop === undefined) throw Error('missing body colour');
            expect(Math.round((layer.bodyBackdrop & 255) * (1 - layer.opacity))).toBe(0x33);
            htmlElement.style.backgroundColor = 'rgba(255,0,0,.4)';
            expect(documentBackground(ctx, htmlElement, window, true)?.layer?.mix).toBe(true);
            htmlElement.style.backgroundColor = 'red';
            expect(documentBackground(ctx, htmlElement, window, false)?.layer?.bodyBackdrop).toBeUndefined();
            model.mockReturnValue('blink');
            expect(documentBackground(ctx, htmlElement, window, true)?.layer?.bodyBackdrop).toBeUndefined();
            model.mockReturnValue('webkit');
            bodyElement.style.display = 'none';
            expect(documentBackground(ctx, htmlElement, window, true)?.layer?.bodyBackdrop).toBeUndefined();
        } finally {
            htmlElement.style.removeProperty('opacity');
            bodyElement.style.removeProperty('display');
            htmlElement.style.backgroundColor = bodyElement.style.backgroundColor = 'transparent';
            model.mockRestore();
        }
    });
    it('does not propagate a colour from a document without a root box', () => {
        try {
            htmlElement.style.display = 'none';
            htmlElement.style.backgroundColor = 'red';
            expect(parseBackgroundColor(ctx, htmlElement, null)).toBe(COLORS.TRANSPARENT);
            expect(parseBackgroundColor(ctx, htmlElement, 'blue')).toBe(0x0000ffff);
        } finally {
            htmlElement.style.removeProperty('display');
            htmlElement.style.backgroundColor = 'transparent';
        }
    });
    it('uses the configured fallback when computed document colours are absent', () => {
        const computed = vi
            .spyOn(window, 'getComputedStyle')
            .mockReturnValue({ backgroundColor: '' } as CSSStyleDeclaration);
        try {
            expect(parseBackgroundColor(ctx, htmlElement, 'blue')).toBe(0x0000ffff);
            computed.mockReturnValueOnce({ backgroundColor: 'transparent' } as CSSStyleDeclaration);
            expect(parseBackgroundColor(ctx, htmlElement, null)).toBe(COLORS.TRANSPARENT);
        } finally {
            computed.mockRestore();
        }
    });
    it('returns TRANSPARENT when override is null', () => {
        expect(parseBackgroundColor(ctx, el, null)).toBe(COLORS.TRANSPARENT);
    });

    it('returns opaque white when override is undefined', () => {
        expect(parseBackgroundColor(ctx, el)).toBe(0xffffffff);
    });

    it('parses a named colour override', () => {
        expect(parseBackgroundColor(ctx, el, 'red')).toBe(0xff0000ff);
    });

    it('returns a value typed as Color (number)', () => {
        const result: number = parseBackgroundColor(ctx, el);
        expect(typeof result).toBe('number');
    });
});
