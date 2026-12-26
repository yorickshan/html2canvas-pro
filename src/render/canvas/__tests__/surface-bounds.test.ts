import { Bounds } from '../../../css/layout/bounds';
import { cropSurface, MAX_SURFACE_PIXELS, reserveSurface, surfaceBounds } from '../surface-bounds';
import { ElementContainer } from '../../../dom/element-container';
import { ZERO_LENGTH } from '../../../css/types/length-percentage';
import { OUTLINE_STYLE } from '../../../css/property-descriptors/outline';

const box = (
    bounds: Bounds,
    filter: string | null = null,
    elements: ElementContainer[] = [],
    styles: object = {}
): ElementContainer =>
    ({
        bounds,
        elements,
        textNodes: [],
        styles: {
            boxShadow: [],
            textShadow: [],
            filter,
            outlineStyle: OUTLINE_STYLE.NONE,
            translate: null,
            rotate: null,
            scale: null,
            transform: null,
            transformOrigin: [ZERO_LENGTH, ZERO_LENGTH],
            zoom: 1,
            isVisible: () => true,
            ...styles
        }
    }) as unknown as ElementContainer;

describe('bounded filter surfaces', () => {
    it('includes overflow children and cumulative nested blur/shadow outsets', () => {
        const child = box(new Bounds(-10, 10, 100, 50), 'blur(4px) drop-shadow(-20px 8px 10px black)');
        const parent = box(new Bounds(0, 0, 50, 50), 'blur(2px)', [child]);
        expect(surfaceBounds(parent)).toEqual(new Bounds(-78, -58, 236, 186));
    });
    it.each([
        ['scale', { scale: [2, 3] }, new Bounds(0, 0, 110, 160)],
        ['transform', { transform: [1, 0, 0, 1, -30, 80] }, new Bounds(-20, 0, 70, 140)],
        ['rotate', { rotate: 180 }, new Bounds(-40, -40, 90, 90)],
        ['zoom', { zoom: 2 }, new Bounds(0, 0, 110, 110)]
    ])('covers a child moved or enlarged by %s', (_name, styles, expected) => {
        const child = box(new Bounds(10, 10, 50, 50), null, [], styles);
        const { left, top, width, height } = surfaceBounds(box(new Bounds(0, 0, 50, 50), null, [child]));
        [left, top, width, height].forEach((value, i) =>
            expect(value).toBeCloseTo([expected.left, expected.top, expected.width, expected.height][i]!)
        );
    });
    it("leaves the element's own transform to the caller", () => {
        expect(surfaceBounds(box(new Bounds(10, 10, 50, 50), null, [], { scale: [2, 2] }))).toEqual(
            new Bounds(10, 10, 50, 50)
        );
    });
    it('includes the outline and its offset', () => {
        const outline = (outlineOffset: number) =>
            surfaceBounds(
                box(new Bounds(0, 0, 50, 50), null, [], {
                    outlineStyle: OUTLINE_STYLE.SOLID,
                    outlineWidth: 4,
                    outlineOffset
                })
            );
        expect(outline(6)).toEqual(new Bounds(-10, -10, 70, 70));
        expect(outline(-20)).toEqual(new Bounds(0, 0, 50, 50));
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
