import { Bounds } from '../../../css/layout/bounds';
import { cropSurface, MAX_SURFACE_PIXELS, reserveSurface, surfaceBounds } from '../surface-bounds';
import { ElementContainer } from '../../../dom/element-container';
import { OUTLINE_STYLE } from '../../../css/property-descriptors/outline';
import { DISPLAY } from '../../../css/property-descriptors/display';
import { LIST_STYLE_TYPE } from '../../../css/property-descriptors/list-style-type';
import { TextBounds } from '../../../css/layout/text';
import { TEXT_DECORATION_LINE } from '../../../css/property-descriptors/text-decoration-line';
import { WRITING_MODE } from '../../../css/property-descriptors/writing-mode';
import { FEATURES } from '../../../core/features';
import { vi } from 'vitest';

const box = (bounds: Bounds, filter: string | null = null, elements: ElementContainer[] = []): ElementContainer =>
    ({
        bounds,
        elements,
        textNodes: [],
        styles: { boxShadow: [], textShadow: [], filter, isVisible: () => true }
    }) as unknown as ElementContainer;

describe('bounded filter surfaces', () => {
    it('includes the far edge of a scaled and snapped WebKit layer', () => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        try {
            const child = box(new Bounds(10.5, 6.5, 9, 12));
            Object.assign(child.styles, { scale: [4, 2], transformOrigin: [{ number: 0 }, { number: 0 }] });
            const parent = box(new Bounds(0, 0, 1, 1), null, [child]);
            const ink = surfaceBounds(parent, undefined, undefined, 1)!;
            expect(ink.left + ink.width).toBeGreaterThanOrEqual(47);
            expect(ink.top + ink.height).toBeGreaterThanOrEqual(31);
        } finally {
            model.mockRestore();
        }
    });

    it('reserves the desktop widget and its shadow even outside the CSS border', () => {
        const item = box(new Bounds(0, 0, 16, 16));
        item.controlBounds = new Bounds(1, 0, 16, 16);
        item.controlFrame = {
            fill: 0x288fffff,
            border: 0x288fffff,
            end: 0x017bffff,
            toggle: { shadow: 0x007affff, trimRight: 0, trimTop: 0 }
        };
        expect(surfaceBounds(item)).toEqual(new Bounds(-1, -2, 20, 20));
    });
    it.each(['田', '▾', '▶'])('includes both upright and rotated Blink shadows for %s in the same column', (text) => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        try {
            const bounds = new Bounds(0, 0, 16, 16);
            const item = box(bounds);
            Object.assign(item.styles, {
                writingMode: WRITING_MODE.VERTICAL_RL,
                fontSize: { number: 12 },
                webkitTextStrokeWidth: 0,
                textDecorationLine: [TEXT_DECORATION_LINE.UNDERLINE],
                textShadow: [{ offsetX: { number: 100 }, offsetY: { number: 0 }, blur: { number: 0 } }]
            });
            item.textNodes.push({ text, textBounds: [new TextBounds(text, bounds)] });
            const ink = surfaceBounds(item)!;
            expect(ink.left + ink.width).toBeGreaterThanOrEqual(116);
            expect(ink.top + ink.height).toBeGreaterThanOrEqual(116);
        } finally {
            model.mockRestore();
        }
    });

    it.each([
        ['gecko', -20, 0],
        ['webkit', -20, 0],
        ['blink', 0, 20]
    ] as const)('keeps the horizontal ink of offset vertical rules in %s', (engine, dx, dy) => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(engine);
        try {
            for (const offset of [82, -82]) {
                const item = box(new Bounds(0, 0, 20, 80));
                Object.assign(item.styles, {
                    writingMode: WRITING_MODE.VERTICAL_RL,
                    fontSize: { number: 12 },
                    webkitTextStrokeWidth: 0,
                    textDecorationLine: [TEXT_DECORATION_LINE.UNDERLINE],
                    textDecorationThickness: 5,
                    textUnderlineOffset: offset,
                    textShadow: [{ offsetX: { number: dx }, offsetY: { number: dy }, blur: { number: 0 } }]
                });
                item.textNodes.push({ text: 'A', textBounds: [new TextBounds('A', new Bounds(0, 0, 14, 14))] });
                const ink = surfaceBounds(item)!;
                expect(ink.left).toBeLessThanOrEqual(-offset - 5 - 20);
                expect(ink.left + ink.width).toBeGreaterThanOrEqual(-offset);
            }
        } finally {
            model.mockRestore();
        }
    });

    it.each([82, -82])('includes a decoration at a %spx offset, with its shadow', (offset) => {
        const item = box(new Bounds(0, 0, 80, 20));
        Object.assign(item.styles, {
            fontSize: { number: 12 },
            webkitTextStrokeWidth: 0,
            textDecorationLine: [TEXT_DECORATION_LINE.UNDERLINE],
            textDecorationThickness: 5,
            textUnderlineOffset: offset,
            textShadow: [{ offsetX: { number: 0 }, offsetY: { number: 20 }, blur: { number: 0 } }]
        });
        item.textNodes.push({ text: 'A', textBounds: [new TextBounds('A', new Bounds(0, 0, 14, 14))] });
        const ink = surfaceBounds(item)!;
        expect(ink.top).toBeLessThanOrEqual(offset);
        expect(ink.top + ink.height).toBeGreaterThanOrEqual(offset + 14 + 5 + 20);
    });

    it('reserves the inherited underline even in an otherwise undecorated opacity group', () => {
        const item = box(new Bounds(0, 0, 80, 20));
        Object.assign(item.styles, {
            fontSize: { number: 12 },
            webkitTextStrokeWidth: 0,
            textDecorationLine: [],
            decorationParent: {
                fontSize: { number: 16 },
                textDecorationLine: [TEXT_DECORATION_LINE.UNDERLINE],
                textDecorationThickness: 4,
                textUnderlineOffset: 90
            }
        });
        item.textNodes.push({ text: 'A', textBounds: [new TextBounds('A', new Bounds(0, 0, 14, 14))] });
        const ink = surfaceBounds(item)!;
        expect(ink.top + ink.height).toBeGreaterThanOrEqual(90 + 14 + 4);
    });

    it('maps page-space glyphs into the local surface before adding strokes and outsets', () => {
        const item = box(new Bounds(10, 20, 20, 20));
        item.layoutZoom = { scale: 2, x: -10, y: -20 };
        Object.assign(item.styles, { fontSize: { number: 5 }, webkitTextStrokeWidth: 1 });
        item.textNodes.push({ text: 'A', textBounds: [new TextBounds('A', new Bounds(20, 30, 60, 20))] });
        expect(surfaceBounds(item)).toEqual(new Bounds(4, 14, 52, 32));
    });

    it('allows markerless lists and still protects image markers with list-style-type none', () => {
        const ink = new Bounds(0, 0, 30, 20);
        const item = box(ink);
        Object.assign(item.styles, {
            display: DISPLAY.LIST_ITEM,
            listStyleType: LIST_STYLE_TYPE.NONE,
            listStyleImage: null
        });
        expect(surfaceBounds(item)).toEqual(ink);
        Object.assign(item.styles, { listStyleImage: { url: 'dot.png' } });
        expect(surfaceBounds(item)).toBeNull();
        const outside = new Bounds(-46, -10, 38, 30);
        const markers = new WeakMap([[item, { ink: outside }]]);
        expect(surfaceBounds(item, undefined, markers)).toEqual(new Bounds(-46, -10, 76, 30));
    });
    it('memoises rejection without disqualifying an eligible sibling or a later capture', () => {
        const cache = new WeakMap<ElementContainer, Bounds | null>();
        const ink = new Bounds(0, 0, 20, 20);
        const child = box(ink);
        const marker = box(ink);
        marker.styles.display = DISPLAY.LIST_ITEM;
        const parent = box(ink, null, [child, marker]);
        expect(surfaceBounds(parent, cache)).toBeNull();
        expect(cache.get(marker)).toBeNull();
        expect(cache.get(parent)).toBeNull();
        expect(surfaceBounds(child, cache)).toEqual(ink);
        marker.styles.display = DISPLAY.BLOCK;
        expect(surfaceBounds(parent, new WeakMap())).toEqual(ink);
    });

    it.each([
        ['scale', { scale: [2, 3] }, new Bounds(0, 0, 110, 160)],
        ['transform', { transform: [1, 0, 0, 1, -30, 80] }, new Bounds(-20, 0, 70, 140)],
        ['rotate', { rotate: 180 }, new Bounds(-40, -40, 90, 90)],
        ['zoom', { zoom: 2 }, new Bounds(0, 0, 110, 110)]
    ] as const)('includes the ink of a child with %s, leaving its own surface in local space', (_, style, expected) => {
        const child = box(new Bounds(10, 10, 50, 50));
        Object.assign(child.styles, { transformOrigin: [{ number: 0 }, { number: 0 }] }, style);
        const cache = new WeakMap<ElementContainer, Bounds | null>();
        const result = surfaceBounds(box(new Bounds(0, 0, 50, 50), null, [child]), cache)!;
        for (const key of ['left', 'top', 'width', 'height'] as const) expect(result[key]).toBeCloseTo(expected[key]);
        expect(surfaceBounds(child, cache)).toEqual(child.bounds);
    });

    it('reserves a sampling margin for inset outlines and includes positive offsets', () => {
        const item = box(new Bounds(0, 0, 50, 50));
        Object.assign(item.styles, { outlineStyle: OUTLINE_STYLE.SOLID, outlineWidth: 4, outlineOffset: 6 });
        expect(surfaceBounds(item)).toEqual(new Bounds(-10, -10, 70, 70));
        item.styles.outlineOffset = -20;
        // The drawn outline is inside the border. A rotated surface still
        // needs transparent samples beyond the edge for interpolation.
        expect(surfaceBounds(item)).toEqual(new Bounds(-4, -4, 58, 58));
        const thin = box(new Bounds(0, 0, 50, 3));
        Object.assign(thin.styles, item.styles);
        expect(surfaceBounds(thin)).toEqual(new Bounds(-4, -4, 58, 11));
    });

    it('includes transformed child ink in the local box before applying the parent transform', () => {
        const child = box(new Bounds(0, 0, 5, 5));
        const parent = box(new Bounds(0, 0, 10, 10), null, [child]);
        for (const element of [parent, child]) {
            Object.assign(element.styles, {
                transformOrigin: [{ number: 0 }, { number: 0 }],
                transform: element === child ? [1, 0, 0, 1, 20, 10] : [2, 0, 0, 2, 0, 0]
            });
        }
        const root = box(new Bounds(0, 0, 1, 1), null, [parent]);
        const cache = new WeakMap<ElementContainer, Bounds | null>();
        expect(surfaceBounds(root, cache)).toEqual(new Bounds(0, 0, 50, 30));
        expect(surfaceBounds(parent, cache)).toEqual(new Bounds(0, 0, 25, 15));
        expect(surfaceBounds(child, cache)).toEqual(new Bounds(0, 0, 5, 5));
    });

    it('includes overflow children and cumulative nested blur/shadow outsets', () => {
        const child = box(new Bounds(-10, 10, 100, 50), 'blur(4px) drop-shadow(-20px 8px 10px black)');
        const parent = box(new Bounds(0, 0, 50, 50), 'blur(2px)', [child]);
        expect(surfaceBounds(parent)).toEqual(new Bounds(-78, -58, 236, 186));
    });
    it('grows by the part of a referenced filter region outside the border box', () => {
        const element = {
            ...box(new Bounds(0, 0, 100, 50), 'url("#f") blur(1px)'),
            filterReferences: new Map([['#f', { outset: 25 }]])
        } as unknown as ElementContainer;
        expect(surfaceBounds(element)).toEqual(new Bounds(-28, -28, 156, 106));
        // An unresolved reference adds nothing; the compositor rejects the chain later.
        expect(surfaceBounds(box(new Bounds(0, 0, 100, 50), 'url("#f")'))).toEqual(new Bounds(0, 0, 100, 50));
    });
    it('keeps outside contributors and aligns cropped bounds to capture pixels', () => {
        expect(cropSurface(new Bounds(-100, -100, 500, 500), new Bounds(0.5, 0.5, 100, 100), 12, 2)).toEqual(
            new Bounds(-11.5, -11.5, 124, 124)
        );
        expect(cropSurface(new Bounds(1000, 1000, 10, 10), new Bounds(0, 0, 100, 100), 12, 1).width).toBe(0);
    });
    it('shares a strict backing-store reservation across nested surfaces', () => {
        const budget = { pixels: 0 };
        const reserved = reserveSurface(budget, 2048, 2048);
        expect(reserved).toBe(MAX_SURFACE_PIXELS);
        expect(reserveSurface(budget, 1, 1)).toBe(0);
        budget.pixels -= reserved;
        expect(reserveSurface(budget, 100, 100)).toBe(40000);
    });
    it.each([
        [8193, 1],
        [1, 8193],
        [Infinity, 10],
        [0, 100],
        [NaN, 10]
    ])('rejects unsafe dimensions %s × %s', (w, h) => {
        const budget = { pixels: 0 };
        expect(reserveSurface(budget, w, h)).toBe(0);
        expect(budget.pixels).toBe(0);
    });
});
