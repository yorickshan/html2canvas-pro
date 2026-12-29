import { beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import { controlColors, INPUT_COLOR, InputElementContainer } from '../replaced-elements/input-element-container';
import { displayedImage, releaseResponsiveImages, resolveAutoSizes, trackResponsiveImage } from '../responsive-images';
import { DocumentCloner } from '../document-cloner';
import { ImageElementContainer } from '../replaced-elements/image-element-container';
import { CanvasElementContainer } from '../replaced-elements/canvas-element-container';
import { IFrameElementContainer } from '../replaced-elements/iframe-element-container';
import { Context } from '../../core/context';
import { FEATURES } from '../../core/features';
import { createRealContext } from '../../core/__mocks__/render-context';
import { BACKGROUND_CLIP } from '../../css/property-descriptors/background-clip';
import { BACKGROUND_ORIGIN } from '../../css/property-descriptors/background-origin';
import { TokenType } from '../../css/syntax/tokenizer';
import { BORDER_STYLE } from '../../css/property-descriptors/border-style';
import { ElementPaint } from '../../render/stacking-context';
import { ElementContainer } from '../element-container';

describe('InputElementContainer', () => {
    let context: Context;
    const addImage = vi.fn();

    beforeEach(() => {
        context = createRealContext();
        (context as unknown as { cache: { addImage: typeof addImage } }).cache = { addImage };
        addImage.mockClear();
    });

    it('captures text input value and type', () => {
        const input = document.createElement('input');
        input.type = 'text';
        input.value = 'hello';

        const container = new InputElementContainer(context, input);
        expect(container.type).toBe('text');
        expect(container.checked).toBe(false);
        expect(container.value).toBe('hello');
        expect(container.isPlaceholder).toBe(false);
    });

    it('masks password input values', () => {
        const input = document.createElement('input');
        input.type = 'password';
        input.value = 'secret';

        const container = new InputElementContainer(context, input);
        expect(container.type).toBe('password');
        expect(container.value).toBe('\u2022\u2022\u2022\u2022\u2022\u2022');
    });

    it('detects placeholder-only inputs and colors them', () => {
        const input = document.createElement('input');
        input.type = 'text';
        input.placeholder = 'Type here';

        const container = new InputElementContainer(context, input);
        expect(container.isPlaceholder).toBe(true);
        expect(container.value).toBe('Type here');
    });

    it('styles checkboxes with solid borders and border-box clip', () => {
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.checked = true;

        const container = new InputElementContainer(context, input);
        expect(container.checked).toBe(true);
        expect(container.styles.borderTopStyle).toBe(BORDER_STYLE.SOLID);
        expect(container.styles.backgroundColor).toBe(INPUT_COLOR);
        expect(container.styles.backgroundClip).toEqual([BACKGROUND_CLIP.BORDER_BOX]);
        expect(container.styles.backgroundOrigin).toEqual([BACKGROUND_ORIGIN.BORDER_BOX]);
    });

    it.each([
        [true, 1, 4.25, 12.25, 4, 13],
        [false, 1, 4.25, 12.25, 4, 12],
        [true, 2, 4.25, 12.75, 4.5, 12],
        [false, 2, 4.25, 12.75, 4.5, 13],
        [false, 1.5, 4, 12.75, 4, 12],
        [false, 3, 4.25, 12.5, 13 / 3, 12]
    ] as const)(
        'uses the display grid for Blink controls (unscaled rects = %s, grid = %f, x = %f, width = %f)',
        (legacy, grid, x, width, left, size) => {
            const input = document.createElement('input');
            input.type = 'checkbox';
            const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
            const rects = vi.spyOn(FEATURES, 'UNSCALED_ZOOM_RECTS', 'get').mockReturnValue(legacy);
            try {
                context.blinkGrid = grid;
                vi.spyOn(input, 'getBoundingClientRect').mockReturnValue(new DOMRect(x, 4, width, 22));
                const field = new InputElementContainer(context, input);
                expect(field.controlBounds?.left).toBeCloseTo(left, 6);
                expect(field.controlBounds?.width).toBe(size);
            } finally {
                rects.mockRestore();
                model.mockRestore();
            }
        }
    );

    it.each([
        [329, 46.125, 21.375, 21, 329 + 1 / 3],
        [649, 27, 36.375, 27, 653 + 5 / 6]
    ] as const)('recovers a half-pixel tie at y=%f after viewport zoom', (y, width, height, size, top) => {
        const input = document.createElement('input');
        input.type = 'radio';
        Object.defineProperty(input, 'currentCSSZoom', { value: 1.5 });
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const rects = vi.spyOn(FEATURES, 'UNSCALED_ZOOM_RECTS', 'get').mockReturnValue(true);
        try {
            context.blinkGrid = 1.5;
            vi.spyOn(input, 'getBoundingClientRect').mockReturnValue(
                new DOMRect(360, Math.fround(y / 1.5), width / 1.5, height / 1.5)
            );
            const field = new InputElementContainer(context, input, { parentZoom: 1.5 });
            expect(field.controlBounds?.top).toBeCloseTo(top, 6);
            expect(field.controlBounds?.width).toBe(size);
        } finally {
            rects.mockRestore();
            model.mockRestore();
        }
    });

    describe('desktop WebKit theme', () => {
        beforeEach(() => {
            const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            vi.stubGlobal('matchMedia', () => ({ matches: true }));
            return () => {
                model.mockRestore();
                vi.unstubAllGlobals();
            };
        });

        it.each([
            [null, false, true, 0x7fbcffff, 0xffffff80],
            [null, true, true, 0x0e4c8eff, 0xffffff80],
            [0xed1740ff, false, true, 0xf58a9fff, 0xffffff80],
            [0xed1740ff, true, false, 0xff2967ff, 0xffffffff],
            [0xddddddff, false, false, 0xbcbcbcff, 0xffffffff],
            [0xddddddff, true, false, 0xddddddff, 0x000000ff],
            [0xff000055, false, false, 0xf9a6a6ff, 0xffffffff],
            [0xff000055, true, false, 0xff5858ff, 0xffffffff],
            [0x000000ff, true, false, 0xbcbcbcff, 0xffffffff]
        ] as const)('resolves vector accents %s (dark %s, disabled %s)', (accent, dark, disabled, fill, ink) => {
            const vector = vi.spyOn(FEATURES, 'WEBKIT_VECTOR_CONTROLS', 'get').mockReturnValue(true);
            try {
                expect(controlColors(accent, dark, disabled)).toMatchObject({ fill, ink });
            } finally {
                vector.mockRestore();
            }
        });

        it('centres vector toggles vertically before snapping the four edges', () => {
            const vector = vi.spyOn(FEATURES, 'WEBKIT_VECTOR_CONTROLS', 'get').mockReturnValue(true);
            try {
                vi.stubGlobal('devicePixelRatio', 7);
                const input = document.createElement('input');
                input.type = 'checkbox';
                input.checked = true;
                vi.spyOn(input, 'getBoundingClientRect').mockReturnValue(new DOMRect(344.25, 24, 14.5, 30));
                const field = new InputElementContainer(context, input);
                expect(field.controlBounds).toMatchObject({
                    left: 2410 / 7,
                    top: 222 / 7,
                    width: 101 / 7,
                    height: 102 / 7
                });
                expect(field.bounds.height).toBe(30);
                expect(field.controlFrame?.toggle).toBeUndefined();
                expect(field.controlFrame?.fill).toBe(0x007affff);
            } finally {
                vector.mockRestore();
            }
        });

        it.each([
            ['checkbox', 3, 6.625, 4, 16, 26, 14, 9],
            ['checkbox', 7, 6.5, 47.375, 12, 23, 12, 47 + 3 / 7 + 4],
            ['radio', 3, 6, 228.5, 14, 30, 14, 228 + 2 / 3 + 7],
            ['radio', 3, 6, 184.5, 14, 30, 14, 184 + 2 / 3 + 8]
        ] as const)(
            'keeps the CSS box when selecting the %s size at %ix and (%f,%f)',
            (type, density, x, y, width, height, size, top) => {
                vi.stubGlobal('devicePixelRatio', density);
                const input = document.createElement('input');
                input.type = type;
                input.checked = true;
                vi.spyOn(input, 'getBoundingClientRect').mockReturnValue(new DOMRect(x, y, width, height));
                const field = new InputElementContainer(context, input);
                expect(field.bounds).toMatchObject({ width, height });
                expect(field.controlBounds?.width).toBe(size);
                expect(field.controlBounds?.top).toBeCloseTo(top, 4);
                expect(field.controlFrame?.toggle?.trimRight).toBe(x === 6 ? 0 : 1 / density);
                expect(field.controlFrame?.toggle?.trimTop).toBe(y === 4 ? 0 : 1 / density);
            }
        );

        it.each([
            [4, 10.5, 5, 0],
            [4.25, 9, 5 + 1 / 3, 1 / 3],
            [4, 11.5, 5 + 2 / 3, 1 / 3],
            [4, 28.5, 13 + 2 / 3, 1 / 3]
        ])('aligns a mini checkbox at y %f with a %fpx height', (y, height, top, trimTop) => {
            vi.stubGlobal('devicePixelRatio', 3);
            const input = document.createElement('input');
            input.type = 'checkbox';
            input.checked = true;
            vi.spyOn(input, 'getBoundingClientRect').mockReturnValue(new DOMRect(6.25, y, 10, height));
            const field = new InputElementContainer(context, input);
            expect(field.controlBounds?.top).toBeCloseTo(top, 4);
            expect(field.controlFrame?.toggle).toMatchObject({ trimRight: 1 / 3, trimTop });
        });

        it.each([
            [50.3125, 16, 15 - 1 / 3],
            [50.3125, 16.125, 15 - 1 / 3],
            [50.3125, 16.75, 15 + 2 / 3],
            [94.3125, 16, 15]
        ])('clips the large radio at %f + %f to the visible cell width', (x, width, expected) => {
            vi.stubGlobal('devicePixelRatio', 3);
            const input = document.createElement('input');
            input.type = 'radio';
            input.checked = true;
            vi.spyOn(input, 'getBoundingClientRect').mockReturnValue(new DOMRect(x, 6, width, 26));
            const field = new InputElementContainer(context, input);
            expect(field.controlFrame?.toggle?.limit).toBeCloseTo(expected, 5);
        });

        it.each([
            ['auto', 'light', 0x288fffff, 0x017bffff],
            ['white', 'light', 0x767676ff, 0x5d5d5dff],
            ['transparent', 'light', 0x767676ff, 0x5d5d5dff],
            ['transparent', 'dark', 0x292929ff, 0x242424ff]
        ] as const)('computes %s over the %s theme and leaves custom controls alone', (accent, scheme, fill, end) => {
            const input = document.createElement('input');
            input.type = 'checkbox';
            input.indeterminate = true;
            input.style.accentColor = accent;
            input.style.colorScheme = scheme;
            vi.spyOn(input, 'getBoundingClientRect').mockReturnValue(new DOMRect(3, 4, 16, 16));
            document.body.append(input);
            try {
                const field = new InputElementContainer(context, input);
                expect(field.mark).toEqual({ mixed: true, color: scheme === 'dark' ? 0xffffffd9 : 0xffffffff });
                expect(field.controlFrame).toMatchObject({ fill, end, radius: 4 });
                input.disabled = true;
                expect(new InputElementContainer(context, input).controlFrame?.toggle).toBeUndefined();
                input.disabled = false;
                input.style.appearance = 'none';
                expect(new InputElementContainer(context, input).controlFrame).toBeUndefined();
            } finally {
                input.remove();
            }
        });
    });

    it.each([
        ['checkbox', 1, 5.25, 14.5, 5, 15],
        ['radio', 2, 5.25, 14.5, 5.75, 14],
        ['checkbox', 7, 24, 16, 24.5, 15],
        ['radio', 7, 180, 16, 180, 16]
    ] as const)(
        'snaps the Gecko %s at %ix (x = %f) without changing the CSS box',
        (type, density, x, width, left, size) => {
            const input = document.createElement('input');
            input.type = type;
            input.checked = true;
            vi.spyOn(input, 'getBoundingClientRect').mockReturnValue(new DOMRect(x, 20, width, 30));
            const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
            vi.stubGlobal('devicePixelRatio', density);
            try {
                const { bounds, controlBounds } = new ElementPaint(new InputElementContainer(context, input), null, 3)
                    .container;
                expect(bounds).toMatchObject({ left: x, top: 20, width, height: 30 });
                expect(controlBounds?.left).toBeCloseTo(left, 4);
                expect(controlBounds?.top).toBeCloseTo(35 - size / 2, 4);
                expect(controlBounds).toMatchObject({ width: size, height: size });
            } finally {
                model.mockRestore();
                vi.unstubAllGlobals();
            }
        }
    );

    it('uses the ancestor matrix and viewport for the disabled radio and preserves it during text clipping', () => {
        const input = document.createElement('input');
        input.type = 'radio';
        input.disabled = input.checked = true;
        const parent = new ElementContainer(context, document.createElement('div'));
        parent.styles.transform = [1, 0, 0, 1, -156, 0];
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        vi.stubGlobal('devicePixelRatio', 7);
        try {
            context.adjustWindowBounds(67, 81);
            vi.spyOn(input, 'getBoundingClientRect').mockReturnValue(new DOMRect(180, 20, 16, 30));
            const field = new InputElementContainer(context, input);
            const root = new ElementPaint(parent, null, 2);
            const { container } = new ElementPaint(field, root);
            expect(container.controlBounds?.left).toBeCloseTo(247.5, 4);
            expect(container.controlBounds?.width).toBe(15);
            expect(container.controlFrame?.radius).toBe(7.5);
            const saved = field.controlBounds;
            expect(new ElementPaint(field, null).container.controlBounds).toBe(saved);
        } finally {
            model.mockRestore();
            vi.unstubAllGlobals();
        }
    });

    it('uses the accent for indeterminate checkboxes and respects a disabled fieldset', () => {
        const parent = document.createElement('fieldset');
        const input = document.createElement('input');
        input.type = 'checkbox';
        input.indeterminate = true;
        input.style.accentColor = '#ed1740';
        parent.appendChild(input);
        document.body.appendChild(parent);
        try {
            const mixed = new InputElementContainer(context, input);
            expect(mixed.checked).toBe(false);
            expect(mixed.styles.backgroundColor).toBe(0xed1740ff);
            parent.disabled = true;
            expect(new InputElementContainer(context, input).styles.backgroundColor).not.toBe(0xed1740ff);
        } finally {
            parent.remove();
        }
    });

    it.each(['gecko', 'blink'] as const)('keeps the disabled %s radio translucent over its backdrop', (model) => {
        const input = document.createElement('input');
        input.type = 'radio';
        input.checked = input.disabled = true;
        const mock = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
        try {
            const { styles, mark, controlFrame } = new InputElementContainer(context, input);
            expect(styles.backgroundColor).toBe(0);
            expect(styles.borderTopStyle).toBe(BORDER_STYLE.NONE);
            expect(controlFrame!.base!.color & 255).toBe(model === 'blink' ? 173 : 204);
            expect(controlFrame!.base!.inset).toBe(model === 'blink' ? 0.2 : 0.5);
            expect(controlFrame!.border & 255).toBeLessThan(255);
            expect(controlFrame!.fill).toBe(0);
            expect(mark!.color & 255).toBeLessThan(255);
        } finally {
            mock.mockRestore();
        }
    });

    it.each(['checkbox', 'radio'])('preserves authored styles for appearance:none on a %s', (type) => {
        const input = document.createElement('input');
        input.type = type;
        input.checked = true;
        input.style.cssText = 'appearance:none;border:3px solid blue;background:green;border-radius:4px';
        document.body.appendChild(input);
        try {
            const { styles } = new InputElementContainer(context, input);
            expect(styles.backgroundColor).toBe(0x008000ff);
            expect(styles.borderTopWidth).toBe(3);
            expect(styles.borderTopLeftRadius[0]?.number).toBe(4);
        } finally {
            input.remove();
        }
    });

    it('gives radio inputs a circular border-radius token', () => {
        const input = document.createElement('input');
        input.type = 'radio';

        const container = new InputElementContainer(context, input);
        expect(container.styles.borderTopLeftRadius[0]?.type).toBe(TokenType.PERCENTAGE_TOKEN);
        expect(container.styles.borderTopLeftRadius[0]?.number).toBe(50);
    });

    it('leaves non-checkable inputs untouched', () => {
        const input = document.createElement('input');
        input.type = 'text';
        // jsdom 31 returns an empty computed style for detached elements;
        // attach so border-style resolution sees the UA stylesheet.
        document.body.appendChild(input);

        const container = new InputElementContainer(context, input);
        expect(container.styles.borderTopStyle).not.toBe(BORDER_STYLE.SOLID);
        input.remove();
    });
});

describe('ImageElementContainer', () => {
    it('keeps the selected source out of the capture context', () => {
        expectTypeOf<Context>().not.toHaveProperty('responsiveImages');
        const context = Object.seal(createRealContext());
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const img = document.createElement('img');
        img.srcset = 'small.png 1x, big.png 2x';
        img.src = 'small.png';
        Object.defineProperties(img, {
            currentSrc: { value: img.src },
            complete: { value: true },
            naturalWidth: { value: 24 },
            naturalHeight: { value: 12 }
        });
        document.body.appendChild(img);
        try {
            const copy = new DocumentCloner(context, img, { allowTaint: false, inlineImages: false, copyStyles: false })
                .clonedReferenceElement;
            expect(copy).toBeDefined();
            expect(context).not.toHaveProperty('responsiveImages');
        } finally {
            img.remove();
            model.mockRestore();
        }
    });

    it.each([
        [true, 0, '', true],
        [false, 0, '', false],
        [true, 32, '', false],
        [true, 0, 'Alternative text', false]
    ] as const)(
        'distinguishes a missing image from a pending load or a cache failure (%s, %s, %s)',
        (complete, size, alt, expected) => {
            const img = document.createElement('img');
            Object.defineProperties(img, {
                complete: { value: complete },
                naturalWidth: { value: size },
                naturalHeight: { value: size }
            });
            img.alt = alt;
            expect(new ImageElementContainer(createRealContext(), img).missing).toBe(expected);
        }
    );
    it('records src and intrinsic dimensions and queues the image load', () => {
        const context = createRealContext();
        const addImage = vi.fn();
        (context as unknown as { cache: { addImage: typeof addImage } }).cache = { addImage };

        const img = document.createElement('img');
        img.src = 'http://localhost/picture.png';
        Object.defineProperty(img, 'naturalWidth', { value: 320 });
        Object.defineProperty(img, 'naturalHeight', { value: 240 });

        const container = new ImageElementContainer(context, img);
        expect(container.src).toBe('http://localhost/picture.png');
        expect(container.intrinsicWidth).toBe(320);
        expect(container.intrinsicHeight).toBe(240);
        expect(addImage).toHaveBeenCalledWith('http://localhost/picture.png');
    });

    it.each([
        ['no-referrer', '', false, 'no-referrer'],
        ['same-origin', '', false, 'same-origin'],
        ['strict-origin', '', false, 'strict-origin'],
        ['origin', '', false, 'origin'],
        ['no-referrer', 'origin', false, 'no-referrer'],
        ['origin', 'no-referrer', true, 'no-referrer'],
        ['same-origin', 'strict-origin', true, 'no-referrer'],
        ['', '', true, ''],
        ['', '', false, '']
    ] as const)(
        'keeps image request policy local to a render (%s, %s, anonymous=%s)',
        async (first, second, anonymous, expected) => {
            const context = createRealContext();
            const cache = context.cache;
            const url = new URL('request.png', document.baseURI).href;
            const requests: unknown[] = [];
            class Source {
                decode = () => Promise.resolve();
                onload?: () => void;
                crossOrigin: string | null = null;
                referrerPolicy = '';
                complete = false;
                set src(value: string) {
                    requests.push([value, this.referrerPolicy, this.crossOrigin]);
                    queueMicrotask(() => this.onload?.());
                }
            }
            vi.stubGlobal('Image', Source);
            const release = cache.retainForRender();
            try {
                cache.startDefer();
                // A CSS occurrence may be the first registration of this URL.
                await cache.addImage(url);
                for (const policy of [first, second]) {
                    const img = document.createElement('img');
                    img.referrerPolicy = policy;
                    if (anonymous) img.crossOrigin = 'anonymous';
                    img.src = url;
                    new ImageElementContainer(context, img);
                }
                await cache.preloadAll(1);
                expect(requests).toEqual([[url, expected, anonymous ? 'anonymous' : null]]);
                expect(await cache.keys()).toEqual([url]);
                release();
                cache.clear();
                // Reusing the view must not apply attributes from the previous render.
                await cache.addImage(url);
                await cache.match(url);
                expect(requests).toEqual([
                    [url, expected, anonymous ? 'anonymous' : null],
                    [url, '', null]
                ]);
            } finally {
                release();
                vi.unstubAllGlobals();
            }
        }
    );

    it('does not carry request policy into a retry by another cache consumer', async () => {
        const first = createRealContext();
        const errors = vi.fn();
        const createView = () =>
            new Context(
                {
                    logging: false,
                    imageTimeout: 15000,
                    useCORS: false,
                    allowTaint: false,
                    cache: first.cache,
                    onError: errors
                },
                first.windowBounds,
                first.config
            );
        const url = new URL('retry.png', document.baseURI).href;
        const work: Source[] = [];
        class Source {
            decode = () => Promise.resolve();
            referrerPolicy = '';
            crossOrigin: string | null = null;
            onerror?: () => void;
            onload?: () => void;
            complete = false;
            set src(_value: string) {
                work.push(this);
            }
        }
        vi.stubGlobal('Image', Source);
        const release = first.cache.retainForRender();
        const cancel = new AbortController();
        try {
            const start = (ctx: Context, policy: string) => {
                ctx.cache.startDefer();
                const image = document.createElement('img');
                image.referrerPolicy = policy;
                image.src = url;
                new ImageElementContainer(ctx, image);
                return ctx.cache.preloadAll(1, undefined, ctx === first ? cancel.signal : undefined);
            };
            const a = start(first, 'no-referrer');
            const b = start(createView(), '');
            expect(work).toHaveLength(1);
            expect(work[0]!.referrerPolicy).toBe('no-referrer');
            cancel.abort();
            await expect(a).rejects.toMatchObject({ name: 'AbortError' });
            release();
            work[0]!.onerror?.();
            await b;
            expect(errors).toHaveBeenCalledTimes(1);
            const retry = start(createView(), 'same-origin');
            expect(work).toHaveLength(2);
            expect(work[1]!.referrerPolicy).toBe('same-origin');
            work[1]!.onload?.();
            await retry;
            expect(await first.cache.match(url)).toBe(work[1]);
            expect(errors).toHaveBeenCalledTimes(1);
        } finally {
            cancel.abort();
            release();
            vi.unstubAllGlobals();
        }
    });

    it.each([
        'density',
        'width',
        'picture',
        'onclone',
        'media',
        'size',
        'crossorigin',
        'pending',
        'remote',
        'changed selection',
        'clone pending',
        'clone remote',
        'vector',
        'other capture'
    ])('uses the displayed responsive bitmap only for the unchanged selection (%s)', (mode) => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const context = createRealContext();
        const host = document.createElement('div');
        const picture = mode === 'picture' || mode === 'media';
        host.innerHTML = picture
            ? '<picture><source srcset="large.png 2x"><img src="small.png"></picture>'
            : '<img src="small.png" srcset="large.png 2x">';
        const source = host.querySelector('img')!;
        if (mode === 'width') {
            source.sizes = '32px';
            source.srcset = 'small.png 32w, large.png 64w';
        }
        const small = mode === 'clone remote' ? 'https://external.invalid/small.png' : source.src;
        if (mode === 'clone remote') source.src = small;
        const large =
            mode === 'remote'
                ? 'https://external.invalid/large.png'
                : new URL(mode === 'vector' ? 'large.svg' : 'large.png', source.baseURI).href;
        const decoded = (image: HTMLImageElement, src: string, loaded = true) =>
            Object.defineProperties(image, {
                complete: { value: loaded },
                currentSrc: { value: src, configurable: true },
                naturalWidth: { value: 32 },
                naturalHeight: { value: 24 }
            });
        decoded(source, large, mode !== 'pending');
        if (mode === 'remote' || mode === 'vector') source.srcset = large + ' 2x';
        if (mode === 'changed selection') source.srcset += ', next.png 3x';
        document.body.appendChild(host);
        try {
            const copy = new DocumentCloner(context, host, {
                allowTaint: false,
                inlineImages: false,
                copyStyles: false
            }).clonedReferenceElement!;
            const clone = copy.querySelector('img')!;
            decoded(clone, small, mode !== 'clone pending');
            if (mode === 'changed selection')
                Object.defineProperty(source, 'currentSrc', { value: new URL('next.png', source.baseURI).href });
            expect(clone.srcset).toBe(source.srcset);
            if (mode === 'onclone') clone.srcset = 'replacement.png 3x';
            if (mode === 'size') clone.sizes = '24px';
            if (mode === 'media') copy.querySelector('source')!.media = 'print';
            if (mode === 'crossorigin') clone.crossOrigin = 'anonymous';
            const before = copy.innerHTML;
            const active = mode === 'other capture' ? createRealContext() : context;
            const add = vi.spyOn(active.cache, 'addImage').mockResolvedValue(undefined);
            const item = new ImageElementContainer(active, clone);
            const expected = ['density', 'width', 'picture'].includes(mode) ? large : small;
            expect(item.src).toBe(expected);
            expect(add).toHaveBeenCalledExactlyOnceWith(expected);
            expect([item.intrinsicWidth, item.intrinsicHeight]).toEqual([32, 24]);
            expect(copy.innerHTML).toBe(before);
        } finally {
            host.remove();
            model.mockRestore();
        }
    });

    it.each(['outer', 'assigned', 'shadow', 'moved in', 'moved out', 'outside'])(
        'only measures automatic candidates in the mounted target (%s)',
        (place) => {
            const host = document.createElement('div');
            const inner = host.attachShadow({ mode: 'open' });
            const section = inner.appendChild(document.createElement('section'));
            section.append(document.createElement('slot'));
            const outside = document.createElement('div');
            const target = place === 'outer' ? host : section;
            const context = createRealContext();
            const source = document.createElement('img');
            source.loading = 'lazy';
            source.sizes = 'auto, 96px';
            source.srcset = 'small.png 32w, big.png 96w';
            const copy = source.cloneNode(false) as HTMLImageElement;
            copy.loading = 'eager';
            const ready = (image: HTMLImageElement, name: string, w: number) => {
                Object.defineProperties(image, {
                    complete: { value: true },
                    currentSrc: { value: new URL(name, document.baseURI).href },
                    naturalWidth: { value: w },
                    naturalHeight: { value: w }
                });
                return vi.spyOn(image, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 32, 32));
            };
            const live = ready(source, 'small.png', 32);
            const mounted = ready(copy, 'big.png', 96);
            document.body.append(host, outside);
            try {
                if (place === 'assigned') host.append(copy);
                else if (place === 'outside' || place === 'moved in') outside.append(copy);
                else section.append(copy);
                trackResponsiveImage(context, source, copy);
                if (place === 'moved in') section.append(copy);
                if (place === 'moved out') outside.append(copy);
                resolveAutoSizes(context, target);
                const captured = place !== 'moved out' && place !== 'outside';
                expect(live).toHaveBeenCalledTimes(Number(captured));
                expect(mounted).toHaveBeenCalledTimes(Number(captured));
                expect(displayedImage(context, copy)).toBe(captured ? source : copy);
            } finally {
                host.remove();
                outside.remove();
            }
        }
    );

    it.each([
        'resized',
        'picture',
        'zoom',
        'zoom inherited',
        'zoom local',
        'blink growth',
        'blink promoted',
        'retained',
        'credentials',
        'materialized',
        'changed sizes',
        'pre-aborted',
        'cancel',
        'timeout',
        'broken',
        'outside',
        'cross-origin',
        'svg',
        'density',
        'invalid',
        'override',
        'unmodified',
        'hidden',
        'replacement'
    ])('keeps an automatic resize local to the captured image (%s)', async (mode) => {
        const paint = vi
            .spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get')
            .mockReturnValue(mode.startsWith('blink') ? 'blink' : 'gecko');
        const context = createRealContext();
        const host = document.createElement('div');
        const controller = new AbortController();
        const extra =
            mode === 'credentials'
                ? 'http://user@localhost:3000/two.png 64w'
                : mode === 'cross-origin'
                  ? 'https://outside.invalid/other.png 64w'
                  : mode === 'svg'
                    ? 'icon.svg 64w'
                    : mode === 'density'
                      ? 'two.png 2x'
                      : mode === 'invalid'
                        ? 'http://[ 64w'
                        : 'two.png 64w';
        const set = 'one.png 32w, ' + extra + ', three.png 96w';
        const picture = mode === 'picture';
        const candidate = picture ? '<source sizes="auto" srcset="' + set + '">' : '';
        host.innerHTML =
            '<picture>' + candidate + '<img sizes="auto, 96px" src="one.png" style="width:32px;height:24px"></picture>';
        const original = host.querySelector('img')!;
        if (!picture) original.srcset = set;
        original.loading = 'lazy';
        const container = host.cloneNode(true) as HTMLElement;
        const copy = container.querySelector('img')!;
        copy.loading = 'eager';
        if (mode === 'override') copy.sizes = '96px';
        if (mode === 'replacement') copy.src = 'four.png';
        const fixed = (img: HTMLImageElement, width: number, name: string) => {
            Object.defineProperties(img, {
                complete: { value: true },
                naturalWidth: { value: width },
                naturalHeight: { value: width * 0.75 },
                currentSrc: { value: new URL(name, img.baseURI).href }
            });
        };
        fixed(original, 32, 'one.png');
        if (mode === 'blink growth') fixed(copy, 32, 'one.png');
        else if (mode === 'materialized') fixed(copy, 64, 'two.png');
        else fixed(copy, 96, 'three.png');
        if (mode === 'zoom') Object.defineProperty(copy, 'currentCSSZoom', { value: 0.75 });
        if (mode.startsWith('zoom ')) {
            Object.defineProperty(copy, 'currentCSSZoom', { value: undefined });
            if (mode === 'zoom inherited') {
                container.style.zoom = '150%';
                copy.style.zoom = '0.5';
            } else copy.style.zoom = '75%';
        }
        if (mode === 'pre-aborted') controller.abort();
        if (mode === 'changed sizes') copy.sizes = 'auto, 128px';
        if (mode === 'retained') copy.loading = 'lazy';
        const size = mode === 'hidden' ? 0 : mode === 'unmodified' ? 32 : 64;
        copy.style.width = size + 'px';
        copy.style.height = size * 0.75 + 'px';
        vi.spyOn(original, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 32, 24));
        vi.spyOn(copy, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, size, size * 0.75));
        document.body.append(container);
        const initial = container.outerHTML;
        trackResponsiveImage(context, original, copy);
        const probe = document.createElement('img');
        let ready = false;
        Object.defineProperties(probe, {
            complete: { get: () => ready },
            currentSrc: { get: () => (ready ? new URL('two.png', document.baseURI).href : '') },
            naturalWidth: { get: () => (ready && mode !== 'broken' ? 64 : 0) },
            naturalHeight: { get: () => (ready && mode !== 'broken' ? 48 : 0) }
        });
        const listen = vi.spyOn(probe, 'addEventListener'),
            remove = vi.spyOn(probe, 'removeEventListener');
        const make = document.createElement.bind(document);
        const create = vi
            .spyOn(document, 'createElement')
            .mockImplementation((name, options) => (name === 'img' ? probe : make(name, options)));
        try {
            const target = mode === 'outside' ? host : container;
            const work = resolveAutoSizes(context, target, controller.signal, mode === 'timeout' ? 10 : 0);
            const success = mode.startsWith('zoom') || ['resized', 'picture', 'blink growth'].includes(mode);
            const request = success || ['broken', 'cancel', 'timeout'].includes(mode);
            expect(create.mock.calls.filter(([tag]) => tag === 'img')).toHaveLength(Number(request));
            if (request) {
                expect(probe.sizes).toBe(mode.startsWith('zoom') ? '48px' : '64px');
                expect(probe.srcset).toBe(set);
                if (mode === 'cancel') controller.abort();
                else if (mode !== 'timeout') {
                    ready = true;
                    probe.dispatchEvent(new Event(success ? 'load' : 'error'));
                }
            }
            await work;
            expect(displayedImage(context, copy)).toBe(success ? probe : mode === 'unmodified' ? original : copy);
            expect(container.outerHTML).toBe(initial);
            if (mode === 'cancel' || mode === 'timeout') expect(probe.srcset).toBe('');
            expect(listen).toHaveBeenCalledTimes(request ? 2 : 0);
            for (const [name, fn] of listen.mock.calls) expect(remove).toHaveBeenCalledWith(name, fn);
        } finally {
            controller.abort();
            container.remove();
            create.mockRestore();
            paint.mockRestore();
        }
    });

    describe('local raster selection per capture', () => {
        const local = (file: string) => new URL(file, document.baseURI).href;
        const small = local('a.png');
        const large = local('c.png');
        const long = local('r.png?' + 'v'.repeat(4096));

        const create = (ctx: Context, src: string, selected: string) => {
            const source = document.createElement('img');
            source.loading = 'lazy';
            source.sizes = 'auto';
            source.srcset = 'a.png 32w, c.png 96w';
            const copy = source.cloneNode(false) as HTMLImageElement;
            copy.loading = 'eager';
            const ready = (el: HTMLImageElement, name: string, width: number) => {
                Object.defineProperties(el, {
                    complete: { value: true },
                    currentSrc: { value: name, configurable: true },
                    naturalWidth: { value: width },
                    naturalHeight: { value: width }
                });
                vi.spyOn(el, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 32, 32));
            };
            ready(source, src, 32);
            ready(copy, selected, 96);
            trackResponsiveImage(ctx, source, copy);
            resolveAutoSizes(ctx);
            return { source, copy };
        };

        it.each([
            [small, small, 1, 0],
            [small, large, 2, 0],
            [long, large, 2, 2],
            [small, long, 2, 2]
        ] as const)('bounds repeated URL checks for pair %#', (src, selected, initial, repeated) => {
            const context = createRealContext();
            const check = vi.spyOn(context.originChecker, 'isSameOrigin');
            for (const expected of [initial, repeated]) {
                const pair = create(context, src, selected);
                expect(displayedImage(context, pair.copy)).toBe(pair.source);
                expect(check).toHaveBeenCalledTimes(expected);
                check.mockClear();
            }
        });

        it('revalidates either side of a changed pair and still checks attributes', () => {
            const context = createRealContext();
            const check = vi.spyOn(context.originChecker, 'isSameOrigin');
            const other = local('b.png');
            for (const [a, b] of [
                [small, large],
                [small, other],
                [large, other],
                [small, large]
            ] as const) {
                const pair = create(context, a, b);
                expect(displayedImage(context, pair.copy)).toBe(pair.source);
                expect(check).toHaveBeenCalledWith(a);
                expect(check).toHaveBeenCalledWith(b);
                check.mockClear();
                pair.copy.sizes = '96px';
                expect(displayedImage(context, pair.copy)).toBe(pair.copy);
            }
        });

        it.each(['https://other.example/c.png', local('v.svg?a=1'), 'data:image/png;base64,A'])(
            'never reuses a decision for %s',
            (rejected) => {
                const context = createRealContext();
                const ok = create(context, small, large);
                expect(displayedImage(context, ok.copy)).toBe(ok.source);
                const pair = create(context, small, rejected);
                expect(displayedImage(context, pair.copy)).toBe(pair.copy);
                expect(displayedImage(context, pair.copy)).toBe(pair.copy);
                const changed = create(context, rejected, large);
                expect(displayedImage(context, changed.copy)).toBe(changed.copy);
            }
        );

        it('retries a rejected pair and isolates concurrent and later renders', () => {
            const context = createRealContext();
            const second = createRealContext();
            const check = vi.spyOn(context.originChecker, 'isSameOrigin').mockReturnValueOnce(false);
            const next = vi.spyOn(second.originChecker, 'isSameOrigin');
            const a = create(context, small, large);
            const b = create(second, small, large);
            expect(displayedImage(context, a.copy)).toBe(a.copy);
            expect(displayedImage(context, a.copy)).toBe(a.source);
            expect(displayedImage(second, b.copy)).toBe(b.source);
            expect(next).toHaveBeenCalledTimes(2);
            expect(displayedImage(second, a.copy)).toBe(a.copy);
            releaseResponsiveImages(context);
            expect(displayedImage(context, a.copy)).toBe(a.copy);
            check.mockClear();
            const c = create(context, small, large);
            expect(displayedImage(context, c.copy)).toBe(c.source);
            expect(check).toHaveBeenCalledTimes(2);
            expect(displayedImage(second, b.copy)).toBe(b.source);
            expect(next).toHaveBeenCalledTimes(2);
        });
    });

    it.each([
        'automatic',
        'webkit decoded',
        'webkit broken',
        'webkit unavailable',
        'webkit cross origin',
        'loading changed',
        'picture',
        'same candidate',
        'keyword',
        'leading spaces',
        'prefix',
        'sized',
        'eager',
        'resized',
        'height',
        'modified',
        'media',
        'failed',
        'pending',
        'cross origin',
        'hidden'
    ])('resolves automatic sizes against the mounted clone (%s)', (mode) => {
        const webkit = mode.startsWith('webkit');
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(webkit ? 'webkit' : 'gecko');
        const pattern = vi.fn(() => {
            if (mode === 'webkit broken') throw new DOMException('Broken image', 'InvalidStateError');
            return {};
        });
        const context = createRealContext();
        const host = document.createElement('div');
        const picture = mode === 'picture' || mode === 'media';
        const candidates = 'one.png 32w, three.png 96w';
        const sizes =
            mode === 'keyword'
                ? 'AuTO  , 96px'
                : mode === 'leading spaces'
                  ? ' auto'
                  : mode === 'prefix'
                    ? 'auto-fit'
                    : mode === 'sized'
                      ? '96px'
                      : 'auto, 96px';
        host.innerHTML = picture
            ? '<picture><source sizes="auto" srcset="' + candidates + '"><img src="one.png"></picture>'
            : '<img src="one.png" sizes="' + sizes + '" srcset="' + candidates + '">';
        const source = host.querySelector('img')!;
        source.loading = mode === 'eager' ? 'eager' : 'lazy';
        source.setAttribute('loading', source.loading);
        const small = source.src;
        const large =
            mode === 'same candidate'
                ? small
                : mode.endsWith('cross origin')
                  ? 'https://elsewhere.invalid/three.png'
                  : new URL('three.png', source.baseURI).href;
        const decoded = (img: HTMLImageElement, src: string, width: number, loaded = true) => {
            Object.defineProperties(img, {
                complete: { value: loaded },
                currentSrc: { value: src },
                naturalWidth: { value: width },
                naturalHeight: { value: (width * 3) / 4 }
            });
        };
        decoded(source, small, 32);
        document.body.append(host);
        const get = webkit
            ? vi
                  .spyOn(HTMLCanvasElement.prototype, 'getContext')
                  .mockReturnValue(
                      mode === 'webkit unavailable'
                          ? null
                          : ({ createPattern: pattern } as unknown as CanvasRenderingContext2D)
                  )
            : undefined;
        try {
            const cloner = new DocumentCloner(context, host, {
                allowTaint: false,
                inlineImages: false,
                copyStyles: false
            });
            const copy = cloner.clonedReferenceElement!;
            const clone = copy.querySelector('img')!;
            clone.loading = mode === 'loading changed' ? 'lazy' : 'eager';
            const width = mode === 'failed' || webkit ? 0 : 96;
            decoded(clone, large, width, mode !== 'pending');
            if (mode === 'modified') clone.sizes = '96px';
            if (mode === 'media') copy.querySelector('source')!.media = '(min-width: 400px)';
            const x = mode === 'hidden' ? 0 : 32;
            const y = mode === 'hidden' ? 0 : 24;
            vi.spyOn(source, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, x, y));
            const bounds = vi
                .spyOn(clone, 'getBoundingClientRect')
                .mockReturnValue(new DOMRect(0, 0, mode === 'resized' ? 32.25 : x, mode === 'height' ? 25 : y));
            const initial = copy.innerHTML;
            resolveAutoSizes(context);
            // foreignObject visits descendant images after moving its target out of the document.
            bounds.mockReturnValue(new DOMRect(0, 0, 0, 0));
            const add = vi.spyOn(context.cache, 'addImage').mockResolvedValue(undefined);
            const item = new ImageElementContainer(context, clone);
            const selected = ['automatic', 'picture', 'same candidate', 'keyword', 'webkit decoded'].includes(mode);
            const expected = selected ? small : large;
            const natural = selected ? 32 : width;
            expect(item.src).toBe(expected);
            expect([item.intrinsicWidth, item.intrinsicHeight]).toEqual([natural, (natural * 3) / 4]);
            expect(add).toHaveBeenCalledExactlyOnceWith(expected);
            expect(copy.innerHTML).toBe(initial);
            if (mode === 'webkit decoded' || mode === 'webkit broken') {
                expect(pattern).toHaveBeenCalledExactlyOnceWith(clone, 'no-repeat');
                const probe = get!.mock.contexts[0] as HTMLCanvasElement;
                expect(probe.width * probe.height).toBe(0);
            } else expect(pattern).not.toHaveBeenCalled();
        } finally {
            get?.mockRestore();
            host.remove();
            model.mockRestore();
        }
    });

    it('prefers currentSrc over src (responsive images)', () => {
        const context = createRealContext();
        (context as unknown as { cache: { addImage: ReturnType<typeof vi.fn> } }).cache = { addImage: vi.fn() };

        const img = document.createElement('img');
        img.src = 'http://localhost/small.png';
        Object.defineProperty(img, 'currentSrc', { value: 'http://localhost/large.png' });

        const container = new ImageElementContainer(context, img);
        expect(container.src).toBe('http://localhost/large.png');
    });
});

describe('CanvasElementContainer', () => {
    it('records canvas intrinsic dimensions', () => {
        const context = createRealContext();
        const canvas = document.createElement('canvas');
        canvas.width = 640;
        canvas.height = 480;

        const container = new CanvasElementContainer(context, canvas);
        expect(container.intrinsicWidth).toBe(640);
        expect(container.intrinsicHeight).toBe(480);
    });
});

describe('IFrameElementContainer', () => {
    const createContext = (): {
        context: Context;
        onError: ReturnType<typeof vi.fn>;
        warn: ReturnType<typeof vi.fn>;
    } => {
        const context = createRealContext();
        const onError = vi.fn();
        const warn = vi.fn();
        (context as unknown as { onError: (e: Error) => void }).onError = onError;
        (context as unknown as { logger: unknown }).logger = { warn, error: vi.fn(), info: vi.fn(), debug: vi.fn() };
        return { context, onError, warn };
    };

    it('reports cross-origin iframe access failures via onError instead of failing silently', () => {
        const { context, onError, warn } = createContext();
        const iframe = document.createElement('iframe');
        iframe.src = 'https://cross-origin.example/frame';
        Object.defineProperty(iframe, 'contentWindow', {
            get() {
                throw new DOMException(
                    'Blocked a frame with origin from accessing a cross-origin frame.',
                    'SecurityError'
                );
            }
        });

        const container = new IFrameElementContainer(context, iframe);

        expect(onError).toHaveBeenCalledTimes(1);
        expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(Error);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0]?.[0])).toContain('https://cross-origin.example/frame');
        expect(container.tree).toBeUndefined();
    });

    it('continues painting the box if a frame throws a value that cannot be printed', () => {
        const { context, onError, warn } = createContext();
        const iframe = document.createElement('iframe');
        Object.defineProperty(iframe, 'contentWindow', {
            get() {
                throw Object.create(null);
            }
        });

        const container = new IFrameElementContainer(context, iframe);

        expect(onError).toHaveBeenCalledOnce();
        expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(Error);
        expect(warn).toHaveBeenCalledOnce();
        expect(container.tree).toBeUndefined();
    });

    it('reports same-origin access failures on the content document', () => {
        const { context, onError } = createContext();
        const iframe = document.createElement('iframe');
        Object.defineProperty(iframe, 'contentWindow', {
            get: () => ({
                get document(): Document {
                    throw new Error('document access denied');
                }
            })
        });

        const container = new IFrameElementContainer(context, iframe);

        expect(onError).toHaveBeenCalledTimes(1);
        expect((onError.mock.calls[0]?.[0] as Error).message).toBe('document access denied');
        expect(container.tree).toBeUndefined();
    });

    it('stays silent when the iframe has no content window yet', () => {
        const { context, onError } = createContext();
        const iframe = document.createElement('iframe');

        expect(() => new IFrameElementContainer(context, iframe)).not.toThrow();
        expect(onError).not.toHaveBeenCalled();
    });
});
