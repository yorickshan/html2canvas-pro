import { describe, it, expect, vi } from 'vitest';
import { CSSParsedDeclaration } from '../index';
import { backgroundImage } from '../property-descriptors/background-image';
import { listStyleImage } from '../property-descriptors/list-style-image';
import { borderImageSource } from '../property-descriptors/border-image-source';
import { TEXT_DECORATION_LINE } from '../property-descriptors/text-decoration-line';
import { DISPLAY } from '../property-descriptors/display';
import { BORDER_STYLE } from '../property-descriptors/border-style';
import { BACKGROUND_CLIP } from '../property-descriptors/background-clip';
import { WILL_CHANGE } from '../property-descriptors/will-change';

vi.mock('../../core/context');
import { Context } from '../../core/context';

// vi.mock replaces the class; the real constructor is never invoked.
const MockContext = Context as unknown as new () => Context;

vi.mock('../../core/features');

describe('parseCache', () => {
    it.each([
        ['block', '400px', 'flat', true],
        ['inline-block', '0px', 'flat', true],
        ['block', 'none', 'preserve-3d', true],
        ['block', 'none', 'flat', false],
        ['inline', '400px', 'preserve-3d', false],
        ['contents', '400px', 'preserve-3d', false]
    ] as const)(
        'handles %s, perspective %s, transform-style %s without a 2D matrix',
        (display, perspective, transformStyle, isolated) => {
            const style = { display, perspective, transformStyle } as CSSStyleDeclaration;
            const parsed = new CSSParsedDeclaration(new MockContext(), style);
            expect(!!parsed.transformContext).toBe(isolated);
            expect(parsed.isTransformed()).toBe(false);
        }
    );

    it('keeps inherited text values but no paint effects or resources for display:contents', () => {
        const context = new MockContext();
        const style = {
            display: 'contents',
            color: 'red',
            fontSize: '19px',
            opacity: '0',
            position: 'relative',
            backgroundImage: 'url("background.png")',
            maskImage: 'url("mask.png")',
            borderImageSource: 'url("edge.png")',
            overflow: 'hidden',
            transform: 'matrix(1,0,0,1,30,0)',
            filter: 'invert(1)'
        } as CSSStyleDeclaration;
        const parsed = new CSSParsedDeclaration(context, style);
        expect(parsed.isVisible()).toBe(true);
        expect(parsed.isTransformed()).toBe(false);
        expect(parsed.isPositioned()).toBe(false);
        expect(parsed.color).toBe(0xff0000ff);
        expect(parsed.fontSize.number).toBe(19);
        expect(context.cache.addImage).not.toHaveBeenCalled();
    });
    it('canonicalizes whitespace without splitting the cache or changing initial values', () => {
        const context = new MockContext();
        const declaration = (fontFamily?: string) =>
            new CSSParsedDeclaration(context, { display: 'block', fontFamily } as CSSStyleDeclaration);
        const initial = declaration().fontFamily;
        const named = declaration('  "Custom", Arial  ').fontFamily;
        expect(declaration('"Custom", Arial').fontFamily).toBe(named);
        expect(declaration('\t "Custom", Arial \n').fontFamily).toBe(named);
        expect(declaration('\n \t').fontFamily).toBe(initial);
        expect(declaration('').fontFamily).toBe(initial);
        expect(declaration().fontFamily).toBe(initial);
    });
    it('only reads dependent paint properties for active effects', () => {
        const context = new MockContext();
        const inactive = [
            'backgroundAttachment',
            'backgroundOrigin',
            'backgroundPosition',
            'backgroundSize',
            'backgroundRepeat',
            'backgroundBlendMode',
            'maskPosition',
            'maskSize',
            'maskRepeat',
            'borderImageWidth',
            'borderImageOutset',
            'borderImageSlice',
            'borderImageRepeat',
            'textEmphasisPosition',
            'textEmphasisColor',
            'outlineOffset',
            'outlineWidth',
            'outlineColor',
            'transformOrigin',
            ...['Top', 'Right', 'Bottom', 'Left'].flatMap((side) => [`border${side}Color`, `border${side}Style`])
        ];
        const fields = {
            display: 'block',
            backgroundImage: 'none',
            backgroundClip: 'content-box',
            maskImage: 'none',
            borderImageSource: 'none',
            outlineStyle: 'none',
            textEmphasisStyle: 'none',
            borderTopWidth: '0px',
            borderRightWidth: '0px',
            borderBottomWidth: '0px',
            borderLeftWidth: '0px',
            borderTopLeftRadius: '8px',
            transform: 'none'
        } as CSSStyleDeclaration;
        const reads = new Map<string, number>();
        const source = new Proxy(fields, {
            get: (object, key, receiver) => {
                if (typeof key === 'string') reads.set(key, (reads.get(key) ?? 0) + 1);
                return Reflect.get(object, key, receiver);
            }
        });
        const parsed = new CSSParsedDeclaration(context, source);
        expect(inactive.filter((key) => reads.has(key))).toEqual([]);
        expect(parsed.backgroundClip).toEqual([BACKGROUND_CLIP.CONTENT_BOX]);
        expect(parsed.borderTopLeftRadius[0].number).toBe(8);
        expect(reads.get('borderBottomWidth')).toBe(1);
        expect(parsed.borderTopStyle).toBe(BORDER_STYLE.NONE);
        expect(context.cache.addImage).not.toHaveBeenCalled();

        Object.assign(fields, {
            backgroundImage: 'url("back.png")',
            maskImage: 'url("mask.png")',
            borderImageSource: 'url("edge.png")',
            outlineStyle: 'solid',
            textEmphasisStyle: 'filled dot',
            borderLeftWidth: '1px',
            borderTopColor: 'red',
            borderLeftStyle: 'dotted',
            rotate: '0deg',
            transformOrigin: '5px 6px'
        });
        reads.clear();
        const active = new CSSParsedDeclaration(context, source);
        expect(inactive.filter((key) => reads.get(key) !== 1)).toEqual([]);
        expect(active.transformOrigin[0].number).toBe(5);
        expect(active.borderLeftStyle).toBe(BORDER_STYLE.DOTTED);
        expect(active.borderTopColor).toBe(0xff0000ff);
        expect(context.cache.addImage).toHaveBeenCalledTimes(3);
    });

    it('retains image geometry on zero-width borders', () => {
        const context = new MockContext();
        const source = {
            display: 'block',
            borderTopWidth: '0px',
            borderRightWidth: '0px',
            borderBottomWidth: '0px',
            borderLeftWidth: '0px',
            borderImageSource: 'linear-gradient(red,blue)',
            borderImageOutset: '4px',
            borderImageWidth: '5px'
        } as CSSStyleDeclaration;
        const parsed = new CSSParsedDeclaration(context, source);
        expect(parsed.borderImageOutset.left).toEqual({ kind: 'length', value: 4 });
        expect(parsed.borderImageWidth.top).toEqual({ kind: 'length', value: 5 });
    });
    it('reads independent mask modes only when there is a mask', () => {
        const context = new MockContext();
        const read = vi.fn(() => 'alpha, luminance, match-source');
        const style = {
            display: 'block',
            maskImage: 'none',
            get maskMode() {
                return read();
            }
        } as CSSStyleDeclaration;
        expect(new CSSParsedDeclaration(context, style).maskMode).toBeUndefined();
        expect(read).not.toHaveBeenCalled();
        style.maskImage = 'linear-gradient(red,blue)';
        expect(new CSSParsedDeclaration(context, style).maskMode).toEqual([false, true, false]);
        expect(read).toHaveBeenCalledOnce();
    });
    it('keeps mask positioning and painting areas independent across layers', () => {
        const context = new MockContext();
        const style = {
            display: 'block',
            maskImage: 'linear-gradient(red,blue),none',
            maskOrigin: 'padding-box, content-box',
            maskClip: 'border-box, no-clip'
        } as CSSStyleDeclaration;
        const masked = new CSSParsedDeclaration(context, style);
        expect(masked.maskOrigin).toEqual([BACKGROUND_CLIP.PADDING_BOX, BACKGROUND_CLIP.CONTENT_BOX]);
        expect(masked.maskClip).toEqual([BACKGROUND_CLIP.BORDER_BOX, 'no-clip']);
        style.maskOrigin = '';
        style.maskClip = '';
        const fallback = new CSSParsedDeclaration(context, style);
        expect(fallback.maskOrigin).toEqual([BACKGROUND_CLIP.BORDER_BOX]);
        expect(fallback.maskClip).toEqual([BACKGROUND_CLIP.BORDER_BOX]);
    });
    it('only reads mask composition when there are layers to combine', () => {
        const context = new MockContext();
        const read = vi.fn(() => 'subtract, intersect, exclude, add');
        const declaration = {
            display: 'block',
            maskImage: 'none',
            get maskComposite() {
                return read();
            }
        } as CSSStyleDeclaration;
        new CSSParsedDeclaration(context, declaration);
        declaration.maskImage = 'linear-gradient(black,white)';
        new CSSParsedDeclaration(context, declaration);
        expect(read).not.toHaveBeenCalled();
        declaration.maskImage += ',linear-gradient(white,black)';
        const masked = new CSSParsedDeclaration(context, declaration);
        expect(read).toHaveBeenCalledOnce();
        expect(masked.maskComposite).toEqual(['source-out', 'source-in', 'xor', 'source-over']);
    });
    it('resolves decoration percentages against each font size without altering cached values', () => {
        const context = new MockContext();
        for (const size of [20, 40, 20]) {
            const styles = new CSSParsedDeclaration(context, {
                fontSize: size + 'px',
                textDecorationThickness: '10%',
                textUnderlineOffset: 'calc(1px - 5%)'
            } as CSSStyleDeclaration);
            expect(styles.textDecorationThickness).toBe(size / 10);
            expect(styles.textUnderlineOffset).toBe(1 - size / 20);
        }
    });

    it('parses relief styles independently of the platform control theme', () => {
        const parseControl = (appearance: string, borderTopWidth: string) =>
            new CSSParsedDeclaration(new MockContext(), {
                appearance,
                borderTopWidth,
                borderTopStyle: 'inset',
                borderLeftStyle: 'inset',
                borderRightStyle: 'inset',
                borderBottomStyle: 'inset'
            } as CSSStyleDeclaration);
        expect(parseControl('auto', '2px').borderTopStyle).toBe(BORDER_STYLE.INSET);
        expect(parseControl('none', '2px').borderTopStyle).toBe(BORDER_STYLE.INSET);
        expect(parseControl('auto', '8px').borderTopStyle).toBe(BORDER_STYLE.INSET);
    });

    it('shares only the parsed gradient within a capture and bounds its working set', () => {
        const context = new MockContext();
        const read = (angle: number, ctx = context) =>
            new CSSParsedDeclaration(ctx, {
                display: 'block',
                backgroundImage: `linear-gradient(${angle}deg, red, blue)`
            } as CSSStyleDeclaration).backgroundImage;
        const first = read(0);
        const alternate = read(45);
        const again = read(0);
        expect(again).not.toBe(first);
        expect(again[0]).toBe(first[0]);
        expect(again[0]).not.toBe(alternate[0]);
        expect(read(0, new MockContext())[0]).not.toBe(first[0]);
        for (let i = 1; i <= 16; i++) read(i);
        expect(read(0)[0]).not.toBe(first[0]);
    });

    it('keeps URL registration and density selection live even when a gradient comes first', () => {
        const context = new MockContext();
        const view = { devicePixelRatio: 1 };
        Object.assign(context, { config: { window: view } });
        const read = (backgroundImage: string) =>
            new CSSParsedDeclaration(context, { display: 'block', backgroundImage } as CSSStyleDeclaration)
                .backgroundImage;
        const gradient = 'linear-gradient(red, blue)';
        const layers = `${gradient}, url("bg.png")`;
        const set = `image-set(${gradient} 1x, url("large.png") 2x)`;
        expect(read(layers)).toHaveLength(2);
        expect(read(set)[0]).toHaveProperty('stops');
        view.devicePixelRatio = 2;
        expect(read(layers)[1]).toMatchObject({ url: 'bg.png' });
        expect(read(set)[0]).toMatchObject({ url: 'large.png', resolution: 2 });
        expect(vi.mocked(context.cache.addImage).mock.calls).toEqual([['bg.png'], ['bg.png'], ['large.png']]);
    });

    it('resolves every image property in the calling window even when the declaration repeats', () => {
        const imageSet = 'image-set(url("one.png") 1x, url("two.png") 2x)';
        const declaration = {
            display: 'block',
            backgroundImage: imageSet,
            maskImage: imageSet,
            listStyleImage: imageSet,
            borderImageSource: imageSet,
            webkitBoxReflect: 'below 0px ' + imageSet
        } as unknown as CSSStyleDeclaration;
        for (const devicePixelRatio of [1, 1.5, 2, 1]) {
            const ctx = new MockContext();
            Object.assign(ctx, {
                config: { window: { devicePixelRatio, document: document.implementation.createHTMLDocument() } }
            });
            const parsed = new CSSParsedDeclaration(ctx, declaration);
            const expected = devicePixelRatio === 1 ? { url: 'one.png' } : { url: 'two.png', resolution: 2 };
            const images = [
                parsed.backgroundImage[0],
                parsed.maskImage[0],
                parsed.listStyleImage,
                parsed.borderImageSource,
                parsed.webkitBoxReflect?.mask
            ];
            for (const image of images) expect(image).toMatchObject(expected);
            expect(ctx.cache.addImage).toHaveBeenCalledTimes(images.length);
            expect(ctx.cache.addImage).not.toHaveBeenCalledWith(devicePixelRatio === 1 ? 'two.png' : 'one.png');
        }
    });

    it('registers long URLs on every visit and reselects candidates even in the same context', () => {
        const one = 'data:image/png;base64,' + 'a'.repeat(16384);
        const two = one + 'b';
        const declaration = {
            display: 'block',
            backgroundImage: `image-set(url("${one}") 1x, url("${two}") 2x)`
        } as CSSStyleDeclaration;
        const context = new MockContext();
        const view = { devicePixelRatio: 1 };
        Object.assign(context, { config: { window: view } });
        let previous;
        for (const density of [1, 1, 2, 1]) {
            view.devicePixelRatio = density;
            const { backgroundImage } = new CSSParsedDeclaration(context, declaration);
            expect(backgroundImage[0]).toMatchObject({ url: density === 1 ? one : two });
            expect(backgroundImage[0]).not.toBe(previous);
            previous = backgroundImage[0];
        }
        expect(vi.mocked(context.cache.addImage).mock.calls).toEqual([[one], [one], [two], [one]]);
    });

    it('does not read shorthand fallbacks or repeated computed properties on the hot path', () => {
        const reads = new Map<string, number>();
        const style = new Proxy(
            {
                display: 'block',
                color: 'red',
                textDecorationLine: 'overline',
                textDecorationColor: 'blue'
            } as CSSStyleDeclaration,
            {
                get: (target, key) => {
                    if (typeof key === 'string') reads.set(key, (reads.get(key) ?? 0) + 1);
                    return Reflect.get(target, key);
                }
            }
        );
        const parsed = new CSSParsedDeclaration(new MockContext(), style);
        expect(parsed.textDecorationLine).toEqual([TEXT_DECORATION_LINE.OVERLINE]);
        expect(parsed.textDecorationColor).toBe(0x0000ffff);
        expect(reads.get('textDecoration')).toBeUndefined();
        expect(reads.get('color')).toBe(1);
        expect(reads.get('display')).toBe(1);
        expect([...reads.values()].every((count) => count === 1)).toBe(true);
    });

    it('keeps the computed property aliases and assigns each side independently', () => {
        const style = {
            'will-change': 'transform',
            webkitTextSecurity: 'square',
            borderTopColor: 'red',
            borderRightColor: 'green',
            borderBottomColor: 'blue',
            borderLeftColor: 'black',
            paddingTop: '2px',
            paddingRight: '3px',
            paddingBottom: '5px',
            paddingLeft: '7px'
        } as unknown as CSSStyleDeclaration;
        const parsed = new CSSParsedDeclaration(new MockContext(), style);
        expect(parsed.willChange).toBe(WILL_CHANGE.CONTAINING_BLOCK);
        expect(parsed.textMask).toBe('■');
        expect([
            parsed.borderTopColor,
            parsed.borderRightColor,
            parsed.borderBottomColor,
            parsed.borderLeftColor
        ]).toEqual([0xff0000ff, 0x008000ff, 0x0000ffff, 0x000000ff]);
        expect([parsed.paddingTop, parsed.paddingRight, parsed.paddingBottom, parsed.paddingLeft]).toMatchObject(
            [2, 3, 5, 7].map((number) => ({ number }))
        );
    });

    it('preserves the legacy decoration fallbacks and does not read hidden image properties', () => {
        const style = { display: 'block', color: 'red', textDecoration: 'underline' } as CSSStyleDeclaration;
        const ctx = new MockContext();
        const parsed = new CSSParsedDeclaration(ctx, style);
        expect(parsed.textDecorationLine).toEqual([TEXT_DECORATION_LINE.UNDERLINE]);
        expect(parsed.textDecorationColor).toBe(parsed.color);
        style.display = 'none';
        const read = vi.fn().mockReturnValue('url("hidden.png")');
        Object.defineProperty(style, 'backgroundImage', { get: read });
        const first = new CSSParsedDeclaration(ctx, style);
        const next = new CSSParsedDeclaration(ctx, style);
        expect(first.display).toBe(DISPLAY.NONE);
        expect(first.backgroundImage).toEqual([]);
        expect(first.backgroundImage).not.toBe(next.backgroundImage);
        expect(first.maskImage).not.toBe(next.maskImage);
        expect(read).not.toHaveBeenCalled();
        expect(ctx.cache.addImage).not.toHaveBeenCalled();
    });

    describe('image-descriptor skipCache flag', () => {
        it('backgroundImage has skipCache: true', () => {
            expect(backgroundImage.skipCache).toBe(true);
        });

        it('listStyleImage has skipCache: true', () => {
            expect(listStyleImage.skipCache).toBe(true);
        });

        it('borderImageSource has skipCache: true', () => {
            expect(borderImageSource.skipCache).toBe(true);
        });
    });

    describe('addImage side effect on repeated parsing', () => {
        /**
         * Regression test for #217: parseCache used to memoize image descriptor
         * results, which skipped the context.cache.addImage() side effect on
         * every render after the first for the same raw CSS value.
         *
         * Because context.cache is recreated per html2canvas() call, addImage
         * MUST be called for every parse() invocation, not just the first one.
         */
        it('calls addImage on every CSSParsedDeclaration construction with same background-image', () => {
            const mockDeclaration = {
                display: 'block',
                backgroundImage: 'url("http://example.com/bg.png")'
            } as unknown as CSSStyleDeclaration;

            // First construction — addImage should be called
            const ctx1 = new MockContext();
            new CSSParsedDeclaration(ctx1, mockDeclaration);
            expect(ctx1.cache.addImage).toHaveBeenCalledWith('http://example.com/bg.png');

            // Second construction with a different context but same CSS value —
            // addImage MUST be called again (was the bug: cached parse result
            // meant addImage was never called for the second context)
            const ctx2 = new MockContext();
            new CSSParsedDeclaration(ctx2, mockDeclaration);
            expect(ctx2.cache.addImage).toHaveBeenCalledWith('http://example.com/bg.png');
        });

        it('calls addImage on every CSSParsedDeclaration construction with same list-style-image', () => {
            const mockDeclaration = {
                display: 'block',
                listStyleImage: 'url("http://example.com/list.png")'
            } as unknown as CSSStyleDeclaration;

            const ctx1 = new MockContext();
            new CSSParsedDeclaration(ctx1, mockDeclaration);
            expect(ctx1.cache.addImage).toHaveBeenCalledWith('http://example.com/list.png');

            const ctx2 = new MockContext();
            new CSSParsedDeclaration(ctx2, mockDeclaration);
            expect(ctx2.cache.addImage).toHaveBeenCalledWith('http://example.com/list.png');
        });

        it('calls addImage on every CSSParsedDeclaration construction with same border-image-source', () => {
            const mockDeclaration = {
                display: 'block',
                borderImageSource: 'url("http://example.com/border.png")'
            } as unknown as CSSStyleDeclaration;

            const ctx1 = new MockContext();
            new CSSParsedDeclaration(ctx1, mockDeclaration);
            expect(ctx1.cache.addImage).toHaveBeenCalledWith('http://example.com/border.png');

            const ctx2 = new MockContext();
            new CSSParsedDeclaration(ctx2, mockDeclaration);
            expect(ctx2.cache.addImage).toHaveBeenCalledWith('http://example.com/border.png');
        });
    });
});
