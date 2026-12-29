import { documentBackground } from '../../core/background-parser';
import type { Context } from '../../core/context';
import { createForeignObjectSVG, FEATURES } from '../../core/features';
import { isWebKit } from '../../core/paint-model';
import { parseColor, type Color } from '../../css/types/color';
import { bodyOverflowPropagates, rootPaintClip } from '../../css/property-descriptors/overflow';
import { asString } from '../../css/types/color-utilities';
import { createSvgElement } from './filter-surface';

const transferChannels = (
    svg: SVGSVGElement,
    group: HTMLElement,
    slope: number,
    bias?: (index: number) => number
): boolean => {
    const doc = svg.ownerDocument;
    const id = 'html2canvas-frame-opacity';
    if (svg.querySelector('#' + id + ',base[href]')) return false;
    const filter = createSvgElement(doc, 'filter', {
        id,
        x: 0,
        y: 0,
        width: '100%',
        height: '100%',
        'color-interpolation-filters': 'sRGB'
    });
    const transfer = createSvgElement(doc, 'feComponentTransfer');
    for (const [index, channel] of ['R', 'G', 'B'].entries()) {
        const intercept = bias?.(index) ?? 0;
        transfer.appendChild(createSvgElement(doc, 'feFunc' + channel, { type: 'linear', slope, intercept }));
    }
    filter.appendChild(transfer);
    svg.appendChild(filter);
    group.style.opacity = '1';
    group.style.filter = 'url(#' + id + ')';
    return true;
};

// An SVG image normally rounds the foreground into a transparent bitmap
// before blending it with the iframe box. For two solid viewport colours,
// WebKit instead composites directly into the parent. Keep the border,
// padding and any opacity on the frame itself outside this operation.
const blendViewport = (svg: SVGSVGElement, group: HTMLElement, backdrop: Color, opacity: number): boolean => {
    const alpha = Math.round(255 * opacity);
    const skia = FEATURES.WEBKIT_SKIA;
    const slope = skia ? (alpha + 1) / 256 : alpha / 255;
    // Skia truncates (foreground*(alpha+1) + backdrop*(255-alpha))/256.
    // Core Graphics rounds the two contributions independently. The
    // transfer table truncates, so bias by half a unit at the rounding
    // step. For Skia the half unit only guards integral boundaries.
    return transferChannels(svg, group, slope, (index) => {
        const component = (backdrop >>> (24 - 8 * index)) & 255;
        const product = component * (255 - alpha);
        return (skia ? (product + 0.5) / 256 : Math.round(product / 255) + 0.5) / 255;
    });
};

// WebKit's Core Graphics path uses a signed 8.8 brightness coefficient.
// SVG colour filters normally round to the nearest channel value, while
// the native view truncates. A linear transfer truncates on this backend.
const paintBrightness = (svg: SVGSVGElement, content: HTMLElement, filter: string): HTMLElement | undefined => {
    const match = /^brightness\(([\d.e+-]+)\)$/.exec(filter);
    if (!match || !isWebKit() || FEATURES.WEBKIT_SKIA || content.parentElement !== svg.firstElementChild) return;
    const coefficient = Math.trunc(Number(match[1]) * 256);
    const slope = ((coefficient << 16) >> 16) / 256;
    const group = content.ownerDocument.createElement('div');
    if (!transferChannels(svg, group, slope)) return;
    group.style.width = group.style.height = '100%';
    group.style.backgroundColor = svg.style.backgroundColor;
    svg.style.backgroundColor = 'transparent';
    content.replaceWith(group);
    group.appendChild(content);
    return group;
};

// The body can supply a viewport colour even if its box is shorter
// than the viewport. Return the group only when it has a URL filter.
const paintBackground = (
    context: Context,
    view: Window,
    style: CSSStyleDeclaration,
    copy: HTMLElement,
    svg: SVGSVGElement
): HTMLElement | undefined => {
    const doc = view.document;
    const background = documentBackground(context, doc.documentElement, view);
    if (!background) return;
    const source = background.element === doc.documentElement ? copy : copy.querySelector('body');
    source?.style.setProperty('background-color', 'transparent', 'important');
    const { color, layer } = background;
    if (!layer?.grouped) {
        svg.style.backgroundColor = asString(color);
        return;
    }
    const group = doc.createElement('div');
    group.style.cssText = 'width:100%;height:100%';
    group.style.backgroundColor = asString(color);
    group.style.opacity = String(layer.opacity);
    copy.style.setProperty('opacity', '1', 'important');
    svg.firstElementChild!.appendChild(group);
    group.appendChild(copy);
    if (
        isWebKit() &&
        layer.opacity > 0 &&
        (color & 255) === 255 &&
        style.backgroundImage === 'none' &&
        style.backgroundColor &&
        !style.boxShadow.includes('inset')
    ) {
        const backdrop = parseColor(context, style.backgroundColor);
        if ((backdrop & 255) === 255 && blendViewport(svg, group, backdrop, layer.opacity)) return group;
    }
};

// WebKit rasterizes URL filters at the CSS size of their input. Give
// the group capture-sized bounds but leave its layout at the original
// viewport size. The outer SVG places the raster in the iframe box.
const denseImage = (
    svg: SVGSVGElement,
    group: HTMLElement,
    copy: HTMLElement,
    image: HTMLImageElement,
    scale: number,
    serialize: (svg: SVGSVGElement) => string
): SVGSVGElement => {
    const width = Number(svg.getAttribute('width'));
    const height = Number(svg.getAttribute('height'));
    const layer = copy.ownerDocument.createElement('div');
    layer.style.cssText = `width:${width}px;height:${height}px;transform-origin:0 0;transform:scale(${scale})`;
    group.appendChild(layer);
    layer.appendChild(copy);
    const raster = { width: width * scale, height: height * scale };
    for (const key of ['width', 'height'] as const) {
        svg.setAttribute(key, String(raster[key]));
        svg.firstElementChild!.setAttribute(key, String(raster[key]));
    }
    const doc = image.ownerDocument;
    const owner = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
    owner.style.cssText = image.style.cssText;
    owner.appendChild(
        createSvgElement(doc, 'image', {
            ...raster,
            transform: `scale(${1 / scale})`,
            href: serialize(svg)
        })
    );
    return owner;
};

const scrollViewport = (copy: HTMLElement, scrollX: number, scrollY: number): HTMLElement => {
    // Keep the clip and the fixed-position containing block at the
    // viewport origin. Move the document inside a formatting context
    // so margins cannot collapse through the new containing block.
    const style = copy.style;
    const layer = copy.ownerDocument.createElement('div');
    layer.style.cssText = `display:flow-root;position:relative;width:100%;height:100%;left:${-scrollX}px;top:${-scrollY}px`;
    layer.style.writingMode = style.writingMode;
    layer.style.direction = style.direction;
    copy.replaceWith(layer);
    layer.appendChild(copy);
    return layer;
};

const prepareViewport = (copy: HTMLElement): void => {
    const style = copy.style;
    if (style.overflowX === 'visible') {
        const body = copy.querySelector('body')?.style;
        if (body && bodyOverflowPropagates(style, body)) body.setProperty('overflow', 'visible', 'important');
    }
    if (rootPaintClip(style)) return;
    style.setProperty('overflow', 'visible', 'important');
    // Under foreignObject the root becomes an ordinary HTML box.
    // Keep its containing block, size and counter scope without creating
    // a paint clip absent on the live WebKit document root.
    if (!isWebKit()) return;
    const auto = style.contentVisibility === 'auto';
    const contain = style.contain;
    if (auto || /paint|strict|content/.test(contain)) {
        if (auto) style.setProperty('content-visibility', 'visible', 'important');
        const size = /strict|(^| )size/.test(contain) ? ' size' : contain.includes('inline-size') ? ' inline-size' : '';
        const scope = auto || /style|content|strict/.test(contain) ? ' style' : '';
        style.setProperty('contain', 'layout' + size + scope, 'important');
    }
};

export const createFrameImage = (
    context: Context,
    view: Window,
    copy: HTMLElement,
    image: HTMLImageElement,
    scale: number,
    serialize: (svg: SVGSVGElement) => string
): HTMLImageElement | SVGSVGElement => {
    const { innerWidth, innerHeight, scrollX, scrollY } = view;
    const svg = createForeignObjectSVG(innerWidth, innerHeight, 0, 0, copy);
    let group = paintBackground(context, view, image.style, copy, svg);
    const content = scrollX || scrollY ? scrollViewport(copy, scrollX, scrollY) : copy;
    prepareViewport(copy);
    const { filter } = copy.style;
    // Only the root's colour operations move to the viewport. Spatial
    // filters need their original clipping, bounds and URL resolution.
    if (filter && filter !== 'none' && !/url\(|blur\(|drop-shadow\(/.test(filter)) {
        const adjusted = paintBrightness(svg, content, filter);
        if (adjusted) group = adjusted;
        else svg.style.filter = filter;
        copy.style.setProperty('filter', 'none', 'important');
    }
    if (group && scale > 1) return denseImage(svg, group, content, image, scale, serialize);
    image.src = serialize(svg);
    return image;
};
