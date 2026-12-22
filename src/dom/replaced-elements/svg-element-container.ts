import { ElementContainer, ElementContainerOptions } from '../element-container';
import type { Bounds } from '../../css/layout/bounds';
import { Context } from '../../core/context';

const BOX_OFFSET_PROPERTIES = [
    'position',
    'inset',
    'top',
    'right',
    'bottom',
    'left',
    'inset-inline',
    'inset-inline-start',
    'inset-inline-end',
    'inset-block',
    'inset-block-start',
    'inset-block-end',
    'margin',
    'margin-top',
    'margin-right',
    'margin-bottom',
    'margin-left',
    'margin-inline',
    'margin-inline-start',
    'margin-inline-end',
    'margin-block',
    'margin-block-start',
    'margin-block-end'
];

// A standalone SVG image cannot see a sibling sprite. Copy only local
// references, following nested uses once per id to handle cycles safely.
const includeUseTargets = (source: SVGSVGElement, copy: SVGSVGElement): void => {
    const uses = copy.getElementsByTagName('use');
    if (!uses.length) return;
    const root = source.getRootNode();
    if (!('getElementById' in root)) return;
    const seen = new Set<string>();
    let defs: SVGDefsElement | undefined;
    // getElementsByTagName returns a live collection including appended uses.
    for (let i = 0; i < uses.length; i++) {
        const use = uses.item(i)!;
        const href = use.getAttribute('href') ?? use.getAttribute('xlink:href');
        if (!href?.startsWith('#') || seen.has(href)) continue;
        seen.add(href);
        const target = (root as Document | ShadowRoot).getElementById(href.slice(1));
        if (!target || target.namespaceURI !== copy.namespaceURI || source.contains(target) || target.contains(source))
            continue;
        if (!defs) {
            defs = copy.ownerDocument.createElementNS('http://www.w3.org/2000/svg', 'defs');
            copy.appendChild(defs);
        }
        defs.appendChild(target.cloneNode(true));
    }
};

export const serializeWithoutBoxOffsets = (
    serializer: XMLSerializer,
    img: SVGSVGElement,
    size?: Pick<Bounds, 'width' | 'height'>
): string => {
    // Never write dimensions or offsets into the mounted clone. Doing so
    // invalidates layout before measuring the next icon and changes the
    // attributes of a retained clone, including percentage sizes.
    const copy = img.cloneNode(true) as SVGSVGElement;
    includeUseTargets(img, copy);
    if (size) {
        copy.setAttribute('width', `${size.width}px`);
        copy.setAttribute('height', `${size.height}px`);
    }
    const style = copy.getAttribute('style');
    if (style && /(?:^|;)\s*(?:margin|inset|position|top|right|bottom|left)\b/i.test(style)) {
        for (const property of BOX_OFFSET_PROPERTIES) copy.style.removeProperty(property);
    }
    return serializer.serializeToString(copy);
};

export class SVGElementContainer extends ElementContainer {
    svg: string;
    intrinsicWidth: number;
    intrinsicHeight: number;

    constructor(context: Context, img: SVGSVGElement, options: ElementContainerOptions = {}) {
        super(context, img, options);
        const serialized = serializeWithoutBoxOffsets(new XMLSerializer(), img, this.bounds);
        this.svg = `data:image/svg+xml,${encodeURIComponent(serialized)}`;
        this.intrinsicWidth = this.bounds.width;
        this.intrinsicHeight = this.bounds.height;
        this.context.cache.addImage(this.svg);
    }
}
