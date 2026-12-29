import { ElementContainer, ElementContainerOptions } from '../element-container';
import { Bounds } from '../../css/layout/bounds';
import type { CSSParsedDeclaration } from '../../css';
import { isGradient } from '../../css/types/image-types';
import { getAbsoluteValue } from '../../css/types/length-percentage';
import { CLIP_PATH_TYPE } from '../../css/property-descriptors/clip-path';
import { OVERFLOW } from '../../css/property-descriptors/overflow';
import { contentBox } from '../../render/box-sizing';
import { maximumScale, transformBoundsToAabb } from '../../render/matrix';
import { Context } from '../../core/context';
import { MAX_SURFACE_PIXELS, MAX_SURFACE_SIDE } from '../../core/constants';
import { isWebKit, isGecko } from '../../core/paint-model';
import type { LRUMap } from '../../core/lru-map';

// Only strip declarations that belong to the outer CSS box. Restrict
// both the fast path and the CSSOM edits to property names.
const HOST_BOX_PROPERTY =
    /(?:^|;)\s*(?:margin|inset|position|top|right|bottom|left|background|border|padding|box-shadow|outline|zoom|(?:min-|max-)(?:width|height)|(?:min-|max-)?(?:inline|block)-size)\b/i;

// A standalone SVG image cannot see a sibling sprite. Copy only local
// references, following nested uses once per id to handle cycles safely.
const fragmentId = (use: Element) => {
    const href = use.getAttribute('href') ?? use.getAttribute('xlink:href');
    return href?.startsWith('#') ? href.slice(1) : undefined;
};

const includeUseTargets = (source: SVGSVGElement, copy: SVGSVGElement): void => {
    const uses = copy.getElementsByTagName('use');
    if (!uses.length) return;
    const root = source.getRootNode();
    if (!('getElementById' in root)) return;
    const seen = new Set<string>();
    let defs: SVGDefsElement | undefined;
    // getElementsByTagName returns a live collection including appended uses.
    for (let i = 0; i < uses.length; i++) {
        const id = fragmentId(uses.item(i)!);
        if (!id || seen.has(id)) continue;
        seen.add(id);
        const target = (root as Document | ShadowRoot).getElementById(id);
        if (!target || target.namespaceURI !== copy.namespaceURI || source.contains(target) || target.contains(source))
            continue;
        if (!defs) {
            defs = copy.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'defs');
            copy.appendChild(defs);
        }
        defs.appendChild(target.cloneNode(true));
    }
};

// Some Gecko builds accept the options dictionary but ignore its
// values. A nonempty graphic must disappear with every component off.
// Test the first suitable SVG in the clone without inserting probe nodes.
const strokeBoxes = new WeakMap<Document, boolean>();
const measuresStroke = (svg: SVGSVGElement, box: DOMRect): boolean => {
    const doc = svg.ownerDocument;
    const known = strokeBoxes.get(doc);
    if (known !== undefined) return known;
    if (!box.width && !box.height) return false;
    const empty = svg.getBBox({ fill: false });
    const supported = !empty.width && !empty.height;
    strokeBoxes.set(doc, supported);
    return supported;
};

// The clone already has computed stroke styles, including inherited values.
const strokeWidth = (node: Element): number => {
    const style = (node as SVGElement).style;
    return !style?.stroke || style.stroke === 'none' ? 0 : parseFloat(style.strokeWidth) || 0;
};

const strokeOutset = (svg: SVGSVGElement, zoom: number): number => {
    let extent = 0;
    let references: Map<string, number> | undefined;
    const nodes = svg.getElementsByTagName('*');
    for (let i = 0; i < nodes.length; i++) {
        const node = nodes.item(i) as SVGGraphicsElement;
        let width = strokeWidth(node);
        const id = node.localName === 'use' && fragmentId(node);
        if (id) {
            references ??= new Map();
            let referenced = references.get(id);
            if (referenced === undefined) {
                const target = (svg.getRootNode() as Document | ShadowRoot).getElementById?.(id);
                referenced = 0;
                if (target?.namespaceURI === svg.namespaceURI) {
                    referenced = strokeWidth(target);
                    for (const child of target.querySelectorAll('*'))
                        referenced = Math.max(referenced, strokeWidth(child));
                }
                references.set(id, referenced);
            }
            width = Math.max(width, referenced);
        }
        if (!(width > 0)) continue;
        const m = node.getScreenCTM?.();
        const scale =
            !m || node.style.vectorEffect === 'non-scaling-stroke' ? 1 : maximumScale(m.a, m.b, m.c, m.d) / zoom;
        extent = Math.max(extent, (width * scale) / 2);
    }
    return extent;
};

// WebKit clips even visible SVG paint to a rounded replaced element.
const clipsCorners = (styles: CSSParsedDeclaration, box: Bounds): boolean =>
    isWebKit() &&
    [
        styles.borderTopLeftRadius,
        styles.borderTopRightRadius,
        styles.borderBottomRightRadius,
        styles.borderBottomLeftRadius
    ].some(([x, y = x]) => getAbsoluteValue(x, box.width) > 0 && getAbsoluteValue(y, box.height) > 0);

// Return the standalone image rectangle relative to the content box. The
// viewport origin is in client coordinates, its dimensions in local CSS px.
export const svgOverflow = (
    svg: SVGSVGElement,
    box: Bounds,
    styles: Pick<CSSParsedDeclaration, 'overflowX' | 'overflowY'>,
    zoom: number
): Bounds | undefined => {
    const x = styles.overflowX === OVERFLOW.VISIBLE;
    const y = styles.overflowY === OVERFLOW.VISIBLE;
    if ((!x && !y) || !svg.getBBox || box.width <= 0 || box.height <= 0) return;
    try {
        const m = svg.getScreenCTM();
        if (!m) return;
        const bbox = svg.getBBox({ stroke: true, markers: true });
        // Gecko reports zoomed client offsets but an unzoomed linear part.
        const gecko = isGecko();
        const k = gecko ? 1 : zoom;
        const ink = transformBoundsToAabb(
            [m.a / k, m.b / k, m.c / k, m.d / k, (m.e - box.left) / zoom, (m.f - box.top) / zoom],
            new Bounds(bbox.x, bbox.y, bbox.width, bbox.height)
        );
        const stroke = gecko && measuresStroke(svg, bbox) ? 0 : strokeOutset(svg, k);
        const left = x ? Math.min(0, Math.floor(ink.left - stroke)) : 0;
        const top = y ? Math.min(0, Math.floor(ink.top - stroke)) : 0;
        const right = x ? Math.max(0, Math.ceil(ink.left + ink.width + stroke - box.width)) : 0;
        const bottom = y ? Math.max(0, Math.ceil(ink.top + ink.height + stroke - box.height)) : 0;
        if (!(right - left || bottom - top)) return;
        const width = box.width + right - left;
        const height = box.height + bottom - top;
        if (width <= MAX_SURFACE_SIDE && height <= MAX_SURFACE_SIDE && width * height <= MAX_SURFACE_PIXELS)
            return new Bounds(left, top, width, height);
    } catch {
        // A detached or non-rendered SVG may not supply geometry. Keep the
        // ordinary standalone viewport in that case.
    }
    return;
};

export const serializeWithoutBoxOffsets = (
    serializer: XMLSerializer,
    img: SVGSVGElement,
    size?: Pick<Bounds, 'width' | 'height'>,
    effects?: Pick<CSSParsedDeclaration, 'opacity' | 'filter' | 'maskImage'> &
        Partial<Pick<CSSParsedDeclaration, 'clipPath'>>,
    overflow?: Bounds
): string => {
    // Never invalidate mounted layout. Only copy the subtree if dimensions,
    // group styles or references require edits to existing markup.
    const style = img.getAttribute('style');
    const box = style && HOST_BOX_PROPERTY.test(style);
    // Relative inline dimensions would resolve a second time against
    // the image viewport and take precedence over its width/height attributes.
    const resize =
        size &&
        ((img.style.width && img.style.width !== `${size.width}px`) ||
            (img.style.height && img.style.height !== `${size.height}px`));
    const clip = effects?.clipPath && effects.clipPath.type !== CLIP_PATH_TYPE.NONE;
    const opacity = effects && effects.opacity < 1;
    const filter = effects?.filter && !effects.filter.includes('url(');
    const mask = effects?.maskImage.length && effects.maskImage.every(isGradient);
    if (
        !overflow &&
        !box &&
        !resize &&
        !clip &&
        !opacity &&
        !filter &&
        !mask &&
        !img.getElementsByTagName('use').length
    ) {
        if (!size) return serializer.serializeToString(img);
        // A standalone image needs explicit intrinsic dimensions even when
        // its inline CSS already has the correct width and height. Add only
        // missing attributes to a plain root, never rewrite author XML.
        if (
            !img.hasAttribute('width') &&
            !img.hasAttribute('height') &&
            Number.isFinite(size.width) &&
            Number.isFinite(size.height)
        ) {
            const xml = serializer.serializeToString(img);
            if (xml.startsWith('<svg ')) {
                return `<svg width="${size.width}px" height="${size.height}px"${xml.slice(4)}`;
            }
        }
    }

    const copy = img.cloneNode(true) as SVGSVGElement;
    includeUseTargets(img, copy);
    if (size) {
        copy.setAttribute('width', `${size.width}px`);
        copy.setAttribute('height', `${size.height}px`);
    }
    if (box) {
        // The replaced image fills the content box. Its CSS background,
        // border, padding and zoom have already been handled by the host.
        for (let i = copy.style.length - 1; i >= 0; i--) {
            const property = copy.style.item(i);
            if (HOST_BOX_PROPERTY.test(property)) copy.style.removeProperty(property);
        }
    }
    if ((resize || box) && size) {
        copy.style.setProperty('width', `${size.width}px`, 'important');
        copy.style.setProperty('height', `${size.height}px`, 'important');
    }
    // Paint the outer SVG's group effects once, on the completed box. Keep
    // descendant paint and SVG fragment references inside the image intact.
    if (opacity) copy.style.setProperty('opacity', '1', 'important');
    if (filter) copy.style.setProperty('filter', 'none', 'important');
    if (clip) copy.style.setProperty('clip-path', 'none', 'important');
    if (mask) copy.style.setProperty('mask-image', 'none', 'important');
    if (overflow) {
        // A larger root viewBox would change percentage geometry. Nest the
        // original viewport instead and neutralise x/y, ignored on outer SVG.
        copy.setAttribute('x', '0');
        copy.setAttribute('y', '0');
        copy.style.setProperty('x', '0', 'important');
        copy.style.setProperty('y', '0', 'important');
        copy.style.setProperty('overflow', 'visible', 'important');
        const { left, top, width, height } = overflow;
        return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}px" height="${height}px" viewBox="${left} ${top} ${width} ${height}">${serializer.serializeToString(copy)}</svg>`;
    }
    return serializer.serializeToString(copy);
};

export class SVGElementContainer extends ElementContainer {
    svg: string;
    intrinsicWidth: number;
    intrinsicHeight: number;
    private readonly overflow?: Bounds;

    get overflowBounds(): Bounds | undefined {
        if (!this.overflow) return;
        const box = contentBox(this);
        return this.overflow.add(box.left, box.top, 0, 0);
    }

    // Text inside the standalone image still uses the destination's
    // antialiasing, even though it has no separate HTML text runs.
    override get hasText(): boolean {
        return this.svg.includes('%3Ctext');
    }

    constructor(
        context: Context,
        img: SVGSVGElement,
        options: ElementContainerOptions = {},
        urls?: LRUMap<string, string>,
        ancestorZoom = 1
    ) {
        super(context, img, options);
        try {
            // The parser normalises zoom after construction. The standalone
            // SVG needs the unzoomed content dimensions during construction.
            const zoom = ancestorZoom * (this.styles.zoom || 1);
            const bounds = this.bounds;
            const border =
                zoom === 1 ? bounds : new Bounds(bounds.left, bounds.top, bounds.width / zoom, bounds.height / zoom);
            const box = contentBox(this, border);
            if (
                (this.styles.overflowX === OVERFLOW.VISIBLE || this.styles.overflowY === OVERFLOW.VISIBLE) &&
                !clipsCorners(this.styles, border)
            ) {
                const viewport = box.add(
                    (box.left - bounds.left) * (zoom - 1) - context.windowBounds.left,
                    (box.top - bounds.top) * (zoom - 1) - context.windowBounds.top,
                    0,
                    0
                );
                this.overflow = svgOverflow(img, viewport, this.styles, zoom);
            }
            const serialized = serializeWithoutBoxOffsets(new XMLSerializer(), img, box, this.styles, this.overflow);
            // Reuse only exact serialized matches. Large, usually unique
            // illustrations should not keep a second copy of their markup.
            const cache = serialized.length <= 8192 ? urls : undefined;
            const existing = cache?.get(serialized);
            this.svg = existing ?? `data:image/svg+xml,${encodeURIComponent(serialized)}`;
            if (!existing) cache?.set(serialized, this.svg);
            this.intrinsicWidth = box.width;
            this.intrinsicHeight = box.height;
            this.context.cache.addImage(this.svg);
        } catch (error) {
            this.restore();
            throw error;
        }
    }
}
