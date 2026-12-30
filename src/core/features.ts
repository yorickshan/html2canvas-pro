/**
 * Runtime feature detection.
 *
 * Probes are lazy and memoized. Test rendering behavior instead of
 * assuming all versions of a browser paint the same way.
 * Image requests use the configured realm directly. Canvas readback
 * permissions do not determine whether SVG images can be drawn.
 */

import { throwIfAborted, waitWithAbort } from './abort-helper';

const probeBox = (): HTMLDivElement => document.createElement('div');

// Keep layout probes isolated from page rules, including ::before and
// ::marker. Connect once and discard the host even if measurement fails.
const testShadowLayout = <T>(fallback: T, measure: (root: ShadowRoot) => T): T => {
    if (typeof document === 'undefined' || !document.body) return fallback;
    const host = probeBox();
    try {
        host.style.cssText =
            'all:initial!important;position:fixed!important;contain:strict!important;visibility:hidden!important;' +
            'inset:0 auto auto 0!important;width:0!important;height:0!important';
        const root = host.attachShadow({ mode: 'closed' });
        document.body.appendChild(host);
        return measure(root);
    } catch {
        return fallback;
    } finally {
        host.remove();
    }
};

// Keep synchronous probes private, including on a readback or context error.
const testPixels = <T>(
    width: number,
    height: number,
    test: (ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement) => T,
    alpha = false
): T | false => {
    if (typeof document === 'undefined') return false;
    const canvas = document.createElement('canvas');
    try {
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d', { alpha });
        return !!ctx && test(ctx, canvas);
    } catch {
        // Some environments block canvas readback.
        return false;
    } finally {
        canvas.width = canvas.height = 0;
    }
};

// The same CSS syntax is used for both Rec. 2020 transfer curves.
// At half intensity, gamma 2.4 gives sRGB 120 and the old curve gives 139.
const testRec2020Gamma = (): boolean => {
    const color = 'color(rec2020 .5 .5 .5)';
    if (typeof CSS === 'undefined' || !CSS.supports?.('color', color)) return false;
    return testPixels(1, 1, (ctx) => {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        return Math.abs(ctx.getImageData(0, 0, 1, 1).data[0]! - 120) <= 1;
    });
};

// Skia interpolates 1/4 of the black pixel across a 2x seam. Core
// Graphics clamps to transparent. Check the opaque control pixel too:
// blank or blocked readback cannot identify the raster backend.
type WebKitRaster = 'skia' | 'core-graphics' | false;
const testWebKitRaster = (): WebKitRaster =>
    testPixels<WebKitRaster>(
        2,
        1,
        (ctx, canvas) => {
            ctx.fillRect(1, 0, 1, 1);
            const pattern = ctx.createPattern(canvas, 'repeat');
            if (!pattern?.setTransform) return false;
            pattern.setTransform({ a: 2, d: 2 });
            ctx.fillStyle = pattern;
            ctx.fillRect(0, 0, 1, 1);
            const { data } = ctx.getImageData(0, 0, 2, 1);
            if (Math.abs(data[3]! - 64) < 4) return 'skia';
            return data[3] === 0 && data[7] === 255 && 'core-graphics';
        },
        true
    );

// On some Gecko backends an identity colour filter rounds translucent
// channels on the way through the filter. At alpha 26/255 the loss of
// one premultiplied byte is about ten levels after unpremultiplication.
const testFilterRounding = (): boolean =>
    testPixels(
        2,
        1,
        (ctx) => {
            ctx.fillStyle = 'rgba(17,34,51,.1)';
            ctx.fillRect(0, 0, 1, 1);
            ctx.filter = 'brightness(1)';
            ctx.fillRect(1, 0, 1, 1);
            const { data } = ctx.getImageData(0, 0, 2, 1);
            return data[3] === data[7] && (data[1] ?? 0) - (data[5] ?? 0) >= 8 && (data[2] ?? 0) - (data[6] ?? 0) >= 8;
        },
        true
    );

// An opaque context can use different subpixel coverage for red and blue.
const testLCDText = (): boolean =>
    testPixels(52, 20, (ctx, canvas) => {
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.fillStyle = '#000';
        ctx.font = '16px sans-serif';
        ctx.fillText('MWAg', 0, 15);
        const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
        for (let i = 0; i < data.length; i += 4) {
            if (Math.abs(data[i]! - data[i + 2]!) > 30) return true;
        }
        return false;
    });

// Early WebKit draws the small symbols in the item font. The oldest
// model also keeps generated counters fixed and omits the closed RTL
// marker's suffix. System symbols can change the selected face, outside
// margin and sideways rotation independently.
interface WebKitDisclosure {
    symbols: 'fixed' | 'text' | 'system';
    outsideGap: boolean;
    clockwise: boolean;
    rtlInheritsFont: boolean;
}

const systemDisclosure: WebKitDisclosure = {
    symbols: 'system',
    outsideGap: false,
    clockwise: false,
    rtlInheritsFont: false
};

const testDisclosure = (): WebKitDisclosure =>
    testShadowLayout<WebKitDisclosure>(systemDisclosure, (root) => {
        const items = ['disclosure-closed', '"◂"', '"◂ "', '"◀ "'].map((type) => {
            const item = root.appendChild(probeBox());
            item.style.cssText =
                'all:initial;display:list-item;visibility:hidden;direction:rtl;font:64px/1 sans-serif;' +
                `width:max-content;white-space:pre;list-style:inside ${type}`;
            item.textContent = 'X';
            return item;
        });
        const outside = root.appendChild(probeBox());
        outside.style.cssText =
            'all:initial;display:list-item;visibility:hidden;writing-mode:vertical-rl;' +
            'font:64px/1 monospace;list-style:outside disclosure-open';
        outside.textContent = 'X';
        const [actual, fixed, text, inherited] = items.map((item) => item.getBoundingClientRect().width);
        if (!actual || fixed === text || text === inherited) return systemDisclosure;
        if (actual === fixed || actual === text) {
            return {
                symbols: actual === fixed ? 'fixed' : 'text',
                outsideGap: true,
                clockwise: true,
                rtlInheritsFont: false
            };
        }
        // Inline markers report auto and turn with the line. A separate
        // marker box reports a used width and paints clockwise.
        const clockwise = getComputedStyle(items[0]!, '::marker').width.endsWith('px');
        return {
            symbols: 'system',
            outsideGap: parseFloat(getComputedStyle(outside, '::marker').marginInlineEnd) > 0,
            clockwise,
            rtlInheritsFont: clockwise && actual === inherited
        };
    });

// Early WebKit reports the authored ::marker content even when it
// paints the original glyph. It can also lay out an outside marker
// inside a standalone <li>. Compare both advances in one layout.
const testWebKitMarkers = () =>
    testShadowLayout({ content: false, standaloneInside: false }, (root) => {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync('div:last-child::marker { content: "MMMMMMMM" }');
        root.adoptedStyleSheets = [sheet];
        const plain = root.appendChild(probeBox());
        plain.style.cssText =
            'all:initial;visibility:hidden;display:list-item;list-style:inside disclosure-closed;' +
            'font:16px monospace;width:max-content;white-space:pre';
        plain.textContent = 'X';
        const standalone = root.appendChild(document.createElement('li'));
        standalone.style.cssText = plain.style.cssText;
        standalone.style.listStylePosition = 'outside';
        standalone.textContent = 'X';
        const custom = root.appendChild(plain.cloneNode(true) as HTMLElement);
        const width = plain.offsetWidth;
        return { content: custom.offsetWidth > width, standaloneInside: width > 0 && standalone.offsetWidth === width };
    });

// A font-sized marker leaves room for the letter. WebKit's other
// sizing model fills the line and paints image-set() at decoded size.
const testFontSizedMarkers = (): boolean => {
    if (!document.body) return false;
    const item = probeBox();
    item.style.cssText =
        'all:initial;position:fixed;top:0;left:0;visibility:hidden;overflow:hidden;width:100px;max-height:64px;' +
        'display:list-item;font:20px/32px sans-serif;list-style:inside linear-gradient(red,red)';
    item.textContent = 'X';
    document.body.appendChild(item);
    try {
        return item.offsetHeight === 32;
    } finally {
        item.remove();
    }
};

// A one-pixel change of line-height normally moves text by half a pixel.
// Some engines round the half-leading down before painting controls.
const testLineBoxSnapping = (): boolean => {
    if (!document.body) return false;
    const range = document.createRange();
    const probe = probeBox();
    probe.style.cssText = 'all:initial;position:fixed;visibility:hidden;top:0;left:0;width:100px';
    const lines = [32, 33].map((height) => {
        const line = probeBox();
        line.style.cssText = `all:initial;display:block;font:16px/${height}px sans-serif`;
        line.textContent = 'Mg';
        return probe.appendChild(line);
    });
    document.body.appendChild(probe);
    try {
        const tops = lines.map((line) => {
            range.selectNodeContents(line);
            return range.getBoundingClientRect().top;
        });
        const advance = tops[1]! - tops[0]!;
        return advance === 32 || advance === 33;
    } finally {
        probe.remove();
    }
};

export const createForeignObjectSVG = (
    width: number,
    height: number,
    x: number,
    y: number,
    node: Node
): SVGSVGElement => {
    const ownerDocument = node.ownerDocument ?? document;
    const xmlns = 'http://www.w3.org/2000/svg';
    const svg = ownerDocument.createElementNS(xmlns, 'svg');
    const foreignObject = ownerDocument.createElementNS(xmlns, 'foreignObject');
    svg.setAttributeNS(null, 'width', width.toString());
    svg.setAttributeNS(null, 'height', height.toString());

    foreignObject.setAttributeNS(null, 'width', '100%');
    foreignObject.setAttributeNS(null, 'height', '100%');
    foreignObject.setAttributeNS(null, 'x', x.toString());
    foreignObject.setAttributeNS(null, 'y', y.toString());
    foreignObject.setAttributeNS(null, 'externalResourcesRequired', 'true');
    svg.appendChild(foreignObject);

    foreignObject.appendChild(node);

    return svg;
};

export const serializedSvgUrl = (svg: Node): string =>
    `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(svg))}`;

export const loadSerializedSVG = async (
    svg: Node,
    signal?: AbortSignal,
    preload?: readonly string[]
): Promise<HTMLImageElement> => {
    throwIfAborted(signal);
    // Snapshot synchronously. The caller restores the original DOM
    // immediately, before any nested decoders can settle.
    const url = serializedSvgUrl(svg);
    const img = new Image();
    const nested = preload?.map(() => new Image());
    try {
        if (nested && preload) {
            // Gecko can finish loading an outer SVG before the first
            // paint of its nested SVG images. One broken image should
            // neither block the normal load nor release other decoders.
            const ready = nested.map(async (item, index) => {
                try {
                    item.src = preload[index]!;
                    await item.decode();
                } catch {
                    // Fall back to normal loading for this image.
                }
            });
            await waitWithAbort(Promise.all(ready), signal);
            throwIfAborted(signal);
        }
        const loaded = new Promise<HTMLImageElement>((resolve, reject) => {
            img.onload = () => resolve(img);
            img.onerror = reject;
            img.src = url;
        });
        return await waitWithAbort(loaded, signal);
    } catch (error) {
        img.removeAttribute('src');
        throw error;
    } finally {
        img.onload = img.onerror = null;
        nested?.forEach((image) => image.removeAttribute('src'));
    }
};

// WebKit has reported the laid-out rectangle, the density-adjusted
// dimensions and the decoded viewport for the same responsive image.
// An 8x4 candidate at 2x identifies layout sizing without a readback.
// When both widths are 4, inspect a pixel beyond the 4px object edge.
export type WebKitImageSizing = 'layout' | 'density' | 'decoded';

interface WebKitSizing {
    objectFit: WebKitImageSizing;
    percentageViewport: boolean | undefined;
    fractional?: boolean;
}

const testWebKitImageSizing = async (): Promise<WebKitSizing | undefined> => {
    if (typeof document === 'undefined') return;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 250);
    let known: WebKitSizing | undefined;
    let candidate: HTMLImageElement | undefined;
    let rendered: HTMLImageElement | undefined;
    let canvas: HTMLCanvasElement | undefined;
    try {
        const xml = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="4"><rect width="8" height="4"/></svg>';
        candidate = new Image();
        candidate.srcset = `data:image/svg+xml,${encodeURIComponent(xml)} 2x`;
        await waitWithAbort(candidate.decode(), controller.signal);
        if (candidate.width === 8 && candidate.naturalWidth === 8)
            return { objectFit: 'layout', percentageViewport: false, fractional: true };
        if (candidate.naturalWidth !== 4) return;
        if (candidate.width === 8) known = { objectFit: 'density', percentageViewport: false };
        else if (candidate.width !== 4) return;

        const box = probeBox();
        box.style.cssText = 'width:8px;height:8px';
        if (known) {
            // The upper image determined object-fit. Test whether a quarter
            // pixel is clamped, with a one-pixel control at the bottom.
            const source = `url("data:image/svg+xml,${encodeURIComponent(xml)}")`;
            box.style.background = `${source} 0 4px/8px .25px no-repeat,${source} 0 7px/8px 1px no-repeat`;
        } else {
            // A 2px offset doubles when the 50% root establishes its own viewport.
            const tile =
                '<svg xmlns="http://www.w3.org/2000/svg" width="50%" height="50%"><rect x="2" width="2" height="100%"/></svg>';
            box.style.background = `url("data:image/svg+xml,${encodeURIComponent(tile)}") 0 4px/8px 4px no-repeat`;
        }
        candidate.style.cssText = 'display:block;width:8px;height:4px;object-fit:none;object-position:0 0';
        box.appendChild(candidate);
        rendered = await loadSerializedSVG(createForeignObjectSVG(8, 8, 0, 0, box), controller.signal);
        canvas = document.createElement('canvas');
        canvas.width = canvas.height = 8;
        const ctx = canvas.getContext('2d');
        if (!ctx) return known;
        ctx.drawImage(rendered, 0, 0);
        const { data } = ctx.getImageData(0, 0, 8, 8);
        const alpha = (x: number, y: number) => data[(8 * y + x) * 4 + 3];
        if (known) {
            if (alpha(2, 7) === 255) known.fractional = alpha(2, 4) === 0;
            return known;
        }
        if (alpha(0, 0) !== 255) return;
        const edge = alpha(6, 0);
        if (edge !== 0 && edge !== 255) return;
        const left = alpha(2, 4);
        const right = alpha(6, 4);
        return {
            objectFit: edge ? 'decoded' : 'density',
            fractional: false,
            percentageViewport: left === 0 && right === 255 ? true : left === 255 && right === 0 ? false : undefined
        };
    } catch {
        // Keep the DOM result when data images or readback are blocked.
        return known;
    } finally {
        clearTimeout(timeout);
        candidate?.removeAttribute('srcset');
        rendered?.removeAttribute('src');
        if (canvas) canvas.width = canvas.height = 0;
    }
};

// Gecko can either sample across each repeated bitmap edge or clamp
// enlarged tiles first. A CanvasPattern alone cannot distinguish them.
// Scale a transparent/black pixel pair in a CSS background. The first
// pixel has 1/4 coverage with wraparound and zero coverage with clamping.
const testTileEdges = async (): Promise<boolean | undefined> => {
    if (typeof document === 'undefined') return;
    const canvas = document.createElement('canvas');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 1000);
    let image: HTMLImageElement | undefined;
    try {
        canvas.width = 2;
        canvas.height = 1;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.fillRect(1, 0, 1, 1);
        const tile = probeBox();
        tile.style.cssText = `width:100%;height:100%;background:url("${canvas.toDataURL()}") 0 0/4px 2px repeat`;
        image = await loadSerializedSVG(createForeignObjectSVG(32, 2, 0, 0, tile), controller.signal);
        ctx.clearRect(0, 0, 2, 1);
        ctx.drawImage(image, 0, 0);
        // Both samplers cover the second pixel. A blank SVG or blocked
        // readback cannot establish which sampling grid to use.
        const { data } = ctx.getImageData(0, 0, 2, 1);
        if (Math.abs(data[7]! - 64) < 4) {
            if (data[3] === 0) return false;
            if (Math.abs(data[3]! - 64) < 4) return true;
        }
    } catch {
        return;
    } finally {
        clearTimeout(timeout);
        image?.removeAttribute('src');
        canvas.width = canvas.height = 0;
    }
};

// Some Canvas implementations rasterize a fractional hard-shadow offset
// as one opaque pixel. Others distribute coverage over two adjacent pixels.
const testShadowSnapping = (): boolean =>
    testPixels(
        4,
        1,
        (ctx) => {
            ctx.shadowColor = '#000';
            ctx.shadowOffsetX = 2.5;
            ctx.fillRect(0, 0, 1, 1);
            const { data } = ctx.getImageData(2, 0, 2, 1);
            return (data[3] === 0 && data[7] === 255) || (data[3] === 255 && data[7] === 0);
        },
        true
    );

// Earlier query containers implied layout containment. Older WebKit
// filters did not capture positioned descendants. Both properties can
// parse identically on either side of these changes. A static parent
// becomes offsetParent only when it actually establishes the block.
const testContainingBlocks = () => {
    const fallback = { size: false, filter: true };
    return testShadowLayout(fallback, (root) => {
        const probe = (rule: string) => {
            const parent = root.appendChild(probeBox());
            parent.style.cssText = rule;
            const child = parent.appendChild(probeBox());
            child.style.position = 'absolute';
            return child;
        };
        const size = probe('container-type:inline-size');
        const filter = probe('filter:blur(0px)');
        if (!size.offsetParent || !filter.offsetParent) return fallback;
        return { size: size.offsetParent === size.parentNode, filter: filter.offsetParent === filter.parentNode };
    });
};

// Some engines paint equal-z-index flex/grid layers in DOM order even
// though regular items honor CSS order. Probe only for reordered layers.
const testLayerOrder = (): boolean => {
    if (typeof document === 'undefined' || !document.body || !document.elementsFromPoint) return true;
    const grid = probeBox();
    const first = probeBox();
    const last = probeBox();
    grid.style.cssText =
        'all:initial;position:fixed;display:grid;inset:0 auto auto 0;width:2px;height:2px;opacity:0;contain:strict';
    first.style.cssText = last.style.cssText = 'all:initial;display:block;grid-area:1/1;width:2px;height:2px;z-index:1';
    first.style.order = '1';
    grid.append(first, last);
    document.body.appendChild(grid);
    try {
        const hits = document.elementsFromPoint(1, 1);
        return hits.indexOf(last) < 0 || hits.indexOf(first) <= hits.indexOf(last);
    } finally {
        grid.remove();
    }
};

// Keep the probe name and the cache key together. A pending Promise is
// cached like any other value. A probe that throws can be retried.
const lazyFeatures = <T extends Record<string, () => unknown>>(probes: T) => {
    const features = {} as { readonly [K in keyof T]: ReturnType<T[K]> };
    for (const [key, probe] of Object.entries(probes)) {
        Object.defineProperty(features, key, {
            configurable: true,
            enumerable: true,
            get() {
                const value = probe();
                Object.defineProperty(features, key, { value });
                return value;
            }
        });
    }
    return features;
};

// Older engines return zoom-local CSS pixels from both Element and Range.
// Measure a child against its parent so page zoom cancels out. Engines with
// currentCSSZoom already expose scaled CSSOM rectangles.
const unscaledZoomRects = (): boolean => {
    if (
        typeof document === 'undefined' ||
        !document.body ||
        'currentCSSZoom' in document.documentElement ||
        typeof CSS === 'undefined' ||
        !CSS.supports?.('zoom', '2')
    )
        return false;
    const host = probeBox();
    const child = host.appendChild(probeBox());
    const box = 'all:initial!important;display:block!important;width:4px!important;visibility:hidden!important;';
    host.style.cssText = box + 'position:fixed!important;contain:strict!important';
    child.style.cssText = box + 'zoom:2!important';
    try {
        document.body.appendChild(host);
        const width = host.getBoundingClientRect().width;
        return width > 0 && child.getBoundingClientRect().width === width;
    } finally {
        host.remove();
    }
};

// Blink changed the default table border and the colour algorithm
// for relief borders together. Read that UA rule without taking space
// or depending on a particular browser version or author stylesheet.
const grayTableBorder = (): boolean => {
    if (typeof document === 'undefined' || !document.body) return false;
    const table = document.createElement('table');
    try {
        table.style.cssText =
            'all:revert!important;display:none!important;color:rgb(12,34,56)!important;forced-color-adjust:none!important';
        document.body.appendChild(table);
        return getComputedStyle(table).borderTopColor === 'rgb(128, 128, 128)';
    } catch {
        return false;
    } finally {
        table.remove();
    }
};

// CSSOM does not expose Blink's sampled source rectangle, fitted SVG
// viewport, backdrop root or background scroll origin. Query only
// when painting content affected by these differences.
// Use current behaviour for an unrecognized major version.
const blinkVersion = (): number =>
    typeof navigator === 'undefined'
        ? NaN
        : Number(/\b(?:(?:Headless)?Chrome|Chromium)\/(\d+)\./.exec(navigator.userAgent)?.[1]);

export const FEATURES = /* @__PURE__ */ lazyFeatures({
    CONTAINING_BLOCKS: testContainingBlocks,
    GRAY_TABLE_BORDER: grayTableBorder,
    SNAPS_BACKGROUND_SOURCE(): boolean {
        // Only consulted for a Blink no-repeat bitmap. BackgroundImageGeometry
        // used the aligned area for both source and destination until M122.
        // CSSOM exposes the percentage, not the sampled source rectangle.
        return blinkVersion() < 122;
    },
    SVG_OBJECT_SIZE(): 'decoded' | 'density' | 'natural' {
        // M134 switched from the decoded viewport to natural dimensions.
        // In that release scale-down applied the srcset density twice.
        const version = blinkVersion();
        return version < 134 ? 'decoded' : version === 134 ? 'density' : 'natural';
    },
    BACKDROP_ROOTS(): { blendHint: boolean; clipPath: boolean; maskHint: boolean; aliases: boolean } {
        // The computed declarations stayed the same when Blink added
        // compositing reasons for clip-path/blend hints, then actual
        // clips (crbug.com/40947850), then mask hints and their aliases.
        const version = blinkVersion() || Infinity;
        return {
            blendHint: version >= 138,
            clipPath: version >= 142,
            maskHint: version >= 146,
            aliases: version >= 148
        };
    },
    SIGNED_LOCAL_SCROLL(): boolean {
        // crbug.com/416697801. M147 switched AdjustRectForScrolledContent
        // from a signed offset to a scroll position.
        return blinkVersion() < 147;
    },
    UNSCALED_ZOOM_RECTS: unscaledZoomRects,
    GECKO_DEFAULT_ACCENT(): number {
        // Gecko can expose the same CSS AccentColor on both platforms,
        // even when the native Mac theme paints a different blue. Preserve
        // the previous fallback if feature detection isn't available.
        const standard = typeof CSS !== 'undefined' && CSS.supports?.('-moz-osx-font-smoothing', 'grayscale') === false;
        return standard ? 0x0060dfff : 0x007affff;
    },
    GECKO_FILTER_ROUNDING(): boolean {
        return FEATURES.CSS_PAINT_MODEL === 'gecko' && testFilterRounding();
    },
    WEBKIT_RASTER(): WebKitRaster {
        return FEATURES.CSS_PAINT_MODEL === 'webkit' && testWebKitRaster();
    },
    WEBKIT_SKIA(): boolean {
        return FEATURES.WEBKIT_RASTER === 'skia';
    },
    WEBKIT_GRADIENT_DITHER(): boolean {
        if (FEATURES.WEBKIT_RASTER !== 'core-graphics') return false;
        // Some Core Graphics backends dither even the fully opaque
        // half of a hard stop on accelerated canvases. Check opaque
        // interiors only, away from the transparent edge.
        return testPixels(
            32,
            8,
            (ctx) => {
                const ramp = ctx.createLinearGradient(0, 4, 32, 4);
                ramp.addColorStop(0.5, 'black');
                ramp.addColorStop(0.5, 'transparent');
                ctx.fillStyle = ramp;
                ctx.fillRect(0, 0, 32, 8);
                const { data } = ctx.getImageData(0, 0, 15, 8);
                let dithered = false;
                for (let i = 3; i < data.length; i += 4) {
                    if (data[i] === 254) dithered = true;
                    else if (data[i] !== 255) return false;
                }
                return dithered;
            },
            true
        );
    },
    WEBKIT_SINGLE_HIGHLIGHT(): boolean {
        // WebKit 268265@main changed very dark relief borders in Safari 17.2.
        // CSSOM exposes only the base colour. An embedded iOS view can omit
        // Version/. Keep the current algorithm for unrecognised releases.
        return (
            typeof navigator !== 'undefined' &&
            /\bVersion\/17\.[01]\b|\bCPU (?:iPhone )?OS 17_[01](?:_|\b)/.test(navigator.userAgent)
        );
    },
    ADWAITA_CONTROLS(): boolean {
        // A graphics backend alone does not identify the widget palette.
        return (
            FEATURES.WEBKIT_SKIA &&
            typeof CSS !== 'undefined' &&
            CSS.supports?.('color', '-webkit-control-background') === false
        );
    },
    WEBKIT_VECTOR_CONTROLS(): boolean {
        // The desktop cell theme caps a native search field at its
        // intrinsic height. Vector controls accept the CSS height.
        if (
            FEATURES.CSS_PAINT_MODEL !== 'webkit' ||
            FEATURES.ADWAITA_CONTROLS ||
            typeof document === 'undefined' ||
            !document.body ||
            !document.defaultView?.matchMedia?.('(pointer:fine)').matches
        )
            return false;
        return testShadowLayout(false, (root) => {
            const field = document.createElement('input');
            field.type = 'search';
            field.style.height = '32px';
            root.appendChild(field);
            return field.offsetHeight === 32;
        });
    },
    WEBKIT_IMAGE_SIZING: testWebKitImageSizing,
    SAMPLES_ACROSS_TILES: testTileEdges,
    SRGB_GRADIENT_DEFAULT(): boolean {
        // Firefox 125 and 126 accept modern colors but mix them in sRGB.
        // Only override the default if the gradient syntax is rejected.
        return (
            typeof CSS !== 'undefined' &&
            CSS.supports?.('background-image', 'linear-gradient(in oklab, red, blue)') === false
        );
    },
    REC2020_GAMMA_24: testRec2020Gamma,
    SUPPORT_LCD_TEXT: testLCDText,
    // Blink's CoreGraphics font path gives antialiased CSS text and
    // geometricPrecision the same hinting. Other platforms differ.
    MAC_FONT_SMOOTHING(): boolean {
        return (
            typeof navigator !== 'undefined' && /^Mac/.test(navigator.platform) && FEATURES.CSS_PAINT_MODEL === 'blink'
        );
    },
    // CSSOM does not expose used colours for relief borders or automatic
    // decoration metrics. Only check style support when painting needs it.
    CSS_PAINT_MODEL(): 'gecko' | 'webkit' | 'blink' {
        return typeof CSS !== 'undefined' && CSS.supports?.('-moz-appearance', 'none')
            ? 'gecko'
            : typeof CSS !== 'undefined' && CSS.supports?.('-webkit-hyphens', 'auto')
              ? 'webkit'
              : 'blink';
    },
    WEBKIT_DISCLOSURE: testDisclosure,
    WEBKIT_MARKERS: testWebKitMarkers,
    FONT_SIZED_MARKERS: testFontSizedMarkers,
    SNAPS_LINE_BOXES: testLineBoxSnapping,
    SUPPORT_LAYER_ORDER: testLayerOrder,
    SNAPS_SHADOW_OFFSETS: testShadowSnapping
});
