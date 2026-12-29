import { FEATURES } from '../../../core/features';
import { describe, it, expect, vi } from 'vitest';
import { serializeWithoutBoxOffsets, svgOverflow } from '../svg-element-container';
import { Bounds } from '../../../css/layout/bounds';
import { OVERFLOW } from '../../../css/property-descriptors/overflow';

const svgWithStyle = (style: string | null): SVGSVGElement => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg') as SVGSVGElement;
    if (style !== null) {
        svg.setAttribute('style', style);
    }
    svg.appendChild(document.createElementNS('http://www.w3.org/2000/svg', 'circle'));

    return svg;
};

const serialize = (style: string | null): { markup: string; svg: SVGSVGElement } => {
    const svg = svgWithStyle(style);

    return { markup: serializeWithoutBoxOffsets(new XMLSerializer(), svg), svg };
};

describe('inline SVG paint outside the viewport', () => {
    const box = new Bounds(12, 8, 40, 20);
    const visible = { overflowX: OVERFLOW.VISIBLE, overflowY: OVERFLOW.VISIBLE };
    const graphic = () =>
        Object.assign(svgWithStyle('overflow:visible'), {
            getBBox: () => new DOMRect(-3, -2, 25, 14),
            getScreenCTM: () => ({ a: 2, b: 0, c: 0, d: 2, e: 12, f: 8 })
        });

    it.each([true, false])('includes the stroke just once when Gecko honours the getBBox options (%s)', (supported) => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const doc = document.implementation.createHTMLDocument();
        const measure = vi.fn((options?: { fill?: boolean }) => {
            if (!supported) return new DOMRect(0, 0, 40, 20);
            return options?.fill === false ? new DOMRect() : new DOMRect(-4, -4, 48, 28);
        });
        const instance = () => {
            const svg = doc.adoptNode(svgWithStyle('overflow:visible'));
            const item = svg.querySelector('circle')!;
            item.style.stroke = 'blue';
            item.style.strokeWidth = '8px';
            return Object.assign(svg, {
                getBBox: measure,
                getScreenCTM: () => ({ a: 1, b: 0, c: 0, d: 1, e: 12, f: 8 })
            });
        };
        try {
            expect(svgOverflow(instance(), box, visible, 1)).toEqual(new Bounds(-4, -4, 48, 28));
            expect(svgOverflow(instance(), box, { ...visible, overflowX: OVERFLOW.HIDDEN }, 1)).toEqual(
                new Bounds(0, -4, 40, 28)
            );
            expect(measure.mock.calls.filter(([v]) => v?.fill === false)).toHaveLength(1);
        } finally {
            model.mockRestore();
        }
    });

    it('does not infer stroke support from an empty SVG', () => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const doc = document.implementation.createHTMLDocument();
        const shape = doc.adoptNode(svgWithStyle(null));
        const svg = Object.assign(shape, {
            getScreenCTM: () => ({ a: 1, b: 0, c: 0, d: 1, e: 12, f: 8 }),
            getBBox: vi
                .fn()
                .mockReturnValueOnce(new DOMRect())
                .mockReturnValue(new DOMRect(0, 0, 40, 20))
        });
        try {
            expect(svgOverflow(svg, box, visible, 1)).toBeUndefined();
            const item = svg.querySelector('circle')!;
            item.style.stroke = 'red';
            item.style.strokeWidth = '6px';
            expect(svgOverflow(svg, box, visible, 1)).toEqual(new Bounds(-3, -3, 46, 26));
        } finally {
            model.mockRestore();
        }
    });

    it('keeps the original coordinate system and clips only the requested axis', () => {
        const svg = graphic();
        const original = svg.outerHTML;
        const ink = svgOverflow(svg, box, visible, 1);
        expect(ink).toEqual(new Bounds(-6, -4, 50, 28));
        expect(svgOverflow(svg, box, { ...visible, overflowY: OVERFLOW.CLIP }, 1)).toEqual(new Bounds(-6, 0, 50, 20));
        const xml = serializeWithoutBoxOffsets(new XMLSerializer(), svg, box, undefined, ink);
        const root = new DOMParser().parseFromString(xml, 'image/svg+xml').documentElement;
        expect(root.getAttribute('width')).toBe('50px');
        expect(root.firstElementChild?.getAttribute('width')).toBe('40px');
        expect(svg.outerHTML).toBe(original);
    });

    it('does not measure the default clipped viewport or allocate unbounded images', () => {
        const svg = graphic();
        const measure = vi.spyOn(svg, 'getBBox');
        expect(svgOverflow(svg, box, { overflowX: OVERFLOW.HIDDEN, overflowY: OVERFLOW.HIDDEN }, 1)).toBeUndefined();
        expect(measure).not.toHaveBeenCalled();
        measure.mockReturnValue(new DOMRect(-1e6, -1e6, 2e6, 2e6));
        expect(svgOverflow(svg, box, visible, 1)).toBeUndefined();
        measure.mockImplementation(() => {
            throw new Error('no geometry');
        });
        expect(svgOverflow(svg, box, visible, 1)).toBeUndefined();
    });
});

describe('serializeWithoutBoxOffsets', () => {
    it('resolves relative inline dimensions only on the standalone image', () => {
        const svg = svgWithStyle('width:50%;height:auto;max-height:12vh');
        const markup = serializeWithoutBoxOffsets(new XMLSerializer(), svg, { width: 120, height: 48 });
        const root = new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement;
        expect(root.getAttribute('style')).not.toMatch(/50%|auto|12vh/);
        expect(root.getAttribute('width')).toBe('120px');
        expect(root.getAttribute('height')).toBe('48px');
        expect(svg.style.width).toBe('50%');
        expect(svg.style.height).toBe('auto');
    });
    it('removes the host box only, retaining the source, fragment references and child styles', () => {
        const svg = svgWithStyle('padding:2px!important;border:3px solid blue;background:red;filter:url(#local)');
        svg.firstElementChild?.setAttribute('style', 'opacity:.4;fill:url(#paint)');
        const initial = svg.outerHTML;
        const markup = serializeWithoutBoxOffsets(new XMLSerializer(), svg, { width: 28, height: 20 });
        const root = new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement;
        expect(root.getAttribute('style')).not.toMatch(/padding|border|background/);
        expect(root.getAttribute('style')).toContain('#local');
        expect(root.firstElementChild?.getAttribute('style')).toContain('fill:url(#paint)');
        expect(svg.outerHTML).toBe(initial);
    });
    it('serializes an already sized icon without copying its subtree', () => {
        const svg = svgWithStyle('width:16px;height:16px;display:block');
        const clone = vi.spyOn(svg, 'cloneNode');
        const serializer = new XMLSerializer();
        const markup = serializeWithoutBoxOffsets(serializer, svg, { width: 16, height: 16 });
        expect(clone).not.toHaveBeenCalled();
        const image = new DOMParser().parseFromString(markup, 'image/svg+xml').documentElement;
        expect(image.getAttribute('width')).toBe('16px');
        expect(image.getAttribute('height')).toBe('16px');
        expect(image.querySelector('circle')).not.toBeNull();
        expect(svg.hasAttribute('width')).toBe(false);
        expect(svg.hasAttribute('height')).toBe(false);
    });

    it('isolates changes to the outer group even when both dimensions already match', () => {
        const svg = svgWithStyle('width:16px;height:16px;opacity:0.6');
        const initial = svg.outerHTML;
        const markup = serializeWithoutBoxOffsets(
            new XMLSerializer(),
            svg,
            { width: 16, height: 16 },
            {
                opacity: 0.6,
                filter: null,
                maskImage: []
            }
        );
        expect(markup).toContain('opacity: 1');
        expect(svg.outerHTML).toBe(initial);
    });

    it('sets pixel dimensions only on the serialized copy', () => {
        const svg = svgWithStyle('position:absolute;left:15px');
        svg.setAttribute('width', '80%');
        const markup = serializeWithoutBoxOffsets(new XMLSerializer(), svg, { width: 123, height: 45 });
        expect(markup).toContain('width="123px"');
        expect(markup).toContain('height="45px"');
        expect(markup).not.toContain('position');
        expect(svg.getAttribute('width')).toBe('80%');
        expect(svg.hasAttribute('height')).toBe(false);
        expect(svg.getAttribute('style')).toBe('position:absolute;left:15px');
    });

    it('includes local sprite references once, even for nested, cyclic or missing targets', () => {
        const host = document.createElement('div');
        host.innerHTML =
            '<svg><symbol id="mark"><use href="#detail"/></symbol><g id="detail"><use href="#mark"/></g><rect id="unused"/></svg>' +
            '<svg id="icon"><use href="#mark"/><use xlink:href="#mark"/><use href="#absent"/><use href="other.svg#unused"/></svg>';
        document.body.appendChild(host);
        try {
            const icon = host.querySelector<SVGSVGElement>('#icon')!;
            const markup = serializeWithoutBoxOffsets(new XMLSerializer(), icon);
            expect(markup.match(/id="mark"/g)).toHaveLength(1);
            expect(markup.match(/id="detail"/g)).toHaveLength(1);
            expect(markup).not.toContain('id="unused"');
            expect(icon.querySelector('defs')).toBeNull();
        } finally {
            host.remove();
        }
    });

    it('leaves the source intact if the serializer throws', () => {
        const svg = svgWithStyle('margin:10px');
        const serializer = {
            serializeToString: () => {
                throw new Error('serialize failed');
            }
        };
        expect(() => serializeWithoutBoxOffsets(serializer, svg, { width: 1, height: 2 })).toThrow('serialize failed');
        expect(svg.getAttribute('style')).toBe('margin:10px');
        expect(svg.hasAttribute('width')).toBe(false);
    });

    it('drops the inset declarations', () => {
        const { markup } = serialize('position:absolute;left:-40px;top:-40px;');

        expect(markup).not.toContain('position');
        expect(markup).not.toContain('left');
        expect(markup).not.toContain('top');
    });

    it('drops margins, shorthand and longhand alike', () => {
        expect(serialize('margin-left:-40px;margin-top:-40px;').markup).not.toContain('margin');
        expect(serialize('margin:-40px 0px 0px -40px;').markup).not.toContain('margin');
    });

    it('drops the logical offsets a computed style carries alongside the physical ones', () => {
        expect(serialize('margin-inline:-40px 0px;margin-block:-40px 0px;').markup).not.toContain('margin');
        expect(serialize('inset-inline:-40px;inset-block:-40px;').markup).not.toContain('inset');
    });

    it('keeps declarations that do not move the box', () => {
        const { markup } = serialize('left:-40px;overflow:visible;opacity:0.5;');

        expect(markup).not.toContain('left');
        expect(markup).toContain('overflow: visible');
        expect(markup).toContain('opacity: 0.5');
    });

    it('keeps the contents', () => {
        expect(serialize('left:-40px;').markup).toContain('<circle');
    });

    it('restores the style attribute it borrowed', () => {
        const { svg } = serialize('position:absolute;left:-40px;');

        expect(svg.getAttribute('style')).toBe('position:absolute;left:-40px;');
    });

    it('leaves an unstyled element without a style attribute', () => {
        const { svg } = serialize(null);

        expect(svg.hasAttribute('style')).toBe(false);
    });
});
