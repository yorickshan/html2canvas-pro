import { FrameStyles } from '../../../dom/frame-styles';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Html2CanvasConfig } from '../../../config';
import { Context } from '../../../core/context';
import * as features from '../../../core/features';
import { Bounds } from '../../../css/layout/bounds';
import { createMockContext } from '../../__mocks__/canvas';
import { ForeignObjectRenderer } from '../foreignobject-renderer';

const setup = (canvas?: HTMLCanvasElement, signal?: AbortSignal) => {
    const context = new Context(
        { logging: false, imageTimeout: 0, useCORS: false, allowTaint: false },
        new Bounds(0, 0, 200, 100),
        new Html2CanvasConfig({ window })
    );
    const ctx = createMockContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
    const image = document.createElement('img');
    image.src = 'data:,sample';
    const load = vi.spyOn(features, 'loadSerializedSVG').mockResolvedValue(image);
    const options = {
        x: 10,
        y: -3,
        scale: 2,
        width: 80,
        height: 40,
        signal,
        canvas,
        backgroundColor: canvas ? null : 0xffffffff
    };
    const renderer = new ForeignObjectRenderer(context, options);
    return { ctx, image, load, renderer };
};

describe('ForeignObjectRenderer', () => {
    afterEach(() => vi.restoreAllMocks());

    it.each(['root', 'child', 'error'] as const)(
        'keeps a propagated colour off the SVG and restores its source on %s',
        async (stage) => {
            const { renderer, load, image } = setup();
            const root = document.createElement('section');
            root.innerHTML = '<div style="background-color:rgba(0,0,255,.4)!important;margin:2px"></div>';
            root.style.backgroundColor = 'rgba(0,0,255,.4)';
            const source = stage === 'root' ? root : (root.firstElementChild as HTMLElement);
            const original = root.outerHTML;
            const error = new Error(stage);
            load.mockImplementationOnce(() => {
                expect(source.style.backgroundColor).toBe('transparent');
                expect((stage === 'root' ? (root.firstElementChild as HTMLElement) : root).style.backgroundColor).toBe(
                    'rgba(0, 0, 255, 0.4)'
                );
                if (stage === 'error') throw error;
                return Promise.resolve(image);
            });
            const result = renderer.render(root, false, source);
            if (stage === 'error') await expect(result).rejects.toBe(error);
            else await result;
            expect(load).toHaveBeenCalledOnce();
            expect(root.outerHTML).toBe(original);
        }
    );

    it.each([
        ['webkit', 'complete'],
        ['webkit', 'serialize'],
        ['gecko', 'complete'],
        ['gecko', 'serialize']
    ] as const)('paints auto content in %s without changing retained styles on %s', async (model, stage) => {
        vi.spyOn(features.FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
        const { renderer, load, image } = setup();
        const root = document.createElement('section');
        root.setAttribute('style', 'content-visibility:auto!important;contain:style;');
        root.innerHTML =
            '<div style="content-visibility:auto;contain:layout size!important"></div>' +
            '<div style="contain:inline-size;content-visibility:auto"></div>' +
            '<div style="content-visibility:auto;contain:strict"></div>' +
            '<div style="content-visibility:hidden"></div>';
        const original = root.outerHTML;
        const error = new Error(stage);
        load.mockImplementationOnce((svg) => {
            const target = (svg as Element).querySelector('section')!;
            expect(target.style.contentVisibility).toBe('visible');
            expect(target.style.contain).toBe('content');
            expect(
                Array.from(target.querySelectorAll('div'), (node) => [node.style.contentVisibility, node.style.contain])
            ).toEqual([
                ['visible', 'strict'],
                ['visible', 'inline-size layout style paint'],
                ['visible', 'strict'],
                ['hidden', '']
            ]);
            if (stage === 'serialize') throw error;
            return Promise.resolve(image);
        });
        if (stage === 'serialize') await expect(renderer.render(root)).rejects.toBe(error);
        else await renderer.render(root);
        expect(load).toHaveBeenCalledOnce();
        expect(root.outerHTML).toBe(original);
    });

    it.each([
        ['ja', null, false, 'ja'],
        ['ar', null, true, 'ar'],
        ['en', 'zh-Hant', true, 'zh-Hant'],
        ['en', '', false, '']
    ] as const)('preserves language %s with target override %s and shadow=%s', async (outer, own, shadow, expected) => {
        const { renderer, load, image } = setup();
        const container = document.createElement('div');
        container.lang = outer;
        const parent = shadow ? container.attachShadow({ mode: 'open' }) : container;
        const root = parent.appendChild(document.createElement('section'));
        if (own !== null) root.lang = own;
        const original = root.outerHTML;
        load.mockImplementation(async (svg) => {
            const wrapper = (svg as Element).firstElementChild!;
            expect(wrapper.getAttribute('lang')).toBe(expected);
            expect(wrapper.firstElementChild!.getAttribute('lang')).toBe(own);
            return image;
        });
        await renderer.render(root);
        expect(load).toHaveBeenCalledOnce();
        expect(root.parentNode).toBe(parent);
        expect(root.outerHTML).toBe(original);
    });

    it('leaves an unspecified language unset on the SVG wrapper', async () => {
        const { renderer, load, image } = setup();
        load.mockImplementation(async (svg) => {
            expect((svg as Element).firstElementChild!.hasAttribute('lang')).toBe(false);
            return image;
        });
        await renderer.render(document.createElement('div'));
        expect(load).toHaveBeenCalledOnce();
    });

    it.each(['complete', 'serialize', 'decode'] as const)(
        'reflects nested scroll offsets in the SVG and restores the same nodes and styles on %s',
        async (stage) => {
            const { renderer, load, image } = setup();
            const parent = document.createElement('div');
            const root = document.createElement('section');
            parent.append(root);
            root.style.overflow = 'hidden';
            root.innerHTML =
                '<b style="position:relative;top:4px!important;left:3px;overflow:auto;transform:rotate(5deg)">' +
                '<i style="position:static;margin:2px 5px">one<em style="position:absolute"></em></i>two</b><u style="position:fixed;left:8px"></u>';
            const outer = root.firstElementChild as HTMLElement;
            const text = outer.lastChild!;
            const nested = outer.firstElementChild as HTMLElement;
            root.scrollTop = 11;
            root.scrollLeft = -7;
            outer.scrollTop = 3;
            const original = root.outerHTML;
            const failure = new Error(stage);
            load.mockImplementationOnce((svg) => {
                expect(svg.contains(root)).toBe(true);
                expect(outer.style.top).toBe('-7px');
                expect(outer.style.left).toBe('10px');
                expect(outer.style.transform).toBe('rotate(5deg)');
                expect(nested.style.marginTop).toBe('-1px');
                expect(nested.style.marginBottom).toBe('5px');
                expect(text.parentElement?.style.top).toBe('-3px');
                expect(root.querySelector('u')!.style.left).toBe('8px');
                root.scrollTop = outer.scrollTop = 0;
                if (stage === 'serialize') throw failure;
                return stage === 'decode' ? Promise.reject(failure) : Promise.resolve(image);
            });
            const rendered = renderer.render(root, true);
            if (stage === 'complete') await expect(rendered).resolves.toBe(renderer.canvas);
            else await expect(rendered).rejects.toBe(failure);
            expect(load).toHaveBeenCalledOnce();
            expect(root.outerHTML).toBe(original);
            expect([root.scrollTop, root.scrollLeft, outer.scrollTop]).toEqual([11, -7, 3]);
            expect(parent.firstElementChild).toBe(root);
            expect(root.firstElementChild).toBe(outer);
            expect(outer.lastChild).toBe(text);
            expect(outer.firstElementChild).toBe(nested);
        }
    );

    it('uses the scrolling containing block for absolute descendants and skips viewport-fixed content', async () => {
        const { renderer, load, image } = setup();
        const root = document.createElement('section');
        root.style.overflow = 'auto';
        root.innerHTML =
            '<div style="position:static"><b style="position:absolute;left:14px;top:10px;zoom:2"></b></div>' +
            '<i style="position:sticky;margin:0px;top:0px"></i>' +
            '<u style="position:absolute;left:5px"></u>';
        const abs = root.querySelector('b')!;
        Object.defineProperty(abs, 'offsetParent', { value: root });
        root.scrollTop = 4;
        root.scrollLeft = 8;
        const before = root.outerHTML;
        load.mockImplementationOnce(async () => {
            expect(abs.style.left).toBe('10px');
            expect(abs.style.top).toBe('8px');
            const sticky = root.querySelector('i')!;
            expect(sticky.style.top).toBe('0px');
            expect(sticky.style.marginTop).toBe('-4px');
            expect(root.querySelector('u')!.style.left).toBe('5px');
            return image;
        });
        await renderer.render(root, true);
        expect(root.outerHTML).toBe(before);
    });

    it('restores earlier writes when preparing a scrolled subtree throws', async () => {
        const { renderer, load } = setup();
        const root = document.createElement('div');
        root.style.overflow = 'hidden';
        root.innerHTML = 'first<span style="position:relative">second</span>';
        root.scrollTop = 7;
        const before = root.outerHTML;
        const text = root.firstChild;
        vi.spyOn(root.querySelector('span')!.style, 'setProperty').mockImplementationOnce(() => {
            throw new Error('style failed');
        });
        await expect(renderer.render(root, true)).rejects.toThrow('style failed');
        expect(root.outerHTML).toBe(before);
        expect(root.firstChild).toBe(text);
        expect(load).not.toHaveBeenCalled();
    });

    it('does not inspect scroll positions in an unscrolled clone without a hook', async () => {
        const { renderer } = setup();
        const root = document.createElement('div');
        root.style.overflow = 'auto';
        const read = vi.spyOn(root, 'scrollTop', 'get');
        await renderer.render(root, false);
        expect(read).not.toHaveBeenCalled();
    });

    it.each(['success', 'error', 'abort'])(
        'reuses numeric scroll rules and preserves inline text on %s',
        async (stage) => {
            const controller = new AbortController();
            const { renderer, load, image } = setup(undefined, controller.signal);
            const root = document.createElement('div');
            root.style.overflow = 'auto';
            const row = '<p style="display:block;position:relative;top:3px">data</p>';
            root.innerHTML =
                row + row + '<p style="display:block; position:relative;top:3px!important">fixed priority</p>';
            root.scrollTop = 12;
            const original = root.innerHTML;
            const [one, two, three] = root.querySelectorAll('p');
            const backup = vi.spyOn(one!, 'getAttribute');
            const failure = new Error('serialization');
            load.mockImplementationOnce((node) => {
                const svg = node as SVGSVGElement;
                const css = svg.querySelector('style')?.textContent;
                expect(css).toBe('[data-html2canvas-scroll="0"]{top:-9px!important;bottom:auto!important;}');
                expect(backup).not.toHaveBeenCalledWith('style');
                expect(one!.getAttribute('data-html2canvas-scroll')).toBe('0');
                expect(two!.getAttribute('data-html2canvas-scroll')).toBe('0');
                expect(one!.style.top).toBe('3px');
                expect(three!.hasAttribute('data-html2canvas-scroll')).toBe(false);
                expect(three!.style.top).toBe('-9px');
                expect(three!.style.getPropertyPriority('top')).toBe('important');
                if (stage === 'error') throw failure;
                if (stage === 'abort') controller.abort();
                return Promise.resolve(image);
            });
            const result = renderer.render(root, true);
            if (stage === 'error') await expect(result).rejects.toBe(failure);
            else if (stage === 'abort') await expect(result).rejects.toMatchObject({ name: 'AbortError' });
            else await expect(result).resolves.toBe(renderer.canvas);
            expect(load).toHaveBeenCalledOnce();
            expect(root.innerHTML).toBe(original);
            expect(root.scrollTop).toBe(12);
        }
    );

    it('never matches or replaces an existing scroll marker', async () => {
        const { renderer, load, image } = setup();
        const root = document.createElement('div');
        root.style.overflow = 'hidden';
        root.innerHTML = '<p style="display:block;position:static"></p><div><i data-html2canvas-scroll="0"></i></div>';
        root.scrollTop = 9;
        const original = root.innerHTML;
        load.mockImplementationOnce(async (node) => {
            expect((node as SVGSVGElement).querySelector('style')).toBeNull();
            expect(root.querySelector('p')!.style.top).toBe('-9px');
            expect(root.querySelector('i')!.getAttribute('data-html2canvas-scroll')).toBe('0');
            return image;
        });
        await renderer.render(root, true);
        expect(root.innerHTML).toBe(original);
    });

    it('clears earlier scroll markers if another write fails', async () => {
        const { renderer, load } = setup();
        const root = document.createElement('div');
        root.style.overflow = 'auto';
        root.innerHTML = '<span style="display:block;position:static"></span>'.repeat(2);
        const original = root.innerHTML;
        root.scrollTop = 7;
        vi.spyOn(root.lastElementChild!, 'setAttribute').mockImplementationOnce(() => {
            throw new Error('attributes');
        });
        await expect(renderer.render(root, true)).rejects.toThrow('attributes');
        expect(load).not.toHaveBeenCalled();
        expect(root.innerHTML).toBe(original);
    });

    it('keeps collapsing margins and ignores unused inset declarations on static items', async () => {
        const { renderer, load, image } = setup();
        const root = document.createElement('div');
        root.style.overflow = 'auto';
        root.innerHTML = '<p style="margin:6px;top:2px;left:9px">a</p><p style="position:static;margin:6px">b</p>';
        root.scrollTop = 11;
        const before = root.innerHTML;
        load.mockImplementationOnce(async () => {
            for (const row of root.querySelectorAll('p')) {
                expect(row.style.position).toBe('relative');
                expect(row.style.top).toBe('-11px');
                expect(row.style.left).not.toBe('9px');
                expect(row.style.marginTop).toBe('6px');
                expect(row.style.marginBottom).toBe('6px');
            }
            return image;
        });
        await renderer.render(root, true);
        expect(root.innerHTML).toBe(before);
    });

    it.each([
        [0.8, -10, 10],
        [1.25, -11, 10.4],
        [1, 8, -8]
    ])('recovers WebKit scroll distances at zoom %f', async (zoom, amount, shift) => {
        vi.spyOn(features.FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const { renderer, load, image } = setup();
        const root = document.createElement('div');
        root.style.overflow = 'hidden';
        Object.defineProperty(root, 'currentCSSZoom', { value: zoom });
        root.innerHTML = '<b style="position:relative;left:0"></b>';
        root.scrollLeft = amount;
        load.mockImplementationOnce(async () => {
            expect(parseFloat(root.querySelector('b')!.style.left)).toBeCloseTo(shift);
            return image;
        });
        await renderer.render(root, true);
        expect(root.scrollLeft).toBe(amount);
    });

    it('shifts assigned content once and leaves fallback and form content intact', async () => {
        const { renderer, load, image } = setup();
        const root = document.createElement('div');
        const host = document.createElement('div');
        const shadow = host.attachShadow({ mode: 'open' });
        root.appendChild(host);
        host.innerHTML = '<b style="position:relative">visible</b>';
        shadow.innerHTML =
            '<div style="overflow:auto"><slot style="display:contents"><span>fallback</span></slot></div>';
        const panel = shadow.querySelector('div')!;
        panel.scrollTop = 5;
        const field = document.createElement('textarea');
        field.defaultValue = 'preserved';
        field.scrollTop = 14;
        root.appendChild(field);
        const before = root.innerHTML;
        load.mockImplementationOnce(async (svg) => {
            expect((svg as SVGSVGElement).querySelector('b')?.style.top).toBe('-5px');
            expect(svg.textContent).not.toContain('fallback');
            expect((svg as SVGSVGElement).querySelector('textarea')?.innerHTML).toBe('preserved');
            return image;
        });
        await renderer.render(root, true);
        expect(root.innerHTML).toBe(before);
        expect(panel.scrollTop).toBe(5);
        expect(field.scrollTop).toBe(14);
    });

    it('uses a static sibling to preserve paint order next to a positioned layer', async () => {
        const { renderer, load, image } = setup();
        const node = document.createElement('section');
        node.style.overflow = 'auto';
        node.innerHTML = '<b style="position:absolute"></b><div style="position:static"></div>';
        node.scrollTop = 7;
        load.mockImplementationOnce(async () => {
            const style = node.querySelector('div')!.style;
            expect(style.position).toBe('static');
            expect(style.marginTop).toBe('-7px');
            return image;
        });
        await renderer.render(node, true);
    });

    it.each(['light', 'shadow', 'plain'])(
        'keeps generated quote suppression in the serialized SVG (%s)',
        async (mode) => {
            const { load, renderer, image } = setup();
            const parent = document.createElement('div');
            const target = document.createElement('div');
            parent.append(target);
            const root = mode === 'shadow' ? target.attachShadow({ mode: 'open' }) : target;
            root.innerHTML = mode === 'plain' ? '<i>words</i>' : '<q>words</q>';
            const initial = root.innerHTML;
            load.mockImplementationOnce(async (svg) => {
                const rules = (svg as SVGSVGElement).querySelector('style');
                if (mode === 'plain') expect(rules).toBeNull();
                else {
                    expect(rules?.textContent).toContain('___html2canvas___pseudoelement_before');
                    expect(rules?.textContent).toContain('___html2canvas___pseudoelement_after');
                }
                return image;
            });
            await renderer.render(target);
            expect(root.innerHTML).toBe(initial);
            expect(parent.firstChild).toBe(target);
        }
    );

    const photo = (src: string, size = 32): HTMLImageElement => {
        const image = document.createElement('img');
        image.src = src;
        Object.defineProperties(image, {
            complete: { value: true },
            currentSrc: { value: image.src },
            naturalWidth: { value: size },
            naturalHeight: { value: size }
        });
        return image;
    };

    it('reuses two context modes but only one backing store during an SVG snapshot', async () => {
        const { renderer, load, image, ctx } = setup();
        const samples = [
            photo('first.png'),
            photo('alpha.png'),
            photo('large.png', 48),
            photo('responsive.png'),
            photo('last.png')
        ];
        samples[3]!.srcset = 'responsive.png 2x';
        const target = document.createElement('div');
        target.append(...samples);
        const original = target.innerHTML;
        const holders: HTMLCanvasElement[] = [];
        const sizes: number[] = [];
        const reads: unknown[] = [];
        const get = vi.spyOn(HTMLCanvasElement.prototype, 'getContext');
        const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (
            this: HTMLCanvasElement
        ) {
            for (const previous of holders) if (previous !== this) expect(previous.width * previous.height).toBe(0);
            holders.push(this);
            sizes.push(this.width);
            reads.push(get.mock.lastCall?.[1]);
            return 'data:image/png;base64,' + holders.length;
        });
        load.mockImplementationOnce(async () => {
            expect([...target.children].map((v) => v.getAttribute('src') || v.getAttribute('srcset'))).toEqual([
                'data:image/png;base64,1',
                'data:image/png;base64,2',
                'data:image/png;base64,3',
                'data:image/png;base64,4 2x',
                'data:image/png;base64,5'
            ]);
            return image;
        });
        await renderer.render(target);
        expect(encode).toHaveBeenCalledTimes(5);
        expect(new Set(holders).size).toBe(2);
        for (const index of [1, 2, 4]) expect(holders[index]).toBe(holders[0]);
        expect(holders[3]).not.toBe(holders[0]);
        expect(sizes).toEqual([32, 32, 48, 64, 32]);
        const cpu = { willReadFrequently: true };
        expect(reads).toEqual([cpu, cpu, cpu, undefined, cpu]);
        const draws = vi.mocked(ctx.drawImage).mock.invocationCallOrder;
        const clears = vi.mocked(ctx.clearRect).mock.invocationCallOrder;
        expect(clears.some((order) => order > draws[0]! && order < draws[1]!)).toBe(true);
        expect(holders.every((canvas) => !canvas.width && !canvas.height)).toBe(true);
        expect(target.innerHTML).toBe(original);
    });

    it.each(['tainted', 'empty', 'no context'] as const)(
        'discards a failed scratch canvas before retrying (%s)',
        async (mode) => {
            const { renderer, load, image, ctx } = setup();
            const target = document.createElement('div');
            const samples = [photo('a.png'), photo('failed.png'), photo('b.png')];
            target.append(...samples);
            const seen: HTMLCanvasElement[] = [];
            vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
                seen.push(this);
                return mode === 'no context' && seen.length === 2 ? null : ctx;
            });
            vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(() => {
                if (seen.length !== 2) return 'data:image/png;base64,good';
                if (mode === 'tainted') throw new DOMException('tainted', 'SecurityError');
                return 'data:,';
            });
            load.mockImplementationOnce(async () => {
                expect(target.children[1]).toBe(samples[1]);
                expect(target.children[2]).not.toBe(samples[2]);
                return image;
            });
            await renderer.render(target);
            expect(seen).toHaveLength(3);
            expect(seen[0]).toBe(seen[1]);
            expect(seen[1]).not.toBe(seen[2]);
            expect(seen.every((canvas) => !canvas.width && !canvas.height)).toBe(true);
            expect([...target.children]).toEqual(samples);
        }
    );

    it('charges all encoded images even when their canvas is shared', async () => {
        const { renderer, load, image } = setup();
        const target = document.createElement('div');
        const inputs = Array.from({ length: 5 }, (_, i) => photo(i + '.png', 1024));
        target.append(...inputs);
        const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,ok');
        load.mockImplementationOnce(async () => {
            expect(target.children[3]).not.toBe(inputs[3]);
            expect(target.children[4]).toBe(inputs[4]);
            return image;
        });
        await renderer.render(target);
        expect(encode).toHaveBeenCalledTimes(4);
        expect(new Set(encode.mock.contexts).size).toBe(1);
    });

    it.each(['throw', 'abort'] as const)(
        'drops scratch pixels before waiting for the SVG and isolates the next capture (%s)',
        async (mode) => {
            const ctl = new AbortController();
            const { renderer, load, image } = setup(undefined, ctl.signal);
            const target = document.createElement('div');
            const images = [photo('a.png'), photo('b.png')];
            target.append(...images);
            const encode = vi
                .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
                .mockReturnValue('data:image/png;base64,ok');
            load.mockImplementationOnce(() => {
                if (mode === 'throw') throw new Error('serializer failed');
                ctl.abort();
                return Promise.resolve(image);
            });
            const first = renderer.render(target);
            const scratch = encode.mock.contexts[0];
            if (!(scratch instanceof HTMLCanvasElement)) throw new Error('Expected a temporary canvas');
            expect(scratch.width).toBe(0);
            expect(scratch.height).toBe(0);
            await expect(first).rejects.toThrow(mode === 'throw' ? 'serializer failed' : /abort/i);
            expect(Array.from(target.children)).toEqual(images);
            const next = setup();
            await next.renderer.render(target);
            expect(encode).toHaveBeenCalledTimes(4);
            expect(encode.mock.contexts[1]).toBe(scratch);
            expect(encode.mock.contexts[2]).not.toBe(scratch);
            expect(encode.mock.contexts[2]).toBe(encode.mock.contexts[3]);
        }
    );

    it.each(['success', 'throw'])(
        'keeps a child document attached while serializing its masked form on %s',
        async (mode) => {
            const { renderer, load, image } = setup();
            const target = document.createElement('div');
            const frame = document.createElement('iframe');
            frame.style.cssText = 'display:block;border:2px solid blue;width:80px;height:36px';
            target.appendChild(frame);
            document.body.appendChild(target);
            const doc = frame.contentDocument!;
            doc.body.innerHTML =
                '<input type="password" value="secret"><span data-html2canvas-ignore>ignored</span><span>visible</span>';
            const before = target.outerHTML;
            let encoded = '';
            load.mockImplementationOnce((svg) => {
                encoded = (svg as Element).querySelector('img')?.src ?? '';
                if (mode === 'throw') throw new Error('snapshot failed');
                return Promise.resolve(image);
            });
            try {
                const result = renderer.render(target);
                if (mode === 'throw') await expect(result).rejects.toThrow('snapshot failed');
                else await result;
                expect(encoded).toMatch(/^data:image\/svg\+xml/);
                const html = decodeURIComponent(encoded);
                expect(html).toContain('visible');
                expect(html).toContain('••••••');
                expect(html).not.toMatch(/secret|ignored/);
                expect(target.outerHTML).toBe(before);
                expect(frame.contentDocument).toBe(doc);
                expect(doc.querySelector('input')!.value).toBe('secret');
            } finally {
                target.remove();
            }
        }
    );

    it.each(['gecko', 'webkit'] as const)('embeds widget paths in the first %s snapshot', async (model) => {
        vi.spyOn(features.FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
        const { renderer, load, image } = setup();
        const root = document.createElement('div');
        root.innerHTML =
            '<input type="checkbox" checked style="width:16px;height:16px;margin:3px">' +
            '<input type="radio" checked style="width:32px;height:32px">' +
            '<input type="checkbox" checked style="appearance:none">';
        const before = root.outerHTML;
        load.mockImplementationOnce((outer) => {
            const [check, radio, custom] = root.children;
            expect(check?.localName).toBe('svg');
            expect((check as SVGElement).style.margin).toBe('3px');
            expect(check?.querySelector('path')).not.toBeNull();
            expect(radio?.querySelectorAll('rect').length).toBeGreaterThan(1);
            expect(custom?.localName).toBe('input');
            expect(new XMLSerializer().serializeToString(outer)).not.toContain('data:image');
            return Promise.resolve(image);
        });
        await renderer.render(root);
        expect(load).toHaveBeenCalledOnce();
        expect(root.outerHTML).toBe(before);
    });

    it.each(['gecko', 'webkit'] as const)('predecodes each unique leaf frame only on Gecko (%s)', async (model) => {
        vi.spyOn(features.FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
        const { renderer, load } = setup();
        const target = document.body.appendChild(document.createElement('div'));
        try {
            target.innerHTML = '<iframe></iframe><iframe></iframe><iframe></iframe>';
            const frames = target.querySelectorAll('iframe');
            for (const [i, frame] of frames.entries()) {
                frame.contentDocument!.body.textContent = i === 2 ? 'different' : 'same';
            }
            await renderer.render(target);
            const preload = load.mock.calls[0]![2];
            if (model === 'gecko') {
                expect(preload).toHaveLength(2);
                expect(decodeURIComponent(preload![0]!)).toContain('same');
                expect(decodeURIComponent(preload![1]!)).toContain('different');
            } else {
                expect(preload).toBeUndefined();
            }
        } finally {
            target.remove();
        }
    });

    it('exports only rules present in the captured subtree', () => {
        const root = document.createElement('section');
        const styles = new FrameStyles();
        for (const family of ['inside', 'outside']) {
            const group = root.appendChild(document.createElement('div'));
            const declaration = document.createElement('div').style;
            declaration.fontFamily = family.repeat(140);
            styles.copy(declaration, group.appendChild(document.createElement('p')));
            styles.copy(declaration, group.appendChild(document.createElement('p')));
        }
        styles.prepare(root, false);
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.appendChild(root.firstElementChild!);
        styles.addRules(svg);
        expect(svg.textContent).toContain('inside');
        expect(svg.textContent).not.toContain('outside');
    });

    it('limits the number and size of shared frame declarations without dropping overflow', () => {
        const styles = new FrameStyles();
        const root = document.createElement('section');
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        const writePair = (font: string) => {
            const computed = document.createElement('div').style;
            computed.fontFamily = font;
            for (let i = 0; i < 2; i++) styles.copy(computed, root.appendChild(document.createElement('p')));
        };
        writePair('short');
        writePair('a'.repeat(32768));
        for (let i = 0; i < 66; i++) writePair('b'.repeat(512) + i);
        styles.prepare(root, false);
        expect(styles.layout).toBeUndefined();
        svg.appendChild(root);
        styles.addRules(svg);
        expect(svg.textContent?.match(/\[data-html2canvas-style=/g)).toHaveLength(64);
        expect(root.querySelectorAll('[data-html2canvas-style]')).toHaveLength(128);
        expect(
            Array.from(root.querySelectorAll<HTMLParagraphElement>('p[style]'), (node) => node.style.fontFamily)
        ).toEqual(
            ['short', 'a'.repeat(32768), 'b'.repeat(512) + '64', 'b'.repeat(512) + '65'].flatMap((font) => [font, font])
        );
        const second = new FrameStyles();
        const untouched = document.createElement('section');
        const value = document.createElement('div').style;
        value.fontFamily = 'b'.repeat(512) + '0';
        second.copy(value, untouched);
        expect(untouched.style.fontFamily).toBe(value.fontFamily);
    });

    it.each(['plain', 'marker', 'linked', 'shadow', 'auto', 'braces', 'scroll'])(
        'only shares safe, complete declarations in the detached frame image (%s)',
        async (mode) => {
            const { renderer, load, image } = setup();
            const target = document.body.appendChild(document.createElement('div'));
            const frame = target.appendChild(document.createElement('iframe'));
            const doc = frame.contentDocument!;
            const font = 'x'.repeat(1024) + (mode === 'braces' ? '{}' : '');
            const text = `display:block;position:relative;top:2px;height:20px;background:blue;font-family:"${font}"`;
            const body = doc.body;
            try {
                const content = body.appendChild(doc.createElement('section'));
                content.style.cssText = 'display:block;height:20px;overflow:hidden';
                content.innerHTML = '<div></div>'.repeat(4);
                for (const child of content.querySelectorAll('div')) {
                    child.style.cssText = text;
                    if (mode === 'auto') child.style.contentVisibility = 'auto';
                }
                if (mode === 'marker') body.setAttribute('data-html2canvas-style', '0');
                if (mode === 'linked') body.appendChild(doc.createElement('link')).rel = 'stylesheet';
                if (mode === 'shadow') body.appendChild(doc.createElement('aside')).attachShadow({ mode: 'open' });
                if (mode === 'scroll') content.scrollTop = 11;
                const before = body.outerHTML;
                let url = '';
                load.mockImplementationOnce((svg) => {
                    url = (svg as Element).querySelector('img')!.src;
                    return Promise.resolve(image);
                });
                await renderer.render(target);
                const result = decodeURIComponent(url);
                const shared = mode === 'plain' || mode === 'scroll';
                expect(result.split(font).length - 1).toBe(shared ? 1 : 4);
                if (shared) {
                    expect(result).toContain('[data-html2canvas-style="0"]');
                    expect(result.match(/<div [^>]*data-html2canvas-style="0"/g)).toHaveLength(4);
                } else {
                    expect(result).not.toContain('[data-html2canvas-style=');
                }
                if (mode === 'scroll') expect(result).toContain('top:-9px!important');
                expect(frame.contentDocument).toBe(doc);
                expect(body.outerHTML).toBe(before);
                expect(content.scrollTop).toBe(mode === 'scroll' ? 11 : 0);
            } finally {
                target.remove();
            }
        }
    );

    it('uses the attached iframe to resolve scrolled absolute content in the inert copy', async () => {
        const { renderer, load, image } = setup();
        const target = document.body.appendChild(document.createElement('div'));
        const frame = target.appendChild(document.createElement('iframe'));
        try {
            const doc = frame.contentDocument!;
            doc.body.innerHTML =
                '<div style="overflow:hidden;position:relative"><div><span style="display:block;position:absolute;top:30px">test</span></div></div>';
            const box = doc.body.firstElementChild as HTMLElement;
            const label = box.querySelector('span')!;
            Object.defineProperty(label, 'offsetParent', { value: box });
            box.scrollTop = 12;
            const original = box.outerHTML;
            let encoded = '';
            load.mockImplementationOnce((svg) => {
                encoded = (svg as Element).querySelector('img')?.src ?? '';
                return Promise.resolve(image);
            });
            await renderer.render(target);
            const html = decodeURIComponent(encoded);
            expect(html).toMatch(/top:\s*18px/);
            expect(box.outerHTML).toBe(original);
            expect(box.scrollTop).toBe(12);
            expect(frame.contentDocument).toBe(doc);
        } finally {
            target.remove();
        }
    });

    it('does not inspect a hidden frame or serialize an inaccessible srcdoc', async () => {
        const { renderer, load, image } = setup();
        const target = document.createElement('div');
        target.innerHTML =
            '<iframe style="display:none" srcdoc="private"></iframe><iframe sandbox srcdoc="hidden"></iframe>';
        const [hidden, opaque] = Array.from(target.querySelectorAll('iframe'));
        const readHidden = vi.fn();
        Object.defineProperty(hidden, 'contentDocument', { get: readHidden });
        const readOpaque = vi.fn(() => null);
        Object.defineProperty(opaque, 'contentDocument', { get: readOpaque });
        let xml = '';
        load.mockImplementationOnce((svg) => {
            xml = new XMLSerializer().serializeToString(svg);
            return Promise.resolve(image);
        });
        await renderer.render(target);
        expect(readHidden).not.toHaveBeenCalled();
        expect(xml).not.toMatch(/srcdoc|private|hidden|<iframe/);
        expect(target.querySelectorAll('[srcdoc]')).toHaveLength(2);
    });

    it.each([false, true])(
        'keeps viewport opacity inside an opaque frame exactly once (WebKit Skia %s)',
        async (skia) => {
            vi.spyOn(features.FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            vi.spyOn(features.FEATURES, 'WEBKIT_SKIA', 'get').mockReturnValue(skia);
            const { renderer, load, image } = setup();
            const target = document.createElement('div');
            const frame = document.createElement('iframe');
            frame.style.cssText =
                'display:block;width:80px;height:32px;background-color:rgb(19,131,234);background-image:none';
            target.append(frame);
            document.body.append(target);
            const doc = frame.contentDocument!;
            doc.documentElement.style.cssText = 'display:block;background-color:rgb(66,128,30);opacity:.5';
            let encoded = '';
            load.mockImplementation((node) => {
                const svg = node as Element;
                encoded = svg.querySelector('image')?.getAttribute('href') ?? svg.querySelector('img')?.src ?? '';
                return Promise.resolve(image);
            });
            try {
                await renderer.render(target);
                const output = new DOMParser().parseFromString(
                    decodeURIComponent(encoded.split(',').slice(1).join(',')),
                    'image/svg+xml'
                );
                expect(output.documentElement.getAttribute('width')).toBe(String(frame.contentWindow!.innerWidth * 2));
                expect(output.documentElement.getAttribute('height')).toBe(
                    String(frame.contentWindow!.innerHeight * 2)
                );
                const funcs = Array.from(output.getElementsByTagName('feComponentTransfer')[0]?.children ?? []);
                expect(funcs).toHaveLength(3);
                const foreground = [66, 128, 30];
                const result = funcs.map((fn, i) =>
                    Math.floor(
                        Number(fn.getAttribute('slope')) * foreground[i]! + Number(fn.getAttribute('intercept')) * 255
                    )
                );
                expect(result).toEqual(skia ? [42, 129, 131] : [42, 129, 132]);
                expect(doc.documentElement.style.opacity).toBe('0.5');
                for (const [name, value] of [
                    ['background-image', 'linear-gradient(red,green)'],
                    ['background-color', 'rgba(20,50,100,.4)']
                ] as const) {
                    frame.style.backgroundImage = 'none';
                    frame.style.setProperty(name, value);
                    await renderer.render(target);
                    expect(decodeURIComponent(encoded)).not.toContain('feComponentTransfer');
                    expect(decodeURIComponent(encoded)).toContain('opacity: 0.5');
                }
            } finally {
                target.remove();
            }
        }
    );

    it('limits the cumulative size of frame viewports and drops their source attributes', async () => {
        const { renderer, load, image } = setup();
        const el = document.createElement('main');
        el.innerHTML = '<iframe></iframe><iframe></iframe>';
        document.body.appendChild(el);
        for (const frame of el.querySelectorAll('iframe')) {
            Object.defineProperties(frame.contentWindow!, {
                innerWidth: { value: 1024 },
                innerHeight: { value: 1024 }
            });
        }
        let attrs: (string | null)[] = [];
        load.mockImplementationOnce((node) => {
            attrs = Array.from((node as Element).querySelectorAll('img'), (img) => img.getAttribute('src'));
            return Promise.resolve(image);
        });
        try {
            await renderer.render(el);
            expect(attrs).toEqual([expect.stringMatching(/^data:image/), null]);
        } finally {
            el.remove();
        }
    });

    it('inlines only loaded same-origin bitmaps and restores the retained image nodes', async () => {
        const { renderer, load, image } = setup();
        const encoded = 'data:image/png;base64,AQID';
        const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue(encoded);
        const target = document.createElement('div');
        const local = photo('item.png');
        local.srcset = 'item.png 2x';
        local.id = 'local';
        local.setAttribute('onload', 'loaded()');
        local.style.objectFit = 'contain';
        const hidden = photo('hidden.png');
        hidden.style.display = 'none';
        const pending = document.createElement('img');
        pending.src = 'pending.png';
        const skipped = [
            hidden,
            photo('https://remote.invalid/x.png'),
            photo('vector.svg'),
            photo('data:image/png,abc'),
            pending
        ];
        target.append(local, ...skipped);
        const original = target.innerHTML;
        load.mockImplementation(async () => {
            const copy = target.querySelector('img')!;
            expect(copy).not.toBe(local);
            expect(copy.id).toBe('local');
            expect(copy.srcset).toBe(encoded + ' 2x');
            expect(copy.style.objectFit).toBe('contain');
            expect(copy.hasAttribute('src')).toBe(false);
            expect(copy.hasAttribute('onload')).toBe(false);
            expect(Array.from(target.children).slice(1)).toEqual(skipped);
            return image;
        });
        await renderer.render(target);
        expect(encode).toHaveBeenCalledOnce();
        expect(target.firstChild).toBe(local);
        expect(target.innerHTML).toBe(original);
    });

    it('keeps the budget for later images after allocation or encoding failure', async () => {
        const { renderer, load, image, ctx } = setup();
        const target = document.createElement('div');
        const first = photo('unsupported.png', 2048);
        const second = photo('empty.png', 2048);
        const third = photo('valid.png');
        target.append(first, second, third);
        const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext');
        getContext.mockReturnValueOnce(null).mockReturnValue(ctx);
        const encode = vi
            .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
            .mockReturnValueOnce('data:,')
            .mockReturnValue('data:image/png;base64,AQID');
        load.mockImplementation(async () => {
            expect(target.firstChild).toBe(first);
            expect(target.children[1]).toBe(second);
            expect(target.lastChild).not.toBe(third);
            return image;
        });
        await renderer.render(target);
        expect(encode).toHaveBeenCalledTimes(2);
        expect(target.lastChild).toBe(third);
    });

    it('bounds the total of serialized rasters and frees their temporary surfaces', async () => {
        const { renderer } = setup();
        const surfaces: HTMLCanvasElement[] = [];
        vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement) {
            surfaces.push(this);
            return 'data:image/png;base64,AQID';
        });
        const target = document.createElement('div');
        target.append(photo('oversize.png', 8193), photo('full.png', 2048), photo('later.png'));
        await renderer.render(target);
        expect(surfaces.map((surface) => [surface.width, surface.height])).toEqual([[0, 0]]);
    });

    it('forces synchronous WebKit image decoding only while serializing, even on failure', async () => {
        vi.spyOn(features.FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const { renderer, load } = setup();
        const target = document.createElement('div');
        const first = target.appendChild(photo('data:image/png,abc'));
        first.setAttribute('decoding', 'async');
        target.appendChild(photo('data:image/png,def'));
        const original = target.innerHTML;
        load.mockImplementation(() => {
            expect(Array.from(target.children, (child) => child.getAttribute('decoding'))).toEqual(['sync', 'sync']);
            throw new Error('serialization failed');
        });
        await expect(renderer.render(target)).rejects.toThrow('serialization failed');
        expect(target.innerHTML).toBe(original);
    });

    it('keeps a rejected picture intact and releases its canvas if a redirect taints the bitmap', async () => {
        const { renderer, load, image } = setup();
        const target = document.createElement('div');
        const picture = target.appendChild(document.createElement('picture'));
        const original = picture.appendChild(photo('redirect.png'));
        let surface: HTMLCanvasElement | undefined;
        const encode = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (
            this: HTMLCanvasElement
        ) {
            surface = this;
            throw new DOMException('Tainted', 'SecurityError');
        });
        load.mockImplementation(async () => {
            expect(target.firstChild).toBe(picture);
            expect(picture.firstChild).toBe(original);
            return image;
        });
        await renderer.render(target);
        expect(encode).toHaveBeenCalledOnce();
        expect([surface?.width, surface?.height]).toEqual([0, 0]);
    });

    it('preserves inherited zoom during serialization without currentCSSZoom', async () => {
        const { renderer, load, image } = setup();
        const parent = document.createElement('div');
        parent.style.zoom = '3';
        const element = parent.appendChild(document.createElement('div'));
        Object.defineProperty(element, 'currentCSSZoom', { value: undefined });
        element.style.setProperty('zoom', '50%', 'important');
        const original = element.outerHTML;
        document.body.appendChild(parent);
        try {
            load.mockImplementation(async () => {
                expect(element.style.zoom).toBe('1.5');
                return image;
            });
            await renderer.render(element);
            expect(element.outerHTML).toBe(original);
            expect(element.parentElement).toBe(parent);
        } finally {
            parent.remove();
        }
    });

    it.each([
        ['gecko', 'checkbox', false, false],
        ['gecko', 'radio', true, false],
        ['webkit', 'checkbox', true, false],
        ['blink', 'checkbox', false, true]
    ] as const)('preserves the live %s %s glyph during serialization (%s, %s)', async (model, type, checked, mixed) => {
        vi.spyOn(features.FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
        vi.spyOn(features.FEATURES, 'ADWAITA_CONTROLS', 'get').mockReturnValue(false);
        const { renderer, image, load } = setup();
        const host = document.createElement('div');
        const field = host.appendChild(document.createElement('input'));
        field.type = type;
        field.checked = checked;
        field.indeterminate = mixed;
        field.style.cssText = 'appearance:auto;width:32px;height:16px;accent-color:#c61b46';
        const original = field.outerHTML;
        load.mockImplementation(async () => {
            const copy = host.querySelector('svg')!;
            expect(copy).not.toBe(field);
            expect(copy.style.appearance).toBe('none');
            const inset = model === 'webkit' ? 1 : 8;
            expect(copy.querySelector('g')?.getAttribute('transform')).toBe(`translate(${inset} 0)`);
            expect(copy.style.width).toBe('32px');
            expect(copy.style.height).toBe('16px');
            expect(copy.querySelectorAll('rect').length).toBeGreaterThan(0);
            if (mixed || checked) expect(copy.outerHTML).toContain('198,27,70');
            return image;
        });
        await renderer.render(host);
        expect(host.firstChild).toBe(field);
        expect(field.outerHTML).toBe(original);
        expect(field.checked).toBe(checked);
        expect(field.indeterminate).toBe(mixed);
    });

    it('leaves a custom indeterminate control in the SVG with its own background', async () => {
        vi.spyOn(features.FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const { renderer, load, image } = setup();
        const host = document.createElement('div');
        const field = host.appendChild(document.createElement('input'));
        field.type = 'checkbox';
        field.indeterminate = true;
        field.style.cssText = 'appearance:none;background:purple';
        load.mockImplementation(async () => {
            expect(host.firstChild).toBe(field);
            expect(field.style.backgroundColor).toBe('purple');
            return image;
        });
        await renderer.render(host);
        expect(field.indeterminate).toBe(true);
    });

    it.each([
        ['range', 'gecko', '65'],
        ['color', 'webkit', '#123456']
    ] as const)('paints %s on a temporary %s copy, keeping the live control intact', async (type, model, value) => {
        vi.spyOn(features.FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
        const { renderer, image, load } = setup();
        const host = document.createElement('div');
        const field = document.createElement('input');
        field.type = type;
        field.style.appearance = 'auto';
        field.value = value;
        host.append(field);
        const before = field.outerHTML;
        load.mockImplementation(async (svg) => {
            expect(svg.contains(host)).toBe(true);
            const control = host.querySelector('input')!;
            expect(control).not.toBe(field);
            expect(control.value).toBe('');
            if (type === 'range') expect(control.style.background).toContain('65%');
            else expect(control.style.backgroundColor).toBe('rgb(18, 52, 86)');
            return image;
        });
        await renderer.render(host);
        expect(load).toHaveBeenCalledOnce();
        expect(host.firstChild).toBe(field);
        expect(field.value).toBe(value);
        expect(field.outerHTML).toBe(before);
    });

    it.each(['slot', 'section', 'host'])(
        'serializes the distributed nodes of a %s while assignment is live',
        async (root) => {
            const { ctx, renderer, load, image } = setup();
            const host = document.createElement('div');
            const shadow = host.attachShadow({ mode: 'open' });
            host.innerHTML = '<b slot="body">label</b><em>unused</em>';
            shadow.innerHTML = '<section><slot name="body">fallback</slot></section>';
            const slot = shadow.querySelector('slot')!;
            const element = root === 'host' ? host : shadow.querySelector<HTMLElement>(root)!;
            const original = element.parentNode;
            element.style.setProperty('margin', '5px', 'important');
            Object.defineProperty(element, 'currentCSSZoom', { value: 1.5 });
            let html = '';
            load.mockImplementation(async (svg) => {
                html = new XMLSerializer().serializeToString(svg);
                return image;
            });
            const result = await renderer.render(element);
            expect(html).toContain('label');
            expect(html).not.toMatch(/fallback|unused/);
            expect(html).toContain('width="90"');
            expect(html).toContain('x="-10"');
            expect(html).toContain('y="3"');
            expect([result.width, result.height]).toEqual([160, 80]);
            expect(ctx.scale).toHaveBeenCalledWith(2, 2);
            expect(ctx.fillRect).toHaveBeenCalledWith(0, 0, 80, 40);
            expect(ctx.drawImage).toHaveBeenCalledWith(image, 0, 0, 80, 40);
            expect(ctx.restore).toHaveBeenCalledOnce();
            expect(image.hasAttribute('src')).toBe(false);
            expect(element.style.getPropertyPriority('margin')).toBe('important');
            expect(element.style.margin).toBe('5px');
            expect(element.parentNode).toBe(original);
            expect(slot.assignedNodes()).toEqual([host.firstChild]);
        }
    );

    it('restores sibling order, default form state and the original node identities after serialization throws', async () => {
        const { renderer, load, ctx } = setup();
        const parent = document.createElement('div');
        const root = parent.appendChild(document.createElement('form'));
        const next = parent.appendChild(document.createTextNode('after'));
        root.innerHTML = `<input value="old"><input type="checkbox" checked><input type="file">
          <textarea>one</textarea><input type="radio"><input type="hidden">
          <select><option selected>one</option><option>two</option></select>
          <select><option>no selection</option></select><div></div>`;
        const inputs = root.querySelectorAll('input');
        const selects = root.querySelectorAll('select');
        inputs[0]!.value = 'updated';
        inputs[1]!.checked = false;
        root.querySelector('textarea')!.value = 'new text';
        selects[0]!.selectedIndex = 1;
        selects[1]!.selectedIndex = -1;
        const shadow = root.querySelector('div')!.attachShadow({ mode: 'open' });
        shadow.innerHTML = '<slot>fallback</slot><input type="password" value="default-secret">';
        shadow.querySelector('input')!.value = 'current-secret';
        const original = root.outerHTML;
        const children = Array.from(root.childNodes);
        let snapshot = '';
        load.mockImplementation((node) => {
            snapshot = new XMLSerializer().serializeToString(node);
            throw new Error('serialize failed');
        });
        await expect(renderer.render(root)).rejects.toThrow('serialize failed');
        expect(snapshot).toContain('fallback');
        expect(snapshot).toContain('updated');
        expect(snapshot).toContain('new text');
        expect(snapshot).toContain('selected="">two');
        expect(snapshot).not.toMatch(/no selection|secret|checked=/);
        expect(root.outerHTML).toBe(original);
        expect(root.nextSibling).toBe(next);
        expect(children.every((node, i) => root.childNodes[i] === node)).toBe(true);
        expect(shadow.querySelector('input')!.value).toBe('current-secret');
        expect(inputs[0]!.value).toBe('updated');
        expect(inputs[1]!.checked).toBe(false);
        expect(selects[0]!.selectedIndex).toBe(1);
        expect(selects[1]!.selectedIndex).toBe(-1);
        expect(ctx.drawImage).not.toHaveBeenCalled();
        expect([renderer.canvas.width, renderer.canvas.height]).toEqual([0, 0]);
    });

    it.each(['abort', 'draw'])('releases the decoded image and restores the caller canvas on %s', async (reason) => {
        const canvas = document.createElement('canvas');
        const controller = new AbortController();
        const { renderer, image, load, ctx } = setup(canvas, controller.signal);
        const root = document.createElement('div');
        if (reason === 'abort')
            load.mockImplementation(async () => {
                controller.abort();
                return image;
            });
        else
            vi.mocked(ctx.drawImage).mockImplementation(() => {
                throw new Error('draw failed');
            });
        const render = renderer.render(root);
        if (reason === 'abort') await expect(render).rejects.toMatchObject({ name: 'AbortError' });
        else await expect(render).rejects.toThrow('draw failed');
        expect(ctx.save).toHaveBeenCalledOnce();
        expect(ctx.restore).toHaveBeenCalledOnce();
        expect(ctx.fillRect).not.toHaveBeenCalled();
        expect(image.hasAttribute('src')).toBe(false);
        expect([canvas.width, canvas.height]).toEqual([300, 150]);
        expect(root.parentNode).toBeNull();
        expect(root.hasAttribute('style')).toBe(false);
    });
});
