import { releaseSurface } from './surface-budget';
import { LRUMap } from '../../core/lru-map';
import { throwIfAborted } from '../../core/abort-helper';
import { FilterReference, FilterReferences, parseFilterReference } from '../../dom/filter-reference';

// Only errors in the optional surface path are eligible for legacy fallback.
export class FilterSurfaceError extends Error {}

export { releaseSurface };

/**
 * A parsed CSS filter chain. Functions keep their declaration order — CSS
 * applies them left to right, and the native canvas backend reproduces that
 * order exactly. Same-document url() references are kept as their own step
 * and rendered by an SVG pass. Chains containing functions the backends
 * cannot express (external url() references, unknown functions) fail parsing
 * and stay on the legacy renderer, where ctx.filter receives the full string.
 */
export type FilterFunction =
    | { kind: 'blur'; value: number }
    | { kind: 'drop-shadow'; x: number; y: number; blur: number; color: string }
    | { kind: 'unitless'; name: UnitlessFilterName; value: number }
    | { kind: 'url'; ref: string };

export type UnitlessFilterName =
    'brightness' | 'contrast' | 'grayscale' | 'hue-rotate' | 'invert' | 'opacity' | 'saturate' | 'sepia';

export interface ParsedFilter {
    functions: FilterFunction[];
}

const IDENTITY_VALUES: Record<UnitlessFilterName, number> = {
    brightness: 1,
    contrast: 1,
    grayscale: 0,
    'hue-rotate': 0,
    invert: 0,
    opacity: 1,
    saturate: 1,
    sepia: 0
};

const isIdentityOperation = (fn: FilterFunction): boolean =>
    fn.kind === 'blur' ? fn.value === 0 : fn.kind === 'unitless' && fn.value === IDENTITY_VALUES[fn.name];

// Keep the parsed chain intact: even a neutral filter creates a stacking
// context. Only skip the pixel pass after the group has been painted.
export const isIdentityFilter = (filter: ParsedFilter): boolean => filter.functions.every(isIdentityOperation);

// Computed filter strings repeat across elements. Bound their lifetime and
// cache negative parse results as well. Callers never mutate a parsed chain.
const parsedFilterCache = /* @__PURE__ */ new LRUMap<string, ParsedFilter | null>(256);
const EMPTY_FILTER: ParsedFilter = { functions: [] };

export function parseFilterChain(value: string | null): ParsedFilter | null {
    if (!value || value === 'none') return EMPTY_FILTER;
    const cached = parsedFilterCache.get(value);
    if (cached !== undefined) return cached;
    const parsed = computeFilterChain(value);
    parsedFilterCache.set(value, parsed);
    return parsed;
}

const computeFilterChain = (value: string): ParsedFilter | null => {
    const functions: FilterFunction[] = [];
    let index = 0;
    while (index < value.length) {
        const char = value[index];
        if (char === ' ' || char === '\n' || char === '\t') {
            index++;
            continue;
        }
        const open = value.indexOf('(', index);
        if (open === -1) return null; // stray content between functions
        const name = value.slice(index, open).trim();
        if (!/^[a-zA-Z-]+$/.test(name)) return null;
        const bodyEnd = matchingParenthesis(value, open);
        if (bodyEnd === -1) return null;
        const fn = parseFilterFunction(name, value.slice(open + 1, bodyEnd).trim());
        if (!fn) return null;
        functions.push(fn);
        index = bodyEnd + 1;
    }
    return { functions };
};

/** Index of the ')' matching the '(' at `open`, or -1. */
const matchingParenthesis = (value: string, open: number): number => {
    let depth = 1;
    for (let i = open + 1; i < value.length; i++) {
        const char = value[i];
        if (char === '(') depth++;
        else if (char === ')') {
            depth--;
            if (depth === 0) return i;
        }
    }
    return -1;
};

const PX_LENGTH_RE = /^-?\d+(?:\.\d+)?px$/;

const parseFilterFunction = (name: string, body: string): FilterFunction | null => {
    if (name === 'blur') {
        // Nonzero unitless lengths are invalid; unitless zero is allowed.
        if (body === '0') return { kind: 'blur', value: 0 };
        if (!PX_LENGTH_RE.test(body)) return null;
        const value = Number.parseFloat(body);
        return value < 0 ? null : { kind: 'blur', value };
    }
    if (name === 'drop-shadow') {
        return parseDropShadowBody(body);
    }
    if (Object.prototype.hasOwnProperty.call(IDENTITY_VALUES, name)) {
        const unitless = name as UnitlessFilterName;
        if (unitless === 'hue-rotate') {
            const degrees = parseAngleDegrees(body);
            return degrees === null ? null : { kind: 'unitless', name: unitless, value: degrees };
        }
        const trimmed = body.trim();
        const percentage = trimmed.endsWith('%');
        const numeric = percentage ? trimmed.slice(0, -1) : trimmed;
        if (!/^-?\d+(?:\.\d+)?$/.test(numeric)) return null;
        const value = Number.parseFloat(numeric) * (percentage ? 1 / 100 : 1);
        return { kind: 'unitless', name: unitless, value };
    }
    if (name === 'url') {
        const ref = parseFilterReference(body);
        return ref ? { kind: 'url', ref } : null;
    }
    return null; // external url() references and unknown functions stay on the legacy path
};

/** Split on whitespace outside parentheses so rgba(...) colours stay one token. */
const splitTopLevel = (body: string): string[] => {
    const parts: string[] = [];
    let depth = 0;
    let current = '';
    for (const char of body) {
        if (char === '(') depth++;
        else if (char === ')') depth--;
        if (char === ' ' && depth === 0) {
            if (current) parts.push(current);
            current = '';
            continue;
        }
        current += char;
    }
    if (current) parts.push(current);
    return parts;
};

const parseDropShadowBody = (body: string): FilterFunction | null => {
    const parts = splitTopLevel(body);
    const lengths = parts.filter((part) => PX_LENGTH_RE.test(part)).map((part) => Number.parseFloat(part));
    if (lengths.length < 2 || lengths.length > 3) return null;
    const colors = parts.filter((part) => !PX_LENGTH_RE.test(part));
    if (parts.length - colors.length !== lengths.length) return null;
    return {
        kind: 'drop-shadow',
        x: lengths[0] as number,
        y: lengths[1] as number,
        blur: (lengths[2] as number) ?? 0,
        color: colors.join(' ') || 'rgba(0, 0, 0, 0)'
    };
};

const parseAngleDegrees = (body: string): number | null => {
    const trimmed = body.trim();
    if (trimmed === '0') return 0;
    const numeric = Number.parseFloat(trimmed);
    if (Number.isNaN(numeric)) return null;
    if (trimmed.endsWith('deg')) return numeric;
    if (trimmed.endsWith('grad')) return numeric * 0.9;
    if (trimmed.endsWith('rad')) return (numeric * 180) / Math.PI;
    if (trimmed.endsWith('turn')) return numeric * 360;
    return null;
};

/**
 * Render the chain as a canvas ctx.filter string, scaling all device-space
 * lengths (blur radii, shadow offsets) by the capture scale. Unitless
 * functions and hue angles are scale-invariant.
 */
export const nativeFilterString = (filter: ParsedFilter, scale: number): string =>
    filter.functions
        .map((fn) => {
            switch (fn.kind) {
                case 'blur':
                    return `blur(${fn.value * scale}px)`;
                case 'drop-shadow':
                    return `drop-shadow(${fn.x * scale}px ${fn.y * scale}px ${fn.blur * scale}px ${fn.color})`;
                case 'unitless':
                    return fn.name === 'hue-rotate' ? `hue-rotate(${fn.value}deg)` : `${fn.name}(${fn.value})`;
                case 'url':
                    // Unreachable for surfaces: references render through an SVG pass.
                    return `url("${fn.ref}")`;
            }
        })
        .join(' ');

/**
 * Outset (in CSS pixels) a surface must grow so blur/shadow spillover is not
 * cropped. Unitless functions never spread beyond the bounds. Consecutive
 * blurs compound, so their radii sum. A url() reference can paint up to its
 * filter region, which may extend beyond the border box.
 */
export function filterOutset(filter: ParsedFilter, references?: FilterReferences): number {
    let blurSum = 0;
    let shadowOffset = 0;
    let referenceOutset = 0;
    for (const fn of filter.functions) {
        if (fn.kind === 'blur') blurSum += fn.value;
        else if (fn.kind === 'drop-shadow') {
            blurSum += fn.blur;
            // Each shadow sees the output of all preceding filter functions.
            shadowOffset += Math.max(Math.abs(fn.x), Math.abs(fn.y));
        } else if (fn.kind === 'url') referenceOutset += references?.get(fn.ref)?.outset ?? 0;
    }
    return Math.ceil(3 * blurSum + shadowOffset + referenceOutset);
}

function canvasLike(source: HTMLCanvasElement): HTMLCanvasElement {
    const canvas = (source.ownerDocument ?? document).createElement('canvas');
    canvas.width = source.width;
    canvas.height = source.height;
    return canvas;
}

const READBACK_PIXELS = 65536;

// Most surfaces have ink at the centre. Check sparse surfaces in strips
// (at most 256 KiB per read) before deciding a draw produced no pixels.
function isTransparentSurface(canvas: HTMLCanvasElement): boolean | undefined {
    try {
        const context = canvas.getContext('2d');
        const { width, height } = canvas;
        if (!context || !width || !height) return undefined;
        if (context.getImageData(width >> 1, height >> 1, 1, 1).data[3]) return false;
        const rows = Math.max(1, Math.floor(READBACK_PIXELS / width));
        for (let y = 0; y < height; y += rows) {
            const { data } = context.getImageData(0, y, width, Math.min(rows, height - y));
            for (let i = 3; i < data.length; i += 4) if (data[i]) return false;
        }
        return true;
    } catch {
        // Readback is optional. A policy that prevents it must not reject a draw.
        return undefined;
    }
}

const BITMAP_RETRY_DELAYS = [8, 16, 32];

const drawDecodedSurface = (
    image: HTMLImageElement,
    source: HTMLCanvasElement,
    opacity: number,
    signal: AbortSignal | undefined,
    standard: boolean
): Promise<HTMLCanvasElement> =>
    new Promise((resolve, reject) => {
        let settled = false;
        let output: HTMLCanvasElement | undefined;
        let emptySource: boolean | undefined;
        let drawTimer: ReturnType<typeof setTimeout> | undefined;
        const finish = (error?: Error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            clearTimeout(drawTimer);
            signal?.removeEventListener('abort', abort);
            if (output && !error) resolve(output);
            else {
                if (output) releaseSurface(output);
                reject(error);
            }
        };
        const abort = () => finish(new DOMException('The operation was aborted.', 'AbortError'));
        const timer = setTimeout(() => finish(new FilterSurfaceError('Filter surface image decode timed out')), 10000);
        signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) return abort();

        const draw = (attempt?: number) => {
            if (settled) return;
            try {
                if (!output) output = drawWithOpacity(source, opacity, signal, image);
                else {
                    const context = output.getContext('2d');
                    if (!context) return finish(new FilterSurfaceError('Filter surface canvas is unavailable'));
                    context.clearRect(0, 0, output.width, output.height);
                    context.drawImage(image, 0, 0);
                }
                // A valid filter can also produce transparent pixels. Limit
                // retries and keep the actual filtered result in that case.
                // The input stays unchanged across draws. Read it only on
                // the first blank output and only retry for confirmed ink.
                if (
                    attempt !== undefined &&
                    attempt < BITMAP_RETRY_DELAYS.length &&
                    isTransparentSurface(output) &&
                    (attempt > 0 || (emptySource ?? isTransparentSurface(source)) === false) &&
                    !settled
                ) {
                    drawTimer = setTimeout(() => draw(attempt + 1), BITMAP_RETRY_DELAYS[attempt]);
                } else finish();
            } catch {
                finish(new FilterSurfaceError('Filter surface image cannot be drawn'));
            }
        };
        const decoded = () => {
            if (settled) return;
            const prototype = image.ownerDocument.defaultView?.CanvasRenderingContext2D?.prototype;
            if (!opacity || !prototype || 'filter' in prototype) return draw();

            // WebKit can decode the outer SVG before the PNG is drawable.
            // Try small standard filters immediately. Ink proves the PNG
            // loaded, and a fully transparent source stays transparent.
            // Referenced filters (e.g. feFlood) need not have this property.
            if (
                standard &&
                source.width * source.height <= READBACK_PIXELS &&
                image.complete &&
                image.naturalWidth === source.width &&
                image.naturalHeight === source.height
            ) {
                try {
                    output = drawWithOpacity(source, opacity, signal, image);
                    const empty = isTransparentSurface(output);
                    if (empty === false) return finish();
                    if (empty && !settled) {
                        emptySource = isTransparentSurface(source);
                        if (emptySource) return finish();
                    }
                } catch {
                    // An early draw can fail while the embedded image loads.
                }
            }
            // Preserve the full delayed path on a miss, including restricted
            // readback. draw() clears the same output before the next attempt.
            if (!settled) drawTimer = setTimeout(() => draw(0), 4);
        };
        const failed = () => finish(new FilterSurfaceError('Filter surface image decode failed'));
        try {
            image.decode().then(decoded, failed);
        } catch {
            failed();
        }
    });

// Cache only a capability result, never raster storage. Separate Documents may use
// different Canvas implementations (including embedded webviews and test realms).
const canvasFilterSupport = new WeakMap<Document, boolean>();

export function supportsNativeFilters(owner: Document = document): boolean {
    const cached = canvasFilterSupport.get(owner);
    if (cached !== undefined) return cached;
    const source = owner.createElement('canvas');
    const target = owner.createElement('canvas');
    let supported = false;
    try {
        source.width = source.height = target.width = target.height = 32;
        const input = source.getContext('2d');
        const context = target.getContext('2d');
        // Check before assignment: on older WebKit assigning filter creates an
        // expando property, not a working implementation.
        if (input && context && 'filter' in context) {
            input.fillStyle = '#fff';
            input.fillRect(8, 8, 8, 8);
            context.filter = 'blur(2px)';
            context.drawImage(source, 0, 0);
            const blurred = (context.getImageData(6, 12, 1, 1).data[3] ?? 0) > 0;
            context.clearRect(0, 0, 32, 32);
            context.filter = 'drop-shadow(12px 0px 0px rgba(255, 0, 0, 0.5))';
            context.drawImage(source, 0, 0);
            const shadow = context.getImageData(24, 12, 1, 1).data;
            supported =
                blurred &&
                (shadow[0] ?? 0) > 240 &&
                (shadow[1] ?? 0) < 10 &&
                (shadow[3] ?? 0) >= 126 &&
                (shadow[3] ?? 0) <= 129;
        }
    } catch {
        // Readback can itself be unavailable. Be conservative and retain SVG.
    } finally {
        releaseSurface(source);
        releaseSurface(target);
    }
    canvasFilterSupport.set(owner, supported);
    return supported;
}

// Full sRGB inversion is exact on unpremultiplied bytes. On hosts without
// native filters this avoids colour drift from the PNG/SVG round trip.
// Limit the extra ImageData allocation to one readback strip.
function canInvertPixels(source: HTMLCanvasElement, filter: ParsedFilter, opacity: number): boolean {
    const fn = filter.functions[0];
    return (
        opacity === 1 &&
        filter.functions.length === 1 &&
        fn?.kind === 'unitless' &&
        fn.name === 'invert' &&
        fn.value >= 1 &&
        source.width * source.height <= READBACK_PIXELS
    );
}

function tryCanvasFilterSurface(
    source: HTMLCanvasElement,
    filter: ParsedFilter,
    opacity: number,
    scale: number,
    native: boolean,
    signal?: AbortSignal
): HTMLCanvasElement | null {
    let filtered: HTMLCanvasElement | undefined;
    try {
        throwIfAborted(signal);
        filtered = canvasLike(source);
        const context = filtered.getContext('2d');
        if (!context) return null;
        if (native) {
            if (!('filter' in context)) return null;
            context.filter = nativeFilterString(filter, scale);
            if (context.filter === 'none' || context.filter === '') return null;
            // Canvas applies globalAlpha before filtering. Filter the complete layer
            // at alpha 1, then composite opacity separately, including its shadow.
            context.drawImage(source, 0, 0);
        } else {
            const pixels = source.getContext('2d')?.getImageData(0, 0, source.width, source.height);
            if (!pixels) return null;
            const { data } = pixels;
            for (let i = 0; i < data.length; i += 4) {
                data[i] = 255 - data[i]!;
                data[i + 1] = 255 - data[i + 1]!;
                data[i + 2] = 255 - data[i + 2]!;
            }
            context.putImageData(pixels, 0, 0);
        }
        throwIfAborted(signal);
        if (opacity === 1) {
            // The caller may still draw a mask onto this canvas. Transfer
            // ownership of the first pass with no lingering filter state.
            if (native) context.filter = 'none';
            const result = filtered;
            filtered = undefined;
            return result;
        }
        return drawWithOpacity(filtered, opacity, signal);
    } catch {
        // A canvas failure may still succeed through SVG, but cancellation
        // must never silently degrade to a successful fallback.
        throwIfAborted(signal);
        return null;
    } finally {
        if (filtered) releaseSurface(filtered);
    }
}

/** Where url() references resolve, and the border box origin inside the surface (CSS px). */
export interface FilterSurfaceReferences {
    references?: FilterReferences;
    origin: { x: number; y: number };
}

// Backend selection is internal; the public html2canvas options are unchanged.
export async function renderFilterSurface(
    source: HTMLCanvasElement,
    filter: ParsedFilter,
    opacity: number,
    scale: number,
    signal?: AbortSignal,
    references?: FilterSurfaceReferences
): Promise<HTMLCanvasElement> {
    throwIfAborted(signal);
    if (filter.functions.some((fn) => fn.kind === 'url')) {
        return renderReferencedFilterSurface(source, filter, opacity, scale, signal, references);
    }
    return renderStandardFilterSurface(source, filter, opacity, scale, signal, 'standalone');
}

function renderStandardFilterSurface(
    source: HTMLCanvasElement,
    filter: ParsedFilter,
    opacity: number,
    scale: number,
    signal: AbortSignal | undefined,
    mode: 'standalone' | 'reference'
): HTMLCanvasElement | Promise<HTMLCanvasElement> {
    const native = filter.functions.length > 0 && supportsNativeFilters(source.ownerDocument ?? document);
    // Keep colour conversion consistent across every step of an SVG chain.
    if (native || (mode === 'standalone' && canInvertPixels(source, filter, opacity))) {
        const output = tryCanvasFilterSurface(source, filter, opacity, scale, native, signal);
        if (output) return output;
    }
    return renderSvgFilterSurface(source, filter, opacity, scale, signal);
}

/**
 * Split a chain at its url() references: each reference is one SVG pass, and
 * the standard functions between them run through the usual backends. Every
 * step filters the previous step's complete output at alpha 1, then CSS
 * opacity is applied once, as for any other chain.
 */
async function renderReferencedFilterSurface(
    source: HTMLCanvasElement,
    filter: ParsedFilter,
    opacity: number,
    scale: number,
    signal: AbortSignal | undefined,
    context: FilterSurfaceReferences | undefined
): Promise<HTMLCanvasElement> {
    const steps: Array<FilterReference | FilterFunction[]> = [];
    for (const fn of filter.functions) {
        if (fn.kind === 'url') {
            const reference = context?.references?.get(fn.ref);
            if (!reference) throw new FilterSurfaceError(`Filter reference ${fn.ref} cannot be resolved`);
            steps.push(reference);
            continue;
        }
        const last = steps[steps.length - 1];
        if (Array.isArray(last)) last.push(fn);
        else steps.push([fn]);
    }
    const origin = context?.origin ?? { x: 0, y: 0 };
    let current = source;
    try {
        // Both backends can fade their final output. Test by position:
        // the same SVG reference may occur more than once in a chain.
        for (let i = 0; i < steps.length; i++) {
            throwIfAborted(signal);
            const step = steps[i]!;
            const alpha = i === steps.length - 1 ? opacity : 1;
            const next = Array.isArray(step)
                ? await renderStandardFilterSurface(current, { functions: step }, alpha, scale, signal, 'reference')
                : await renderReferenceSurface(current, step, origin, alpha, scale, signal);
            if (current !== source) releaseSurface(current);
            current = next;
        }
        return current;
    } catch (error) {
        if (current !== source) releaseSurface(current);
        throw error;
    }
}

// Allocate the result in the source's document. The SVG path supplies an
// already filtered image, so it needs only this single pass at layer alpha.
function drawWithOpacity(
    source: HTMLCanvasElement,
    opacity: number,
    signal?: AbortSignal,
    image: CanvasImageSource = source
): HTMLCanvasElement {
    let output: HTMLCanvasElement | undefined;
    try {
        output = canvasLike(source);
        const context = output.getContext('2d');
        if (!context) throw new FilterSurfaceError('Filter surface canvas is unavailable');
        context.globalAlpha = opacity;
        context.drawImage(image, 0, 0);
        throwIfAborted(signal);
        return output;
    } catch (error) {
        if (output) releaseSurface(output);
        throwIfAborted(signal);
        throw error instanceof FilterSurfaceError
            ? error
            : new FilterSurfaceError('Filter surface image cannot be drawn');
    }
}

const SVG_NS = 'http://www.w3.org/2000/svg';

export function createSvgElement(
    owner: Document,
    tag: string,
    attributes: Record<string, string | number> = {}
): SVGElement {
    const node = owner.createElementNS(SVG_NS, tag) as SVGElement;
    Object.entries(attributes).forEach(([key, value]) => node.setAttribute(key, String(value)));
    return node;
}

function serializeSurface(source: HTMLCanvasElement): string {
    try {
        const url = source.toDataURL('image/png');
        if (url === 'data:,') throw new Error('Canvas size is unsupported');
        return url;
    } catch {
        // allowTaint may intentionally produce an unreadable canvas. Keep that
        // API behavior by letting the caller render the subtree on the old path.
        throw new FilterSurfaceError('Filter surface pixels cannot be serialized');
    }
}

/** Decode a filtered SVG image and draw it onto a surface-sized canvas. */
async function drawSvgSurface(
    svg: SVGElement,
    source: HTMLCanvasElement,
    opacity: number,
    signal: AbortSignal | undefined,
    standard = false
): Promise<HTMLCanvasElement> {
    const svgDocument = source.ownerDocument ?? document;
    const imageWindow = svgDocument.defaultView as (Window & { Image?: typeof Image }) | null;
    const image = imageWindow?.Image ? new imageWindow.Image() : new Image();
    try {
        image.src = `data:image/svg+xml,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`;
        return await drawDecodedSurface(image, source, opacity, signal, standard);
    } catch (error) {
        throwIfAborted(signal);
        throw error instanceof FilterSurfaceError
            ? error
            : new FilterSurfaceError('Filter surface image cannot be drawn');
    } finally {
        image.removeAttribute('src');
    }
}

/**
 * Apply a referenced SVG filter to the complete surface. The viewBox is in CSS
 * pixels, so the filter's user units scale with the capture, and the image is
 * placed so user space starts at the element's border box, as it does for the
 * live element. Canvas filters cannot express either: their lengths are in
 * device pixels and their bounding box is the whole canvas.
 */
async function renderReferenceSurface(
    source: HTMLCanvasElement,
    reference: FilterReference,
    origin: { x: number; y: number },
    opacity: number,
    scale: number,
    signal?: AbortSignal
): Promise<HTMLCanvasElement> {
    throwIfAborted(signal);
    const owner = source.ownerDocument ?? document;
    const width = source.width / scale;
    const height = source.height / scale;
    const svg = createSvgElement(owner, 'svg', {
        width: source.width,
        height: source.height,
        viewBox: `0 0 ${width} ${height}`
    });
    const defs = createSvgElement(owner, 'defs');
    const filterElement = owner.importNode(reference.element, true);
    filterElement.setAttribute('id', 'composited-reference');
    defs.appendChild(filterElement);
    svg.appendChild(defs);
    const group = createSvgElement(owner, 'g', { transform: `translate(${origin.x} ${origin.y})` });
    group.appendChild(
        createSvgElement(owner, 'image', {
            x: -origin.x,
            y: -origin.y,
            width,
            height,
            href: serializeSurface(source),
            filter: 'url(#composited-reference)'
        })
    );
    svg.appendChild(group);
    return drawSvgSurface(svg, source, opacity, signal);
}

// Filter Effects Level 1, section 13.1. Work in sRGB like CSS filters.
// Matrix operations interpolate from the identity. Component operations
// affect RGB alone except for filter:opacity(), which changes only alpha.
function svgColorFilter(owner: Document, { name, value }: Extract<FilterFunction, { kind: 'unitless' }>): SVGElement {
    if (name === 'saturate' || name === 'hue-rotate') {
        return createSvgElement(owner, 'feColorMatrix', {
            type: name === 'saturate' ? name : 'hueRotate',
            values: value
        });
    }
    if (name === 'sepia' || name === 'grayscale') {
        const amount = Math.min(1, value);
        const weights =
            name === 'sepia'
                ? [0.393, 0.769, 0.189, 0.349, 0.686, 0.168, 0.272, 0.534, 0.131]
                : [0.2126, 0.7152, 0.0722, 0.2126, 0.7152, 0.0722, 0.2126, 0.7152, 0.0722];
        const values = [];
        for (let i = 0; i < weights.length; i++) {
            values.push((i % 4 === 0 ? 1 - amount : 0) + amount * weights[i]!);
            if (i % 3 === 2) values.push(0, 0);
        }
        values.push(0, 0, 0, 1, 0);
        return createSvgElement(owner, 'feColorMatrix', { type: 'matrix', values: values.join(' ') });
    }
    const transfer = createSvgElement(owner, 'feComponentTransfer');
    const amount = name === 'invert' || name === 'opacity' ? Math.min(value, 1) : value;
    const slope = name === 'invert' ? 1 - 2 * amount : amount;
    const intercept = name === 'contrast' ? (1 - amount) / 2 : name === 'invert' ? amount : 0;
    for (const channel of name === 'opacity' ? 'A' : 'RGB') {
        transfer.appendChild(createSvgElement(owner, 'feFunc' + channel, { type: 'linear', slope, intercept }));
    }
    return transfer;
}

// Explicit SVG entry is internal and allows independent fallback benchmarks/tests.
// No foreignObject or external image is used.
export async function renderSvgFilterSurface(
    source: HTMLCanvasElement,
    filter: ParsedFilter,
    opacity: number,
    scale: number,
    signal?: AbortSignal
): Promise<HTMLCanvasElement> {
    throwIfAborted(signal);
    if (isIdentityFilter(filter)) return drawWithOpacity(source, opacity, signal);
    const svgDocument = source.ownerDocument ?? document;
    const element = (tag: string, attributes: Record<string, string | number> = {}) =>
        createSvgElement(svgDocument, tag, attributes);
    const svg = element('svg', {
        width: source.width,
        height: source.height,
        viewBox: `0 0 ${source.width} ${source.height}`
    });
    const defs = element('defs');
    const filterElement = element('filter', {
        id: 'composited-filter',
        filterUnits: 'userSpaceOnUse',
        x: 0,
        y: 0,
        width: source.width,
        height: source.height,
        'color-interpolation-filters': 'sRGB'
    });
    let input = 'SourceGraphic';
    for (const [index, fn] of filter.functions.entries()) {
        let step: SVGElement;
        if (fn.kind === 'blur') {
            if (!fn.value) continue;
            step = element('feGaussianBlur', { stdDeviation: fn.value * scale });
        } else if (fn.kind === 'unitless') {
            // None of the standard functions can restore a zero alpha
            // channel. This pass can legitimately be blank on its first draw.
            if (fn.name === 'opacity' && fn.value === 0) opacity = 0;
            step = svgColorFilter(svgDocument, fn);
        } else if (fn.kind === 'drop-shadow') {
            // Explicit primitives avoid the narrower feDropShadow blur in WebKit.
            // Each shadow uses the *whole* previous result, including earlier shadows.
            const offset = 'offset' + index;
            if (fn.blur) filterElement.appendChild(element('feGaussianBlur', { stdDeviation: fn.blur * scale }));
            filterElement.appendChild(element('feOffset', { dx: fn.x * scale, dy: fn.y * scale, result: offset }));
            filterElement.appendChild(element('feFlood', { 'flood-color': fn.color }));
            filterElement.appendChild(element('feComposite', { in2: offset, operator: 'in' }));
            step = element('feMerge');
            step.appendChild(element('feMergeNode'));
            step.appendChild(element('feMergeNode', { in: input }));
        } else {
            throw new FilterSurfaceError('Filter references need their own SVG pass');
        }
        input = 'step' + index;
        step.setAttribute('result', input);
        filterElement.appendChild(step);
    }
    defs.appendChild(filterElement);
    svg.appendChild(defs);
    svg.appendChild(
        element('image', {
            width: source.width,
            height: source.height,
            href: serializeSurface(source),
            filter: 'url(#composited-filter)'
        })
    );
    return drawSvgSurface(svg, source, opacity, signal, true);
}
