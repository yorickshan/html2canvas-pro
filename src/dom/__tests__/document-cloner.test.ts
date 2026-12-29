import { captureFrameScroll, replayFrameScroll } from '../frame-scroll';
import { describe, it, expect, vi } from 'vitest';
import { copyCSSStyles, serializeDoctype, DocumentCloner, CloneOptions, CloneConfigurations } from '../document-cloner';
import { copyInlineLengths, copySVGStyles, SVG_STYLE_PROPERTIES } from '../copy-css-styles';
import { IGNORE_ATTRIBUTE } from '../slot-cloner';
import { prepareAutoLayout, skippedOverflow } from '../content-visibility';
import { FEATURES } from '../../core/features';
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

function createMockContext(bounds = new Bounds(0, 0, 800, 600)): Context {
    const mockWindow = createMockWindow();
    const config = new Html2CanvasConfig({ window: mockWindow });
    return new Context({ logging: false, imageTimeout: 15000, useCORS: false, allowTaint: false }, bounds, config);
}

describe('copyCSSStyles', () => {
    it.each([true, false])('copies contain and content-visibility once when enumerated is %s', (listed) => {
        const style = document.createElement('div').style;
        style.cssText = 'display:block;contain:inline-size;content-visibility:auto!important;';
        const item = vi.spyOn(style, 'item');
        if (!listed) item.mockImplementation((index) => ['display', '--a', '--b'][index] ?? '');
        const get = vi.spyOn(style, 'getPropertyValue');
        const target = document.createElement('section');
        try {
            copyCSSStyles(style, target);
            expect(target.style.contentVisibility).toBe('auto');
            expect(target.style.getPropertyPriority('content-visibility')).toBe('important');
            expect(target.style.contain).toBe('inline-size');
            for (const property of ['content-visibility', 'contain'])
                expect(get.mock.calls.filter(([name]) => name === property)).toHaveLength(1);
        } finally {
            get.mockRestore();
            item.mockRestore();
        }
    });

    it('recovers only lossy inline pixel lengths and keeps !important', () => {
        const source = document.createElement('div');
        source.style.cssText = 'top:1.833333px!important;left:2.083333px;bottom:25%;width:10px';
        const original = source.getAttribute('style');
        const target = source.cloneNode(false) as HTMLElement;
        const lengths = (top: number) =>
            new Map([
                ['top', { unit: 'px', value: top }],
                ['left', { unit: 'px', value: 2.083333 }],
                ['bottom', { unit: 'percent', value: 25 }]
            ]);
        Object.defineProperty(source, 'attributeStyleMap', { value: lengths(5.5 / 3) });
        Object.defineProperty(target, 'attributeStyleMap', { value: lengths(1.833333) });
        const set = vi.spyOn(target.style, 'setProperty');
        copyInlineLengths(source, target);
        expect(set).toHaveBeenCalledOnce();
        expect(set).toHaveBeenCalledWith('top', 5.5 / 3 + 'px', 'important');
        expect(source.getAttribute('style')).toBe(original);
    });

    it('preserves the browser clone when typed inline lengths are unavailable', () => {
        const source = document.createElement('div');
        source.setAttribute('style', 'position:absolute;top:1.833333px!important');
        const target = source.cloneNode(false) as HTMLElement;
        Object.defineProperty(source, 'attributeStyleMap', { value: undefined });
        copyInlineLengths(source, target);
        expect(target.getAttribute('style')).toBe(source.getAttribute('style'));
    });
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

    it('reads applicable SVG geometry and keeps the complete mask when present', () => {
        const rect = document.createElementNS(SVG_NS, 'rect');
        const style = declarationOf('fill:red;mask-image:none');
        const read = vi.spyOn(style, 'getPropertyValue');
        copySVGStyles(style, rect);
        for (const field of ['x', 'y', 'rx', 'ry', 'width', 'height', 'mask-image', 'marker-start']) {
            expect(read).toHaveBeenCalledWith(field);
        }
        for (const field of ['r', 'cx', 'cy', 'mask-size', 'flood-color', 'stop-color']) {
            expect(read).not.toHaveBeenCalledWith(field);
        }
        read.mockClear();
        style.setProperty('mask-image', 'url("#detail")');
        const circle = document.createElementNS(SVG_NS, 'circle');
        copySVGStyles(style, circle);
        for (const field of ['cx', 'cy', 'r', 'mask-position', 'mask-repeat', 'mask-size']) {
            expect(read).toHaveBeenCalledWith(field);
        }
        expect(read).not.toHaveBeenCalledWith('width');
    });

    it('never copies `d` (#2483)', () => {
        expect(SVG_STYLE_PROPERTIES).not.toContain('d');
    });
});

describe('DocumentCloner live selection', () => {
    it('preserves option identity across duplicate values, optgroups and ignored options', () => {
        const root = document.body.appendChild(document.createElement('main'));
        try {
            root.innerHTML = `<select><option value="x">first</option><optgroup label="group">
                <option value="x" data-html2canvas-ignore>ignored</option><option value="x">last</option>
            </optgroup></select>
            <select multiple><option value="x" selected>first</option>
                <option value="x">second</option><option>third</option></select>
            <select><option value="">blank</option></select>
            <select><option value="">blank</option><option value="" data-html2canvas-ignore>hidden</option></select>`;
            const [single, multi, empty, ignored] = root.querySelectorAll('select');
            single!.selectedIndex = 2;
            multi!.selectedIndex = 1;
            multi!.options[2]!.selected = true;
            empty!.selectedIndex = -1;
            ignored!.selectedIndex = 1;
            const cloner = new DocumentCloner(createMockContext(), root, { inlineImages: false, copyStyles: false });
            const fields = cloner.clonedReferenceElement!.querySelectorAll('select');
            expect(Array.from(fields, (select) => Array.from(select.options, (option) => option.selected))).toEqual([
                [false, true],
                [false, true, true],
                [false],
                [false]
            ]);
            expect(fields[1]!.options[0]!.defaultSelected).toBe(true);
            expect(single!.selectedIndex).toBe(2);
        } finally {
            root.remove();
        }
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

    it('leaves the outer viewport responsive while inlining nested SVG geometry', () => {
        const host = document.createElement('div');
        host.innerHTML = '<svg style="width:50%" height="75%"><svg><rect/></svg></svg>';
        document.body.appendChild(host);
        try {
            const cloner = new DocumentCloner(createMockContext(), host, svgCloneOptions);
            const spy = vi
                .spyOn(window, 'getComputedStyle')
                .mockImplementation(() => declarationOf('width:392px;height:261.328px;fill:red'));
            try {
                const clone = cloner.cloneNode(host.firstElementChild!, false) as SVGSVGElement;
                expect(clone.style.width).toBe('50%');
                expect(clone.style.height).toBe('');
                expect(clone.style.fill).toBe('red');
                expect(clone.getAttribute('height')).toBe('75%');
                expect(clone.querySelector('svg')!.style.width).toBe('392px');
                expect(clone.querySelector('rect')!.style.height).toBe('261.328px');
            } finally {
                spy.mockRestore();
            }
        } finally {
            host.remove();
        }
    });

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
    it('does not mistake a link with a host name for a shadow root', () => {
        const link = document.createElement('a');
        link.href = 'https://example.org/';
        const target = link.appendChild(document.createElement('div'));
        const options = { inlineImages: false, copyStyles: false };
        const cloner = new DocumentCloner(createMockContext(), target, options);
        expect(cloner['options'].iframeContainer).toBeUndefined();
    });

    it('mounts inside the nearest shadow root without mutating the clone options', () => {
        const root = document.createElement('div').attachShadow({ mode: 'open' });
        const link = root.appendChild(document.createElement('a'));
        link.href = 'https://example.org/';
        const target = link.appendChild(document.createElement('div'));
        const options = Object.freeze({ inlineImages: false, copyStyles: false });
        const cloner = new DocumentCloner(createMockContext(), target, options);
        expect(cloner['options'].iframeContainer).toBe(root);
        const explicit = new DocumentCloner(createMockContext(), target, { ...options, iframeContainer: link });
        expect(explicit['options'].iframeContainer).toBe(link);
    });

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

    it('preserves open roots and nested slots on a normal host without cloning light children twice', () => {
        const el = document.createElement('section');
        el.innerHTML = '<span>assigned</span>';
        el.attachShadow({ mode: 'open' }).innerHTML = '<div><slot>fallback</slot></div>';
        document.body.appendChild(el);
        const visited = vi.fn((_element: Element) => false);
        try {
            const cloner = new DocumentCloner(createMockContext(), el, {
                ...defaultCloneOptions,
                inlineImages: false,
                copyStyles: false,
                ignoreElements: visited
            });
            const copy = cloner.clonedReferenceElement!;
            expect(copy.tagName).toBe('SECTION');
            expect(copy.shadowRoot?.querySelector('slot')?.assignedNodes()).toEqual([copy.firstChild]);
            expect(copy.firstChild?.textContent).toBe('assigned');
            expect(visited.mock.calls.filter((call) => call[0] === el.firstChild)).toHaveLength(1);
        } finally {
            el.remove();
        }
    });

    it('does not run a custom constructor a second time while creating its placeholder', () => {
        const constructed = vi.fn();
        class CustomHost extends HTMLElement {
            constructor() {
                super();
                constructed();
                this.attachShadow({ mode: 'open' });
            }
        }
        customElements.define('test-clone-constructor', CustomHost);
        const el = document.createElement('test-clone-constructor');
        document.body.appendChild(el);
        try {
            const cloner = makeCloner(el);
            expect(cloner.clonedReferenceElement?.shadowRoot).not.toBeNull();
            expect(constructed).toHaveBeenCalledOnce();
        } finally {
            el.remove();
        }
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

    it.each([false, true])('does not force layout inside a locked subtree (inline styles: %s)', (copyStyles) => {
        const root = document.body.appendChild(document.createElement('main'));
        root.innerHTML =
            '<fieldset style="content-visibility:hidden"><legend>name</legend>' +
            '<strong data-omit>omit</strong><em>keep</em><i data-html2canvas-ignore>ignored</i></fieldset>';
        const legend = root.querySelector('legend')!;
        const scroll = vi.spyOn(legend, 'scrollTop', 'get');
        const read = window.getComputedStyle.bind(window);
        const style = vi
            .spyOn(window, 'getComputedStyle')
            .mockImplementation((node, side) => (side ? ({ content: 'none' } as CSSStyleDeclaration) : read(node)));
        try {
            const context = createMockContext(new Bounds(0, 0, window.innerWidth, window.innerHeight));
            const clone = new DocumentCloner(context, root, {
                ...hideStylesCloneOptions,
                copyStyles,
                temporaryCanvases: [],
                ignoreElements: (node) => node.hasAttribute('data-omit')
            }).clonedReferenceElement!;
            expect(clone.querySelector('fieldset')?.textContent).toBe('namekeep');
            expect(scroll).not.toHaveBeenCalled();
            expect(style.mock.calls.some(([node]) => node === legend)).toBe(false);
        } finally {
            style.mockRestore();
            scroll.mockRestore();
            root.remove();
        }
    });

    it.each(['retained', 'hook', 'target'])('keeps generated text for a %s inside a hidden container', (kind) => {
        const root = document.body.appendChild(document.createElement('section'));
        root.style.contentVisibility = 'hidden';
        const em = root.appendChild(document.createElement('em'));
        const read = window.getComputedStyle.bind(window);
        const style = vi.spyOn(window, 'getComputedStyle').mockImplementation((node, side) => {
            if (!side) return read(node);
            if (node !== em || !side.endsWith('before')) return { content: 'none' } as CSSStyleDeclaration;
            const css = document.createElement('span').style;
            css.display = 'inline';
            css.content = '"kept"';
            return css;
        });
        try {
            const context = createMockContext(new Bounds(0, 0, window.innerWidth, window.innerHeight));
            const clone = new DocumentCloner(context, kind === 'target' ? em : root, {
                ...hideStylesCloneOptions,
                temporaryCanvases: kind === 'target' ? [] : undefined,
                onclone: kind === 'hook' ? () => {} : undefined
            }).clonedReferenceElement!;
            expect(clone.textContent).toBe('kept');
        } finally {
            style.mockRestore();
            root.remove();
        }
    });

    // jsdom does not compute generated content. Supply only the declarations
    // on each side and use the real cloner to traverse the full subtree.
    const generated = (markup: string) => {
        const target = document.body.appendChild(document.createElement('main'));
        target.innerHTML = markup;
        const read = window.getComputedStyle.bind(window);
        const spy = vi.spyOn(window, 'getComputedStyle').mockImplementation((node, side) => {
            if (!side) return read(node);
            const content = node.getAttribute(side.endsWith('before') ? 'data-before' : 'data-after');
            if (!content) return { content: 'none' } as CSSStyleDeclaration;
            const style = document.createElement('b').style;
            style.display = 'inline';
            style.quotes = '"[" "]" "(" ")" "{" "}"';
            style.content = content;
            return style;
        });
        try {
            const cloner = new DocumentCloner(createMockContext(), target, hideStylesCloneOptions);
            return cloner.clonedReferenceElement!;
        } finally {
            spy.mockRestore();
            target.remove();
        }
    };

    it.each([
        ['contain:style', '2', '7'],
        ['contain:strict', '2', '7'],
        ['contain:content', '2', '7'],
        ['contain:layout style', '2', '7'],
        ['content-visibility:auto', '2', '7'],
        ['container-type:inline-size', '2', '7'],
        ['contain:paint', '9', '9'],
        ['contain:size', '9', '9']
    ])('scopes descendant increments under %s', (style, inside, outside) => {
        const clone = generated(
            '<section style="counter-reset:n 7"><div style="' +
                style +
                '">' +
                '<b style="counter-increment:n 2" data-before="counter(n)"></b></div>' +
                '<i data-before="counter(n)"></i></section>'
        );
        expect(clone.querySelector('b')?.textContent).toBe(inside);
        expect(clone.querySelector('i')?.textContent).toBe(outside);
    });

    it.each([
        ['container-type:size', '0'],
        ['container-type:inline-size', '0'],
        ['contain:style', '6'],
        ['contain:size', '6']
    ])('matches WebKit ::after after repeated child resets under %s', (style, expected) => {
        const spy = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        try {
            const clone = generated(
                '<div style="' +
                    style +
                    '" data-before="counter(n)" data-after="counter(n)">' +
                    '<b style="counter-reset:n 4" data-before="counter(n)"></b>' +
                    '<b style="counter-reset:n 6" data-before="counter(n)"></b></div>' +
                    '<i data-before="counter(n)"></i>'
            );
            expect(clone.querySelector('div')?.textContent).toBe('046' + expected);
            expect(clone.querySelector('i')?.textContent).toBe('0');
        } finally {
            spy.mockRestore();
        }
    });

    it('continues a reset through nested display:contents boxes', () => {
        const clone = generated(
            '<section><div style="display:contents">' +
                '<span style="display:contents;counter-increment:n 9"><b style="counter-reset:n 4"></b></span>' +
                '</div><b style="counter-increment:n" data-before="counter(n)"></b></section>'
        );
        expect(clone.querySelector('section')?.textContent).toBe('5');
    });

    it('applies owner declarations in the parent and unwinds nested style scopes', () => {
        const clone = generated(
            '<section style="counter-reset:n 7"><div style="contain:style;counter-increment:n">' +
                '<b style="counter-set:n 3" data-before="counter(n)"></b>' +
                '<div style="contain:content;counter-increment:n" data-after="counter(n)">' +
                '<b style="counter-increment:n" data-before="counter(n)"></b></div>' +
                '<b data-before="counter(n)"></b></div><i data-before="counter(n)"></i></section>'
        );
        expect(clone.querySelector('section')?.textContent).toBe('31148');
    });

    it.each([
        ['display:none', '[]'],
        ['visibility:hidden', '()'],
        ['opacity:0', '()'],
        ['display:contents', '()']
    ])('tracks generated quote depth across %s', (style, expected) => {
        const clone = generated(
            '<div style="' +
                style +
                '"><b data-before="no-open-quote"></b></div>' +
                '<i data-before="open-quote" data-after="close-quote"></i>'
        );
        expect(clone.querySelector('i')?.textContent).toBe(expected);
    });

    it.each([
        ['contain:style', true],
        ['contain:strict', true],
        ['contain:content', true],
        ['contain:layout style', true],
        ['content-visibility:auto', true],
        ['content-visibility:hidden', true],
        ['container-type:inline-size', true],
        ['container-type:size', true],
        ['contain:paint', false],
        ['contain:size', false],
        ['contain:inline-size', false],
        ['contain:layout', false],
        ['content-visibility:visible', false],
        ['container-type:normal', false]
    ] as const)('inherits the outer depth and honors the quote scope of %s', (style, scoped) => {
        const clone = generated(
            '<i data-before="open-quote"></i>' +
                '<div style="' +
                style +
                '"><b data-before="open-quote"></b></div>' +
                '<i data-after="close-quote"></i>'
        );
        expect(clone.querySelector('b')?.textContent).toBe('(');
        expect(clone.lastElementChild?.textContent).toBe(scoped ? ']' : ')');
    });

    it('keeps both the hidden clone and the quote level in the visible document', () => {
        const clone = generated(
            '<i data-before="open-quote"></i>' +
                '<div style="display:none"><b data-before="open-quote"></b>' +
                '<div style="display:none"><u data-before="no-open-quote"></u></div>' +
                '<b data-after="close-quote no-close-quote"></b></div>' +
                '<i data-after="close-quote"></i>'
        );
        expect(clone.querySelector('div')?.textContent).toBe('()');
        expect(clone.lastElementChild?.textContent).toBe(']');
    });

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

    it('disables transitions without changing which elements match [style]', () => {
        const documentElement = cloneBodyWithChildren(['first', 'second']);
        expect(documentElement.querySelectorAll('body[style], body > [style]')).toHaveLength(0);
        const style = documentElement.querySelector('head > style:last-of-type');
        expect(style?.textContent).toContain('transition-property: none !important');
    });
});

describe('automatic content layout', () => {
    it('carries a skipped one-axis overflow only while its post-hook declaration still matches', () => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const root = document.body.appendChild(document.createElement('section'));
        const child = root.appendChild(document.createElement('div'));
        const check = vi.fn((opts?: CheckVisibilityOptions) => !opts?.contentVisibilityAuto);
        child.checkVisibility = check;
        try {
            root.style.contentVisibility = 'auto';
            root.style.overflow = 'clip visible';
            const axis = skippedOverflow(root, root.style);
            expect(axis).toBe('clip visible');
            const candidates = new Map([[root, axis]]);
            const restore = prepareAutoLayout(root, candidates, true);
            expect(root.style.overflow).toBe('clip');
            restore?.();
            expect(root.style.overflow).toBe('clip visible');
            root.style.overflow = 'visible clip';
            const afterHook = prepareAutoLayout(root, candidates, true);
            expect(root.style.overflow).toBe('visible clip');
            afterHook?.();
            check.mockReturnValue(true);
            expect(skippedOverflow(root, root.style)).toBeUndefined();
            check.mockReturnValue(false);
            expect(skippedOverflow(root, root.style)).toBeUndefined();
            check.mockClear();
            root.style.overflow = 'visible';
            expect(skippedOverflow(root, root.style)).toBeUndefined();
            expect(check).not.toHaveBeenCalled();
        } finally {
            model.mockRestore();
            root.remove();
        }
    });

    it('does not measure or edit a candidate adopted outside the captured document', () => {
        const other = document.implementation.createHTMLDocument('');
        const outside = other.body;
        outside.style.contentVisibility = 'auto';
        expect(prepareAutoLayout(document.body, new Map([[outside, undefined]]), false)).toBeUndefined();
        expect(outside.style.contentVisibility).toBe('auto');
    });
    it('restores every started change if applying containment throws', () => {
        const root = document.body.appendChild(document.createElement('main'));
        const first = root.appendChild(document.createElement('section'));
        const next = root.appendChild(document.createElement('section'));
        first.setAttribute('style', 'color:red;content-visibility:auto !important;');
        next.setAttribute('style', 'content-visibility:auto');
        const before = root.outerHTML;
        const error = new Error('forced write failure');
        const set = vi.spyOn(next.style, 'setProperty').mockImplementationOnce(() => {
            throw error;
        });
        try {
            expect(() =>
                prepareAutoLayout(
                    root,
                    new Map([
                        [first, undefined],
                        [next, undefined]
                    ]),
                    false
                )
            ).toThrow(error);
            expect(root.outerHTML).toBe(before);
        } finally {
            set.mockRestore();
            root.remove();
        }
    });
});

describe('repeated declarations in foreign-object captures', () => {
    it.each(['automatic', 'fallback', 'hook', 'retained', 'canvas'])(
        'uses shared rules only for private snapshots (%s)',
        (mode) => {
            const root = document.createElement('main');
            root.innerHTML = '<div></div>'.repeat(4);
            const font = 'z'.repeat(1024);
            for (const child of root.querySelectorAll('div')) child.style.fontFamily = font;
            document.body.appendChild(root);
            try {
                const original = root.outerHTML;
                const cloner = new DocumentCloner(createMockContext(), root, {
                    copyStyles: mode !== 'canvas',
                    inlineImages: mode !== 'canvas',
                    temporaryCanvases: mode === 'retained' || mode === 'hook' ? undefined : [],
                    onclone: mode === 'hook' ? vi.fn() : undefined,
                    cspNonce: 'preserve-this-nonce'
                });
                const target = cloner.clonedReferenceElement!;
                const shared = mode === 'automatic' || mode === 'fallback';
                expect(target.querySelectorAll('[data-html2canvas-style]')).toHaveLength(shared ? 4 : 0);
                if (shared) {
                    const head = (target.getRootNode() as Element).querySelector('head')!;
                    const sheet = head.querySelector('style')!;
                    expect(sheet.nonce).toBe('preserve-this-nonce');
                    expect(sheet.textContent!.split(font)).toHaveLength(2);
                    expect(target.outerHTML).not.toContain(font);
                    if (mode === 'fallback') {
                        expect(sheet.sheet).toBeNull();
                        cloner.frameStyles!.restoreIfBlocked(target);
                        expect(target.querySelectorAll('[data-html2canvas-style]')).toHaveLength(0);
                    }
                }
                if (mode !== 'automatic') {
                    for (const div of target.querySelectorAll('div')) expect(div.style.fontFamily).toBe(font);
                }
                expect(root.outerHTML).toBe(original);
            } finally {
                root.remove();
            }
        }
    );
});

describe('script-populated child documents', () => {
    it.each([false, true])('visits the live subtree once when copyStyles is %s', (copyStyles) => {
        const target = document.createElement('main');
        const frame = target.appendChild(document.createElement('iframe'));
        document.body.append(target);
        try {
            const doc = frame.contentDocument!;
            doc.body.innerHTML = '<div>text</div><span data-html2canvas-ignore>omit</span>';
            const inspect = vi.fn((_node: Element) => false);
            new DocumentCloner(createMockContext(), target, {
                inlineImages: copyStyles,
                copyStyles,
                ignoreElements: inspect
            });
            expect(inspect.mock.calls.filter(([node]) => node === doc.querySelector('div'))).toHaveLength(1);
            expect(inspect).not.toHaveBeenCalledWith(doc.querySelector('span'));
        } finally {
            target.remove();
        }
    });
    it('propagates hook failures before mounting an incomplete child', () => {
        const frame = document.createElement('iframe');
        document.body.appendChild(frame);
        try {
            const doc = frame.contentDocument!;
            const child = doc.body.appendChild(doc.createElement('b'));
            const make = () =>
                new DocumentCloner(createMockContext(), frame, {
                    inlineImages: false,
                    copyStyles: false,
                    ignoreElements: (element) => {
                        if (element === child) throw new Error('frame filter');
                        return false;
                    }
                });
            expect(make).toThrow('frame filter');
            expect(frame.contentDocument).toBe(doc);
            expect(child.isConnected).toBe(true);
        } finally {
            frame.remove();
        }
    });
    it('does not read a hidden, ignored, external, opaque or unrelated frame', () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        try {
            host.innerHTML =
                '<main><iframe style="display:none"></iframe><iframe data-html2canvas-ignore></iframe><iframe src="/fixture"></iframe><iframe srcdoc=""></iframe><iframe sandbox></iframe></main><iframe></iframe>';
            const read = vi.fn(() => null);
            for (const frame of host.querySelectorAll('iframe'))
                Object.defineProperty(frame, 'contentDocument', { get: read });
            new DocumentCloner(createMockContext(), host.querySelector('main')!, {
                inlineImages: true,
                copyStyles: true
            });
            expect(read).not.toHaveBeenCalled();
        } finally {
            host.remove();
        }
    });
});

describe('same-document scroll transfer', () => {
    const makePage = (srcdoc = '<section></section>') => {
        const frame = document.createElement('iframe');
        frame.srcdoc = srcdoc;
        document.body.appendChild(frame);
        const doc = frame.contentDocument!;
        Object.defineProperty(doc, 'URL', { value: 'about:srcdoc', configurable: true });
        doc.body.innerHTML = srcdoc;
        return frame;
    };
    it('stores coordinates without retaining references to the source layout', () => {
        const source = makePage();
        const target = makePage();
        try {
            const child = source.contentDocument!.querySelector('section')!;
            expect(captureFrameScroll(source)).toBeUndefined();
            child.scrollLeft = -6;
            child.scrollTop = 21;
            const state = captureFrameScroll(source)!;
            expect(JSON.parse(JSON.stringify(state))).toEqual(state);
            child.scrollTop = 0;
            source.remove();
            const restore = vi.fn();
            replayFrameScroll(target, state, restore);
            expect(restore).toHaveBeenCalledTimes(1);
            const [view, positions, x, y] = restore.mock.calls[0]!;
            expect(view).toBe(target.contentWindow);
            expect([x, y]).toEqual([0, 0]);
            expect(positions.length).toBe(1);
            expect(positions[0][0]).toBe(target.contentDocument!.querySelector('section'));
            expect(positions[0].slice(1)).toEqual([-6, 21]);
        } finally {
            source.remove();
            target.remove();
        }
    });
    it.each(['id', 'tag', 'length', 'navigation', 'opaque', 'detached'])(
        'skips a mismatched or missing scrollport (%s)',
        (reason) => {
            const source = makePage();
            const target = makePage();
            try {
                source.contentDocument!.querySelector('section')!.scrollTop = 30;
                const saved = captureFrameScroll(source)!;
                const doc = target.contentDocument!;
                if (reason === 'id') doc.querySelector('section')!.id = 'other';
                if (reason === 'tag') doc.body.innerHTML = '<aside></aside>';
                if (reason === 'length') doc.body.appendChild(doc.createElement('p'));
                if (reason === 'navigation') Object.defineProperty(doc, 'URL', { value: 'https://other.example/next' });
                if (reason === 'opaque') target.setAttribute('sandbox', '');
                if (reason === 'detached') target.remove();
                const restore = vi.fn();
                replayFrameScroll(target, saved, restore);
                expect(restore).not.toHaveBeenCalled();
            } finally {
                target.remove();
                source.remove();
            }
        }
    );
});
