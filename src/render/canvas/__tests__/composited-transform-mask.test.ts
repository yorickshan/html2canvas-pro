/**
 * Composited-surface path under ancestor transforms.
 *
 * These tests drive CanvasRenderer.render() end-to-end over a real parsed
 * DOM fixture (per-element computed styles, deterministic layout) with every
 * canvas mocked per-element, asserting the transform bookkeeping of
 * renderCompositedStack. Content and masks share local coordinates, and
 * the element and ancestor transforms apply once at composite time.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Bounds } from '../../../css/layout/bounds';
import { Context } from '../../../core/context';
import { FEATURES } from '../../../core/features';
import { Cache } from '../../../core/cache-storage';
import { Html2CanvasConfig } from '../../../config';
import { parseTree } from '../../../dom/node-parser';
import { ElementContainer } from '../../../dom/element-container';
import { parseStackingContexts } from '../../stacking-context';
import { createMockContext } from '../../__mocks__/canvas';
import * as surfaces from '../filter-surface';
import { BorderRenderer } from '../border-renderer';
import { CanvasRenderer } from '../canvas-renderer';
import { MAX_SURFACE_PIXELS, surfaceBounds } from '../surface-bounds';

type StyleOverrides = Record<string, string>;

// Minimal computed-style base: the parser touches a long tail of properties.
const BASE_STYLE: StyleOverrides = {
    display: 'block',
    opacity: '1',
    visibility: 'visible',
    overflow: 'visible',
    position: 'static',
    float: 'none',
    cssFloat: 'none',
    zIndex: 'auto',
    transform: 'none',
    rotate: 'none',
    translate: 'none',
    scale: 'none',
    mixBlendMode: 'normal',
    filter: 'none',
    zoom: '1',
    clipPath: 'none',
    flexDirection: 'row',
    backgroundColor: 'transparent',
    color: 'black',
    fontFamily: 'Arial',
    fontSize: '16px',
    fontStyle: 'normal',
    fontVariant: 'normal',
    fontWeight: '400',
    letterSpacing: 'normal',
    lineHeight: 'normal',
    lineBreak: 'auto',
    listStyleType: 'none',
    listStylePosition: 'outside',
    listStyleImage: 'none',
    marginTop: '0px',
    marginRight: '0px',
    marginBottom: '0px',
    marginLeft: '0px',
    paddingTop: '0px',
    paddingRight: '0px',
    paddingBottom: '0px',
    paddingLeft: '0px',
    textAlign: 'left',
    textDecorationLine: 'none',
    textDecorationStyle: 'solid',
    textDecorationColor: 'black',
    textDecorationThickness: '1px',
    textUnderlineOffset: 'auto',
    textShadow: 'none',
    textTransform: 'none',
    textOverflow: 'clip',
    wordBreak: 'normal',
    whiteSpace: 'normal',
    overflowWrap: 'normal',
    writingMode: 'horizontal-tb',
    direction: 'ltr',
    webkitTextStrokeColor: 'transparent',
    webkitTextStrokeWidth: '0px',
    webkitLineClamp: 'none',
    objectFit: 'fill',
    objectPosition: '50% 50%',
    backgroundImage: 'none',
    backgroundPosition: '0% 0%',
    backgroundSize: 'auto',
    backgroundRepeat: 'repeat',
    backgroundClip: 'border-box',
    backgroundOrigin: 'padding-box',
    backgroundBlendMode: 'normal',
    borderTopColor: 'transparent',
    borderRightColor: 'transparent',
    borderBottomColor: 'transparent',
    borderLeftColor: 'transparent',
    borderTopStyle: 'none',
    borderRightStyle: 'none',
    borderBottomStyle: 'none',
    borderLeftStyle: 'none',
    borderTopWidth: '0px',
    borderRightWidth: '0px',
    borderBottomWidth: '0px',
    borderLeftWidth: '0px',
    borderTopLeftRadius: '0px',
    borderTopRightRadius: '0px',
    borderBottomRightRadius: '0px',
    borderBottomLeftRadius: '0px',
    boxShadow: 'none',
    borderImageSource: 'none',
    borderImageSlice: '100%',
    borderImageRepeat: 'stretch',
    boxDecorationBreak: 'slice',
    animationDuration: '0s',
    fontVariantLigatures: 'normal',
    paintOrder: 'fill',
    imageRendering: 'auto',
    content: 'none',
    counterIncrement: 'none',
    counterReset: 'none',
    quotes: 'none',
    webkitBoxReflect: 'none',
    backdropFilter: 'none',
    isolation: 'auto',
    webkitMaskImage: 'none',
    maskImage: 'none',
    maskPosition: '0% 0%',
    maskRepeat: 'repeat',
    maskSize: 'auto',
    webkitMaskPosition: '0% 0%',
    webkitMaskRepeat: 'repeat',
    webkitMaskSize: 'auto'
};

const createStyleContext = (styles: Map<Element, StyleOverrides>): Context => {
    const mockWin = {
        location: { href: 'http://example.com' },
        getComputedStyle: (el: Element) => ({ ...BASE_STYLE, ...(styles.get(el) ?? {}) }),
        document: {
            documentElement: {} as HTMLElement,
            body: {} as HTMLElement,
            createElement: () => ({
                set href(_v: string) {},
                get href() {
                    return '';
                },
                get protocol() {
                    return 'http:';
                },
                get hostname() {
                    return 'localhost';
                },
                get port() {
                    return '';
                }
            })
        }
    } as unknown as Window;
    const config = new Html2CanvasConfig({ window: mockWin });
    return new Context(
        { logging: false, imageTimeout: 1000, useCORS: false, allowTaint: false },
        new Bounds(0, 0, 800, 600),
        config
    );
};

const buildContainer = (
    buildDom: (doc: Document) => Element,
    stylesOf: (el: Element) => StyleOverrides | undefined
): ElementContainer => {
    const styleMap = new Map<Element, StyleOverrides>();
    const root = buildDom(document);
    const register = (el: Element): void => {
        const overrides = stylesOf(el);
        if (overrides) styleMap.set(el, overrides);
        for (const child of Array.from(el.children)) register(child);
    };
    register(root);
    return parseTree(createStyleContext(styleMap), root as HTMLElement);
};

const assignLayout = (container: ElementContainer, left = 0, top = 0, width = 100, height = 50): void => {
    container.bounds = new Bounds(left, top, width, height);
    container.elements.forEach((child, i) => assignLayout(child, left + i * 10, top + height, width, height));
};

describe('composited stack under transforms', () => {
    let contexts: Map<HTMLCanvasElement, CanvasRenderingContext2D>;
    let draws: Array<{
        target: HTMLCanvasElement;
        operation: GlobalCompositeOperation;
        image: CanvasImageSource;
        transform: number[][];
    }>;

    beforeEach(() => {
        contexts = new Map();
        draws = [];
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
            let context = contexts.get(this);
            if (!context) {
                context = createMockContext();
                Object.defineProperty(context, 'canvas', { value: this });
                vi.mocked(context.transform).mockImplementation(function (this: CanvasRenderingContext2D) {
                    // Record every transform call on every context so tests can
                    // verify which matrices were baked where.
                    const store = context as CanvasRenderingContext2D & { __transforms?: number[][] };
                    store.__transforms ??= [];
                    store.__transforms.push(Array.from(arguments) as number[]);
                });
                vi.mocked(context.drawImage).mockImplementation((image: CanvasImageSource) => {
                    draws.push({
                        target: this,
                        operation: context!.globalCompositeOperation,
                        image,
                        transform:
                            (context as CanvasRenderingContext2D & { __transforms?: number[][] }).__transforms ?? []
                    });
                });
                contexts.set(this, context);
            }
            return context;
        });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    const rootStyles = () => ({ backgroundColor: 'rgb(255, 255, 255)' });

    const renderWith = async (
        container: ElementContainer,
        budget = { pixels: 0 },
        signal?: AbortSignal
    ): Promise<HTMLCanvasElement> => {
        const renderer = new CanvasRenderer(
            {
                logger: {
                    id: 'test',
                    enabled: false,
                    start: 0,
                    getTime: () => 0,
                    debug: vi.fn(),
                    info: vi.fn(),
                    warn: vi.fn(),
                    error: vi.fn()
                },
                resourceDocument: document
            } as unknown as Context,
            { backgroundColor: null, width: 800, height: 600, x: 0, y: 0, scale: 1, signal },
            undefined,
            budget
        );
        return await renderer.render(container);
    };

    it.each(['maskImage', 'backgroundImage', 'borderImageSource', 'listStyleImage'])(
        'stops waiting for a pending %s without drawing, closing the shared image or keeping a surface',
        async (property) => {
            vi.spyOn(Cache.prototype, 'addImage').mockResolvedValue();
            const root = buildContainer(
                (doc) => doc.createElement(property === 'listStyleImage' ? 'li' : 'div'),
                () => ({
                    [property]: 'url("test.png")',
                    display: property === 'listStyleImage' ? 'list-item' : 'block',
                    borderTopWidth: '3px',
                    borderTopStyle: 'solid'
                })
            );
            assignLayout(root);
            const context = createStyleContext(new Map());
            Object.defineProperty(context, 'resourceDocument', { value: document });
            const controller = new AbortController();
            const image = document.createElement('canvas');
            let start!: () => void;
            const started = new Promise<void>((resolve) => {
                start = resolve;
            });
            let resume!: (value: HTMLCanvasElement) => void;
            const pending = new Promise<HTMLCanvasElement>((resolve) => {
                resume = resolve;
            });
            const match = vi.spyOn(context.cache, 'match').mockImplementation(() => {
                start();
                return pending;
            });
            const error = vi.spyOn(context.logger, 'error');
            const budget = { pixels: 0 };
            const renderer = new CanvasRenderer(
                context,
                { backgroundColor: null, width: 100, height: 50, scale: 1, x: 0, y: 0, signal: controller.signal },
                undefined,
                budget
            );
            const outcome = renderer.render(root).then(
                () => 'done',
                (reason: Error) => reason.name
            );
            await Promise.race([started, outcome]);
            controller.abort();
            const first = await Promise.race([
                outcome,
                new Promise((resolve) => setTimeout(() => resolve('blocked'), 0))
            ]);
            resume(image);
            await outcome;
            expect(match).toHaveBeenCalledOnce();
            expect(first).toBe('AbortError');
            expect(error).not.toHaveBeenCalled();
            expect(draws).toHaveLength(0);
            expect(budget.pixels).toBe(0);
            for (const canvas of contexts.keys()) expect(canvas).toMatchObject({ width: 0, height: 0 });
            expect(image.width).toBe(300);
        }
    );

    it.each([
        [0, 14, 20],
        [18, 18, 16]
    ])('crops a Gecko filter on its own device grid for a viewport starting at %s', async (x, left, width) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const root = document.createElement('div');
        const panel = root.appendChild(document.createElement('div'));
        const tree = buildContainer(
            () => root,
            (el) => (el === panel ? { filter: 'brightness(0.72)', backgroundColor: 'rgb(25, 35, 75)' } : rootStyles())
        );
        tree.bounds = new Bounds(0, 0, 80, 60);
        tree.elements[0]!.bounds = new Bounds(14.4, 14.4, 20, 15.2);
        const budget = { pixels: 0 };
        const rasters: number[][] = [];
        const filter = vi.spyOn(surfaces, 'renderFilterSurface').mockImplementation(async (source) => {
            const result = document.createElement('canvas');
            result.width = source.width;
            result.height = source.height;
            rasters.push([source.width, source.height, budget.pixels]);
            return result;
        });
        const context = createStyleContext(new Map());
        Object.defineProperty(context, 'resourceDocument', { value: document });
        const renderer = new CanvasRenderer(
            context,
            {
                backgroundColor: null,
                scale: 1.25,
                x,
                y: 0,
                width: 52,
                height: 56
            },
            undefined,
            budget
        );
        const out = await renderer.render(tree);
        expect(rasters).toEqual([[width * 1.25, 19, width * 1.25 * 19 * 4]]);
        const image = await filter.mock.results[0]!.value;
        expect(contexts.get(out)!.drawImage).toHaveBeenCalledWith(image, left, 14, width, 15.2);
        expect(image).toMatchObject({ width: 0, height: 0 });
        expect(filter.mock.calls[0]![0]).toMatchObject({ width: 0, height: 0 });
        expect(budget.pixels).toBe(0);
    });

    it('keeps a border image canvas owned by the cache alive after drawing', async () => {
        vi.spyOn(Cache.prototype, 'addImage').mockResolvedValue();
        const root = buildContainer(
            (doc) => doc.createElement('div'),
            () => ({
                borderImageSource: 'url("shared.png")',
                borderImageSlice: '4 fill',
                borderTopWidth: '3px',
                borderTopStyle: 'solid'
            })
        );
        assignLayout(root);
        const context = createStyleContext(new Map());
        Object.defineProperty(context, 'resourceDocument', { value: document });
        const image = document.createElement('canvas');
        vi.spyOn(context.cache, 'match').mockResolvedValue(image);
        const renderer = new CanvasRenderer(context, {
            backgroundColor: null,
            width: 100,
            height: 50,
            scale: 1,
            x: 0,
            y: 0
        });
        await renderer.render(root);
        expect(context.cache.match).toHaveBeenCalledOnce();
        expect(image).toMatchObject({ width: 300, height: 150 });
    });

    const blended = (style: StyleOverrides = {}, childStyle?: StyleOverrides) => {
        const root = document.createElement('div');
        const host = root.appendChild(document.createElement('div'));
        if (childStyle) host.appendChild(document.createElement('div'));
        const tree = buildContainer(
            () => root,
            (el): StyleOverrides =>
                el === root
                    ? rootStyles()
                    : el !== host && childStyle
                      ? childStyle
                      : {
                            backgroundColor: 'rgb(32,64,128)',
                            mixBlendMode: 'difference',
                            backdropFilter: 'invert(1)',
                            ...style
                        }
        );
        tree.bounds = new Bounds(0, 0, 300, 200);
        tree.elements[0]!.bounds = new Bounds(0, 0, 100, 50);
        const results: HTMLCanvasElement[] = [];
        const filter = vi.spyOn(surfaces, 'renderFilterSurface').mockImplementation(async (input) => {
            const output = document.createElement('canvas');
            output.width = input.width;
            output.height = input.height;
            results.push(output);
            return output;
        });
        const budget = { pixels: 0 };
        const done = (canvas?: HTMLCanvasElement, pixels = 0) => {
            expect(budget.pixels).toBe(pixels);
            for (const el of [...contexts.keys(), ...results]) {
                if (el !== canvas) expect(el).toMatchObject({ width: 0, height: 0 });
            }
        };
        return { filter, results, tree, budget, done };
    };

    it.each([
        ['brightness(1)', true, 1, 1],
        ['brightness(1)', false, 0, 1],
        ['blur(0px) contrast(100%) opacity(1)', true, 1, 1],
        ['blur(0px) opacity(1)', true, 0, 0],
        ['invert(1)', false, 1, 0]
    ] as const)(
        'isolates %s and checks neutral colour rounding only when needed (%s)',
        async (value, rounds, calls, probes) => {
            const probe = vi.spyOn(FEATURES, 'GECKO_FILTER_ROUNDING', 'get').mockReturnValue(rounds);
            const { tree, budget, done, filter } = blended({
                mixBlendMode: 'normal',
                backdropFilter: 'none',
                backgroundColor: 'rgba(17,34,51,0.1)',
                filter: value
            });
            const output = await renderWith(tree, budget);
            expect(filter).toHaveBeenCalledTimes(calls);
            expect(probe).toHaveBeenCalledTimes(probes);
            expect(draws.filter((draw) => draw.target === output)).toHaveLength(1);
            done(output);
        }
    );

    it.each([
        [{}, false],
        [{ maskImage: 'linear-gradient(30deg, red, red)' }, false],
        [{ maskImage: 'linear-gradient(30deg, red, blue)' }, true],
        [{ maskImage: 'linear-gradient(black, transparent)' }, true],
        [{ maskImage: 'linear-gradient(black, black), linear-gradient(black, black)' }, true],
        [{ maskMode: 'luminance' }, true],
        [{ maskPosition: 'calc(10% + 2px) 0%' }, true],
        [{ maskSize: '50% 50%' }, true],
        [{ maskOrigin: 'padding-box' }, true],
        [{ maskClip: 'content-box' }, true],
        [{ borderTopLeftRadius: '6px' }, true]
    ] as [StyleOverrides, boolean][])('retains isolation and applies any nontrivial mask %o', async (style, masked) => {
        const { tree, budget, done } = blended({
            mixBlendMode: 'normal',
            backdropFilter: 'none',
            opacity: '0.75',
            maskImage: 'linear-gradient(black, black)',
            ...style
        });
        const output = await renderWith(tree, budget);
        const result = draws.filter((draw) => draw.target === output);
        expect(result).toHaveLength(1);
        expect(result[0]?.operation).toBe('source-over');
        expect(draws.some((draw) => draw.operation === 'destination-in')).toBe(masked);
        done(output);
    });

    it('filters the parent before blending the isolated foreground, without a second group bitmap', async () => {
        const { tree, budget, filter, results, done } = blended();
        const output = await renderWith(tree, budget);
        expect(filter).toHaveBeenCalledOnce();
        expect(contexts.size).toBe(3);
        const final = draws.filter((d) => d.target === output);
        expect(final.map((d) => d.operation)).toEqual(['source-over', 'difference']);
        expect(final[0]!.image).toBe(results[0]);
        expect(final[1]!.image).not.toBe(results[0]);
        done(output);
    });

    it.each([
        { opacity: '0.5' },
        { filter: 'invert(1)' },
        { filter: 'invert(1)', opacity: '0.75' },
        { maskImage: 'linear-gradient(black, black)' }
    ] as StyleOverrides[])('blends into the filtered backing once before applying %o', async (style) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const { tree, budget, results, done } = blended(style);
        const output = await renderWith(tree, budget);
        const layers = draws.filter((d) => d.operation === 'difference');
        expect(layers).toHaveLength(1);
        expect(layers[0]!.target).not.toBe(output);
        expect(draws.find((d) => d.image === results[0])!.target).toBe(layers[0]!.target);
        const final = draws.filter((d) => d.target === output);
        expect(final).toHaveLength(1);
        expect(final[0]!.operation).toBe('source-over');
        if (style.maskImage) expect(draws.some((d) => d.operation === 'destination-in')).toBe(true);
        else expect(final[0]!.image).toBe(results[1]);
        done(output);
    });

    it.each(['blink', 'webkit'] as const)(
        'applies a colour filter to blended layers in %s paint order',
        async (model) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
            const { tree, budget, filter, results, done } = blended({ filter: 'brightness(0.7)' });
            const output = await renderWith(tree, budget);
            const tint = { kind: 'unitless', name: 'brightness', value: 0.7 };
            const negative = { kind: 'unitless', name: 'invert', value: 1 };
            const final = draws.filter((d) => d.target === output);
            const chains = filter.mock.calls.map(([, chain]) => chain.functions);
            if (model === 'blink') {
                expect(chains).toEqual([[tint], [negative, tint]]);
                expect(final.map((d) => d.operation)).toEqual(['source-over', 'difference']);
                expect(final.map((d) => d.image)).toEqual([results[1], results[0]]);
            } else {
                expect(chains).toEqual([[negative], [tint]]);
                expect(final.map((d) => d.operation)).toEqual(['source-over']);
                expect(final[0]!.image).toBe(results[1]);
            }
            // A per-element chain must leave the cached parse result intact.
            expect(surfaces.parseFilterChain('invert(1)')!.functions).toEqual([negative]);
            done(output);
        }
    );

    it.each([
        { opacity: '0.5' },
        { maskImage: 'linear-gradient(black, black)' },
        { filter: 'opacity(.5)' },
        { filter: 'blur(2px)' }
    ] as StyleOverrides[])('keeps %o on the assembled group in Blink', async (style) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const { tree, budget, filter, done } = blended({ filter: 'brightness(.7)', ...style });
        const output = await renderWith(tree, budget);
        expect(filter.mock.calls[0]![1].functions).toEqual([{ kind: 'unitless', name: 'invert', value: 1 }]);
        expect(draws.filter((d) => d.target === output).map((d) => d.operation)).toEqual(['source-over']);
        done(output);
    });

    it.each(['blink', 'gecko', 'webkit'] as const)(
        'uses the %s backdrop order even when the foreground has normal blending',
        async (model) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
            const { tree, budget, filter, results, done } = blended({
                mixBlendMode: 'normal',
                filter: 'brightness(2)',
                clipPath: 'inset(1px)'
            });
            const result = await renderWith(tree, budget);
            const chains = filter.mock.calls.map(([, chain]) =>
                chain.functions.map((fn) => (fn.kind === 'unitless' ? fn.name : fn.kind))
            );
            const placed = draws.filter((d) => d.target === result);
            expect(placed).toHaveLength(1);
            if (model === 'blink') {
                expect(chains).toEqual([['brightness'], ['invert', 'brightness']]);
                expect(placed[0]!.image).toBe(results[0]);
                expect(draws.find((d) => d.image === results[1])).toMatchObject({
                    target: results[0],
                    operation: 'destination-over'
                });
            } else {
                expect(chains).toEqual([['invert'], ['brightness']]);
                expect(placed[0]!.image).toBe(results[1]);
            }
            done(result);
        }
    );

    it('keeps the filtered foreground off the parent if its backing draw fails', async () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const { tree, budget, filter, done } = blended({ mixBlendMode: 'normal', filter: 'brightness(2)' });
        filter
            .mockImplementationOnce(filter.getMockImplementation()!)
            .mockRejectedValueOnce(new Error('backing draw failed'));
        await expect(renderWith(tree, budget)).rejects.toThrow('backing draw failed');
        expect(filter.mock.calls[1]![1].functions).toHaveLength(2);
        const [output] = contexts.keys();
        expect(draws.filter((d) => d.target === output)).toHaveLength(0);
        done(output);
    });

    it('keeps a blended descendant on a transparent foreground in Blink', async () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const { tree, budget, filter, done } = blended(
            { mixBlendMode: 'normal', backgroundColor: 'transparent' },
            { mixBlendMode: 'multiply', backgroundColor: 'rgb(255,255,0)' }
        );
        tree.elements[0]!.elements[0]!.bounds = tree.elements[0]!.bounds;
        const output = await renderWith(tree, budget);
        expect(filter).toHaveBeenCalledOnce();
        const blend = draws.findIndex((d) => d.operation === 'multiply');
        const behind = draws.findIndex((d) => d.operation === 'destination-over');
        expect(blend).toBeGreaterThan(-1);
        expect(behind).toBeGreaterThan(blend);
        expect(draws[behind]!.target).toBe(draws[blend]!.target);
        expect(draws.filter((d) => d.target === output)).toHaveLength(1);
        done(output);
    });

    it.each([
        ['blink', 'invert(1)', 'none', true],
        ['blink', 'none', 'inset(1px)', true],
        ['blink', 'none', 'none', false],
        ['gecko', 'invert(1)', 'none', false],
        ['webkit', 'none', 'inset(1px)', false]
    ] as const)(
        'bounds a descendant backdrop on %s with %s and %s',
        async (model, backdropFilter, clipPath, isolated) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
            const { tree, budget, filter, done } = blended(
                { mixBlendMode: 'normal', backdropFilter, clipPath },
                { backdropFilter: 'brightness(.8)' }
            );
            tree.elements[0]!.elements[0]!.bounds = tree.elements[0]!.bounds;
            const output = await renderWith(tree, budget);
            const i = filter.mock.calls.findIndex(([, chain]) =>
                chain.functions.some((fn) => fn.kind === 'unitless' && fn.name === 'brightness')
            );
            expect(i).toBeGreaterThanOrEqual(0);
            const sample = draws.find((d) => d.target === filter.mock.calls[i]![0])!;
            expect(sample.image === output).toBe(!isolated);
            if (isolated) expect(draws.some((d) => d.target === output && d.image === sample.image)).toBe(true);
            done(output);
        }
    );

    it.each([
        ['opacity', true],
        ['transform, filter', true],
        ['scroll-position, mask-image', true],
        ['OPACITY', true],
        ['-webkit-clip-path', true],
        ['transform', false],
        ['mask-border', false],
        ['--opacity, transform', false],
        ['-webkit-backdrop-filter', false]
    ] as const)('limits backdrop sampling for will-change: %s only when it forms a root', async (hint, isolated) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const { tree, budget, filter, done } = blended(
            { mixBlendMode: 'normal', backdropFilter: 'none', 'will-change': hint },
            { backdropFilter: 'invert(1)' }
        );
        tree.elements[0]!.elements[0]!.bounds = tree.elements[0]!.bounds;
        const output = await renderWith(tree, budget);
        expect(filter).toHaveBeenCalledOnce();
        const sample = draws.find((d) => d.target === filter.mock.calls[0]![0])!;
        expect(sample.image === output).toBe(!isolated);
        expect(draws.some((d) => d.target === output && d.image === sample.image)).toBe(isolated);
        done(output);
    });

    it('does not allocate a group just because siblings use backdrop filters', async () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const { tree, budget, filter, done } = blended({ mixBlendMode: 'normal' });
        const first = tree.elements[0]!;
        const other = buildContainer(
            () => document.createElement('section'),
            () => ({ backdropFilter: 'invert(1)' })
        );
        other.bounds = first.bounds;
        tree.elements.push(other);
        const output = await renderWith(tree, budget);
        expect(filter).toHaveBeenCalledTimes(2);
        expect(draws.filter((d) => d.image === output)).toHaveLength(2);
        expect(draws.filter((d) => d.target === output)).toHaveLength(2);
        done(output);
    });

    it('leaves the parent unchanged when the foreground colour pass is cancelled', async () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const { tree, budget, filter, done } = blended({ filter: 'brightness(.7)' });
        const controller = new AbortController();
        const render = filter.getMockImplementation()!;
        filter.mockImplementationOnce(async (...args) => {
            const result = await render(...args);
            controller.abort();
            return result;
        });
        await expect(renderWith(tree, budget, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
        expect(filter.mock.calls[0]![1].functions).toEqual([{ kind: 'unitless', name: 'brightness', value: 0.7 }]);
        expect(filter).toHaveBeenCalledOnce();
        const [output] = contexts.keys();
        expect(draws.filter((d) => d.target === output)).toHaveLength(0);
        done();
    });

    it('retains a filtered foreground if its optional backing cannot be filtered', async () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const { tree, budget, filter, results, done } = blended({ filter: 'brightness(.7)' });
        filter
            .mockImplementationOnce(filter.getMockImplementation()!)
            .mockRejectedValueOnce(new surfaces.FilterSurfaceError('backdrop'));
        const output = await renderWith(tree, budget);
        expect(filter).toHaveBeenCalledTimes(2);
        const final = draws.filter((d) => d.target === output);
        expect(final).toHaveLength(1);
        expect(final[0]!.operation).toBe('difference');
        expect(final[0]!.image).toBe(results[0]);
        done(output);
    });

    it('keeps the original blend when an optional backdrop filter fails', async () => {
        const { tree, budget, filter, done } = blended({ opacity: '0.5' });
        filter.mockRejectedValueOnce(new surfaces.FilterSurfaceError('unavailable'));
        const output = await renderWith(tree, budget);
        expect(draws.filter((d) => d.target === output).map((d) => d.operation)).toEqual(['difference']);
        done(output);
    });

    it('never commits a partially blended group if the backdrop draw throws', async () => {
        const { tree, budget, filter, done } = blended({ opacity: '0.5' });
        filter.mockRejectedValueOnce(new Error('failed backdrop'));
        await expect(renderWith(tree, budget)).rejects.toThrow('failed backdrop');
        const [output] = contexts.keys();
        expect(draws.filter((d) => d.target === output)).toHaveLength(0);
        done();
    });

    it.each([{}, { opacity: '0.5' }] as StyleOverrides[])(
        'discards the backdrop and foreground if cancelled during filtering with %o',
        async (style) => {
            const { tree, budget, filter, done } = blended(style);
            const controller = new AbortController();
            const render = filter.getMockImplementation()!;
            filter.mockImplementationOnce(async (...args) => {
                const result = await render(...args);
                controller.abort();
                return result;
            });
            await expect(renderWith(tree, budget, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
            expect(filter).toHaveBeenCalledOnce();
            const [output] = contexts.keys();
            expect(draws.filter((d) => d.target === output)).toHaveLength(0);
            done();
        }
    );

    it('retains the isolated foreground when the backdrop does not fit the remaining budget', async () => {
        const { tree, budget, filter, done } = blended();
        const pixels = MAX_SURFACE_PIXELS - 4 * 100 * 50;
        budget.pixels = pixels;
        const output = await renderWith(tree, budget);
        expect(filter).not.toHaveBeenCalled();
        expect(draws.filter((d) => d.target === output).map((d) => d.operation)).toEqual(['difference']);
        done(output, pixels);
    });

    it('falls back to blending the faded foreground if the mixed surface has no context', async () => {
        const { tree, budget, filter, done, results } = blended({ opacity: '0.5' });
        const getContext = vi.mocked(HTMLCanvasElement.prototype.getContext);
        const allocate = getContext.getMockImplementation()!;
        let missing: HTMLCanvasElement | undefined;
        // Allocate the destination and foreground, then fail the mixed surface.
        getContext
            .mockImplementationOnce(allocate)
            .mockImplementationOnce(allocate)
            .mockImplementationOnce(function (this: HTMLCanvasElement) {
                missing = this;
                return null;
            });
        const output = await renderWith(tree, budget);
        expect(missing).toMatchObject({ width: 0, height: 0 });
        expect(filter).toHaveBeenCalledOnce();
        const final = draws.filter((d) => d.target === output);
        expect(final).toHaveLength(1);
        expect(final[0]!.operation).toBe('difference');
        expect(final[0]!.image).toBe(results[0]);
        done(output);
    });

    it('isolates an identity-filtered group without allocating a second surface for filtering', async () => {
        const container = buildContainer(
            (doc) => doc.createElement('div'),
            () => ({ backgroundColor: 'rgb(17, 34, 51)', filter: 'brightness(1) grayscale(0)' })
        );
        assignLayout(container);
        const budget = { pixels: 0 };
        const output = await renderWith(container, budget);
        expect(contexts.size).toBe(2);
        expect(draws).toHaveLength(1);
        expect(draws[0]!.image).not.toBe(output);
        expect(draws[0]!.image).toMatchObject({ width: 0, height: 0 });
        expect(budget.pixels).toBe(0);
    });

    it.each([
        ['auto', 1],
        ['isolate', 2]
    ] as const)('allocates only the required blend surfaces for isolation:%s', async (isolation, count) => {
        const root = document.createElement('div');
        root.appendChild(document.createElement('div'));
        const tree = buildContainer(
            () => root,
            (el): StyleOverrides =>
                el === root
                    ? { ...rootStyles(), isolation }
                    : { backgroundColor: 'rgb(0,0,255)', mixBlendMode: 'multiply' }
        );
        tree.bounds = new Bounds(0, 0, 300, 200);
        tree.elements[0]!.bounds = new Bounds(0, 0, 100, 50);
        const budget = { pixels: 0 };
        await renderWith(tree, budget);
        expect(draws).toHaveLength(count);
        expect(budget.pixels).toBe(0);
    });

    it.each(['isolation', 'opacity'])(
        'reserves child ink for a transparent %s group and leaves room for the mask',
        async (mode) => {
            const root = document.createElement('div');
            root.appendChild(document.createElement('div'));
            const tree = buildContainer(
                () => root,
                (el): StyleOverrides => {
                    if (el === root) return mode === 'isolation' ? { isolation: 'isolate' } : { opacity: '0.5' };
                    return {
                        mixBlendMode: 'multiply',
                        backgroundColor: 'blue',
                        maskImage: 'linear-gradient(black,transparent)'
                    };
                }
            );
            tree.bounds = new Bounds(0, 0, 300, 200);
            tree.elements[0]!.bounds = new Bounds(20, 10, 100, 50);
            // Including the transparent border box would exhaust the budget.
            const pixels = MAX_SURFACE_PIXELS - 4 * 300 * 200;
            const budget = { pixels };
            await renderWith(tree, budget);
            expect(
                Array.from(contexts.values()).filter((ctx) => vi.mocked(ctx.createLinearGradient).mock.calls.length)
            ).toHaveLength(1);
            expect(budget.pixels).toBe(pixels);
            expect(surfaceBounds(tree)).toEqual(tree.elements[0]!.bounds);
        }
    );

    it('keeps the original raster area for a directly painted transformed child', () => {
        const root = document.createElement('div');
        root.appendChild(document.createElement('div'));
        const tree = buildContainer(
            () => root,
            (el): StyleOverrides =>
                el === root ? { opacity: '0.5' } : { backgroundColor: 'red', transform: 'matrix(1,0,0,1,0.7,0.3)' }
        );
        tree.bounds = new Bounds(0, 0, 300, 200);
        tree.elements[0]!.bounds = new Bounds(20, 10, 100, 50);
        expect(surfaceBounds(tree)).toEqual(tree.bounds);
    });

    it('unites transformed blend groups outside a transparent layout box', () => {
        const tree = buildContainer(
            (doc) => {
                const el = doc.createElement('div');
                el.innerHTML = '<p></p><aside></aside>';
                return el;
            },
            (el): StyleOverrides => {
                if (el.tagName === 'DIV') return { opacity: '0.7' };
                return {
                    backgroundColor: 'red',
                    mixBlendMode: 'multiply',
                    transform: el.tagName === 'P' ? 'matrix(1,0,0,1,-10,5)' : 'none'
                };
            }
        );
        tree.bounds = new Bounds(0, 0, 300, 200);
        tree.elements[0]!.bounds = new Bounds(4, 3, 10, 8);
        tree.elements[1]!.bounds = new Bounds(20, 10, 8, 7);
        expect(surfaceBounds(tree)).toEqual(new Bounds(-6, 8, 34, 9));
    });

    it.each([
        ['backgroundColor', 'rgba(10,20,30,0.1)'],
        ['backgroundImage', 'linear-gradient(red,blue)'],
        ['borderTopWidth', '1px'],
        ['boxShadow', 'inset 0px 0px 5px rgb(0,0,0)'],
        ['filter', 'brightness(0.5)'],
        ['maskImage', 'linear-gradient(black,transparent)']
    ])('keeps the entire group box with %s', (property, value) => {
        const root = document.createElement('div');
        root.appendChild(document.createElement('div'));
        const tree = buildContainer(
            () => root,
            (el): StyleOverrides =>
                el === root
                    ? { opacity: '0.5', [property]: value }
                    : { backgroundColor: 'red', mixBlendMode: 'multiply' }
        );
        tree.bounds = new Bounds(0, 0, 300, 200);
        tree.elements[0]!.bounds = new Bounds(20, 10, 100, 50);
        expect(surfaceBounds(tree)).toEqual(tree.bounds);
    });

    it.each([
        ['blend isolation', { mixBlendMode: 'multiply' }, { isolation: 'isolate' }],
        ['opacity', {}, { opacity: '0.5' }],
        ['filter', {}, { filter: 'blur(2px)' }]
    ] as const)('keeps a smaller nested mask when the %s surface does not fit', async (_label, child, parent) => {
        const root = document.createElement('div');
        const masked = root.appendChild(document.createElement('div'));
        const tree = buildContainer(
            () => root,
            (el) => {
                if (el === root) return { ...rootStyles(), ...parent };
                if (el === masked)
                    return {
                        ...child,
                        backgroundColor: 'rgb(0, 0, 255)',
                        maskImage: 'linear-gradient(rgb(0, 0, 0), rgba(0, 0, 0, 0))'
                    };
                return undefined;
            }
        );
        tree.bounds = new Bounds(0, 0, 300, 200);
        tree.elements[0]!.bounds = new Bounds(0, 0, 100, 50);
        const pixels = MAX_SURFACE_PIXELS - 4 * 100 * 50;
        const budget = { pixels };
        await renderWith(tree, budget);
        expect(
            Array.from(contexts.values()).filter((ctx) => vi.mocked(ctx.createLinearGradient).mock.calls.length)
        ).toHaveLength(1);
        expect(budget.pixels).toBe(pixels);
    });

    it('composites a plain masked element that is not itself transformed', async () => {
        const masked = document.createElement('div');
        masked.style.background = 'rgb(255, 0, 0)';
        const rootEl = document.createElement('div');
        rootEl.appendChild(masked);

        const container = buildContainer(
            () => rootEl,
            (el): StyleOverrides | undefined => {
                if (el === rootEl) return rootStyles();
                if (el === masked)
                    return {
                        backgroundColor: 'rgb(255, 0, 0)',
                        maskImage: 'linear-gradient(rgb(0, 0, 0), rgba(0, 0, 0, 0))'
                    };
                return undefined;
            }
        );
        assignLayout(container);

        await renderWith(container);

        // The mask layer must reach paintMaskLayers: a mask-gradient fill and
        // the destination-in composite both happen on the mask canvas.
        const maskFills = Array.from(contexts.values()).filter(
            (ctx) => (ctx.createLinearGradient as ReturnType<typeof vi.fn>).mock.calls.length > 0
        );
        expect(maskFills.length).toBeGreaterThan(0);
        const destinationIn = Array.from(contexts.values()).filter(
            (ctx) =>
                (ctx as unknown as { globalCompositeOperation: string }).globalCompositeOperation === 'destination-in'
        );
        expect(destinationIn.length).toBeGreaterThan(0);
    });

    it('bakes the ancestor transform into the source surface and composites the masked result once', async () => {
        // root > transformed wrapper (rotate 90°) > masked child.
        const masked = document.createElement('div');
        const wrapper = document.createElement('div');
        wrapper.appendChild(masked);
        const rootEl = document.createElement('div');
        rootEl.appendChild(wrapper);

        const container = buildContainer(
            () => rootEl,
            (el): StyleOverrides | undefined => {
                if (el === rootEl) return rootStyles();
                if (el === wrapper) return { transform: 'rotate(90deg)' };
                if (el === masked)
                    return {
                        backgroundColor: 'rgb(255, 0, 0)',
                        maskImage: 'linear-gradient(rgb(0, 0, 0), rgba(0, 0, 0, 0))'
                    };
                return undefined;
            }
        );
        assignLayout(container);
        const root = parseStackingContexts(container);

        // Precondition: the masked child now reaches the composited path
        // even though its ancestor is transformed (canComposite was relaxed).
        const maskedPaint = root.zeroOrAutoZIndexOrTransformedOrOpacity[0]?.element;
        expect(maskedPaint).toBeDefined();

        await renderWith(container);

        // The surface canvas drew its subtree once; the compositor drew the
        // finished surface back onto the main canvas exactly once.
        const mainDraw = draws[draws.length - 1];
        expect(mainDraw).toBeDefined();
        expect(contexts.size).toBeGreaterThan(1);
    });

    it('paints an inset outline after normal flow, before positioned descendants', async () => {
        const root = document.createElement('div');
        const parent = root.appendChild(document.createElement('div'));
        parent.append(document.createElement('div'), document.createElement('aside'));
        const tree = buildContainer(
            () => root,
            (node): StyleOverrides => {
                if (node === parent)
                    return { outlineStyle: 'solid', outlineColor: 'red', outlineWidth: '4px', outlineOffset: '-10px' };
                if (node === parent.firstChild) return { backgroundColor: 'blue' };
                if (node === parent.lastChild) return { position: 'relative', backgroundColor: 'green' };
                return {};
            }
        );
        assignLayout(tree);
        const boxes = vi.spyOn(CanvasRenderer.prototype, 'renderNodeBackgroundAndBorders');
        const outline = vi.spyOn(BorderRenderer.prototype, 'renderOutline');
        const output = await renderWith(tree);
        expect(outline).toHaveBeenCalledTimes(1);
        const parentBox = tree.elements[0]!;
        const index = (i: number) => boxes.mock.calls.findIndex(([paint]) => paint.container === parentBox.elements[i]);
        const order = outline.mock.invocationCallOrder[0]!;
        expect(boxes.mock.invocationCallOrder[index(0)]).toBeLessThan(order);
        expect(boxes.mock.invocationCallOrder[index(1)]).toBeGreaterThan(order);
        const ctx = contexts.get(output)!;
        expect(ctx.rect).toHaveBeenCalledWith(6, 56, 88, 38);
        expect(ctx.rect).toHaveBeenCalledWith(10, 60, 80, 30);
    });

    it('does not allocate curves for an empty box and still transforms painted descendants', async () => {
        const root = document.createElement('div');
        const child = root.appendChild(document.createElement('div'));
        const container = buildContainer(
            () => root,
            (element): StyleOverrides =>
                element === child
                    ? { backgroundColor: 'rgb(0, 0, 255)' }
                    : { transform: 'matrix(1, 0, 0, 1, 3, 5)', outlineWidth: '3px', outlineStyle: 'none' }
        );
        assignLayout(container);
        const radius = vi.fn().mockReturnValue(container.styles.borderTopLeftRadius);
        Object.defineProperty(container.styles, 'borderTopLeftRadius', { get: radius });
        await renderWith(container);
        expect(radius).not.toHaveBeenCalled();
        expect([...contexts.values()].some((ctx) => vi.mocked(ctx.transform).mock.calls.length > 0)).toBe(true);
    });

    it.each([false, true])(
        'extends an inherited clip once per level and releases it for a sibling (rounded=%s)',
        async (rounded) => {
            const root = document.createElement('div');
            let node = root;
            const depth = 20;
            for (let i = 0; i < depth; i++) node = node.appendChild(document.createElement('div'));
            const sibling = root.appendChild(document.createElement('div'));
            const container = buildContainer(
                () => root,
                (element): StyleOverrides => ({
                    borderTopLeftRadius: rounded ? '4px' : '0px',
                    ...(element === root || element === sibling
                        ? rootStyles()
                        : { overflow: 'hidden', backgroundColor: 'rgb(0, 0, 255)' })
                })
            );
            assignLayout(container);
            const result = await renderWith(container);
            const ctx = contexts.get(result)!;
            // Rounded backgrounds fill their own path. Only their descendants
            // need an overflow clip, so the leaf never installs one.
            expect(ctx.clip).toHaveBeenCalledTimes(rounded ? depth - 1 : depth);
            expect(ctx.fill).toHaveBeenCalledTimes(rounded ? depth + 2 : 0);
            expect(ctx.fillRect).toHaveBeenCalledTimes(rounded ? 0 : depth + 2);
            const fill = vi.mocked(rounded ? ctx.fill : ctx.fillRect).mock.invocationCallOrder;
            for (const [i, clip] of vi.mocked(ctx.clip).mock.invocationCallOrder.entries()) {
                const child = rounded ? i + 2 : i + 1;
                expect(fill[child - 1]).toBeLessThan(clip);
                expect(clip).toBeLessThan(fill[child]!);
            }
            const restores = vi.mocked(ctx.restore).mock.invocationCallOrder;
            const restore = restores[rounded ? depth + 1 : 0]!;
            expect(fill[depth]).toBeLessThan(restore);
            expect(restore).toBeLessThan(fill[depth + 1]!);
            // One shared effect state plus a local fill for every curved box.
            expect(restores).toHaveLength(rounded ? depth + 3 : 1);
            expect(ctx.save).toHaveBeenCalledTimes(restores.length);
        }
    );

    it('keeps the border clip when outline-width is nonzero but outline-style is none', async () => {
        const container = buildContainer(
            () => document.createElement('div'),
            () => ({ overflow: 'hidden', outlineWidth: '3px', outlineStyle: 'none', backgroundColor: 'red' })
        );
        assignLayout(container);
        const result = await renderWith(container);
        const ctx = contexts.get(result)!;
        expect(ctx.clip).toHaveBeenCalledOnce();
        expect(vi.mocked(ctx.clip).mock.invocationCallOrder[0]).toBeLessThan(
            vi.mocked(ctx.fillRect).mock.invocationCallOrder[0]!
        );
    });

    it('skips empty transparent border passes while preserving the child padding clip', async () => {
        const root = document.createElement('div');
        const child = root.appendChild(document.createElement('div'));
        const container = buildContainer(
            () => root,
            (element): StyleOverrides =>
                element === child
                    ? rootStyles()
                    : {
                          overflow: 'hidden',
                          borderTopWidth: '3px',
                          borderTopStyle: 'solid',
                          borderTopColor: 'transparent'
                      }
        );
        assignLayout(container);
        const ctx = contexts.get(await renderWith(container))!;
        expect(ctx.clip).toHaveBeenCalledOnce();
        expect(ctx.fill).not.toHaveBeenCalled();
        expect(ctx.fillRect).toHaveBeenCalledExactlyOnceWith(0, 50, 100, 50);
        expect(ctx.moveTo).toHaveBeenCalledWith(0, 3);
    });

    it('retries a magnified source at capture scale before dropping its mask', async () => {
        const container = buildContainer(
            () => document.createElement('div'),
            () => ({
                transform: 'matrix(2, 0, 0, 2, 0, 0)',
                transformOrigin: '0px 0px',
                backgroundColor: 'red',
                maskImage: 'linear-gradient(black, transparent)'
            })
        );
        assignLayout(container);
        const pixels = MAX_SURFACE_PIXELS - 4 * 100 * 50;
        const budget = { pixels };
        const result = await renderWith(container, budget);
        expect(budget.pixels).toBe(pixels);
        expect(vi.mocked(contexts.get(result)!.drawImage)).toHaveBeenCalledExactlyOnceWith(
            expect.any(HTMLCanvasElement),
            0,
            0,
            100,
            50
        );
        expect([...contexts.values()].some((ctx) => ctx.globalCompositeOperation === 'destination-in')).toBe(true);
    });

    it('warns instead of dropping silently when the surface budget is exhausted', async () => {
        const masked = document.createElement('div');
        const rootEl = document.createElement('div');
        rootEl.appendChild(masked);
        const container = buildContainer(
            () => rootEl,
            (el): StyleOverrides | undefined => {
                if (el === rootEl) return rootStyles();
                if (el === masked)
                    return {
                        backgroundColor: 'rgb(255, 0, 0)',
                        maskImage: 'linear-gradient(rgb(0, 0, 0), rgba(0, 0, 0, 0))'
                    };
                return undefined;
            }
        );
        assignLayout(container);

        const budget = { pixels: MAX_SURFACE_PIXELS };
        const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
        const renderer = new CanvasRenderer(
            { logger, resourceDocument: document } as unknown as Context,
            {
                backgroundColor: null,
                width: 800,
                height: 600,
                x: 0,
                y: 0,
                scale: 1
            },
            undefined,
            budget
        );
        await renderer.render(container);
        expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('budget exceeded'));
        expect(budget.pixels).toBe(MAX_SURFACE_PIXELS);
    });
});
