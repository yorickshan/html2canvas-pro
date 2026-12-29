import { describe, it, expect, afterEach, vi } from 'vitest';
import {
    parseStackingContexts,
    hasOverflowClip,
    resolveAxisRadius,
    buildClipPathEffect,
    ElementPaint,
    StackingContext
} from '../stacking-context';
import { ElementContainer } from '../../dom/element-container';
import { parseTree } from '../../dom/node-parser';
import { Context } from '../../core/context';
import { FEATURES } from '../../core/features';
import { Html2CanvasConfig } from '../../config';
import { Bounds } from '../../css/layout/bounds';
import { OUTLINE_STYLE } from '../../css/property-descriptors/outline';
import { ZERO_LENGTH, FIFTY_PERCENT } from '../../css/types/length-percentage';
import { CLIP_PATH_TYPE } from '../../css/property-descriptors/clip-path';
import { OVERFLOW } from '../../css/property-descriptors/overflow';
import { DISPLAY } from '../../css/property-descriptors/display';
import { EffectTarget, EffectType, isClipEffect, isClipPathEffect } from '../effects';
import { surfaceBounds } from '../canvas/surface-bounds';
import { transformMatrix } from '../element-transform';
import { applyMatrixToPoint } from '../matrix';
import { MIX_BLEND_MODE } from '../../css/property-descriptors/mix-blend-mode';
import { OLElementContainer } from '../../dom/elements/ol-element-container';
import { LIElementContainer } from '../../dom/elements/li-element-container';
import { createMockContext } from '../__mocks__/canvas';

describe('resolveAxisRadius', () => {
    it('uses unsigned distances for centres outside the reference box', () => {
        expect(resolveAxisRadius('closest-side', -2, 6, 46, 40)).toBe(8);
        expect(resolveAxisRadius('closest-side', 54, 6, 46, 40)).toBe(8);
        expect(resolveAxisRadius('farthest-side', 54, 6, 46, 40)).toBe(48);
    });

    it('closest-side returns min distance to nearest edge', () => {
        const r = resolveAxisRadius('closest-side', 50, 0, 100, 100);
        expect(r).toBe(50); // min(50-0, 100-50) = 50
    });

    it('farthest-side returns max distance to farthest edge', () => {
        const r = resolveAxisRadius('farthest-side', 20, 0, 100, 100);
        expect(r).toBe(80); // max(20-0, 100-20) = 80
    });

    it('resolves a length-percentage radius against the reference dimension', () => {
        const radius = { type: 0, number: 15, flags: 4 } as never;
        expect(resolveAxisRadius(radius, 50, 0, 100, 200)).toBe(15);
    });
});

describe('hasOverflowClip', () => {
    it('preserves explicit inline clipping in Gecko but ignores overflow:hidden', () => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        try {
            const style = {
                display: DISPLAY.INLINE,
                overflowX: OVERFLOW.CLIP,
                overflowY: OVERFLOW.CLIP
            } as ElementContainer['styles'];
            expect(hasOverflowClip(style)).toBe(true);
            style.overflowX = style.overflowY = OVERFLOW.HIDDEN;
            expect(hasOverflowClip(style)).toBe(false);
        } finally {
            model.mockRestore();
        }
    });

    it.each([
        [DISPLAY.INLINE, false],
        [DISPLAY.INLINE_BLOCK, true],
        [DISPLAY.INLINE_FLEX, true],
        [DISPLAY.INLINE_GRID, true]
    ] as const)('applies overflow to container boxes (display %s)', (display, clips) => {
        const style = { display, overflowX: OVERFLOW.CLIP, overflowY: OVERFLOW.CLIP } as ElementContainer['styles'];
        expect(hasOverflowClip(style)).toBe(clips);
    });

    it('returns true when overflowX is HIDDEN', () => {
        const mock: ElementContainer['styles'] = {
            overflowX: OVERFLOW.HIDDEN,
            overflowY: OVERFLOW.VISIBLE
        } as never;
        expect(hasOverflowClip(mock)).toBe(true);
    });

    it('returns true when overflowY is SCROLL', () => {
        const mock: ElementContainer['styles'] = {
            overflowX: OVERFLOW.VISIBLE,
            overflowY: OVERFLOW.SCROLL
        } as never;
        expect(hasOverflowClip(mock)).toBe(true);
    });

    it('returns false when both are VISIBLE', () => {
        const mock: ElementContainer['styles'] = {
            overflowX: OVERFLOW.VISIBLE,
            overflowY: OVERFLOW.VISIBLE
        } as never;
        expect(hasOverflowClip(mock)).toBe(false);
    });
});

describe('buildClipPathEffect', () => {
    const NO_RADII = {
        topLeftRadius: [],
        topRightRadius: [],
        bottomRightRadius: [],
        bottomLeftRadius: []
    };
    const length = (n: number) => ({ type: 0, number: n, flags: 4 });

    it('returns null for NONE clip-path', () => {
        const result = buildClipPathEffect({ type: CLIP_PATH_TYPE.NONE }, new Bounds(0, 0, 100, 100));
        expect(result).toBeNull();
    });

    it('creates an inset clip effect', () => {
        const result = buildClipPathEffect(
            {
                type: CLIP_PATH_TYPE.INSET,
                left: length(10),
                top: length(10),
                right: length(10),
                bottom: length(10),
                ...NO_RADII
            },
            new Bounds(0, 0, 100, 100)
        );
        expect(result).not.toBeNull();
    });

    it('inset clip effect draws a rect, clamping overlapping insets to zero', () => {
        const ctx = createMockContext();
        const effect = buildClipPathEffect(
            {
                type: CLIP_PATH_TYPE.INSET,
                left: length(60),
                top: length(60),
                right: length(60),
                bottom: length(60),
                ...NO_RADII
            },
            new Bounds(10, 20, 100, 100)
        )!;
        effect.applyClip(ctx as unknown as CanvasRenderingContext2D);
        // x = 10 + 60, y = 20 + 60, w = max(0, 100 - 60 - 60) = 0
        expect(ctx.rect).toHaveBeenCalledWith(70, 80, 0, 0);
        expect(ctx.clip).toHaveBeenCalled();
    });

    it.each([
        ['closest-side', 3],
        ['farthest-side', 15],
        ['closest-corner', 5],
        ['farthest-corner', 17]
    ] as const)('resolves %s from a circle centre outside a translated box', (radius, expected) => {
        const ctx = createMockContext();
        const effect = buildClipPathEffect(
            { type: CLIP_PATH_TYPE.CIRCLE, radius, cx: length(-3), cy: length(4) },
            new Bounds(10, 20, 12, 12)
        )!;
        effect.applyClip(ctx);
        expect(ctx.arc).toHaveBeenCalledWith(7, 24, expected, 0, 2 * Math.PI);
    });

    it('resolves ellipse side and corner keywords independently', () => {
        const ctx = createMockContext();
        const effect = buildClipPathEffect(
            { type: CLIP_PATH_TYPE.ELLIPSE, rx: 'closest-corner', ry: 'farthest-side', cx: length(3), cy: length(4) },
            new Bounds(10, 20, 12, 12)
        )!;
        effect.applyClip(ctx);
        expect(ctx.ellipse).toHaveBeenCalledWith(13, 24, 5, 8, 0, 0, 2 * Math.PI);
    });

    it.each(['closest-side', 'farthest-side'] as const)('circle effect resolves %s radius', (radius) => {
        const ctx = createMockContext();
        const effect = buildClipPathEffect(
            { type: CLIP_PATH_TYPE.CIRCLE, radius, cx: length(50), cy: length(50) },
            new Bounds(0, 0, 100, 100)
        )!;
        effect.applyClip(ctx as unknown as CanvasRenderingContext2D);
        expect(ctx.arc).toHaveBeenCalled();
        const arcArgs = (ctx.arc as ReturnType<typeof vi.fn>).mock.calls[0] as number[];
        expect(arcArgs[2]).toBe(radius === 'closest-side' ? 50 : 50);
    });

    it('circle effect resolves a percentage against the diagonal-derived reference', () => {
        const ctx = createMockContext();
        const effect = buildClipPathEffect(
            { type: CLIP_PATH_TYPE.CIRCLE, radius: length(50), cx: length(50), cy: length(50) },
            new Bounds(0, 0, 100, 100)
        )!;
        effect.applyClip(ctx as unknown as CanvasRenderingContext2D);
        // reference = sqrt(100^2 + 100^2) / sqrt(2) = 100; r = 50% * 100 = 50
        const arcArgs = (ctx.arc as ReturnType<typeof vi.fn>).mock.calls[0] as number[];
        expect(arcArgs[2]).toBeCloseTo(50, 5);
    });

    it('ellipse effect draws an ellipse using per-axis radii', () => {
        const ctx = createMockContext();
        const effect = buildClipPathEffect(
            {
                type: CLIP_PATH_TYPE.ELLIPSE,
                rx: 'farthest-side',
                ry: 'closest-side',
                cx: length(40),
                cy: length(30)
            },
            new Bounds(0, 0, 100, 100)
        )!;
        effect.applyClip(ctx as unknown as CanvasRenderingContext2D);
        expect(ctx.ellipse).toHaveBeenCalledWith(40, 30, 60, 30, 0, 0, Math.PI * 2);
    });

    it.each([
        [20, 30, 12],
        [25, 25, 10]
    ])('fits overlapping radii after a %spx horizontal inset', (inset, x, y) => {
        const ctx = createMockContext();
        const half = FIFTY_PERCENT;
        const effect = buildClipPathEffect(
            {
                type: CLIP_PATH_TYPE.INSET,
                top: length(5),
                left: length(inset),
                right: length(inset),
                bottom: length(5),
                radii: [
                    [half, half],
                    [half, half],
                    [half, half],
                    [half, half]
                ]
            },
            new Bounds(2, 3, 100, 40)
        )!;
        effect.applyClip(ctx);
        expect(ctx.roundRect).toHaveBeenCalledWith(2 + inset, 8, 100 - inset * 2, 30, Array(4).fill({ x, y }));
        expect(ctx.bezierCurveTo).not.toHaveBeenCalled();
        expect(ctx.clip).toHaveBeenCalledOnce();
    });

    it('polygon effect traces all vertices', () => {
        const ctx = createMockContext();
        const effect = buildClipPathEffect(
            {
                type: CLIP_PATH_TYPE.POLYGON,
                points: [
                    [length(0), length(0)],
                    [length(100), length(0)],
                    [length(50), length(100)]
                ]
            },
            new Bounds(10, 10, 100, 100)
        )!;
        effect.applyClip(ctx as unknown as CanvasRenderingContext2D);
        expect(ctx.moveTo).toHaveBeenCalledWith(10, 10);
        expect(ctx.lineTo).toHaveBeenCalledWith(110, 10);
        expect(ctx.lineTo).toHaveBeenCalledWith(60, 110);
        expect(ctx.closePath).toHaveBeenCalled();
        expect(ctx.clip).toHaveBeenCalled();
    });

    it('polygon effect with no points clips everything', () => {
        const ctx = createMockContext();
        const effect = buildClipPathEffect({ type: CLIP_PATH_TYPE.POLYGON, points: [] }, new Bounds(0, 0, 100, 100))!;
        effect.applyClip(ctx as unknown as CanvasRenderingContext2D);
        expect(ctx.moveTo).not.toHaveBeenCalled();
        expect(ctx.clip).toHaveBeenCalled();
    });

    it('path effect clips with a Path2D translated to the element origin', async () => {
        const ctx = createMockContext();
        vi.stubGlobal(
            'Path2D',
            class {
                d: string;
                constructor(d: string) {
                    this.d = d;
                }
            }
        );
        try {
            const effect = buildClipPathEffect(
                { type: CLIP_PATH_TYPE.PATH, d: 'M0 0 L10 10' },
                new Bounds(5, 5, 100, 100)
            )!;
            effect.applyClip(ctx as unknown as CanvasRenderingContext2D);
            expect(ctx.translate).toHaveBeenCalledWith(5, 5);
            expect(ctx.clip).toHaveBeenCalled();
            expect(ctx.setTransform).toHaveBeenCalled();
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('restores the original transform even when clipping a Path2D fails', () => {
        vi.stubGlobal('Path2D', class {});
        try {
            const ctx = createMockContext();
            const matrix = ctx.getTransform();
            vi.mocked(ctx.clip).mockImplementation(() => {
                throw new Error('unsupported clip');
            });
            const effect = buildClipPathEffect(
                { type: CLIP_PATH_TYPE.PATH, d: 'M0 0 H10 V10 Z' },
                new Bounds(7, 8, 100, 100)
            )!;
            expect(() => effect.applyClip(ctx)).not.toThrow();
            expect(ctx.translate).toHaveBeenCalledWith(7, 8);
            expect(ctx.setTransform).toHaveBeenCalledWith(matrix);
        } finally {
            vi.unstubAllGlobals();
        }
    });

    it('path effect swallows unsupported Path2D environments', () => {
        const ctx = createMockContext();
        // No Path2D global in this environment -> the callback must not throw.
        const effect = buildClipPathEffect(
            { type: CLIP_PATH_TYPE.PATH, d: 'M0 0 L10 10' },
            new Bounds(5, 5, 100, 100)
        )!;
        expect(() => effect.applyClip(ctx as unknown as CanvasRenderingContext2D)).not.toThrow();
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Style-aware harness: each element can be given its own computed style so
// parseStackingContexts is driven with realistic CSS inputs.
// ─────────────────────────────────────────────────────────────────────────────

type StyleOverrides = Record<string, string>;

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
    quotes: 'none'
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

/**
 * Parse a DOM fragment into an ElementContainer tree using per-element styles.
 * `stylesOf` is called for the root and every descendant.
 */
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

/** Give every container a deterministic non-zero box so curves are meaningful. */
const assignLayout = (container: ElementContainer, left = 0, top = 0, width = 100, height = 50): void => {
    container.bounds = new Bounds(left, top, width, height);
    container.elements.forEach((child, i) => assignLayout(child, left + i * 10, top + height, width, height));
};

const buildPaintTree = (container: ElementContainer, parent: ElementPaint | null = null): ElementPaint => {
    const paint = new ElementPaint(container, parent);
    for (const child of container.elements) buildPaintTree(child, paint);
    return paint;
};

const tagOf = (paint: ElementPaint | StackingContext): string | null => {
    const container = paint instanceof StackingContext ? paint.element.container : paint.container;
    return container && (container as unknown as { tagName?: string }).tagName
        ? ((container as unknown as { tagName: string }).tagName as string)
        : null;
};

/** Collects every ElementPaint reachable in a stacking context tree. */
const collectPaints = (ctx: StackingContext): ElementPaint[] => [
    ctx.element,
    ...ctx.inlineLevel,
    ...ctx.nonInlineLevel,
    ...[
        ...ctx.negativeZIndex,
        ...ctx.zeroOrAutoZIndexOrTransformedOrOpacity,
        ...ctx.positiveZIndex,
        ...ctx.nonPositionedFloats,
        ...ctx.nonPositionedInlineLevel
    ].flatMap((child) => collectPaints(child))
];

const listValuesOf = (root: StackingContext): (string | undefined)[] =>
    collectPaints(root)
        .filter((paint) => paint.container instanceof LIElementContainer)
        .map((paint) => paint.listValue);

describe('ElementPaint effect construction', () => {
    afterEach(() => vi.restoreAllMocks());

    const paintOf = (styles: StyleOverrides): ElementPaint =>
        new ElementPaint(
            buildContainer(
                () => document.createElement('div'),
                () => styles
            ),
            null
        );

    it('plain element produces no effects', () => {
        expect(paintOf({}).effects).toHaveLength(0);
    });

    it('uses the CSS box for a native control clip, independent of the centred control glyph', () => {
        const box = buildContainer(
            () => Object.assign(document.createElement('input'), { type: 'checkbox' }),
            () => ({ clipPath: 'inset(0) padding-box', appearance: 'auto' })
        );
        box.bounds = new Bounds(2, 6, 40, 16);
        box.controlBounds = new Bounds(14, 6, 16, 16);
        expect(box.clipBoxStyle?.borderLeftWidth).toBe(0);
        const effect = new ElementPaint(box, null).effects.find(isClipPathEffect)!;
        const ctx = createMockContext();
        effect.applyClip(ctx);
        expect(ctx.rect).toHaveBeenCalledWith(2, 6, 40, 16);
    });

    it.each(['blink', 'gecko'] as const)('aligns the %s layer without changing layout or the local origin', (model) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
        const container = buildContainer(
            () => document.createElement('div'),
            () => ({ transform: 'matrix(-1, 0, 0, -1, 0, 0)', transformOrigin: '0px 0px' })
        );
        const rect = (container.bounds = new Bounds(10.125, 5.25, 20.625, 10.5));
        const paint = new ElementPaint(container, null, model === 'blink' ? 1 : 2);
        const matrix = transformMatrix(paint.effects);
        expect(applyMatrixToPoint(matrix, rect.left, rect.top)).toEqual([10, 5]);
        expect(container.bounds).toBe(rect);
        if (model === 'blink')
            expect(paint.curves.rectangle).toEqual({ left: 10.125, top: 5.25, width: 21, height: 11 });
        else expect(paint.curves.borderBox[0]).toMatchObject({ x: rect.left, y: rect.top });
    });

    it.each([
        ['blink', '1 1', 10.125, 5.25],
        ['blink', '-1 1', 10, 5.25],
        ['blink', '1 2', 10.125, 5],
        ['gecko', '1 1', 10, 5]
    ] as const)('keeps only the subpixel offsets propagated by %s scale %s', (model, scale, left, top) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
        const container = buildContainer(
            () => document.createElement('div'),
            () => ({ scale, translate: '3px 2px', transformOrigin: '0px 0px' })
        );
        const rect = (container.bounds = new Bounds(10.125, 5.25, 20, 10));
        const paint = new ElementPaint(container, null, 1);
        expect(applyMatrixToPoint(transformMatrix(paint.effects), rect.left, rect.top)).toEqual([left + 3, top + 2]);
        expect(paint.effects).toHaveLength(2);
    });

    it.each(['blink', 'gecko'] as const)(
        'aligns nested %s layers once across a plain wrapper and a text mask',
        (model) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
            const root = document.createElement('div');
            const wrapper = document.createElement('span');
            const inner = document.createElement('div');
            root.append(wrapper);
            wrapper.append(inner);
            const container = buildContainer(
                () => root,
                (el) => (el === wrapper ? undefined : { scale: '2', transformOrigin: '0px 0px' })
            );
            const middle = container.elements[0]!;
            const child = middle.elements[0]!;
            container.bounds = new Bounds(10.125, 5.25, 20, 10);
            middle.bounds = new Bounds(10.375, 5.375, 15, 8);
            child.bounds = new Bounds(10.625, 5.75, 10, 5);
            const parent = new ElementPaint(container, null, 1);
            const pass = new ElementPaint(middle, parent);
            const nested = new ElementPaint(child, pass);
            expect(pass.effects).toHaveLength(0);
            if (model === 'blink') expect(pass.curves.rectangle).toMatchObject({ left: 10.125, top: 5.25 });
            const matrix = transformMatrix(nested.effects);
            expect(applyMatrixToPoint(matrix, child.bounds.left, child.bounds.top)).toEqual([11.125, 6.25]);
            expect(transformMatrix(new ElementPaint(child, null).effects)).toEqual(matrix);
            const composed = transformMatrix(nested.effects, transformMatrix(parent.effects));
            expect(applyMatrixToPoint(composed, child.bounds.left, child.bounds.top)).toEqual([12, 7]);
        }
    );

    it('includes a scaled Blink background overhang in an ancestor surface', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const root = document.createElement('div');
        root.append(document.createElement('div'));
        const container = buildContainer(
            () => root,
            (el) => (el === root ? undefined : { scale: '4', transformOrigin: '0px 0px' })
        );
        container.bounds = new Bounds(0, 0, 1, 1);
        const child = container.elements[0]!;
        child.bounds = new Bounds(10.125, 5.25, 9.5, 7.5);
        new ElementPaint(child, new ElementPaint(container, null, 1));
        const ink = surfaceBounds(container)!;
        expect(ink.left + ink.width).toBeGreaterThanOrEqual(50);
        expect(ink.top + ink.height).toBeGreaterThanOrEqual(37);
    });

    it('limits baseline snapping to a single WebKit layer with integral device extents', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const layer = buildContainer(
            () => document.createElement('div'),
            () => ({ transform: 'matrix(-1, 0, 0, -1, 0, 0)' })
        );
        const plain = buildContainer(
            () => document.createElement('span'),
            () => ({})
        );
        layer.bounds = new Bounds(10.25, 5.75, 20.5, 11.5);
        const parent = new ElementPaint(layer, null, 2);
        const child = new ElementPaint(plain, parent);
        expect(parent.snapTextBaseline).toBe(true);
        expect(child.snapTextBaseline).toBe(true);
        const nested = new ElementPaint(layer, child);
        expect(nested.snapTextBaseline).toBe(false);
        expect(new ElementPaint(plain, nested).snapTextBaseline).toBe(false);
        expect(new ElementPaint(layer, null, 1).snapTextBaseline).toBe(false);
        expect(new ElementPaint(plain, null, 2).snapTextBaseline).toBeUndefined();
        // Even integral device extents can have a different hinted
        // ascent when the raster scale changes.
        layer.bounds = new Bounds(10.25, 5.75, 56, 22);
        for (const scale of [1.5, 2.5, 3, 4]) {
            expect(new ElementPaint(layer, null, scale).snapTextBaseline).toBeUndefined();
        }
    });

    it('aligns the WebKit layer before applying an unsnapped transform origin', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const container = buildContainer(
            () => document.createElement('div'),
            () => ({
                transform: 'matrix(-1, 0, 0, -1, 0, 0)',
                transformOrigin: '5.125px 3px'
            })
        );
        const rect = (container.bounds = new Bounds(10.125, 5.25, 20.625, 10.5));
        const paint = new ElementPaint(container, null, 2);
        expect(transformMatrix(paint.effects)).toEqual([-1, 0, 0, -1, 30.25, 17]);
        expect(paint.curves.rectangle).toEqual({ left: 10, top: 5.5, width: 21, height: 10.5 });
        expect(container.bounds).toBe(rect);
    });

    it.each(['brightness(0.72)', 'blur(0px)', 'drop-shadow(2px 2px 1px red)'])(
        'aligns Gecko children relative to the rounded CSS origin of %s',
        (filter) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
            const root = document.createElement('div');
            root.append(document.createElement('div'));
            const container = buildContainer(
                () => root,
                (node) => (node === root ? { filter } : undefined)
            );
            const child = container.elements[0]!;
            const bounds = (container.bounds = new Bounds(14.125, 14.125, 40, 40));
            child.bounds = new Bounds(17, 18, 10, 8);
            const parent = new ElementPaint(container, null, 1.25);
            const paint = new ElementPaint(child, parent);
            expect(paint.curves.rectangle).toEqual({ left: 17.2, top: 18, width: 9.6, height: 8 });
            expect(container.bounds).toBe(bounds);
            expect(transformMatrix(paint.effects)).toEqual([1, 0, 0, 1, 0, 0]);
        }
    );

    it.each([
        ['a horizontal and vertical tie', 1.25, 4.4, 12, 'none', 6, 'none'],
        ['a high-density tie', 2.5, 7.4, 12, 'none', 19, 'none'],
        ['a fractional width and height', 2.5, 7.4, 11.9, 'none', 19, 'none'],
        ['a fractional box shadow', 2.5, 7.4, 11.9, 'none', 18, 'inset 0 1px 1px red'],
        ['a second fractional filter', 2.5, 7.4, 11.9, 'contrast(.8)', 18, 'none'],
        ['a box shadow', 1.25, 4.4, 12, 'none', 5, 'inset 0 1px 1px red'],
        ['another filter', 1.25, 4.4, 12, 'contrast(.8)', 5, 'none'],
        ['a fractional extent', 1.25, 4.4, 12.125, 'none', 5, 'none'],
        ['a non-binary grid', 1.2, 125 / 60, 10, 'none', 2, 'none'],
        ['the previous layout unit', 1.25, 4.4 - 1 / 60, 12, 'none', 5, 'none']
    ] as const)('aligns a zoomed Gecko filter child at %s', (_, scale, distance, size, filter, edge, boxShadow) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const root = document.createElement('div');
        root.append(document.createElement('div'));
        const container = buildContainer(
            () => root,
            (node) => (node === root ? { filter: 'brightness(.72)', boxShadow: 'none' } : { filter, boxShadow })
        );
        container.bounds = new Bounds(13, 7, 60, 40);
        // Emulate the precision of the child DOMRect before undoing CSS zoom.
        const client = (start: number) => Math.round((start + distance) * 65536) / 65536;
        const x = client(13);
        const y = client(7);
        const child = container.elements[0]!;
        const original = (child.bounds = new Bounds(x, y, size, size));
        child.layoutZoom = { scale: 2, x: -x, y: -y };
        const parent = new ElementPaint(container, null, scale);
        const rect = new ElementPaint(child, parent).curves.rectangle!;
        expect((rect.left * 2 - x - 13) * scale).toBeCloseTo(edge);
        expect((rect.top * 2 - y - 7) * scale).toBeCloseTo(edge);
        if (size === 12) expect([rect.width, rect.height]).toEqual([size, size]);
        expect(child.bounds).toBe(original);
    });

    it.each([
        ['small solid', 0, 'none', 19],
        ['large origin', 65536, 'none', 18],
        ['gradient', 0, 'linear-gradient(red,blue)', 18]
    ] as const)('bounds the half-pixel correction for a Gecko %s', (_label, origin, backgroundImage, expected) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const child = buildContainer(
            (doc) => doc.createElement('div'),
            () => ({ backgroundImage, boxShadow: 'none', filter: 'none' })
        );
        const x = origin + Math.round(7.4 * 65536) / 65536;
        child.bounds = new Bounds(x, x, 11.9, 8);
        child.layoutZoom = { scale: 2, x: -x, y: -x };
        const rect = new ElementPaint(child, null, 2.5).curves.rectangle!;
        expect((rect.left * 2 - x - origin) * 2.5).toBeCloseTo(expected);
        expect((rect.top * 2 - x - origin) * 2.5).toBeCloseTo(expected);
    });

    it('does not move an isolated Gecko trailing edge across a half-pixel boundary', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const child = buildContainer(
            (doc) => doc.createElement('div'),
            () => ({ boxShadow: 'none', filter: 'none' })
        );
        const left = 212.4166717529297;
        const top = 212.9499969482422;
        child.bounds = new Bounds(left, top, 12.983322143554688 / 2, 8.900009155273438 / 2);
        child.layoutZoom = { scale: 2, x: -left, y: -top };
        const rect = new ElementPaint(child, null, 2.5).curves.rectangle!;
        expect(((rect.left + rect.width) * 2 - left) * 2.5).toBeCloseTo(563);
    });

    it('shares one Gecko filter offset through a zoomed branch without shifting its layout', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const root = document.createElement('div');
        root.appendChild(document.createElement('div')).append(document.createElement('div'));
        const container = buildContainer(
            () => root,
            (node) => (node === root ? { filter: 'contrast(0.5)' } : undefined)
        );
        container.bounds = new Bounds(14, 14, 60, 40);
        const first = container.elements[0]!;
        const second = first.elements[0]!;
        const zoom = { scale: 2, x: -14, y: -14 };
        first.layoutZoom = second.layoutZoom = zoom;
        first.bounds = second.bounds = new Bounds(17.4, 17.4, 8, 8);
        const parent = new ElementPaint(container, null, 1.25);
        const child = new ElementPaint(first, parent);
        const grandchild = new ElementPaint(second, child);
        expect(child.curves.rectangle?.left).toBeCloseTo(17.6);
        expect(grandchild.curves.rectangle).toEqual(child.curves.rectangle);
        expect(first.paintOffset).toBe(second.paintOffset);
        expect(first.layoutZoom).toEqual({ scale: 2, x: -14, y: -14 });
    });

    it.each([
        ['gecko', 'none', 14],
        ['gecko', 'url(#shadow)', 14],
        ['gecko', 'blur(1px)', 16],
        ['webkit', 'blur(1px)', 14],
        ['blink', 'blur(1px)', 14]
    ] as const)('retains the existing %s alignment for %s at %s', (model, filter, left) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
        const container = buildContainer(
            () => document.createElement('div'),
            () => ({ filter })
        );
        container.bounds = new Bounds(left, left, 40, 24);
        const paint = new ElementPaint(container, null, 1.25);
        expect(paint.curves.rectangle?.left).toBe(Math.round(left * 1.25) / 1.25);
        expect(container.paintOffset).toBeUndefined();
    });

    it('separates WebKit frame zoom from a fractional output scale for flat borders', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const root = document.createElement('div');
        root.append(document.createElement('div'));
        const container = buildContainer(
            () => root,
            () => ({ borderLeftWidth: '1px', borderLeftStyle: 'solid' })
        );
        assignLayout(container);
        const inset = (zoomedFrame: boolean) => {
            const resources = { markers: [], grid: 1.25, zoomedFrame };
            return collectPaints(parseStackingContexts(container, resources)).map(
                (paint) => paint.curves.topLeftPaddingBox
            );
        };
        expect(inset(false)).toMatchObject([{ x: 1 }, { x: 1 }]);
        expect(inset(true)).toMatchObject([{ x: 0.8 }, { x: 0.8 }]);

        // An outline or a transformed layer has its own edge coverage.
        Object.assign(container.styles, { outlineWidth: 2, outlineStyle: OUTLINE_STYLE.SOLID });
        Object.assign(container.elements[0]!.styles, { translate: [ZERO_LENGTH, ZERO_LENGTH] });
        expect(inset(true)).toMatchObject([{ x: 1 }, { x: 1 }]);
    });

    it('keeps the same WebKit grid for a transformed descendant', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const root = document.createElement('div');
        root.append(document.createElement('div'));
        const container = buildContainer(
            () => root,
            () => ({ rotate: '90deg', transformOrigin: '0px 0px' })
        );
        assignLayout(container, 0.5, 0.25, 20, 10);
        const parent = new ElementPaint(container, null, 1);
        const child = new ElementPaint(container.elements[0]!, parent);
        const matrix = transformMatrix(child.effects);
        expect(matrix[4]).toBeCloseTo(11);
        expect(matrix[5]).toBeCloseTo(9);
        expect(child.curves.rectangle).toMatchObject({ left: 1, top: 10, width: 20, height: 10 });
    });

    it('snaps the WebKit shape origin and size independently of background edges', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const box = buildContainer(
            () => document.createElement('div'),
            () => ({ clipPath: 'inset(0px)' })
        );
        box.bounds = new Bounds(2.25, 3.25, 11.5, 8.25);
        const paint = new ElementPaint(box, null, 2);
        const ctx = createMockContext();
        paint.effects.find(isClipPathEffect)!.applyClip(ctx);
        expect(ctx.rect).toHaveBeenCalledWith(2.5, 3.5, 11.5, 8.5);
        expect(paint.curves.rectangle).toEqual({ left: 2.5, top: 3.5, width: 11.5, height: 8 });
    });

    it('opacity below 1 adds an OpacityEffect', () => {
        const paint = paintOf({ opacity: '0.5' });
        expect(paint.effects).toHaveLength(1);
        expect(paint.effects[0]?.type).toBe(EffectType.OPACITY);
    });

    it.each([
        [23, false],
        [23.5, false],
        [-179.999999, false],
        [180, true],
        [-180, true],
        [360, false],
        [-540, true],
        [720, false]
    ] as const)('shares the Blink rotation grid for %s degrees', (angle, reversed) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const { container } = paintOf({ rotate: angle + 'deg' });
        container.bounds = new Bounds(0.25, 0.125, 20, 10);
        const paint = new ElementPaint(container, null, 1);
        expect(Boolean(paint.scaledLayer)).toBe(reversed);
        if (angle === 360 || angle === 720) expect(container.paintOffset).toBeUndefined();
        else expect(container.paintOffset).toMatchObject({ dx: -0.25, dy: -0.125 });
    });

    it('rotate adds a TransformEffect with the rotation matrix', () => {
        const paint = paintOf({ rotate: '90deg' });
        const transform = paint.effects[0] as unknown as { matrix: number[] };
        expect(transform.matrix[0]).toBeCloseTo(0, 5); // cos(90deg)
        expect(transform.matrix[1]).toBeCloseTo(1, 5); // sin(90deg)
        expect(transform.matrix[2]).toBeCloseTo(-1, 5);
        expect(transform.matrix[3]).toBeCloseTo(0, 5);
    });

    it('transform adds a TransformEffect carrying the parsed matrix', () => {
        const paint = paintOf({ transform: 'matrix(1, 0, 0, 1, 10, 0)' });
        const transform = paint.effects[0] as unknown as { matrix: number[] };
        expect(transform.matrix).toEqual([1, 0, 0, 1, 10, 0]);
    });

    it('translate adds a translation TransformEffect', () => {
        const paint = paintOf({ translate: '30px 20px' });
        const transform = paint.effects[0] as unknown as { matrix: number[] };
        expect(transform.matrix).toEqual([1, 0, 0, 1, 30, 20]);
    });

    it('scale adds a scaling TransformEffect', () => {
        const paint = paintOf({ scale: '2 3' });
        const transform = paint.effects[0] as unknown as { matrix: number[] };
        expect(transform.matrix).toEqual([2, 0, 0, 3, 0, 0]);
    });

    it('individual transform properties are pushed in translate → rotate → scale → transform order', () => {
        // Effects post-multiply in application order, so this push order yields
        // the CSS Transforms L2 matrix product T·R·S·X.
        const paint = paintOf({
            translate: '10px 0px',
            rotate: '90deg',
            scale: '2',
            transform: 'matrix(1, 0, 0, 1, 5, 0)'
        });
        expect(paint.effects).toHaveLength(4);
        expect(paint.effects.every((e) => e.type === EffectType.TRANSFORM)).toBe(true);
    });

    it.each([
        ['clip visible', 'x', 3, 92],
        ['visible clip', 'y', 2, 44]
    ] as const)('keeps the open axis of %s across descendant and surface boundaries', (overflow, axis, start, size) => {
        const root = buildContainer(
            () => document.createElement('div'),
            () => ({
                overflow,
                borderLeftWidth: '3px',
                borderRightWidth: '5px',
                borderTopWidth: '2px',
                borderBottomWidth: '4px'
            })
        );
        assignLayout(root);
        const paint = new ElementPaint(root, null);
        const child = new ElementPaint(
            buildContainer(
                () => document.createElement('span'),
                () => ({})
            ),
            paint
        );
        const strip = { axis, start, size };
        for (const base of [undefined, paint]) {
            expect(paint.getEffects(EffectTarget.CONTENT, base).filter(isClipEffect)).toMatchObject([{ strip }]);
            expect(child.getEffects(EffectTarget.BACKGROUND_BORDERS, base).filter(isClipEffect)).toMatchObject([
                { strip }
            ]);
        }
    });
    it('keeps a single-axis clip distinct from a shared borderless background path', () => {
        const paint = paintOf({ overflow: 'clip visible' });
        expect(paint.getEffects(EffectTarget.CONTENT).filter(isClipEffect)).toMatchObject([{ strip: { axis: 'x' } }]);
        expect(paint.getEffects(EffectTarget.BACKGROUND_BORDERS).filter(isClipEffect)[0]).not.toHaveProperty('strip');
    });
    it.each(['clip', 'auto', 'scroll', 'hidden', 'hidden auto'])('preserves the full %s clip', (overflow) => {
        const effect = paintOf({ overflow }).getEffects(EffectTarget.CONTENT).filter(isClipEffect);
        expect(effect).toHaveLength(1);
        expect(effect[0]).not.toHaveProperty('strip');
    });

    it('overflow hidden with borders adds separate border/padding box clips', () => {
        const paint = paintOf({ overflow: 'hidden', borderTopWidth: '2px', borderLeftWidth: '3px' });
        const clips = paint.effects as unknown as Array<{ target: number }>;
        expect(clips).toHaveLength(2);
        expect(clips[0]?.target).toBe(EffectTarget.BACKGROUND_BORDERS);
        expect(clips[1]?.target).toBe(EffectTarget.CONTENT);
    });

    it('clips rounded contents and descendants once without clipping the self-painted background twice', () => {
        const container = buildContainer(
            () => document.createElement('div'),
            () => ({ overflow: 'hidden', borderTopLeftRadius: '12px', backgroundColor: 'red' })
        );
        assignLayout(container);
        const paint = new ElementPaint(container, null, 1);
        expect(paint.getEffects(EffectTarget.BACKGROUND_BORDERS).filter(isClipEffect)).toHaveLength(0);
        expect(paint.getEffects(EffectTarget.CONTENT).filter(isClipEffect)).toHaveLength(1);
        const child = paintOf({});
        const descendant = new ElementPaint(child.container, paint);
        expect(descendant.getEffects(EffectTarget.BACKGROUND_BORDERS).filter(isClipEffect)).toHaveLength(1);
    });

    it.each(['img', 'canvas'])(
        'clips %s at its painted content edge only, retaining explicit and ancestor clips',
        (tag) => {
            const parent = paintOf({ overflow: 'hidden' });
            const container = buildContainer(
                () => document.createElement(tag),
                () => ({ overflow: 'clip', clipPath: 'inset(1px)' })
            );
            const paint = new ElementPaint(container, parent);
            expect(paint.effects.map((effect) => effect.type)).toEqual([EffectType.CLIP_PATH]);
            const effects = paint.getEffects(EffectTarget.CONTENT);
            expect(effects.filter(isClipEffect)).toHaveLength(1);
            expect(effects.at(-1)?.type).toBe(EffectType.CLIP_PATH);
        }
    );

    it('preserves separate targets but shares their resolved clip without borders', () => {
        const paint = paintOf({ overflow: 'hidden' });
        const clips = paint.effects as unknown as Array<{ target: number }>;
        expect(clips).toHaveLength(2);
        expect(clips[0]?.target).toBe(EffectTarget.BACKGROUND_BORDERS);
        expect(clips[1]?.target).toBe(EffectTarget.CONTENT);
        expect(paint.getEffectPath(EffectTarget.CONTENT)).toBe(paint.getEffectPath(EffectTarget.BACKGROUND_BORDERS));
        expect(paint.getEffects(EffectTarget.CONTENT)).toHaveLength(1);
    });

    it.each(['inset(10px)', 'circle(50% at 50% 50%)', 'ellipse(closest-side closest-side)', 'polygon(0 0, 100% 0)'])(
        '%s produces a ClipPathEffect',
        (clipPathValue) => {
            const paint = paintOf({ clipPath: clipPathValue });
            expect(paint.effects).toHaveLength(1);
            expect(paint.effects[0]?.type).toBe(EffectType.CLIP_PATH);
        }
    );

    it('non-normal mix-blend-mode adds a BlendEffect with the canvas composite operation', () => {
        const paint = paintOf({ mixBlendMode: 'multiply' });
        expect(paint.effects).toHaveLength(1);
        const blend = paint.effects[0] as unknown as { compositeOperation: string; mixBlendMode: number };
        expect(blend.compositeOperation).toBe('multiply');
        expect(blend.mixBlendMode).toBe(MIX_BLEND_MODE.MULTIPLY);
    });

    it('filter adds a FilterEffect', () => {
        const paint = paintOf({ filter: 'blur(4px)' });
        expect(paint.effects).toHaveLength(1);
        expect(paint.effects[0]?.type).toBe(EffectType.FILTER);
    });

    it('removes zoom from client bounds and applies it exactly once around the measured origin', () => {
        const el = document.createElement('div');
        vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(6.25, 5.5, 55.5, 30));
        const container = buildContainer(
            () => el,
            () => ({ zoom: '3' })
        );
        const paint = new ElementPaint(container, null, 1);
        expect(container.bounds).toEqual(new Bounds(6.25, 5.5, 18.5, 10));
        expect(paint.effects.map((effect) => effect.type)).toEqual([EffectType.TRANSFORM]);
        const transform = transformMatrix(paint.effects);
        expect(transform).toEqual([3, 0, 0, 3, -12.5, -11]);
        const box = paint.curves.rectangle!;
        expect(applyMatrixToPoint(transform, box.left, box.top)).toEqual([6, 6]);
        expect(box.width * 3).toBeCloseTo(56);
        expect(box.height * 3).toBeCloseTo(30);
    });

    it('zooms the translation and the transform origin with the border box', () => {
        const el = document.createElement('div');
        vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 5, 60, 20));
        const container = buildContainer(
            () => el,
            () => ({
                zoom: '2',
                translate: '4px 1px',
                transformOrigin: '50% 50%',
                transform: 'matrix(-1, 0, 0, -1, 0, 0)'
            })
        );
        const matrix = transformMatrix(new ElementPaint(container, null).effects);
        expect(applyMatrixToPoint(matrix, 10, 5)).toEqual([78, 27]);
        expect(applyMatrixToPoint(matrix, 40, 15)).toEqual([18, 7]);
    });

    it.each(['checkbox', 'radio'])('transforms a %s relative to the whole input, including zoom', (type) => {
        const input = document.createElement('input');
        input.type = type;
        vi.spyOn(input, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 12, 32, 60));
        const container = buildContainer(
            () => input,
            () => ({ zoom: '2', transformOrigin: '8px 15px', translate: '0 50%', scale: '2' })
        );
        expect(container.bounds).toEqual(new Bounds(10, 12, 16, 30));
        const { left, top, width, height } = container.controlBounds!;
        expect(width).toBe(height);
        const matrix = transformMatrix(new ElementPaint(container, null).effects);
        expect(applyMatrixToPoint(matrix, left + width / 2, top + height / 2)).toEqual([26, 72]);
    });

    it('snaps nested zooms in page coordinates even when the two scale factors cancel', () => {
        const element = document.createElement('div');
        const child = element.appendChild(document.createElement('div'));
        vi.spyOn(element, 'getBoundingClientRect').mockReturnValue(new DOMRect(2.25, 1.5, 85, 38));
        vi.spyOn(child, 'getBoundingClientRect').mockReturnValue(new DOMRect(7.75, 6.25, 42.5, 18.5));
        const container = buildContainer(
            () => element,
            (node) => ({ zoom: node === element ? '2' : '.5' })
        );
        const parent = new ElementPaint(container, null, 2);
        const paint = new ElementPaint(container.elements[0]!, parent);
        const transform = transformMatrix(paint.effects, transformMatrix(parent.effects));
        const box = paint.curves.rectangle!;
        expect(applyMatrixToPoint(transform, box.left, box.top)).toEqual([8, 6.5]);
        expect(box.width).toBe(42.5);
        expect(box.height).toBe(18.5);
    });

    it.each([
        [1, 2, 40],
        [0.5, 1, 80],
        [2, 3, 80 / 3]
    ])('includes zoom above the capture root (own %s, effective %s)', (own, effective, width) => {
        const el = document.createElement('div');
        Object.defineProperty(el, 'currentCSSZoom', { value: effective });
        vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 80, 40));
        const container = buildContainer(
            () => el,
            () => ({ zoom: String(own) })
        );
        expect(container.bounds.width).toBeCloseTo(width);
        const matrix = transformMatrix(new ElementPaint(container, null).effects);
        expect(applyMatrixToPoint(matrix, width, 0)).toEqual([80, 0]);
    });
});

describe('getEffects', () => {
    afterEach(() => vi.restoreAllMocks());

    /** root > mid > leaf chain of containers with individually styled elements. */
    const buildChain = (styles: { root?: StyleOverrides; mid?: StyleOverrides; leaf?: StyleOverrides }) => {
        const rootEl = document.createElement('div');
        const midEl = document.createElement('div');
        const leafEl = document.createElement('div');
        midEl.appendChild(leafEl);
        rootEl.appendChild(midEl);
        const container = buildContainer(
            () => rootEl,
            (el): StyleOverrides | undefined => (el === leafEl ? styles.leaf : el === midEl ? styles.mid : styles.root)
        );
        expect(container.elements).toHaveLength(1);
        const midContainer = container.elements[0] as ElementContainer;
        expect(midContainer.elements).toHaveLength(1);
        const leafContainer = midContainer.elements[0] as ElementContainer;
        assignLayout(container);
        const rootPaint = buildPaintTree(container);
        const midPaint = rootPaint.container.elements[0] ? new ElementPaint(midContainer, rootPaint) : null;
        const leafPaint = midPaint ? new ElementPaint(leafContainer, midPaint) : null;
        return {
            rootPaint,
            midPaint: midPaint!,
            leafPaint: leafPaint!,
            containers: { root: container, mid: midContainer, leaf: leafContainer }
        };
    };

    it('static in-flow leaf inherits the ancestor padding-box clip for CONTENT', () => {
        const { leafPaint } = buildChain({
            root: { overflow: 'hidden', borderTopWidth: '2px', borderLeftWidth: '2px' }
        });
        const effects = leafPaint.getEffects(EffectTarget.CONTENT, undefined);
        const clips = effects.filter((e) => e.type === EffectType.CLIP);
        // Root overflow with borders -> padding box != border box -> one padding clip re-added.
        expect(clips).toHaveLength(1);
    });

    it('out-of-flow leaf skips static ancestors and drops their border-box clips', () => {
        const { leafPaint } = buildChain({
            leaf: { position: 'absolute' },
            root: { overflow: 'hidden', borderTopWidth: '2px' }
        });
        // leaf absolute -> inFlow false; mid is static and has a parent -> else branch (no clip recompute);
        // root has no parent -> recompute branch runs but produces no visible effect for CONTENT... actually
        // it re-adds the padding clip. The static mid contributes nothing.
        const effects = leafPaint.getEffects(EffectTarget.CONTENT, undefined);
        const clips = effects.filter((e) => e.type === 1);
        expect(clips).toHaveLength(1); // only from root recompute
    });

    it('positioned ancestor recomputes its own overflow clip for out-of-flow content', () => {
        const { leafPaint } = buildChain({
            leaf: { position: 'absolute' },
            mid: { position: 'relative', overflow: 'hidden', borderTopWidth: '2px' },
            root: {}
        });
        const effects = leafPaint.getEffects(EffectTarget.CONTENT, undefined);
        const clips = effects.filter((e) => e.type === 1);
        expect(clips).toHaveLength(1);
    });

    it('stops collecting effects at the surfaceRoot boundary', () => {
        const { midPaint, leafPaint } = buildChain({
            root: { overflow: 'hidden', borderTopWidth: '2px' }
        });
        const effects = leafPaint.getEffects(EffectTarget.CONTENT, midPaint);
        // Traversal stops at midPaint (the surface root): no root clip.
        expect(effects.filter((e) => e.type === 1)).toHaveLength(0);
    });

    it('applies the surface transform exactly once, after local filtering and opacity', () => {
        const { leafPaint } = buildChain({
            leaf: { opacity: '0.5', filter: 'blur(2px)', transform: 'matrix(1, 0, 0, 1, 5, 0)' }
        });
        const all = leafPaint.getEffects(EffectTarget.CONTENT, undefined);
        expect(all).toHaveLength(3);
        const asRoot = leafPaint.getEffects(EffectTarget.CONTENT, leafPaint);
        expect(asRoot).toEqual([]);
        expect(leafPaint.getCompositeEffects()).toEqual([all.find((e) => e.type === EffectType.TRANSFORM)]);
    });

    it('a paint that is its own surface root keeps its overflow clip inside the surface', () => {
        // The surface root's overflow clip must survive into the composited
        // surface: it clips the root's own direct content (text nodes) while
        // the surface is painted, and cannot be re-applied afterwards
        // without losing the border-radius part of the clip path.
        const { leafPaint } = buildChain({
            leaf: { overflow: 'hidden' }
        });
        const asRoot = leafPaint.getEffects(EffectTarget.CONTENT, leafPaint);
        expect(asRoot.filter((e) => e.type === EffectType.CLIP)).toHaveLength(1);
        const asRootBg = leafPaint.getEffects(EffectTarget.BACKGROUND_BORDERS, leafPaint);
        expect(asRootBg.filter((e) => e.type === 1)).toHaveLength(1);
        // Descendants keep exactly one reconstructed padding-box clip.
        const { leafPaint: midChild, midPaint } = buildChain({
            mid: { overflow: 'hidden' }
        });
        const leafEffects = midChild.getEffects(EffectTarget.CONTENT, midPaint);
        expect(leafEffects.filter((e) => e.type === 1)).toHaveLength(1);
    });

    it('filters the collected effects by target', () => {
        const { leafPaint } = buildChain({ root: { overflow: 'hidden' } });
        const content = leafPaint.getEffects(EffectTarget.CONTENT, undefined);
        const bg = leafPaint.getEffects(EffectTarget.BACKGROUND_BORDERS, undefined);
        // The single combined root clip targets both BACKGROUND_BORDERS and CONTENT.
        expect(content).toHaveLength(bg.length);
        expect(content).toHaveLength(1);
    });

    it('rebuilds the correct chain when a nested surface falls back to direct paint', () => {
        const { rootPaint, midPaint, leafPaint } = buildChain({
            root: { opacity: '0.4', transform: 'matrix(1, 0, 0, 1, 5, 0)' },
            mid: { overflow: 'hidden', borderTopWidth: '3px', filter: 'blur(2px)' },
            leaf: { opacity: '0.6' }
        });
        for (const target of [EffectTarget.CONTENT, EffectTarget.BACKGROUND_BORDERS]) {
            const types = (root?: ElementPaint) => leafPaint.getEffects(target, root).map((e) => e.type);
            const direct = [
                EffectType.OPACITY,
                EffectType.TRANSFORM,
                EffectType.FILTER,
                EffectType.CLIP,
                EffectType.OPACITY
            ];
            expect(types()).toEqual(direct);
            expect(types(midPaint)).toEqual([EffectType.CLIP, EffectType.OPACITY]);
            expect(types(leafPaint)).toEqual([]);
            expect(types(rootPaint)).toEqual(direct.slice(2));
            expect(rootPaint.getCompositeEffects().map((e) => e.type)).toEqual([EffectType.TRANSFORM]);
            expect(types()).toEqual(direct);
        }
    });

    it('passes the padding clip to descendants without replacing the parent border clip', () => {
        const { midPaint, leafPaint } = buildChain({ mid: { overflow: 'hidden', borderTopWidth: '3px' } });
        const clips = (paint: ElementPaint, target: EffectTarget) => paint.getEffects(target).filter(isClipEffect);
        const padding = clips(midPaint, EffectTarget.CONTENT)[0]!;
        expect(padding.path).not.toEqual(clips(midPaint, EffectTarget.BACKGROUND_BORDERS)[0]?.path);
        for (const target of [EffectTarget.BACKGROUND_BORDERS, EffectTarget.CONTENT]) {
            const inherited = clips(leafPaint, target);
            expect(inherited).toHaveLength(1);
            expect(inherited[0]?.target).toBe(EffectTarget.BACKGROUND_BORDERS | EffectTarget.CONTENT);
            expect(inherited[0]?.path).toEqual(padding.path);
        }
    });

    it('keeps opacity and clip-path while a fixed descendant bypasses a relative overflow clip', () => {
        const { leafPaint, midPaint } = buildChain({
            root: { transform: 'matrix(1, 0, 0, 1, 3, 4)', overflow: 'hidden' },
            mid: { position: 'relative', overflow: 'hidden', opacity: '0.5', clipPath: 'inset(2px)' },
            leaf: { position: 'fixed' }
        });
        expect(leafPaint.getEffects(EffectTarget.CONTENT).map((effect) => effect.type)).toEqual([
            EffectType.TRANSFORM,
            EffectType.CLIP,
            EffectType.OPACITY,
            EffectType.CLIP_PATH
        ]);
        expect(leafPaint.getEffects(EffectTarget.CONTENT, midPaint)).toEqual([]);
    });
});

describe('parseStackingContexts – tree structure', () => {
    afterEach(() => vi.restoreAllMocks());

    const roots = Object.getOwnPropertyDescriptor(FEATURES, 'BACKDROP_ROOTS')!;
    it.each([
        [120, 'clipPath', 'inset(1px)', false],
        [141, 'clipPath', 'inset(1px)', false],
        [142, 'clipPath', 'inset(1px)', true],
        [120, 'will-change', 'transform, opacity', true],
        [120, 'will-change', 'clip-path, filter', true],
        [120, 'will-change', 'clip-path', false],
        [137, 'will-change', 'mix-blend-mode', false],
        [138, 'will-change', 'mix-blend-mode', true],
        [138, 'will-change', 'transform, clip-path', true],
        [145, 'will-change', 'mask-image', false],
        [145, 'will-change', '-webkit-clip-path', false],
        [146, 'will-change', 'mask-image', true],
        [146, 'will-change', '-webkit-clip-path', false],
        [147, 'will-change', '-webkit-mask, transform', false],
        [147, 'will-change', '-webkit-mask-image', false],
        [148, 'will-change', '-webkit-clip-path', true],
        [148, 'will-change', '-webkit-mask, transform', true],
        [148, 'will-change', '-webkit-mask-image', true],
        [146, 'will-change', '--opacity, transform', false],
        [146, 'will-change', 'mask-position', false]
    ] as const)('tracks backdrop sampling in Blink %i for %s %s', (major, name, value, expected) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        vi.stubGlobal('navigator', { userAgent: 'Chrome/' + major + '.0.0.0' });
        Object.defineProperty(FEATURES, 'BACKDROP_ROOTS', roots);
        try {
            const root = document.createElement('div');
            root.appendChild(document.createElement('div'));
            const container = buildContainer(
                () => root,
                (el): StyleOverrides => (el === root ? { [name]: value } : { backdropFilter: 'invert(1)' })
            );
            assignLayout(container);
            expect(parseStackingContexts(container).hasBackdropReader).toBe(expected);
        } finally {
            vi.unstubAllGlobals();
            Object.defineProperty(FEATURES, 'BACKDROP_ROOTS', roots);
        }
    });

    it.each(['grid', 'flex', 'inline-grid', 'inline-flex'])('uses CSS order in %s and keeps ties stable', (display) => {
        const root = document.createElement('div');
        const first = document.createElement('div');
        root.append(first, document.createElement('div'), document.createElement('div'));
        const container = buildContainer(
            () => root,
            (el): StyleOverrides => (el === root ? { display } : { order: el === first ? '1' : '0' })
        );
        const original = container.elements.slice();
        const stack = parseStackingContexts(container);
        const items = stack.nonInlineLevel.map((paint) => paint.container);
        expect(items[0]).toBe(original[1]);
        expect(items[1]).toBe(original[2]);
        expect(items[2]).toBe(original[0]);
        expect(container.elements[0]).toBe(original[0]);
    });

    it.each(['grid', 'flex'])('treats static %s children with a z-index as stacking contexts', (display) => {
        const root = document.createElement('div');
        const first = document.createElement('div');
        root.append(first, document.createElement('div'));
        const container = buildContainer(
            () => root,
            (el): StyleOverrides =>
                el === root ? { display } : { zIndex: el === first ? '3' : '1', order: el === first ? '-2' : '0' }
        );
        const stack = parseStackingContexts(container);
        expect(stack.positiveZIndex.map((child) => child.element.container.styles.zIndex.order)).toEqual([1, 3]);
    });

    it('orders negative z-index children most negative first and positive ascending', () => {
        const els = {
            a: document.createElement('div'),
            b: document.createElement('div'),
            c: document.createElement('div'),
            d: document.createElement('div'),
            e: document.createElement('div'),
            f: document.createElement('div'),
            g: document.createElement('div'),
            h: document.createElement('div')
        };
        const rootEl = document.createElement('div');
        Object.values(els).forEach((el) => rootEl.appendChild(el));

        const container = buildContainer(
            () => rootEl,
            (el): StyleOverrides | undefined => {
                if (el === els.a) return { position: 'absolute', zIndex: '-3' };
                if (el === els.b) return { position: 'absolute', zIndex: '-1' };
                if (el === els.c) return { position: 'absolute', zIndex: '-2' };
                if (el === els.d) return { position: 'absolute', zIndex: '5' };
                if (el === els.e) return { position: 'absolute', zIndex: '1' };
                if (el === els.f) return { position: 'relative' };
                if (el === els.g) return { opacity: '0.5' };
                if (el === els.h) return { transform: 'matrix(1, 0, 0, 1, 10, 0)' };
                return undefined;
            }
        );
        assignLayout(container);
        const root = parseStackingContexts(container);

        const negative = root.negativeZIndex.map((stack) => stack.element.container.styles.zIndex.order);
        // Painting paints negativeZIndex in array order, so it must be sorted
        // ascending (most negative first) regardless of tree order.
        expect(negative).toEqual([-3, -2, -1]);

        const positive = root.positiveZIndex.map((stack) => stack.element.container.styles.zIndex.order);
        expect(positive).toEqual([1, 5]);

        expect(root.zeroOrAutoZIndexOrTransformedOrOpacity).toHaveLength(3); // relative, opacity, transform

        // Equal z-index values keep tree order.
        const dup1 = document.createElement('div');
        const dup2 = document.createElement('div');
        const dupRoot = document.createElement('div');
        dupRoot.appendChild(dup1);
        dupRoot.appendChild(dup2);
        const dupContainer = buildContainer(
            () => dupRoot,
            (el) => (el === dup1 || el === dup2 ? { position: 'absolute', zIndex: '2' } : undefined)
        );
        const dupStack = parseStackingContexts(dupContainer);
        expect(dupStack.positiveZIndex).toHaveLength(2);
        expect(dupStack.positiveZIndex[0]?.element.container).toBe(dupContainer.elements[0]);
        expect(dupStack.positiveZIndex[1]?.element.container).toBe(dupContainer.elements[1]);
    });

    it('sorts negative z-index siblings ascending even when the tree lists the least negative first', () => {
        // Regression: the old insertion spliced a greater (less negative) order
        // at the found index instead of after it, inverting the paint order of
        // multi-negative-sibling trees (e.g. tree order -2, -1 painted -1 first).
        const els = {
            a: document.createElement('div'),
            b: document.createElement('div'),
            c: document.createElement('div')
        };
        const rootEl = document.createElement('div');
        Object.values(els).forEach((el) => rootEl.appendChild(el));

        const container = buildContainer(
            () => rootEl,
            (el): StyleOverrides | undefined => {
                if (el === els.a) return { position: 'absolute', zIndex: '-2' };
                if (el === els.b) return { position: 'absolute', zIndex: '-1' };
                if (el === els.c) return { position: 'absolute', zIndex: '-2' };
                return undefined;
            }
        );
        assignLayout(container);
        const root = parseStackingContexts(container);

        expect(root.negativeZIndex.map((stack) => stack.element.container.styles.zIndex.order)).toEqual([-2, -2, -1]);
        // Equal negative z-index values keep tree order (stability).
        expect(root.negativeZIndex[0]?.element.container).toBe(container.elements[0]);
        expect(root.negativeZIndex[1]?.element.container).toBe(container.elements[2]);
    });

    it('classifies non-positioned floats, inline level and non-inline level nodes', () => {
        const floatEl = document.createElement('div');
        const blockEl = document.createElement('div');
        const inlineEl = document.createElement('span');
        const rootEl = document.createElement('div');
        rootEl.appendChild(floatEl);
        rootEl.appendChild(blockEl);
        rootEl.appendChild(inlineEl);

        const container = buildContainer(
            () => rootEl,
            (el): StyleOverrides | undefined => {
                if (el === floatEl) return { cssFloat: 'left' };
                if (el === inlineEl) return { display: 'inline' };
                return undefined;
            }
        );
        assignLayout(container);
        const root = parseStackingContexts(container);

        expect(root.nonPositionedFloats).toHaveLength(1);
        expect(root.nonInlineLevel).toHaveLength(1);
        expect(root.inlineLevel).toHaveLength(1);
        expect(root.inlineLevel[0]?.container).toBe(container.elements[2]);
    });

    it('treats nested real stacking contexts relative to their real parent', () => {
        // root > positioned z-index:1 wrapper (real stacking context) > absolute z-index:-1 child.
        const wrapper = document.createElement('div');
        const child = document.createElement('div');
        wrapper.appendChild(child);
        const rootEl = document.createElement('div');
        rootEl.appendChild(wrapper);

        const container = buildContainer(
            () => rootEl,
            (el) =>
                el === wrapper
                    ? { position: 'absolute', zIndex: '1' }
                    : el === child
                      ? { position: 'absolute', zIndex: '-1' }
                      : undefined
        );
        assignLayout(container);
        const root = parseStackingContexts(container);

        expect(root.positiveZIndex).toHaveLength(1);
        const wrapperStack = root.positiveZIndex[0] as StackingContext;
        expect(wrapperStack.negativeZIndex).toHaveLength(1);
        expect(wrapperStack.negativeZIndex[0]?.element.container).toBe(container.elements[0]?.elements[0]);
    });

    it.each([
        ['isolation: isolate', { isolation: 'isolate' }],
        ['opacity with an inapplicable positive z-index', { opacity: '0.7', zIndex: '8' }],
        ['isolation with an inapplicable negative z-index', { isolation: 'isolate', zIndex: '-4' }],
        ['filter', { filter: 'drop-shadow(transparent 0px 0px 0px)' }],
        ['backdrop-filter', { backdropFilter: 'blur(2px)' }],
        ['mask-image', { maskImage: 'linear-gradient(rgb(0, 0, 0), rgb(0, 0, 0))' }],
        ['-webkit-box-reflect', { webkitBoxReflect: 'below 0px' }]
    ] as const)('paints a non-positioned %s stacking context in the z-index: 0 layer', (_, targetStyles) => {
        // root > relative wrapper with a background > block > stacking context.
        // The wrapper paints in the root's z-index: 0 layer, so the stacking
        // context must paint there too, after it in tree order. Painting it in
        // the earlier inline-level layer hides it behind the wrapper's background.
        const target = document.createElement('div');
        const block = document.createElement('div');
        block.appendChild(target);
        const wrapper = document.createElement('div');
        wrapper.appendChild(block);
        const rootEl = document.createElement('div');
        rootEl.appendChild(wrapper);

        const container = buildContainer(
            () => rootEl,
            (el): StyleOverrides | undefined => {
                if (el === wrapper) return { position: 'relative', backgroundColor: 'rgb(11, 16, 32)' };
                if (el === target) return targetStyles;
                return undefined;
            }
        );
        assignLayout(container);
        const root = parseStackingContexts(container);

        const wrapperContainer = container.elements[0];
        const targetContainer = wrapperContainer?.elements[0]?.elements[0];
        expect(targetContainer?.createsRealStackingContext).toBe(true);
        expect(root.nonPositionedInlineLevel).toHaveLength(0);
        expect(root.zeroOrAutoZIndexOrTransformedOrOpacity).toHaveLength(2);
        expect(root.zeroOrAutoZIndexOrTransformedOrOpacity[0]?.element.container).toBe(wrapperContainer);
        expect(root.zeroOrAutoZIndexOrTransformedOrOpacity[1]?.element.container).toBe(targetContainer);
    });

    it('keeps list numbering in DOM order across flex painting and transparent items', () => {
        const list = document.createElement('ol');
        list.innerHTML = '<li></li><li></li><li></li><li></li>';
        const root = buildContainer(
            () => list,
            (el) => {
                if (el === list) return { display: 'flex' };
                const style: StyleOverrides = { display: 'list-item', listStyleType: 'decimal' };
                if (el === list.firstChild) style.order = '1';
                if (el === list.children[1]) style.opacity = '0';
                if (el === list.lastChild) style.display = 'none';
                return style;
            }
        );
        assignLayout(root);
        expect(listValuesOf(parseStackingContexts(root))).toEqual(['3. ', '1. ']);
    });

    it('keeps a transparent value reset in the outer list while isolating nested numbering', () => {
        const list = document.createElement('ol');
        list.innerHTML = '<li><ol start="12"><li></li></ol></li><li value="5"></li><li></li>';
        const root = buildContainer(
            () => list,
            (el) =>
                el.tagName === 'LI'
                    ? { display: 'list-item', listStyleType: 'decimal', opacity: el.hasAttribute('value') ? '0' : '1' }
                    : undefined
        );
        assignLayout(root);
        expect(listValuesOf(parseStackingContexts(root))).toEqual(['1. ', '12. ', '6. ']);
    });

    it('applies CSS counter increments and sets before formatting numeric markers', () => {
        const list = document.createElement('ol');
        list.innerHTML = '<li></li><li></li><li></li>';
        const root = buildContainer(
            () => list,
            (el) =>
                el === list
                    ? undefined
                    : {
                          display: 'list-item',
                          listStyleType: 'decimal',
                          counterIncrement: 'section 4 list-item 2',
                          counterSet: el === list.children[1] ? 'list-item 7' : 'none'
                      }
        );
        assignLayout(root);
        expect(listValuesOf(parseStackingContexts(root))).toEqual(['2. ', '7. ', '9. ']);
    });

    it('uses automatic reverse numbering for an invalid start', () => {
        const list = document.createElement('ol');
        list.innerHTML = '<li></li><li></li><li></li>';
        list.setAttribute('start', 'invalid');
        list.reversed = true;
        const root = buildContainer(
            () => list,
            (el) => (el === list ? undefined : { display: 'list-item', listStyleType: 'decimal' })
        );
        assignLayout(root);
        expect(listValuesOf(parseStackingContexts(root))).toEqual(['3. ', '2. ', '1. ']);
    });

    it('numbers list items for ol with start/reversed and li value attributes', () => {
        const li1 = document.createElement('li');
        const li2 = document.createElement('li');
        const li3 = document.createElement('li');
        li2.setAttribute('value', '20');
        const zero = document.createElement('li');
        zero.setAttribute('value', '0');
        const invalid = document.createElement('li');
        invalid.setAttribute('value', 'invalid');
        const ol = document.createElement('ol');
        ol.setAttribute('start', '10');
        ol.setAttribute('reversed', '');
        ol.appendChild(li1);
        ol.appendChild(li2);
        ol.appendChild(li3);
        ol.appendChild(zero);
        ol.appendChild(invalid);
        const rootEl = document.createElement('div');
        rootEl.appendChild(ol);

        const container = buildContainer(
            () => rootEl,
            (el) => (el.tagName === 'LI' ? { display: 'list-item', listStyleType: 'decimal' } : undefined)
        );
        assignLayout(container);
        const root = parseStackingContexts(container);

        const olContainer = container.elements[0] as OLElementContainer;
        expect(olContainer.start).toBe(10);
        expect(olContainer.reversed).toBe(true);
        // Missing and invalid attributes continue the sequence. An explicit
        // zero restarts numbering even though all three IDL values are 0.
        expect(listValuesOf(root)).toEqual(['10. ', '20. ', '19. ', '0. ', '-1. ']);
    });

    it('counts a reversed ol without a start attribute down from its number of items', () => {
        const items = [document.createElement('li'), document.createElement('li'), document.createElement('li')];
        const ol = document.createElement('ol');
        ol.setAttribute('reversed', '');
        items.forEach((li) => ol.appendChild(li));
        const rootEl = document.createElement('div');
        rootEl.appendChild(ol);

        const container = buildContainer(
            () => rootEl,
            (el) =>
                items.includes(el as HTMLLIElement) ? { display: 'list-item', listStyleType: 'decimal' } : undefined
        );
        assignLayout(container);
        const root = parseStackingContexts(container);

        expect(listValuesOf(root)).toEqual(['3. ', '2. ', '1. ']);
    });

    it('numbers unordered list items incrementally', () => {
        const li1 = document.createElement('li');
        const li2 = document.createElement('li');
        const ul = document.createElement('ul');
        ul.appendChild(li1);
        ul.appendChild(li2);
        const rootEl = document.createElement('div');
        rootEl.appendChild(ul);

        const container = buildContainer(
            () => rootEl,
            (el) => (el === li1 || el === li2 ? { display: 'list-item', listStyleType: 'decimal' } : undefined)
        );
        assignLayout(container);
        const root = parseStackingContexts(container);
        expect(listValuesOf(root)).toEqual(['1. ', '2. ']);
    });

    it('processes items left unowned by the root pass', () => {
        // A list item NOT nested under a list owner: the final processListItems call on the root
        // container still assigns list values.
        const li = document.createElement('li');
        const rootEl = document.createElement('div');
        rootEl.appendChild(li);
        const container = buildContainer(
            () => rootEl,
            (el) => (el === li ? { display: 'list-item', listStyleType: 'decimal' } : undefined)
        );
        const root = parseStackingContexts(container);
        expect(listValuesOf(root)).toEqual(['1. ']);
    });

    it('keeps root stacking context element paint without a parent', () => {
        const container = buildContainer(
            () => document.createElement('div'),
            () => undefined
        );
        const root = parseStackingContexts(container);
        expect(root.element.container).toBe(container);
        expect(root.element.parent).toBeNull();
        void tagOf;
    });
});
