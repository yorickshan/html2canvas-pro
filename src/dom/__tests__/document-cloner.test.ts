import { describe, it, expect, vi } from 'vitest';
import { copyCSSStyles, serializeDoctype, DocumentCloner, CloneOptions, CloneConfigurations } from '../document-cloner';
import { copySVGStyles, SVG_STYLE_PROPERTIES } from '../copy-css-styles';
import { IGNORE_ATTRIBUTE } from '../slot-cloner';
import { Context } from '../../core/context';
import { Html2CanvasConfig } from '../../config';
import { Bounds } from '../../css/layout/bounds';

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
            },
            createDocumentType: document.implementation.createDocumentType.bind(document.implementation)
        },
        location: { href: 'http://localhost/' },
        getComputedStyle: () => ({}),
        pageXOffset: 0,
        pageYOffset: 0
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

describe('copyCSSStyles', () => {
    it('copies basic style properties', () => {
        const div = document.createElement('div');
        div.style.cssText = 'color: red; font-size: 16px;';
        const target = document.createElement('div');
        const result = copyCSSStyles(div.style, target);
        expect(result.style.color).toBe('red');
        expect(result.style.fontSize).toBe('16px');
    });

    it('ignores the "all" property', () => {
        const div = document.createElement('div');
        div.style.cssText = 'all: initial; color: red;';
        const target = document.createElement('div');
        const result = copyCSSStyles(div.style, target);
        expect(result.style.all).toBe('');
        expect(result.style.color).toBe('red');
    });

    it('ignores the "d" property (SVG path)', () => {
        const div = document.createElement('div');
        div.style.cssText = 'd: path("M0 0"); color: red;';
        const target = document.createElement('div');
        const result = copyCSSStyles(div.style, target);
        expect(result.style.color).toBe('red');
    });

    it('ignores the "content" property', () => {
        const div = document.createElement('div');
        div.style.cssText = 'content: "x"; color: red;';
        const target = document.createElement('div');
        const result = copyCSSStyles(div.style, target);
        expect(result.style.content).toBe('');
        expect(result.style.color).toBe('red');
    });

    it('skips CSS custom properties (--*)', () => {
        const div = document.createElement('div');
        div.style.setProperty('--my-var', '42');
        div.style.color = 'red';
        const target = document.createElement('div');
        const result = copyCSSStyles(div.style, target);
        // --my-var should be skipped, color should be copied
        expect(result.style.getPropertyValue('--my-var')).toBe('');
        expect(result.style.color).toBe('red');
    });

    it('preserves !important priority', () => {
        const div = document.createElement('div');
        div.style.setProperty('color', 'red', 'important');
        const target = document.createElement('div');
        const result = copyCSSStyles(div.style, target);
        expect(result.style.getPropertyPriority('color')).toBe('important');
    });
});

const SVG_NS = 'http://www.w3.org/2000/svg';

const declarationOf = (cssText: string): CSSStyleDeclaration => {
    const div = document.createElement('div');
    div.style.cssText = cssText;
    return div.style;
};

describe('copySVGStyles', () => {
    it('copies the SVG rendering properties and skips the rest', () => {
        const target = document.createElementNS(SVG_NS, 'path');
        copySVGStyles(declarationOf('fill: red; stroke-width: 2px; opacity: 0.5; margin-left: 5px;'), target);
        expect(target.style.fill).toBe('red');
        expect(target.style.strokeWidth).toBe('2px');
        expect(target.style.opacity).toBe('0.5');
        expect(target.style.marginLeft).toBe('');
    });

    it("keeps the clone's own inline declarations, letting the computed values win", () => {
        const target = document.createElementNS(SVG_NS, 'path');
        target.style.cssText = 'transition-property: none; fill: blue';
        copySVGStyles(declarationOf('fill: red;'), target);
        expect(target.style.transitionProperty).toBe('none');
        expect(target.style.fill).toBe('red');
    });

    it('avoids text-only property reads on shape icons but preserves text and use inheritance', () => {
        const style = declarationOf('fill:red;font-size:16px;letter-spacing:1px');
        const read = vi.spyOn(style, 'getPropertyValue');
        const svg = document.createElementNS(SVG_NS, 'svg');
        const shape = document.createElementNS(SVG_NS, 'path');
        svg.appendChild(shape);
        copySVGStyles(style, shape);
        copySVGStyles(style, svg);
        expect(read).not.toHaveBeenCalledWith('letter-spacing');
        expect(shape.style.fontSize).toBe('16px');
        const text = document.createElementNS(SVG_NS, 'text');
        svg.appendChild(text);
        copySVGStyles(style, svg);
        expect(read).toHaveBeenCalledWith('letter-spacing');
        expect(svg.style.letterSpacing).toBe('1px');
        const use = document.createElementNS(SVG_NS, 'use');
        copySVGStyles(style, use);
        expect(use.style.letterSpacing).toBe('1px');
    });

    it('preserves inherited paint and currentColor on referenced shapes', () => {
        const target = document.createElementNS(SVG_NS, 'path');
        target.setAttribute('fill', 'currentColor');
        target.style.strokeWidth = '5px';
        const parent = declarationOf('stroke:black;color:black;fill:black;stroke-width:5px');
        copySVGStyles(
            declarationOf('stroke:black;color:black;fill:black;stroke-width:5px;opacity:0.5'),
            target,
            parent
        );
        expect(target.style.fill).toBe('');
        expect(target.getAttribute('fill')).toBe('currentColor');
        expect(target.style.color).toBe('');
        expect(target.style.stroke).toBe('');
        expect(target.style.strokeWidth).toBe('5px');
        expect(target.style.opacity).toBe('0.5');
    });

    it('never copies `d` (#2483)', () => {
        expect(SVG_STYLE_PROPERTIES).not.toContain('d');
    });
});

describe('DocumentCloner SVG style copying', () => {
    const svgCloneOptions: CloneConfigurations = {
        ignoreElements: undefined,
        onclone: undefined,
        allowTaint: false,
        inlineImages: false,
        copyStyles: false
    };

    it('inlines only the SVG rendering properties on <svg> elements and their descendants', () => {
        const host = document.createElement('div');
        const svg = document.createElementNS(SVG_NS, 'svg');
        svg.setAttribute('style', 'vertical-align: middle');
        const path = document.createElementNS(SVG_NS, 'path');
        svg.appendChild(path);
        host.appendChild(svg);
        document.body.appendChild(host);
        try {
            const cloner = new DocumentCloner(createMockContext(), host, svgCloneOptions);
            const spy = vi
                .spyOn(window, 'getComputedStyle')
                .mockImplementation(() => declarationOf('fill: red; margin-left: 5px; background-color: blue;'));
            try {
                const svgClone = cloner.cloneNode(svg, false) as SVGSVGElement;
                const pathClone = svgClone.firstChild as SVGPathElement;
                for (const clone of [svgClone, pathClone]) {
                    expect(clone.style.fill).toBe('red');
                    expect(clone.style.marginLeft).toBe('');
                    expect(clone.style.backgroundColor).toBe('');
                }
                // the original's own style attribute is kept
                expect(svgClone.style.verticalAlign).toBe('middle');
            } finally {
                spy.mockRestore();
            }
        } finally {
            document.body.removeChild(host);
        }
    });
});

describe('serializeDoctype', () => {
    it('returns empty string for null doctype', () => {
        expect(serializeDoctype(null)).toBe('');
    });

    it('serializes HTML5 doctype', () => {
        const doctype = document.implementation.createDocumentType('html', '', '');
        const result = serializeDoctype(doctype);
        expect(result).toBe('<!DOCTYPE html>');
    });

    it('serializes doctype with publicId and systemId', () => {
        const doctype = document.implementation.createDocumentType(
            'html',
            '-//W3C//DTD HTML 4.01//EN',
            'http://www.w3.org/TR/html4/strict.dtd'
        );
        const result = serializeDoctype(doctype);
        expect(result).toContain('<!DOCTYPE html');
        expect(result).toContain('PUBLIC');
        expect(result).toContain('-//W3C//DTD HTML 4.01//EN');
    });
});

describe('DocumentCloner.destroy', () => {
    it('removes container from DOM and returns true', () => {
        const iframe = document.createElement('iframe');
        document.body.appendChild(iframe);
        expect(DocumentCloner.destroy(iframe)).toBe(true);
        expect(iframe.parentNode).toBeNull();
    });

    it('returns false when container has no parent', () => {
        const iframe = document.createElement('iframe');
        expect(DocumentCloner.destroy(iframe)).toBe(false);
    });
});

describe('DocumentCloner construction', () => {
    const defaultCloneOptions: CloneOptions = {
        ignoreElements: undefined,
        onclone: undefined,
        allowTaint: false
    };

    it('constructs without throwing', () => {
        const el = document.createElement('div');
        document.body.appendChild(el);
        expect(() => {
            new DocumentCloner(createMockContext(), el, {
                ...defaultCloneOptions,
                inlineImages: false,
                copyStyles: true
            });
        }).not.toThrow();
        document.body.removeChild(el);
    });

    it('clonedReferenceElement is set after construction', () => {
        const el = document.createElement('div');
        document.body.appendChild(el);
        const cloner = new DocumentCloner(createMockContext(), el, {
            ...defaultCloneOptions,
            inlineImages: false,
            copyStyles: true
        });
        expect(cloner.clonedReferenceElement).toBeDefined();
        document.body.removeChild(el);
    });

    it('toIFrame returns a Promise', () => {
        const el = document.createElement('div');
        document.body.appendChild(el);
        const cloner = new DocumentCloner(createMockContext(), el, {
            ...defaultCloneOptions,
            inlineImages: false,
            copyStyles: true
        });
        const result = cloner.toIFrame(document, new Bounds(0, 0, 800, 600));
        expect(result).toBeInstanceOf(Promise);
        document.body.removeChild(el);
    });
});

describe('DocumentCloner.createCustomElementClone (issue #226)', () => {
    const defaultCloneOptions: CloneOptions = {
        ignoreElements: undefined,
        onclone: undefined,
        allowTaint: false
    };

    const makeCloner = (el: HTMLElement): DocumentCloner =>
        new DocumentCloner(createMockContext(), el, {
            ...defaultCloneOptions,
            inlineImages: false,
            copyStyles: true
        });

    it('attaches a shadow root when the original element has one, even if cloneNode drops it', () => {
        // `node.cloneNode(false)` does not preserve a shadow root unless it was
        // created with `clonable: true` (Shoelace / Web Awesome shadow roots are
        // not clonable, and neither is jsdom's). The cloner must therefore detect
        // the shadow root on the ORIGINAL element, or the clone falls back to
        // flattening shadow content and the slotted light-DOM label is lost.
        const el = document.createElement('my-widget');
        el.attachShadow({ mode: 'open' });
        document.body.appendChild(el);
        try {
            const cloner = makeCloner(el);
            const clone = cloner.createElementClone(el) as HTMLElement;
            expect(clone.tagName.toLowerCase()).toBe('div');
            expect(clone.shadowRoot).not.toBeNull();
        } finally {
            document.body.removeChild(el);
        }
    });

    it('copies attributes such as slot onto the clone', () => {
        // Custom element clones are fresh <div>s; attributes like `slot="suffix"`
        // must be preserved or the clone loses its slot assignment in the cloned
        // shadow DOM and its content is never rendered.
        const el = document.createElement('my-widget');
        el.setAttribute('slot', 'suffix');
        el.setAttribute('id', 'widget-1');
        el.setAttribute('aria-label', 'chevron');
        document.body.appendChild(el);
        try {
            const cloner = makeCloner(el);
            const clone = cloner.createElementClone(el) as HTMLElement;
            expect(clone.getAttribute('slot')).toBe('suffix');
            expect(clone.getAttribute('id')).toBe('widget-1');
            expect(clone.getAttribute('aria-label')).toBe('chevron');
        } finally {
            document.body.removeChild(el);
        }
    });
});

describe('IGNORE_ATTRIBUTE', () => {
    it('is a defined string constant', () => {
        expect(typeof IGNORE_ATTRIBUTE).toBe('string');
        expect(IGNORE_ATTRIBUTE.length).toBeGreaterThan(0);
    });
});

describe('DocumentCloner document-level adoptedStyleSheets', () => {
    const adoptedCloneOptions: CloneOptions = {
        ignoreElements: undefined,
        onclone: undefined,
        allowTaint: false
    };

    it('serializes document adopted sheets into the cloned <head>', () => {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync('#doc-adopted-rule { color: rgb(1, 2, 3); }');
        document.adoptedStyleSheets = [sheet];
        try {
            const el = document.createElement('div');
            document.body.appendChild(el);
            try {
                const cloner = new DocumentCloner(createMockContext(), el, {
                    ...adoptedCloneOptions,
                    inlineImages: false,
                    copyStyles: false
                });
                const documentElement = (cloner as unknown as { documentElement: HTMLElement }).documentElement;
                const styles = Array.from(documentElement.querySelectorAll('head style'));
                expect(styles.some((style) => style.textContent?.includes('#doc-adopted-rule'))).toBe(true);
            } finally {
                document.body.removeChild(el);
            }
        } finally {
            document.adoptedStyleSheets = [];
        }
    });

    it('skips document adopted sheets when computed styles are inlined (copyStyles)', () => {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync('#doc-adopted-rule { color: rgb(1, 2, 3); }');
        document.adoptedStyleSheets = [sheet];
        try {
            const el = document.createElement('div');
            document.body.appendChild(el);
            try {
                const cloner = new DocumentCloner(createMockContext(), el, {
                    ...adoptedCloneOptions,
                    inlineImages: false,
                    copyStyles: true
                });
                const documentElement = (cloner as unknown as { documentElement: HTMLElement }).documentElement;
                const styles = Array.from(documentElement.querySelectorAll('head style'));
                expect(styles.some((style) => style.textContent?.includes('#doc-adopted-rule'))).toBe(false);
            } finally {
                document.body.removeChild(el);
            }
        } finally {
            document.adoptedStyleSheets = [];
        }
    });
});

describe('DocumentCloner pseudo-element hide styles', () => {
    const hideStylesCloneOptions: CloneConfigurations = {
        ignoreElements: undefined,
        onclone: undefined,
        allowTaint: false,
        inlineImages: false,
        copyStyles: false,
        cspNonce: 'nonce-123'
    };

    const cloneBodyWithChildren = (ids: string[]): HTMLElement => {
        const original = Array.from(document.body.childNodes);
        document.body.replaceChildren(
            ...ids.map((id) => {
                const div = document.createElement('div');
                div.id = id;
                return div;
            })
        );
        // jsdom answers a ::before / ::after query with the element's own style, which would give
        // every element a surrogate. Browsers report `content: none` when there is no pseudo-element.
        const getComputedStyle = window.getComputedStyle.bind(window);
        const spy = vi
            .spyOn(window, 'getComputedStyle')
            .mockImplementation((element, pseudoElt) =>
                pseudoElt ? ({ content: 'none' } as CSSStyleDeclaration) : getComputedStyle(element)
            );
        try {
            const cloner = new DocumentCloner(createMockContext(), document.body, hideStylesCloneOptions);
            return (cloner as unknown as { documentElement: HTMLElement }).documentElement;
        } finally {
            spy.mockRestore();
            document.body.replaceChildren(...original);
        }
    };

    it('leaves position-based selectors on the children of <body> matching the same elements', () => {
        const body = cloneBodyWithChildren(['first', 'second', 'third']).querySelector('body')!;
        const idsOf = (selector: string) => Array.from(body.querySelectorAll(selector), (element) => element.id);

        expect(idsOf(':scope > :first-child')).toEqual(['first']);
        expect(idsOf(':scope > :nth-child(2)')).toEqual(['second']);
        expect(idsOf(':scope > * + *')).toEqual(['second', 'third']);
        expect(idsOf(':scope > :last-child')).toEqual(['third']);
        expect(idsOf(':scope > :first-child ~ *')).toEqual(['second', 'third']);
    });

    it('puts the hide styles in the cloned <head>', () => {
        const documentElement = cloneBodyWithChildren(['only']);
        const style = documentElement.querySelector('head > style:last-of-type');

        expect(style?.textContent).toContain('___html2canvas___pseudoelement_before:before');
        expect(style?.textContent).toContain('___html2canvas___pseudoelement_after:after');
        expect(style?.getAttribute('nonce')).toBe('nonce-123');
    });
});
