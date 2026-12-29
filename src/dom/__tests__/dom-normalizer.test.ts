import { describe, it, expect, beforeEach } from 'vitest';
import { strictEqual } from 'assert';
import { DOMNormalizer } from '../dom-normalizer';
import { CSSParsedDeclaration } from '../../css';
import { Context } from '../../core/context';
import { Bounds } from '../../css/layout/bounds';
import { Html2CanvasConfig } from '../../config';

describe('DOMNormalizer', () => {
    let context: Context;
    let mockElement: HTMLElement;

    it.each([
        ['none', 'content'],
        ['strict', 'strict'],
        ['size', 'strict'],
        ['inline-size', 'inline-size layout style paint']
    ])('measures automatically sized content with %s and restores the original declarations', (contain, expected) => {
        const node = document.createElement('section');
        node.setAttribute('style', 'contain:' + contain + ';content-visibility:auto!important');
        const before = node.getAttribute('style');
        const style = node.style;
        const styles = {
            animationDuration: [],
            isTransformed: () => false,
            rotate: null,
            translate: null,
            scale: null
        } as unknown as CSSParsedDeclaration;
        const original = DOMNormalizer.normalizeElement(node, styles, style);
        expect(node.style.contentVisibility).toBe('visible');
        expect(node.style.contain).toBe(expected);
        DOMNormalizer.restoreElement(node, original);
        expect(node.getAttribute('style')).toBe(before);
    });

    beforeEach(() => {
        const mockWindow = {
            document: {
                createElement: (_name: string) => {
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
            },
            location: { href: 'http://localhost/' },
            getComputedStyle: () => ({
                animationDuration: '1s',
                transform: 'rotate(45deg)',
                rotate: '45deg'
            })
        } as unknown as Window;

        const config = new Html2CanvasConfig({ window: mockWindow });
        context = new Context(
            {
                logging: false,
                imageTimeout: 15000,
                useCORS: false,
                allowTaint: false
            },
            new Bounds(0, 0, 800, 600),
            config
        );

        mockElement = document.createElement('div');
        mockElement.style.cssText = 'animation-duration:1s; transform:rotate(45deg); rotate:45deg';
    });

    it('skips the snapshot for untransformed, static elements', () => {
        const styles = new CSSParsedDeclaration(context, {} as CSSStyleDeclaration);
        expect(DOMNormalizer.normalizeElement(mockElement, styles)).toBeUndefined();
    });

    it('preserves important declarations and an originally missing style attribute', () => {
        const el = document.createElement('div');
        const styles = new CSSParsedDeclaration(context, { transform: 'matrix(1,0,0,1,12,0)' } as CSSStyleDeclaration);
        const first = DOMNormalizer.normalizeElement(el, styles);
        expect(el.style.getPropertyPriority('transform')).toBe('important');
        DOMNormalizer.restoreElement(el, first);
        expect(el.hasAttribute('style')).toBe(false);

        const inline = 'color: red; transform: translateX(12px) !important';
        el.setAttribute('style', inline);
        const snapshot = DOMNormalizer.normalizeElement(el, styles);
        DOMNormalizer.restoreElement(el, snapshot);
        expect(el.getAttribute('style')).toBe(inline);
        expect(el.style.getPropertyPriority('transform')).toBe('important');
    });

    it('should disable animations on element', () => {
        const styles = new CSSParsedDeclaration(context, {
            animationDuration: '1s',
            transform: null,
            rotate: null
        } as any);

        DOMNormalizer.normalizeElement(mockElement, styles);

        strictEqual(mockElement.style.animationDuration, '0s');
    });

    it('should replace transform with identity translate (preserves containing block, Issue #101)', () => {
        const styles = new CSSParsedDeclaration(context, {
            animationDuration: '0s',
            transform: 'rotate(45deg)',
            rotate: null
        } as any);

        DOMNormalizer.normalizeElement(mockElement, styles);

        strictEqual(mockElement.style.transform, 'translate(0px)');
    });

    it('should replace rotate with 0deg (preserves containing block, Issue #101)', () => {
        const styles = new CSSParsedDeclaration(context, {
            animationDuration: '0s',
            transform: null,
            rotate: '45deg'
        } as any);

        DOMNormalizer.normalizeElement(mockElement, styles);

        strictEqual(mockElement.style.rotate, '0deg');
    });

    it('should normalize all properties when all are set', () => {
        const styles = new CSSParsedDeclaration(context, {
            animationDuration: '2s',
            transform: 'rotate(90deg)',
            rotate: '90deg'
        } as any);

        DOMNormalizer.normalizeElement(mockElement, styles);

        strictEqual(mockElement.style.animationDuration, '0s');
        strictEqual(mockElement.style.transform, 'translate(0px)');
        strictEqual(mockElement.style.rotate, '0deg');
    });

    it('should not modify element if it is not an HTMLElement', () => {
        const svgElement = {
            nodeType: 1,
            tagName: 'svg'
        } as unknown as Element;

        const styles = new CSSParsedDeclaration(context, {
            animationDuration: '1s',
            transform: 'rotate(45deg)',
            rotate: '45deg'
        } as any);

        // Should not throw and should not try to access style
        DOMNormalizer.normalizeElement(svgElement, styles);
    });

    it('normalizeElement returns OriginalStyles object', () => {
        const styles = new CSSParsedDeclaration(context, {
            animationDuration: '1s',
            transform: 'rotate(45deg)',
            rotate: '45deg'
        } as any);

        const result = DOMNormalizer.normalizeElement(mockElement, styles);
        expect(result).toBeDefined();
        expect(typeof result).toBe('object');
        expect(result).toBeInstanceOf(Object);
    });

    it('restoreElement restores original styles', () => {
        mockElement.style.transform = 'rotate(45deg)';
        const originalTransform = mockElement.style.transform;

        const styles = new CSSParsedDeclaration(context, {
            animationDuration: '0s',
            transform: 'rotate(45deg)',
            rotate: '45deg'
        } as any);

        const originalStyles = DOMNormalizer.normalizeElement(mockElement, styles);
        DOMNormalizer.restoreElement(mockElement as Element, originalStyles);
        expect(mockElement.style.transform).toBe(originalTransform);
    });

    it('restoreElement handles empty OriginalStyles without throwing', () => {
        expect(() => DOMNormalizer.restoreElement(mockElement)).not.toThrow();
    });

    describe('outer <svg> elements (issue #244)', () => {
        const makeSvgElement = (): SVGElement => {
            const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg.style.cssText = 'animation-duration:1s; transform:matrix(-1, 0, 0, -1, 0, 0)';
            return svg;
        };

        it('normalizes the transform of an outer svg element', () => {
            const svg = makeSvgElement();
            const styles = new CSSParsedDeclaration(context, {
                animationDuration: '0s',
                transform: 'matrix(-1, 0, 0, -1, 0, 0)',
                rotate: null
            } as any);

            const original = DOMNormalizer.normalizeElement(svg, styles);

            strictEqual(svg.style.transform, 'translate(0px)');
            expect(original?.inline).toContain('matrix(-1, 0, 0, -1, 0, 0)');
        });

        it('restores the original svg transform', () => {
            const svg = makeSvgElement();
            const styles = new CSSParsedDeclaration(context, {
                animationDuration: '0s',
                transform: 'matrix(-1, 0, 0, -1, 0, 0)',
                rotate: null
            } as any);

            const original = DOMNormalizer.normalizeElement(svg, styles);
            DOMNormalizer.restoreElement(svg, original);

            strictEqual(svg.style.transform, 'matrix(-1, 0, 0, -1, 0, 0)');
        });

        it('neutralizes svg animations alongside the transform', () => {
            const svg = makeSvgElement();
            const styles = new CSSParsedDeclaration(context, {
                animationDuration: '2s',
                transform: 'matrix(-1, 0, 0, -1, 0, 0)',
                rotate: null
            } as any);

            DOMNormalizer.normalizeElement(svg, styles);

            strictEqual(svg.style.animationDuration, '0s');
        });
    });
});

describe('DOMNormalizer translate/scale normalization', () => {
    const makeContext = (): Context => {
        const mockWindow = {
            document: {
                createElement: (_name: string) => ({})
            },
            location: { href: 'http://localhost/' },
            getComputedStyle: () => ({})
        } as unknown as Window;
        return new Context(
            { logging: false, imageTimeout: 15000, useCORS: false, allowTaint: false },
            new Bounds(0, 0, 800, 600),
            new Html2CanvasConfig({ window: mockWindow })
        );
    };

    const makeElement = (inlineStyle: Record<string, string>): HTMLElement => {
        const el = document.createElement('div');
        Object.assign(el.style, inlineStyle);
        return el;
    };

    it('neutralizes translate with its identity value and forces the containing block', () => {
        const el = makeElement({ translate: '30px' });
        const styles = new CSSParsedDeclaration(makeContext(), { translate: '30px' } as never);

        const original = DOMNormalizer.normalizeElement(el, styles);

        expect(el.style.translate).toBe('0px');
        expect(el.style.transform).toBe('translate(0px)');
        DOMNormalizer.restoreElement(el, original);
        expect(el.style.translate).toBe('30px');
        expect(el.style.transform).toBe('');
    });

    it('neutralizes scale with its identity value', () => {
        const el = makeElement({ scale: '2' });
        const styles = new CSSParsedDeclaration(makeContext(), { scale: '2' } as never);

        const original = DOMNormalizer.normalizeElement(el, styles);

        expect(el.style.scale).toBe('1');
        expect(el.style.transform).toBe('translate(0px)');
        DOMNormalizer.restoreElement(el, original);
        expect(el.style.scale).toBe('2');
        expect(el.style.transform).toBe('');
    });

    it('leaves an existing transform override in place when transform is also active', () => {
        const el = makeElement({ transform: 'rotate(10deg)', translate: '5px' });
        const styles = new CSSParsedDeclaration(makeContext(), {
            transform: 'rotate(10deg)',
            translate: '5px'
        } as never);

        const original = DOMNormalizer.normalizeElement(el, styles);

        expect(el.style.transform).toBe('translate(0px)');
        expect(el.style.translate).toBe('0px');
        DOMNormalizer.restoreElement(el, original);
        expect(el.style.transform).toBe('rotate(10deg)');
        expect(el.style.translate).toBe('5px');
    });
});
