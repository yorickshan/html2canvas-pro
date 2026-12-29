import { strictEqual, ok } from 'assert';
import { ElementContainer, ElementContainerOptions } from '../element-container';
import { Context } from '../../core/context';
import { FEATURES } from '../../core/features';
import { Bounds } from '../../css/layout/bounds';
import { Html2CanvasConfig } from '../../config';
import { BORDER_STYLE } from '../../css/property-descriptors/border-style';
import { resolveControlBorders, type ControlBorder } from '../control-border';

describe('ElementContainer', () => {
    let context: Context;
    let mockElement: HTMLElement;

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
            getComputedStyle: () =>
                ({
                    animationDuration: '1s',
                    transform: 'rotate(45deg)',
                    rotate: '45deg',
                    display: 'block',
                    position: 'static'
                }) as CSSStyleDeclaration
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
        mockElement.style.cssText = 'animation-duration:1s;transform:rotate(45deg);rotate:45deg';
        mockElement.getBoundingClientRect = () => new DOMRect(0, 0, 100, 100);
    });

    it.each(['table-row', 'table-row-group', 'table-column', 'table-column-group'])(
        'only suppresses the border paint in separate tables for %s',
        (display) => {
            const table = document.createElement('div');
            table.style.cssText = 'display:inline-table;border-collapse:separate';
            const child = table.appendChild(document.createElement('div'));
            child.style.cssText = `display:${display};border-collapse:collapse;border:4px solid red`;
            const parse = () => new ElementContainer(context, child, {}, child.style).styles;
            document.body.appendChild(table);
            try {
                const separate = parse();
                expect(separate.borderLeftStyle).toBe(BORDER_STYLE.NONE);
                expect(separate.borderLeftWidth).toBe(4);
                table.style.borderCollapse = 'collapse';
                expect(parse().borderLeftStyle).toBe(BORDER_STYLE.SOLID);
            } finally {
                table.remove();
            }
        }
    );

    describe('relief borders in Blink', () => {
        afterEach(() => {
            vi.restoreAllMocks();
        });

        it.each([
            ['table', 'separate', 'table-row-group', 'collapse', false],
            ['inline-table', 'separate', 'table-header-group', 'collapse', false],
            ['block', 'separate', 'contents', 'collapse', false],
            ['table', 'collapse', 'table-footer-group', 'separate', true],
            ['block', 'collapse', 'contents', 'separate', true]
        ] as const)(
            'resolves the border model of a %s with %s borders across %s',
            (display, outer, group, inner, gray) => {
                vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
                vi.spyOn(FEATURES, 'GRAY_TABLE_BORDER', 'get').mockReturnValue(false);
                const table = document.createElement('div');
                table.style.cssText = `display:${display};border-collapse:${outer}`;
                table.innerHTML = `<div style="display:${group};border-collapse:${inner}"><div style="display:table-row"><div></div></div></div>`;
                document.body.appendChild(table);
                try {
                    const cell = table.querySelector<HTMLElement>('div:empty')!;
                    cell.style.cssText =
                        'display:table-cell;border-collapse:collapse;color:#245283;border:4px outset #245283';
                    const computed = {
                        display: 'table-cell',
                        borderCollapse: 'collapse',
                        color: cell.style.color,
                        borderTopStyle: 'outset',
                        borderTopWidth: '4px',
                        get borderTopColor() {
                            return cell.style.color;
                        }
                    } as CSSStyleDeclaration;
                    const { styles } = new ElementContainer(context, cell, {}, computed);
                    expect(cell.style.color).toBe('rgb(36, 82, 131)');
                    expect(styles.borderTopColor).toBe(gray ? 0xeeeeeeff : 0x245283ff);
                } finally {
                    table.remove();
                }
            }
        );
    });

    describe('collapsed table cells', () => {
        const measure = (
            model: typeof FEATURES.CSS_PAINT_MODEL,
            width: number,
            leading: number,
            { border = '', cell = 'inset', overrides = '', span = width, zoom = 1, grid = 1 } = {}
        ) => {
            const table = document.createElement('table');
            table.style.cssText = 'border-collapse:collapse;' + border;
            const td = table.insertRow().insertCell();
            td.style.cssText = `border:${width}px ${cell} #17395b;display:table-cell;${overrides}`;
            const inline = td.getAttribute('style');
            Object.defineProperties(td, {
                clientTop: { value: leading },
                clientLeft: { value: leading },
                clientWidth: { value: 40 - span },
                clientHeight: { value: 20 - width },
                offsetWidth: { value: 40 },
                offsetHeight: { value: 20 }
            });
            td.getBoundingClientRect = () => new DOMRect(10, 20, 40 * zoom, 20 * zoom);
            document.body.appendChild(table);
            try {
                vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
                vi.spyOn(FEATURES, 'UNSCALED_ZOOM_RECTS', 'get').mockReturnValue(false);
                vi.spyOn(FEATURES, 'GRAY_TABLE_BORDER', 'get').mockReturnValue(false);
                vi.stubGlobal('devicePixelRatio', grid);
                const item = new ElementContainer(context, td, { parentZoom: zoom }, td.style);
                expect(td.getAttribute('style')).toBe(inline);
                return item;
            } finally {
                table.remove();
                vi.unstubAllGlobals();
                vi.restoreAllMocks();
            }
        };

        it.each([
            ['blink', 2, 1, 1.5],
            ['webkit', 2, 1, 1],
            ['webkit', 2, 2, 1.5],
            ['gecko', 1, 1, 2],
            ['gecko', 2, 1, 1.5]
        ] as const)('centres odd bands in %s with %ipx inside at %ix', (model, leading, grid, outer) => {
            const { bounds, styles } = measure(model, 3, leading, { grid });
            expect(bounds).toEqual(new Bounds(10 - outer, 20 - outer, 43, 23));
            expect(styles.borderTopStyle).toBe(BORDER_STYLE.RIDGE);
            expect(styles.borderLeftStyle).toBe(BORDER_STYLE.RIDGE);
        });

        it('uses the viewport scale before normalizing zoomed cell bounds', () => {
            const { bounds, styles } = measure('blink', 4, 2, { cell: 'outset', zoom: 2 });
            expect(bounds).toEqual(new Bounds(6, 16, 88, 48));
            expect(styles.borderRightStyle).toBe(BORDER_STYLE.GROOVE);
        });

        it.each([
            { border: 'border:4px solid red' },
            { border: 'border-left:5px outset' },
            { span: 5 },
            { span: 8 },
            { cell: 'solid' },
            { overrides: 'border-top-style:solid' },
            { overrides: 'border-left-width:2px' }
        ])('leaves ambiguous or non-relief edges unchanged for %o', (options) => {
            expect(measure('blink', 4, 2, options).bounds).toEqual(new Bounds(10, 20, 40, 20));
        });
    });

    it('keeps native paint independent from cached border values and layout widths', () => {
        const field = document.createElement('input');
        const parse = (
            element: HTMLElement,
            appearance = 'auto',
            width = '2px',
            color = '#767676',
            controlBorders?: ControlBorder[]
        ) => {
            const computed = {
                appearance,
                borderRadius: '0px',
                backgroundColor: 'white'
            } as CSSStyleDeclaration;
            for (const side of ['Top', 'Right', 'Bottom', 'Left'] as const) {
                computed[`border${side}Style`] = 'inset';
                computed[`border${side}Width`] = width;
                computed[`border${side}Color`] = color;
            }
            return new ElementContainer(context, element, { controlBorders }, computed).styles;
        };
        const native = parse(field);
        strictEqual(native.borderTopStyle, BORDER_STYLE.SOLID);
        strictEqual(native.borderTopWidth, 2);
        strictEqual(parse(field, 'none').borderTopStyle, BORDER_STYLE.INSET);
        strictEqual(parse(field, 'auto', '8px').borderTopStyle, BORDER_STYLE.INSET);
        strictEqual(parse(mockElement).borderTopStyle, BORDER_STYLE.INSET);
        strictEqual(parse(field, 'auto', '2px', 'red').borderTopStyle, BORDER_STYLE.INSET);
        field.style.borderColor = '#767676';
        strictEqual(parse(field).borderTopStyle, BORDER_STYLE.INSET);
        strictEqual(native.borderTopStyle, BORDER_STYLE.SOLID);

        // Style injection can be unavailable in a restricted host. A failed
        // check must restore the head and keep the unprobed fallback.
        const queue: ControlBorder[] = [];
        const original = document.head.innerHTML;
        const prepend = document.head.prepend.bind(document.head);
        let nonce = '';
        const attempted = vi.spyOn(document.head, 'prepend').mockImplementation((style) => {
            prepend(style);
            nonce = (style as HTMLStyleElement).nonce;
            throw new Error('stylesheet unavailable');
        });
        document.body.appendChild(field);
        try {
            field.style.removeProperty('border-color');
            const queued = parse(field, 'auto', '2px', '#767676', queue);
            strictEqual(queue.length, 1);
            resolveControlBorders(document, queue, 'test-nonce');
            strictEqual(nonce, 'test-nonce');
            strictEqual(document.head.innerHTML, original);
            strictEqual(queued.borderTopStyle, BORDER_STYLE.SOLID);
        } finally {
            attempted.mockRestore();
            field.remove();
        }
    });

    it('should normalize DOM by default', () => {
        const container = new ElementContainer(context, mockElement);

        ok(container.styles);
        ok(container.bounds);
        // DOM should be normalized (animationDuration set to '0s')
        strictEqual(mockElement.style.animationDuration, '0s');
    });

    it('should not normalize DOM when normalizeDom is false', () => {
        const originalAnimation = mockElement.style.animationDuration;
        const options: ElementContainerOptions = {
            normalizeDom: false
        };

        const container = new ElementContainer(context, mockElement, options);

        ok(container.styles);
        ok(container.bounds);
        // DOM should NOT be normalized
        strictEqual(mockElement.style.animationDuration, originalAnimation);
    });

    it('should support explicit normalizeDom: true', () => {
        const options: ElementContainerOptions = {
            normalizeDom: true
        };

        const container = new ElementContainer(context, mockElement, options);

        ok(container.styles);
        ok(container.bounds);
        strictEqual(mockElement.style.animationDuration, '0s');
    });

    it('should initialize empty arrays for textNodes and elements', () => {
        const container = new ElementContainer(context, mockElement);

        ok(Array.isArray(container.textNodes));
        ok(Array.isArray(container.elements));
        strictEqual(container.textNodes.length, 0);
        strictEqual(container.elements.length, 0);
    });

    it('should initialize stacking context flags to false', () => {
        const container = new ElementContainer(context, mockElement);

        strictEqual(container.createsStackingContext, false);
        strictEqual(container.createsRealStackingContext, false);
        strictEqual(container.isListOwner, false);
    });

    describe('legendBounds (issue #227)', () => {
        it.each(['position:absolute', 'position:fixed', 'float:left', 'display:none', 'display:contents'])(
            'uses the next in-flow legend after %s',
            (css) => {
                const field = document.createElement('fieldset');
                field.innerHTML = '<legend style="' + css + '"></legend><legend></legend>';
                document.body.appendChild(field);
                try {
                    field.lastElementChild!.getBoundingClientRect = () => new DOMRect(8, 2, 44, 18);
                    expect(new ElementContainer(context, field).legendBounds?.width).toBe(44);
                } finally {
                    field.remove();
                }
            }
        );

        it('exposes legend bounds for a fieldset with a legend child', () => {
            const fs = document.createElement('fieldset');
            const legend = document.createElement('legend');
            legend.textContent = 'Legend';
            fs.appendChild(legend);
            document.body.appendChild(fs);
            try {
                const container = new ElementContainer(context, fs);
                ok(container.legendBounds, 'legendBounds should be defined for fieldset with legend');
            } finally {
                document.body.removeChild(fs);
            }
        });

        it('does not expose legend bounds for a fieldset without a legend', () => {
            const fs = document.createElement('fieldset');
            document.body.appendChild(fs);
            try {
                const container = new ElementContainer(context, fs);
                strictEqual(container.legendBounds, undefined);
            } finally {
                document.body.removeChild(fs);
            }
        });

        it('does not expose legend bounds for non-fieldset elements', () => {
            const div = document.createElement('div');
            document.body.appendChild(div);
            try {
                const container = new ElementContainer(context, div);
                strictEqual(container.legendBounds, undefined);
            } finally {
                document.body.removeChild(div);
            }
        });

        it('shifts the fieldset bounds so the top border sits at the legend center', () => {
            // The legend overflows above the fieldset's top border, so Chrome's
            // getBoundingClientRect() top is inflated. The container must shift
            // its bounds down to the legend's vertical center (issue #227).
            const legendMock = document.createElement('legend');
            legendMock.getBoundingClientRect = () => new DOMRect(20, 5, 50, 20);
            const fsMock = document.createElement('fieldset');
            fsMock.getBoundingClientRect = () => new DOMRect(10, 0, 100, 100);
            fsMock.appendChild(legendMock);

            const container = new ElementContainer(context, fsMock);
            // borderTopWidth is 0 in the mock, so the border box top = legend top + half its height = 5 + 10
            strictEqual(container.bounds.left, 10);
            strictEqual(container.bounds.top, 15);
            strictEqual(container.bounds.height, 85);
        });
    });
});

describe('Context.resourceDocument', () => {
    it('prefers the configured window document over the global one', () => {
        const customDoc = document.implementation.createHTMLDocument('custom');
        const mockWindow = { document: customDoc, location: { href: 'http://localhost/' } } as unknown as Window;
        const context = new Context(
            { logging: false, imageTimeout: 15000, useCORS: false, allowTaint: false },
            new Bounds(0, 0, 800, 600),
            new Html2CanvasConfig({ window: mockWindow })
        );
        expect(context.resourceDocument).toBe(customDoc);
    });

    it('falls back to the global document when the window has none', () => {
        // The window needs a document for OriginChecker's constructor check,
        // so the fallback is exercised via a config object that bypasses the
        // window-document lookup in the getter.
        const mockWindow = {
            location: { href: 'http://localhost/' },
            document: document
        } as unknown as Window;
        const context = new Context(
            { logging: false, imageTimeout: 15000, useCORS: false, allowTaint: false },
            new Bounds(0, 0, 800, 600),
            new Html2CanvasConfig({ window: mockWindow })
        );
        // OriginChecker (constructed above) needed the document; now that the
        // Context exists, hide it to exercise the getter's fallback path —
        // config.window is the same object reference the getter reads.
        Object.defineProperty(mockWindow, 'document', { value: undefined, configurable: true });
        try {
            expect(context.resourceDocument).toBe(document);
        } finally {
            Object.defineProperty(mockWindow, 'document', { value: document, configurable: true });
        }
    });
});
