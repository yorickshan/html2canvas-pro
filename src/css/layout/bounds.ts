import { Context } from '../../core/context';
import { isWebKit } from '../../core/paint-model';

export class Bounds {
    constructor(
        readonly left: number,
        readonly top: number,
        readonly width: number,
        readonly height: number
    ) {}

    add(x: number, y: number, w: number, h: number): Bounds {
        return new Bounds(this.left + x, this.top + y, this.width + w, this.height + h);
    }

    static fromClientRect(context: Context, clientRect: ClientRect, scale = 1): Bounds {
        const { left, top, width, height } = clientRect;
        const { left: x, top: y } = context.windowBounds;
        if (scale === 1) return new Bounds(left + x, top + y, width, height);
        // WebKit subtracts the scroll offset in local units. Blink divides
        // viewport coordinates in float32. Restore that precision before
        // adding scroll so an exact half pixel cannot fall below the tie.
        if (isWebKit())
            return new Bounds(left * scale + x * scale, top * scale + y * scale, width * scale, height * scale);
        return new Bounds(
            Math.fround(left * scale) + x,
            Math.fround(top * scale) + y,
            Math.fround(width * scale),
            Math.fround(height * scale)
        );
    }

    static fromDOMRectList(context: Context, domRectList: DOMRectList, scale = 1): Bounds {
        const rect = Bounds.firstRect(domRectList);
        return rect ? Bounds.fromClientRect(context, rect, scale) : Bounds.EMPTY;
    }

    static firstRect(domRectList: DOMRectList): DOMRect | undefined {
        // Prefer a non-zero width, then height, then the first position.
        // Most ranges only have one rect, so avoid copying the entire list.
        let fallback: DOMRect | undefined;
        for (let i = 0; i < domRectList.length; i++) {
            const rect = domRectList[i];
            if (!rect) continue;
            if (rect.width !== 0) return rect;
            if (!fallback || (fallback.height === 0 && rect.height !== 0)) fallback = rect;
        }
        return fallback;
    }

    static EMPTY = /* @__PURE__ */ new Bounds(0, 0, 0, 0);
}

export const parseBounds = (context: Context, node: Element, scale = 1): Bounds => {
    return Bounds.fromClientRect(context, node.getBoundingClientRect(), scale);
};

export const parseDocumentSize = (document: Document): Bounds => {
    const body = document.body;
    const documentElement = document.documentElement;

    if (!body || !documentElement) {
        throw new Error(`Unable to get document size`);
    }
    const width = Math.max(
        Math.max(body.scrollWidth, documentElement.scrollWidth),
        Math.max(body.offsetWidth, documentElement.offsetWidth),
        Math.max(body.clientWidth, documentElement.clientWidth)
    );

    const height = Math.max(
        Math.max(body.scrollHeight, documentElement.scrollHeight),
        Math.max(body.offsetHeight, documentElement.offsetHeight),
        Math.max(body.clientHeight, documentElement.clientHeight)
    );

    return new Bounds(0, 0, width, height);
};
