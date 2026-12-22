import { describe, it, expect } from 'vitest';
import { serializeWithoutBoxOffsets } from '../svg-element-container';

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

describe('serializeWithoutBoxOffsets', () => {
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
