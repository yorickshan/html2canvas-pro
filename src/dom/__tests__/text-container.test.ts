import { describe, it, expect } from 'vitest';
import { Context } from '../../core/context';
import { TextContainer } from '../text-container';
import { TEXT_TRANSFORM } from '../../css/property-descriptors/text-transform';
import { Html2CanvasConfig } from '../../config';
import { Bounds } from '../../css/layout/bounds';
import { CSSParsedDeclaration } from '../../css/index';
import { mockRangeLayout } from '../../css/layout/__mocks__/range';

mockRangeLayout();

function createMockWindow(): Window {
    return {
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
        getComputedStyle: () => ({}) as CSSStyleDeclaration
    } as unknown as Window;
}

function createMockContext(): Context {
    const mockWindow = createMockWindow();
    const config = new Html2CanvasConfig({ window: mockWindow });
    return new Context(
        { logging: false, imageTimeout: 15000, useCORS: false, allowTaint: false },
        new Bounds(0, 0, 800, 600),
        config
    );
}

function createMockCSSStyleDeclaration(): CSSStyleDeclaration {
    return {} as CSSStyleDeclaration;
}

describe('TextContainer', () => {
    it.each([
        ['disc', '•'],
        ['circle', '◦'],
        ['square', '■']
    ])('masks %s before segmenting plain text', (kind, glyph) => {
        const context = createMockContext();
        const source = Object.assign(createMockCSSStyleDeclaration(), { webkitTextSecurity: kind });
        const node = document.createTextNode('hidden');
        const styles = new CSSParsedDeclaration(context, source);
        const text = new TextContainer(context, node, styles);
        expect(text.text).toBe(glyph!.repeat(6));
        expect(text.textBounds.map((run) => run.text).join('')).toBe(text.text);
        expect(node.data).toBe('hidden');
    });

    it('constructs with text content', () => {
        const textNode = document.createTextNode('Hello World');
        const styles = new CSSParsedDeclaration(createMockContext(), createMockCSSStyleDeclaration());
        const container = new TextContainer(createMockContext(), textNode, styles);
        expect(container.text).toBe('Hello World');
    });

    it('constructs with empty text', () => {
        const textNode = document.createTextNode('');
        const styles = new CSSParsedDeclaration(createMockContext(), createMockCSSStyleDeclaration());
        const container = new TextContainer(createMockContext(), textNode, styles);
        expect(container.text).toBe('');
    });

    it('preserves the original node after measuring a length-changing transform', () => {
        const parent = document.createElement('span');
        const textNode = document.createTextNode('Straße');
        parent.appendChild(textNode);
        const context = createMockContext();
        const styles = new CSSParsedDeclaration(context, createMockCSSStyleDeclaration());
        styles.textTransform = TEXT_TRANSFORM.UPPERCASE;
        const text = new TextContainer(context, textNode, styles);
        expect(text.text).toBe('STRASSE');
        expect(parent.firstChild).toBe(textNode);
        expect(textNode.data).toBe('Straße');
    });

    it('has textBounds array', () => {
        const textNode = document.createTextNode('test');
        const styles = new CSSParsedDeclaration(createMockContext(), createMockCSSStyleDeclaration());
        const container = new TextContainer(createMockContext(), textNode, styles);
        expect(Array.isArray(container.textBounds)).toBe(true);
    });
});
