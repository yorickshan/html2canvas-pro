import { describe, it, expect, vi, afterEach } from 'vitest';
import { waitWithAbort } from '../abort-helper';
import { FEATURES, createForeignObjectSVG, loadSerializedSVG } from '../features';
import { isBlink, isGecko, isWebKit, paintModel } from '../paint-model';

describe('createForeignObjectSVG', () => {
    it('creates the SVG in the source document', () => {
        const doc = document.implementation.createHTMLDocument('other');
        const element = doc.createElement('div');
        const svg = createForeignObjectSVG(10, 20, 0, 0, element);
        expect(svg.ownerDocument).toBe(doc);
        expect(element.ownerDocument).toBe(doc);
    });

    it('returns an SVG element with a foreignObject child', () => {
        const div = document.createElement('div');
        const result = createForeignObjectSVG(100, 50, 0, 0, div);
        expect(result).toBeDefined();
        expect(result.tagName).toBe('svg');
        expect(result.namespaceURI).toBe('http://www.w3.org/2000/svg');
        expect(result.childNodes.length).toBeGreaterThan(0);
        expect(result.childNodes[0]?.nodeName).toBe('foreignObject');
    });
});

describe('loadSerializedSVG', () => {
    afterEach(() => vi.unstubAllGlobals());

    it.each(['load', 'error', 'abort'])('detaches the foreignObject image on %s', async (outcome) => {
        const img = document.createElement('img');
        vi.stubGlobal(
            'Image',
            class {
                constructor() {
                    return img;
                }
            }
        );
        const controller = new AbortController();
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        const loaded = loadSerializedSVG(svg, controller.signal);
        expect(img.src).toContain('data:image/svg+xml');
        if (outcome === 'abort') {
            controller.abort();
            // A late load must not win the race with cancellation.
            img.dispatchEvent(new Event('load'));
            await expect(loaded).rejects.toMatchObject({ name: 'AbortError' });
        } else {
            img.dispatchEvent(new Event(outcome));
            if (outcome === 'load') await expect(loaded).resolves.toBe(img);
            else await expect(loaded).rejects.toBeDefined();
        }
        expect(img.onload).toBeNull();
        expect(img.onerror).toBeNull();
        expect(img.hasAttribute('src')).toBe(outcome === 'load');
    });

    it.each(['abort', 'load', 'error', 'mixed'])('releases nested SVG decoders on %s', async (outcome) => {
        const images: HTMLImageElement[] = [];
        const pending: (() => void)[] = [];
        vi.stubGlobal(
            'Image',
            class {
                constructor() {
                    const image = document.createElement('img');
                    images.push(image);
                    image.decode = () =>
                        new Promise<void>((ok, fail) =>
                            pending.push(() =>
                                outcome === 'error' || (outcome === 'mixed' && image === images[1])
                                    ? fail(new Error('bad image'))
                                    : ok()
                            )
                        );
                    return image;
                }
            }
        );
        const ctl = new AbortController();
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('width', '25');
        const result = loadSerializedSVG(svg, ctl.signal, ['data:image/svg+xml,first', 'data:image/svg+xml,second']);
        const settled = result.catch((error) => error);
        svg.removeAttribute('width');
        expect(pending).toHaveLength(2);
        if (outcome === 'abort') {
            ctl.abort();
            await expect(settled).resolves.toMatchObject({ name: 'AbortError' });
            expect(images.every((i) => !i.hasAttribute('src'))).toBe(true);
        }
        if (outcome === 'mixed') {
            pending.shift()!();
            await new Promise((resolve) => setTimeout(resolve, 0));
            // A bad image must not release the other decoder or start the outer load.
            expect(images[0]!.hasAttribute('src')).toBe(false);
            expect(images[2]!.hasAttribute('src')).toBe(true);
        }
        for (const resume of pending) resume();
        if (outcome !== 'abort') {
            await vi.waitFor(() =>
                expect(images.some((i) => decodeURIComponent(i.src).includes('width="25"'))).toBe(true)
            );
            const outer = images.find((i) => decodeURIComponent(i.src).includes('width="25"'))!;
            outer.dispatchEvent(new Event('load'));
            expect(await result).toBe(outer);
            expect(images.filter((i) => i.hasAttribute('src'))).toEqual([outer]);
        }
        expect(images.every((i) => !i.onload && !i.onerror)).toBe(true);
    });

    it('returns a Promise', () => {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
        const result = loadSerializedSVG(svg);
        expect(result).toBeInstanceOf(Promise);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Detection path coverage
//
// Each FEATURES getter memoizes itself with Object.defineProperty on first
// access, so the descriptors below are captured at module load (before any
// test runs) to allow re-running each detection under different mocks.
// ─────────────────────────────────────────────────────────────────────────────

const FEATURE_KEYS = [
    'CONTAINING_BLOCKS',
    'GRAY_TABLE_BORDER',
    'BACKDROP_ROOTS',
    'SNAPS_BACKGROUND_SOURCE',
    'SIGNED_LOCAL_SCROLL',
    'SVG_OBJECT_SIZE',
    'UNSCALED_ZOOM_RECTS',
    'CSS_PAINT_MODEL',
    'GECKO_DEFAULT_ACCENT',
    'GECKO_FILTER_ROUNDING',
    'SRGB_GRADIENT_DEFAULT',
    'ADWAITA_CONTROLS',
    'WEBKIT_VECTOR_CONTROLS',
    'WEBKIT_RASTER',
    'WEBKIT_GRADIENT_DITHER',
    'WEBKIT_SKIA',
    'WEBKIT_SINGLE_HIGHLIGHT',
    'WEBKIT_IMAGE_SIZING',
    'WEBKIT_DISCLOSURE',
    'WEBKIT_MARKERS',
    'FONT_SIZED_MARKERS',
    'SAMPLES_ACROSS_TILES',
    'REC2020_GAMMA_24',
    'SUPPORT_LCD_TEXT',
    'MAC_FONT_SMOOTHING',
    'SUPPORT_LAYER_ORDER',
    'SNAPS_SHADOW_OFFSETS',
    'SNAPS_LINE_BOXES'
] as const;

type FeatureKey = (typeof FEATURE_KEYS)[number];

const originalDescriptors = FEATURE_KEYS.reduce(
    (acc, key) => {
        acc[key] = Object.getOwnPropertyDescriptor(FEATURES, key) as PropertyDescriptor;
        return acc;
    },
    {} as Record<FeatureKey, PropertyDescriptor>
);

/** Re-install the original getter so the next access re-runs the detection. */
const restoreFeature = (key: FeatureKey): void => {
    Object.defineProperty(FEATURES, key, originalDescriptors[key]);
};

describe('FEATURES detection paths', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it('leaves a failed probe lazy and caches only its first successful result', () => {
        const key = 'SNAPS_BACKGROUND_SOURCE';
        restoreFeature(key);
        const readAgent = vi
            .fn()
            .mockImplementationOnce(() => {
                throw new Error('unavailable');
            })
            .mockReturnValue('Chrome/120.0.0.0');
        vi.stubGlobal('navigator', {
            get userAgent() {
                return readAgent();
            }
        });
        try {
            expect(Object.keys(FEATURES).sort()).toEqual([...FEATURE_KEYS].sort());
            expect(readAgent).not.toHaveBeenCalled();
            expect(() => FEATURES[key]).toThrow('unavailable');
            expect(Object.getOwnPropertyDescriptor(FEATURES, key)?.get).toBe(originalDescriptors[key].get);
            expect(FEATURES[key]).toBe(true);
            expect(FEATURES[key]).toBe(true);
            expect(readAgent).toHaveBeenCalledTimes(2);
            expect(Object.getOwnPropertyDescriptor(FEATURES, key)).toEqual({
                configurable: true,
                enumerable: true,
                writable: false,
                value: true
            });
        } finally {
            restoreFeature(key);
        }
    });

    it.each([
        [[28, 28, 42, 66], 'fixed'],
        [[42, 28, 42, 66], 'text'],
        [[66, 28, 42, 66], 'system'],
        [[0, 0, 0, 0], 'system'],
        [[42, 42, 42, 66], 'system'],
        [[42, 28, 42, 42], 'system'],
        [[34, 28, 42, 66], 'system']
    ] as const)('compares RTL disclosure advances once for %j', (widths, style) => {
        restoreFeature('WEBKIT_DISCLOSURE');
        const count = document.body.childElementCount;
        vi.spyOn(window, 'getComputedStyle').mockReturnValue({
            width: 'auto',
            marginInlineEnd: '0px'
        } as CSSStyleDeclaration);
        let index = 0;
        const read = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            expect(this.isConnected).toBe(true);
            expect(this.getRootNode()).toBeInstanceOf(ShadowRoot);
            expect(this.parentNode?.childNodes.length).toBe(5);
            return new DOMRect(0, 0, widths[index++], 64);
        });
        try {
            expect(FEATURES.WEBKIT_DISCLOSURE.symbols).toBe(style);
            expect(FEATURES.WEBKIT_DISCLOSURE.symbols).toBe(style);
            expect(read).toHaveBeenCalledTimes(4);
            expect(document.body.childElementCount).toBe(count);
        } finally {
            restoreFeature('WEBKIT_DISCLOSURE');
        }
    });

    it.each([
        ['auto', '0px', 66, false, false, false],
        ['34px', '9px', 34, true, true, false],
        ['34px', '0px', 34, true, false, false],
        ['66px', '0px', 66, true, false, true]
    ] as const)(
        'distinguishes system marker layouts (%s, %s, %i)',
        (width, margin, actual, clockwise, outsideGap, rtlInheritsFont) => {
            restoreFeature('WEBKIT_DISCLOSURE');
            const widths = [actual, 28, 42, 66];
            let n = 0;
            vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(
                () => new DOMRect(0, 0, widths[n++], 64)
            );
            const read = vi.spyOn(window, 'getComputedStyle').mockImplementation((item, pseudo) => {
                expect(pseudo).toBe('::marker');
                expect(item.isConnected).toBe(true);
                const style = (item as HTMLElement).style;
                return {
                    width: style.direction === 'rtl' ? width : 'auto',
                    marginInlineEnd: style.writingMode === 'vertical-rl' ? margin : '0px'
                } as CSSStyleDeclaration;
            });
            try {
                expect(FEATURES.WEBKIT_DISCLOSURE).toEqual({
                    symbols: 'system',
                    clockwise,
                    outsideGap,
                    rtlInheritsFont
                });
                expect(read).toHaveBeenCalledTimes(2);
            } finally {
                restoreFeature('WEBKIT_DISCLOSURE');
            }
        }
    );

    it('removes the disclosure probe when measurement is blocked', () => {
        restoreFeature('WEBKIT_DISCLOSURE');
        const count = document.body.childElementCount;
        vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(() => {
            throw new Error('blocked');
        });
        try {
            expect(FEATURES.WEBKIT_DISCLOSURE.symbols).toBe('system');
            expect(document.body.childElementCount).toBe(count);
        } finally {
            restoreFeature('WEBKIT_DISCLOSURE');
        }
    });

    it.each([
        [true, false],
        [false, true],
        [false, false],
        [true, true]
    ])('checks marker content (%s) and standalone position (%s) in one layout', (supported, standaloneInside) => {
        restoreFeature('WEBKIT_MARKERS');
        restoreFeature('CSS_PAINT_MODEL');
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const count = document.body.childElementCount;
        const read = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (
            this: HTMLElement
        ) {
            expect(this.isConnected).toBe(true);
            expect(this.getRootNode()).toBeInstanceOf(ShadowRoot);
            if (this.tagName === 'LI') return standaloneInside ? 32 : 16;
            return supported && this.previousElementSibling ? 144 : 32;
        });
        try {
            const observed = FEATURES.WEBKIT_MARKERS;
            expect(observed).toEqual({ content: supported, standaloneInside });
            expect(FEATURES.WEBKIT_MARKERS).toBe(observed);
            expect(read).toHaveBeenCalledTimes(3);
            expect(document.body.childElementCount).toBe(count);
        } finally {
            restoreFeature('WEBKIT_MARKERS');
        }
    });

    it.each([
        [32, true],
        [64, false],
        [0, false]
    ] as const)('measures an inside gradient marker once (height %i)', (height, small) => {
        restoreFeature('FONT_SIZED_MARKERS');
        const count = document.body.childElementCount;
        const read = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
            this: HTMLElement
        ) {
            expect(this.isConnected).toBe(true);
            expect(this.style.display).toBe('list-item');
            return height;
        });
        try {
            expect(FEATURES.FONT_SIZED_MARKERS).toBe(small);
            expect(FEATURES.FONT_SIZED_MARKERS).toBe(small);
            expect(read).toHaveBeenCalledOnce();
            expect(document.body.childElementCount).toBe(count);
        } finally {
            restoreFeature('FONT_SIZED_MARKERS');
        }
    });

    it.each(['gray', 'current', 'error', 'bodyless'])(
        'checks the UA table colour once without leaving a node (%s)',
        (mode) => {
            restoreFeature('GRAY_TABLE_BORDER');
            const body = document.body;
            const initial = body.childElementCount;
            const computed = vi.fn((table: Element) => {
                if (mode === 'error') throw new Error('styles unavailable');
                return { borderTopColor: mode === 'gray' ? 'rgb(128, 128, 128)' : (table as HTMLElement).style.color };
            });
            vi.stubGlobal('getComputedStyle', computed);
            if (mode === 'bodyless') vi.spyOn(document, 'body', 'get').mockReturnValue(null!);
            try {
                expect(FEATURES.GRAY_TABLE_BORDER).toBe(mode === 'gray');
                expect(FEATURES.GRAY_TABLE_BORDER).toBe(mode === 'gray');
                expect(computed).toHaveBeenCalledTimes(mode === 'bodyless' ? 0 : 1);
                expect(body.childElementCount).toBe(initial);
                if (mode !== 'bodyless') {
                    const probe = computed.mock.calls[0]![0] as HTMLTableElement;
                    expect(probe.tagName).toBe('TABLE');
                    expect(probe.style.display).toBe('none');
                    expect(probe.isConnected).toBe(false);
                }
            } finally {
                restoreFeature('GRAY_TABLE_BORDER');
            }
        }
    );

    it.each(['native', 'scaled', 'unscaled', 'error'])('measures zoom rectangles once (%s)', (mode) => {
        restoreFeature('UNSCALED_ZOOM_RECTS');
        const root = document.documentElement;
        const initial = document.body.childElementCount;
        if (mode === 'native') Object.defineProperty(root, 'currentCSSZoom', { value: 1, configurable: true });
        vi.stubGlobal('CSS', { supports: () => true });
        const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
            if (mode === 'error') throw new Error('no measurement');
            return new DOMRect(0, 0, mode === 'scaled' && this.parentElement !== document.body ? 8 : 4, 1);
        });
        try {
            if (mode === 'error') expect(() => FEATURES.UNSCALED_ZOOM_RECTS).toThrow('no measurement');
            else {
                expect(FEATURES.UNSCALED_ZOOM_RECTS).toBe(mode === 'unscaled');
                expect(FEATURES.UNSCALED_ZOOM_RECTS).toBe(mode === 'unscaled');
                expect(rect).toHaveBeenCalledTimes(mode === 'native' ? 0 : 2);
            }
            expect(document.body.childElementCount).toBe(initial);
        } finally {
            if (mode === 'native') Reflect.deleteProperty(root, 'currentCSSZoom');
            restoreFeature('UNSCALED_ZOOM_RECTS');
        }
    });

    it.each([undefined, 'Chromium/148.0.0.0', 'CriOS/120.0'])('uses current backdrop isolation for %s', (userAgent) => {
        restoreFeature('BACKDROP_ROOTS');
        vi.stubGlobal('navigator', userAgent ? { userAgent } : undefined);
        try {
            const roots = FEATURES.BACKDROP_ROOTS;
            expect(roots).toEqual({ blendHint: true, clipPath: true, maskHint: true, aliases: true });
            vi.stubGlobal('navigator', { userAgent: 'Chrome/120.0.0.0' });
            expect(FEATURES.BACKDROP_ROOTS).toBe(roots);
        } finally {
            restoreFeature('BACKDROP_ROOTS');
        }
    });

    it.each([
        ['SNAPS_BACKGROUND_SOURCE', 'Chrome/120.0.0.0', true],
        ['SNAPS_BACKGROUND_SOURCE', 'HeadlessChrome/120.0.6099.109', true],
        ['SNAPS_BACKGROUND_SOURCE', 'Chrome/121.0.0.0 Safari/537.36 Edg/121.0.0.0', true],
        ['SNAPS_BACKGROUND_SOURCE', 'Chromium/121.0.0.0', true],
        ['SNAPS_BACKGROUND_SOURCE', 'Chrome/122.0.0.0', false],
        ['SNAPS_BACKGROUND_SOURCE', 'Chrome/1200.0.0.0', false],
        ['SNAPS_BACKGROUND_SOURCE', 'CriOS/120.0.0.0', false],
        ['SNAPS_BACKGROUND_SOURCE', undefined, false],
        ['SVG_OBJECT_SIZE', 'HeadlessChrome/133.0.6943.141', 'decoded'],
        ['SVG_OBJECT_SIZE', 'Chrome/134.0.6998.165', 'density'],
        ['SVG_OBJECT_SIZE', 'Chromium/134.0.0.0', 'density'],
        ['SVG_OBJECT_SIZE', 'Chrome/135.0.7049.114', 'natural'],
        ['SVG_OBJECT_SIZE', 'CriOS/133.0', 'natural'],
        ['SVG_OBJECT_SIZE', undefined, 'natural'],
        ['SIGNED_LOCAL_SCROLL', 'Chrome/120.0.0.0', true],
        ['SIGNED_LOCAL_SCROLL', 'HeadlessChrome/146.0.7680.80', true],
        ['SIGNED_LOCAL_SCROLL', 'Chrome/146.0.0.0 Safari/537.36 Edg/146.0.0.0', true],
        ['SIGNED_LOCAL_SCROLL', 'Chromium/147.0.0.0', false],
        ['SIGNED_LOCAL_SCROLL', 'CriOS/120.0.0.0', false],
        ['SIGNED_LOCAL_SCROLL', undefined, false],
        ['WEBKIT_SINGLE_HIGHLIGHT', 'Version/17.0 Safari/605.1.15', true],
        ['WEBKIT_SINGLE_HIGHLIGHT', 'Version/17.1.2 Mobile/15E148 Safari/604.1', true],
        ['WEBKIT_SINGLE_HIGHLIGHT', '(iPhone; CPU iPhone OS 17_0_3 like Mac OS X)', true],
        ['WEBKIT_SINGLE_HIGHLIGHT', '(iPad; CPU OS 17_1 like Mac OS X)', true],
        ['WEBKIT_SINGLE_HIGHLIGHT', 'Version/17.2 Safari/605.1.15', false],
        ['WEBKIT_SINGLE_HIGHLIGHT', 'Version/17.10 Safari/605.1.15', false],
        ['WEBKIT_SINGLE_HIGHLIGHT', '(iPhone; CPU iPhone OS 17_2 like Mac OS X)', false],
        ['WEBKIT_SINGLE_HIGHLIGHT', undefined, false]
    ] as const)('memoizes %s for %s', (key, userAgent, expected) => {
        restoreFeature(key);
        vi.stubGlobal('navigator', userAgent ? { userAgent } : undefined);
        try {
            expect(FEATURES[key]).toBe(expected);
            vi.stubGlobal('navigator', undefined);
            expect(FEATURES[key]).toBe(expected);
        } finally {
            restoreFeature(key);
        }
    });

    it.each([
        [false, true],
        [true, false],
        [undefined, false]
    ] as const)('detects the gradient default once when CSS interpolation support is %s', (supported, expected) => {
        const supports = vi.fn(() => supported);
        vi.stubGlobal('CSS', supported === undefined ? undefined : { supports });
        restoreFeature('SRGB_GRADIENT_DEFAULT');
        try {
            expect(FEATURES.SRGB_GRADIENT_DEFAULT).toBe(expected);
            expect(FEATURES.SRGB_GRADIENT_DEFAULT).toBe(expected);
            expect(supports).toHaveBeenCalledTimes(supported === undefined ? 0 : 1);
            if (supported !== undefined)
                expect(supports).toHaveBeenCalledWith('background-image', 'linear-gradient(in oklab, red, blue)');
        } finally {
            restoreFeature('SRGB_GRADIENT_DEFAULT');
        }
    });

    it.each([
        ['gecko', '-moz-appearance', 1],
        ['webkit', '-webkit-hyphens', 2],
        ['blink', '', 2],
        ['blink', undefined, 0]
    ] as const)('selects the %s paint model once when CSS supports %s', (expected, property, calls) => {
        restoreFeature('CSS_PAINT_MODEL');
        const supports = vi.fn((key: string) => key === property);
        vi.stubGlobal('CSS', property === undefined ? undefined : { supports });
        try {
            expect(supports).not.toHaveBeenCalled();
            expect(paintModel()).toBe(expected);
            expect(isBlink()).toBe(expected === 'blink');
            expect(isWebKit()).toBe(expected === 'webkit');
            expect(isGecko()).toBe(expected === 'gecko');
            expect(FEATURES.CSS_PAINT_MODEL).toBe(expected);
            expect(FEATURES.CSS_PAINT_MODEL).toBe(expected);
            expect(supports).toHaveBeenCalledTimes(calls);
        } finally {
            restoreFeature('CSS_PAINT_MODEL');
        }
    });

    it.each([
        ['blink', 'MacIntel', true],
        ['webkit', 'MacIntel', false],
        ['gecko', 'MacIntel', false],
        ['blink', 'Win32', false],
        ['blink', 'Linux x86_64', false],
        ['blink', undefined, false]
    ] as const)('uses CoreGraphics canvas hinting for %s on %s: %s', (model, platform, expected) => {
        restoreFeature('CSS_PAINT_MODEL');
        restoreFeature('MAC_FONT_SMOOTHING');
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
        vi.stubGlobal('navigator', platform ? { platform } : undefined);
        try {
            expect(FEATURES.MAC_FONT_SMOOTHING).toBe(expected);
        } finally {
            restoreFeature('MAC_FONT_SMOOTHING');
        }
    });

    it.each([
        [true, 0x007affff],
        [false, 0x0060dfff],
        [undefined, 0x007affff]
    ] as const)('selects the default Gecko control accent (macOS smoothing %s)', (apple, color) => {
        restoreFeature('GECKO_DEFAULT_ACCENT');
        const supports = vi.fn(() => apple);
        vi.stubGlobal('CSS', apple === undefined ? undefined : { supports });
        expect(FEATURES.GECKO_DEFAULT_ACCENT).toBe(color);
        expect(FEATURES.GECKO_DEFAULT_ACCENT).toBe(color);
        if (apple !== undefined)
            expect(supports).toHaveBeenCalledExactlyOnceWith('-moz-osx-font-smoothing', 'grayscale');
    });

    it.each([
        [true, false, true],
        [true, true, false],
        [false, false, false],
        [true, undefined, false]
    ] as const)('checks for non-Apple WebKit controls (Skia %s, Apple palette %s)', (skia, apple, expected) => {
        restoreFeature('ADWAITA_CONTROLS');
        restoreFeature('WEBKIT_SKIA');
        vi.spyOn(FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(skia);
        const supports = vi.fn(() => apple);
        vi.stubGlobal('CSS', apple === undefined ? undefined : { supports });
        expect(FEATURES.ADWAITA_CONTROLS).toBe(expected);
        expect(FEATURES.ADWAITA_CONTROLS).toBe(expected);
        if (skia && apple !== undefined)
            expect(supports).toHaveBeenCalledExactlyOnceWith('color', '-webkit-control-background');
        else expect(supports).not.toHaveBeenCalled();
    });

    it.each([
        ['vector', 32, true],
        ['cell', 19, false],
        ['touch', 32, false],
        ['gtk', 32, false],
        ['other', 32, false],
        ['blocked', 0, false]
    ] as const)('detects desktop WebKit vector controls (%s) once in an isolated host', (mode, height, expected) => {
        restoreFeature('WEBKIT_VECTOR_CONTROLS');
        restoreFeature('CSS_PAINT_MODEL');
        restoreFeature('ADWAITA_CONTROLS');
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(mode === 'other' ? 'blink' : 'webkit');
        vi.spyOn(FEATURES, 'ADWAITA_CONTROLS', 'get').mockReturnValue(mode === 'gtk');
        vi.stubGlobal('matchMedia', () => ({ matches: mode !== 'touch' }));
        const length = document.body.childElementCount;
        const probe = vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
            this: HTMLInputElement
        ) {
            if (mode === 'blocked') throw new Error('Blocked layout');
            return this.isConnected && this.getRootNode() instanceof ShadowRoot && this.type === 'search' ? height : 0;
        });
        expect(FEATURES.WEBKIT_VECTOR_CONTROLS).toBe(expected);
        expect(FEATURES.WEBKIT_VECTOR_CONTROLS).toBe(expected);
        expect(probe).toHaveBeenCalledTimes(['other', 'gtk', 'touch'].includes(mode) ? 0 : 1);
        expect(document.body.childElementCount).toBe(length);
    });

    it.each(['round', 'same', 'noise', 'alpha', 'blocked', 'missing', 'other'])(
        'probes rounding of translucent colours through a neutral Gecko filter (%s)',
        (mode) => {
            restoreFeature('GECKO_FILTER_ROUNDING');
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(mode === 'other' ? 'blink' : 'gecko');
            const fillRect = vi.fn();
            const context = {
                filter: 'none',
                fillRect,
                getImageData: vi.fn(() => {
                    if (mode === 'blocked') throw new Error('Readback blocked');
                    const loss = mode === 'same' ? 0 : mode === 'noise' ? 1 : 10;
                    return { data: [9, 29, 49, 26, 9, 29 - loss, 49 - loss, mode === 'alpha' ? 0 : 26] };
                })
            };
            const get = vi
                .spyOn(HTMLCanvasElement.prototype, 'getContext')
                .mockReturnValue(mode === 'missing' ? null : (context as unknown as CanvasRenderingContext2D));
            expect(FEATURES.GECKO_FILTER_ROUNDING).toBe(mode === 'round');
            expect(FEATURES.GECKO_FILTER_ROUNDING).toBe(mode === 'round');
            expect(get).toHaveBeenCalledTimes(mode === 'other' ? 0 : 1);
            if (mode !== 'other') {
                expect(get).toHaveBeenCalledWith('2d', { alpha: true });
                expect(get.mock.contexts[0]).toMatchObject({ width: 0, height: 0 });
            }
            if (mode === 'round') {
                expect(context.filter).toBe('brightness(1)');
                expect(fillRect.mock.calls).toEqual([
                    [0, 0, 1, 1],
                    [1, 0, 1, 1]
                ]);
                expect(context.getImageData).toHaveBeenCalledExactlyOnceWith(0, 0, 2, 1);
            }
        }
    );

    it.each(['dither', 'opaque', 'blank', 'blocked', 'missing', 'other'])(
        'checks opaque gradient coverage once on Core Graphics (%s)',
        (mode) => {
            restoreFeature('WEBKIT_GRADIENT_DITHER');
            vi.spyOn(FEATURES, 'WEBKIT_RASTER', 'get').mockReturnValue(mode === 'other' ? 'skia' : 'core-graphics');
            const ctx = {
                createLinearGradient: () => ({ addColorStop: vi.fn() }),
                fillRect: vi.fn(),
                getImageData: () => {
                    if (mode === 'blocked') throw new Error('Blocked');
                    return { data: [0, 0, 0, mode === 'opaque' ? 255 : 254, 0, 0, 0, mode === 'blank' ? 0 : 255] };
                }
            };
            const get = vi
                .spyOn(HTMLCanvasElement.prototype, 'getContext')
                .mockReturnValue(mode === 'missing' ? null : (ctx as unknown as CanvasRenderingContext2D));
            expect(FEATURES.WEBKIT_GRADIENT_DITHER).toBe(mode === 'dither');
            expect(FEATURES.WEBKIT_GRADIENT_DITHER).toBe(mode === 'dither');
            expect(get).toHaveBeenCalledTimes(mode === 'other' ? 0 : 1);
            if (mode !== 'other') {
                expect(get).toHaveBeenCalledWith('2d', { alpha: true });
                expect(get.mock.contexts[0]).toMatchObject({ width: 0, height: 0 });
            }
        }
    );

    it.each(['wrap', 'clamp', 'blank', 'ambiguous', 'blocked', 'missing', 'other'])(
        'distinguishes WebKit raster backends with a scaled two-pixel pattern (%s)',
        (mode) => {
            restoreFeature('WEBKIT_RASTER');
            restoreFeature('WEBKIT_SKIA');
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(mode === 'other' ? 'blink' : 'webkit');
            const setTransform = vi.fn();
            const get = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
                fillRect: vi.fn(),
                createPattern: () => (mode === 'missing' ? null : { setTransform }),
                getImageData: () => {
                    if (mode === 'blocked') throw new Error('Readback blocked');
                    const alpha = mode === 'wrap' ? 64 : mode === 'ambiguous' ? 25 : 0;
                    return { data: [0, 0, 0, alpha, 0, 0, 0, mode === 'blank' ? 0 : 255] };
                }
            } as unknown as CanvasRenderingContext2D);
            expect(FEATURES.WEBKIT_SKIA).toBe(mode === 'wrap');
            expect(FEATURES.WEBKIT_SKIA).toBe(mode === 'wrap');
            expect(FEATURES.WEBKIT_RASTER).toBe(mode === 'wrap' ? 'skia' : mode === 'clamp' ? 'core-graphics' : false);
            expect(get).toHaveBeenCalledTimes(mode === 'other' ? 0 : 1);
            if (mode !== 'other') {
                expect(get).toHaveBeenCalledWith('2d', { alpha: true });
                expect(get.mock.contexts[0]).toMatchObject({ width: 0, height: 0 });
            }
            if (mode === 'wrap') expect(setTransform).toHaveBeenCalledWith({ a: 2, d: 2 });
        }
    );

    it.each([
        ['layout', 8, 8, 'layout'],
        ['density', 8, 4, 'density'],
        ['clamp', 8, 4, 'density'],
        ['noTile', 8, 4, 'density'],
        ['deniedTile', 8, 4, 'density'],
        ['scaled', 4, 4, 'density'],
        ['decoded', 4, 4, 'decoded'],
        ['relative', 4, 4, 'decoded'],
        ['blankTile', 4, 4, 'decoded'],
        ['blank', 4, 4, undefined],
        ['blocked', 4, 4, undefined],
        ['canvas', 4, 4, undefined],
        ['unknown', 5, 4, undefined],
        ['missing', 0, 0, undefined],
        ['error', 8, 8, undefined],
        ['timeout', 8, 8, undefined]
    ] as const)('detects WebKit object sizing once (%s)', async (mode, width, naturalWidth, expected) => {
        restoreFeature('WEBKIT_IMAGE_SIZING');
        vi.useFakeTimers();
        const candidate = document.createElement('img');
        Object.defineProperties(candidate, { width: { value: width }, naturalWidth: { value: naturalWidth } });
        candidate.decode = vi.fn(async () => {
            if (mode === 'timeout') return new Promise<void>(() => {});
            if (mode === 'error') throw new Error('image blocked');
        });
        const svg = document.createElement('img');
        const images = [candidate, svg];
        vi.stubGlobal(
            'Image',
            class {
                constructor() {
                    return images.shift()!;
                }
            }
        );
        const read = vi.fn(() => {
            if (mode === 'blocked' || mode === 'deniedTile') throw new Error('readback denied');
            const data = new Uint8ClampedArray(8 * 8 * 4);
            data[3] = mode === 'blank' ? 0 : 255;
            data[27] = expected === 'decoded' ? 255 : 0;
            if (width === 8) {
                if (mode !== 'noTile') data[235] = 255;
                if (mode === 'clamp') data[139] = 255;
            } else if (mode === 'relative') data[155] = 255;
            else if (mode !== 'blankTile') data[139] = 255;
            return { data };
        });
        const get = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
            drawImage: vi.fn(),
            getImageData: read
        } as unknown as CanvasRenderingContext2D);
        if (mode === 'canvas') get.mockReturnValue(null);
        const pending = FEATURES.WEBKIT_IMAGE_SIZING;
        const cancelled = new AbortController();
        const sibling = waitWithAbort(pending, cancelled.signal);
        cancelled.abort();
        await expect(sibling).rejects.toMatchObject({ name: 'AbortError' });
        expect(FEATURES.WEBKIT_IMAGE_SIZING).toBe(pending);
        await vi.advanceTimersByTimeAsync(0);
        const painted = width === 4 || (naturalWidth === 4 && width === 8);
        if (painted) {
            expect(svg.src).toContain('data:image/svg+xml');
            svg.dispatchEvent(new Event('load'));
        }
        if (mode === 'timeout') await vi.runAllTimersAsync();
        expect(await pending).toEqual(
            expected
                ? {
                      objectFit: expected,
                      fractional:
                          mode === 'layout' || mode === 'density'
                              ? true
                              : mode === 'noTile' || mode === 'deniedTile'
                                ? undefined
                                : false,
                      percentageViewport: mode === 'blankTile' ? undefined : mode === 'relative'
                  }
                : undefined
        );
        expect(candidate.decode).toHaveBeenCalledOnce();
        expect(candidate.hasAttribute('srcset')).toBe(false);
        expect(get).toHaveBeenCalledTimes(painted ? 1 : 0);
        if (painted) expect(get.mock.contexts[0]).toMatchObject({ width: 0, height: 0 });
        expect(svg.hasAttribute('src')).toBe(false);
        expect(vi.getTimerCount()).toBe(0);
    });

    it.each(['wrap', 'clamp', 'blank', 'blocked', 'error', 'timeout'])(
        'measures repeated image edges once (%s)',
        async (mode) => {
            restoreFeature('SAMPLES_ACROSS_TILES');
            vi.useFakeTimers();
            const img = document.createElement('img');
            vi.stubGlobal(
                'Image',
                class {
                    constructor() {
                        return img;
                    }
                }
            );
            const read = vi.fn(() => {
                if (mode === 'blocked') throw new Error('Readback blocked');
                return { data: [0, 0, 0, mode === 'wrap' ? 63 : 0, 0, 0, 0, mode === 'blank' ? 0 : 64] };
            });
            const get = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
                fillRect: vi.fn(),
                clearRect: vi.fn(),
                drawImage: vi.fn(),
                getImageData: read
            } as unknown as CanvasRenderingContext2D);
            vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AA==');
            const result = FEATURES.SAMPLES_ACROSS_TILES;
            expect(FEATURES.SAMPLES_ACROSS_TILES).toBe(result);
            if (mode === 'timeout') await vi.runAllTimersAsync();
            else img.dispatchEvent(new Event(mode === 'error' ? 'error' : 'load'));
            await expect(result).resolves.toBe(mode === 'wrap' ? true : mode === 'clamp' ? false : undefined);
            expect(get).toHaveBeenCalledOnce();
            expect(get.mock.contexts[0]).toMatchObject({ width: 0, height: 0 });
            expect(img.onload).toBeNull();
            expect(img.onerror).toBeNull();
            expect(img.hasAttribute('src')).toBe(false);
            expect(vi.getTimerCount()).toBe(0);
        }
    );

    it.each([120, 139, 0, 'blocked'])('detects the Rec. 2020 transfer curve once (%s)', (gray) => {
        restoreFeature('REC2020_GAMMA_24');
        vi.stubGlobal('CSS', { supports: () => true });
        const getImageData = vi.fn(() => {
            if (typeof gray === 'string') throw new Error('Readback blocked');
            return { data: [gray, gray, gray, 255] };
        });
        const get = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
            fillRect: vi.fn(),
            getImageData
        } as unknown as CanvasRenderingContext2D);
        expect(FEATURES.REC2020_GAMMA_24).toBe(gray === 120);
        expect(FEATURES.REC2020_GAMMA_24).toBe(gray === 120);
        expect(getImageData).toHaveBeenCalledExactlyOnceWith(0, 0, 1, 1);
        expect(get.mock.contexts[0]).toMatchObject({ width: 0, height: 0 });
    });

    it.each(['colour', 'grey', 'blocked'])('detects and releases a single opaque text probe (%s)', (mode) => {
        restoreFeature('SUPPORT_LCD_TEXT');
        const getImageData = vi.fn(() => {
            if (mode === 'blocked') throw new Error('Readback blocked');
            return { data: [255, 255, 255, 255, 127, 127, mode === 'grey' ? 127 : 200, 255] };
        });
        const get = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
            fillRect: vi.fn(),
            fillText: vi.fn(),
            getImageData
        } as unknown as CanvasRenderingContext2D);
        expect(FEATURES.SUPPORT_LCD_TEXT).toBe(mode === 'colour');
        expect(FEATURES.SUPPORT_LCD_TEXT).toBe(mode === 'colour');
        expect(get).toHaveBeenCalledExactlyOnceWith('2d', { alpha: false });
        expect(get.mock.contexts[0]).toMatchObject({ width: 0, height: 0 });
        expect(getImageData).toHaveBeenCalledOnce();
    });

    it.each([32, 32.5, 33])('detects half-leading rounding from a %spx advance', (advance) => {
        restoreFeature('SNAPS_LINE_BOXES');
        const initial = document.body.childElementCount;
        const range = document.createRange();
        const getBoundingClientRect = vi
            .fn()
            .mockReturnValueOnce({ top: 7 })
            .mockReturnValueOnce({ top: 7 + advance });
        Object.assign(range, { getBoundingClientRect });
        vi.spyOn(document, 'createRange').mockReturnValue(range);
        expect(FEATURES.SNAPS_LINE_BOXES).toBe(Number.isInteger(advance));
        expect(document.body.childElementCount).toBe(initial);
    });

    it.each(['current', 'legacy', 'no layout', 'throw'])('measures containing blocks once (%s)', (mode) => {
        restoreFeature('CONTAINING_BLOCKS');
        const initial = document.body.childElementCount;
        const attach = vi.spyOn(document.body, 'appendChild');
        vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockImplementation(function (this: HTMLElement) {
            if (mode === 'throw') throw new Error('No layout');
            if (mode === 'no layout') return null;
            const filter = this.parentElement!.style.filter === 'blur(0px)';
            return filter === (mode === 'current') ? this.parentElement : document.body;
        });
        try {
            const result = FEATURES.CONTAINING_BLOCKS;
            expect(result).toEqual({ size: mode === 'legacy', filter: mode !== 'legacy' });
            expect(FEATURES.CONTAINING_BLOCKS).toBe(result);
            expect(attach).toHaveBeenCalledOnce();
            expect(document.body.childElementCount).toBe(initial);
        } finally {
            restoreFeature('CONTAINING_BLOCKS');
        }
    });

    it.each([true, false])('detects layer order support (%s) and removes the probe', (supported) => {
        restoreFeature('SUPPORT_LAYER_ORDER');
        const initial = document.body.childElementCount;
        const original = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint');
        Object.defineProperty(document, 'elementsFromPoint', {
            configurable: true,
            value: () => {
                const children = Array.from(document.body.lastElementChild!.children);
                return supported ? children : children.reverse();
            }
        });
        try {
            expect(FEATURES.SUPPORT_LAYER_ORDER).toBe(supported);
            expect(document.body.childElementCount).toBe(initial);
        } finally {
            if (original) Object.defineProperty(document, 'elementsFromPoint', original);
            else Reflect.deleteProperty(document, 'elementsFromPoint');
            restoreFeature('SUPPORT_LAYER_ORDER');
        }
    });

    it.each([
        [0, 255, true],
        [255, 0, true],
        [127, 127, false],
        [0, 0, false]
    ])('checks fractional hard shadows with alpha samples %i and %i', (left, right, expected) => {
        restoreFeature('SNAPS_SHADOW_OFFSETS');
        const getImageData = vi.fn(() => ({ data: [0, 0, 0, left, 0, 0, 0, right] }));
        const get = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
            fillRect: vi.fn(),
            getImageData
        } as unknown as CanvasRenderingContext2D);
        expect(FEATURES.SNAPS_SHADOW_OFFSETS).toBe(expected);
        expect(FEATURES.SNAPS_SHADOW_OFFSETS).toBe(expected);
        expect(getImageData).toHaveBeenCalledTimes(1);
        expect(get.mock.contexts[0]).toMatchObject({ width: 0, height: 0 });
    });

    it('retains fractional offsets when shadow readback fails', () => {
        restoreFeature('SNAPS_SHADOW_OFFSETS');
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
            throw new Error('disabled');
        });
        expect(FEATURES.SNAPS_SHADOW_OFFSETS).toBe(false);
    });

    it('releases the line probe and retries if the range read throws', () => {
        restoreFeature('SNAPS_LINE_BOXES');
        const initial = [...document.body.childNodes];
        const range = document.createRange();
        const read = vi.fn().mockImplementationOnce(() => {
            throw new Error('range failure');
        });
        read.mockReturnValueOnce({ top: 2 }).mockReturnValueOnce({ top: 35 });
        range.getBoundingClientRect = read;
        const create = vi.spyOn(document, 'createRange').mockReturnValue(range);
        try {
            expect(() => FEATURES.SNAPS_LINE_BOXES).toThrow('range failure');
            expect([...document.body.childNodes]).toEqual(initial);
            expect(FEATURES.SNAPS_LINE_BOXES).toBe(true);
            expect(FEATURES.SNAPS_LINE_BOXES).toBe(true);
            expect([...document.body.childNodes]).toEqual(initial);
            expect(create).toHaveBeenCalledTimes(2);
            expect(read).toHaveBeenCalledTimes(3);
        } finally {
            restoreFeature('SNAPS_LINE_BOXES');
        }
    });
});
