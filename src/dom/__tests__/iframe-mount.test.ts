import { describe, it, expect, vi } from 'vitest';
import {
    addBase,
    createIFrameContainer,
    iframeLoader,
    mountCloneInIFrame,
    resolveTrustedTypesPolicy
} from '../iframe-mount';
import { cloneResourcesReady } from '../clone-resources';
import { IGNORE_ATTRIBUTE } from '../slot-cloner';
import { FEATURES } from '../../core/features';
import { Context } from '../../core/context';
import { Html2CanvasConfig } from '../../config';
import { Bounds } from '../../css/layout/bounds';

describe('createIFrameContainer', () => {
    it('creates a hidden, fixed-position iframe sized to the bounds', () => {
        const iframe = createIFrameContainer(document, new Bounds(0, 0, 800, 600));

        expect(iframe.className).toBe('html2canvas-container');
        expect(iframe.style.visibility).toBe('hidden');
        expect(iframe.style.position).toBe('fixed');
        expect(iframe.style.left).toBe('-10000px');
        expect(iframe.width).toBe('800');
        expect(iframe.height).toBe('600');
        expect(iframe.getAttribute(IGNORE_ATTRIBUTE)).toBe('true');
    });

    it('appends to <body> by default and to a custom container when given', () => {
        const iframe = createIFrameContainer(document, new Bounds(0, 0, 100, 100));
        expect(iframe.parentNode).toBe(document.body);
        iframe.remove();

        const custom = document.createElement('div');
        const iframe2 = createIFrameContainer(document, new Bounds(0, 0, 100, 100), custom);
        expect(iframe2.parentNode).toBe(custom);
    });

    it('keeps the mount measurable when the document body generates no boxes', () => {
        const original = document.body.getAttribute('style');
        const custom = document.createElement('div');
        document.body.append(custom);
        try {
            document.body.style.display = 'none';
            const bounds = new Bounds(0, 0, 120, 40);
            const frame = createIFrameContainer(document, bounds);
            try {
                expect(frame.parentNode === document.documentElement).toBe(true);
                expect(frame.style.getPropertyValue('display')).toBe('block');
                expect(frame.style.getPropertyPriority('display')).toBe('important');
                expect(createIFrameContainer(document, bounds, custom).parentNode).toBe(custom);
            } finally {
                frame.remove();
            }
        } finally {
            custom.remove();
            if (original === null) document.body.removeAttribute('style');
            else document.body.setAttribute('style', original);
        }
    });

    it('mounts before the body has been inserted', () => {
        const doc = document.implementation.createHTMLDocument('');
        doc.body.remove();
        const frame = createIFrameContainer(doc, new Bounds(0, 0, 120, 40));
        expect(frame.parentNode).toBe(doc.documentElement);
        frame.remove();
    });

    it.each(['element', 'shadow root', 'assigned slot'])('neutralizes the mount zoom in a custom %s', (kind) => {
        const host = document.body.appendChild(document.createElement('div'));
        host.style.zoom = '125%';
        const mount = kind === 'shadow root' ? host.attachShadow({ mode: 'open' }) : host;
        if (kind === 'assigned slot') {
            const slot = host.attachShadow({ mode: 'open' }).appendChild(document.createElement('slot'));
            slot.style.zoom = '2';
        }
        try {
            const iframe = createIFrameContainer(document, new Bounds(0, 0, 320, 240), mount);
            expect(iframe.style.getPropertyValue('zoom')).toBe(kind === 'assigned slot' ? '0.4' : '0.8');
            expect(iframe.style.getPropertyPriority('zoom')).toBe('important');
            expect(iframe.parentNode).toBe(mount);
        } finally {
            host.remove();
        }
    });

    it('removes an inserted frame if reading the assigned slot fails', () => {
        const host = document.body.appendChild(document.createElement('div'));
        const slot = host.attachShadow({ mode: 'open' }).appendChild(document.createElement('slot'));
        const failure = new Error('slot lost');
        Object.defineProperty(slot, 'currentCSSZoom', {
            get() {
                throw failure;
            }
        });
        try {
            expect(() => createIFrameContainer(document, new Bounds(0, 0, 100, 50), host)).toThrow(failure);
            expect(host.querySelector('iframe')).toBeNull();
        } finally {
            host.remove();
        }
    });

    // The clone is laid out at the iframe's content box, so page CSS that
    // styles every iframe must not change it.
    it.each([
        ['a responsive-embed width', 'iframe { width: 100%; height: auto; }'],
        ['an !important width', 'iframe { width: 100% !important; height: 50vh !important; }'],
        ['min and max sizes', 'iframe { min-width: 900px; max-width: 100%; min-height: 700px; max-height: 50%; }'],
        ['border-box padding and border', 'iframe { box-sizing: border-box; padding: 8px; border: 4px solid; }']
    ])('keeps its content box at the bounds size under page CSS with %s', (_name, css) => {
        const pageStyle = document.createElement('style');
        pageStyle.textContent = css;
        document.head.appendChild(pageStyle);
        const iframe = createIFrameContainer(document, new Bounds(0, 0, 800, 600));
        try {
            const computed = getComputedStyle(iframe);
            expect({
                width: computed.width,
                height: computed.height,
                minWidth: computed.minWidth,
                maxWidth: computed.maxWidth,
                minHeight: computed.minHeight,
                maxHeight: computed.maxHeight,
                boxSizing: computed.boxSizing,
                padding: [computed.paddingTop, computed.paddingRight, computed.paddingBottom, computed.paddingLeft],
                border: [
                    computed.borderTopWidth,
                    computed.borderRightWidth,
                    computed.borderBottomWidth,
                    computed.borderLeftWidth
                ]
            }).toEqual({
                width: '800px',
                height: '600px',
                minWidth: '0px',
                maxWidth: 'none',
                minHeight: '0px',
                maxHeight: 'none',
                boxSizing: 'content-box',
                padding: ['0px', '0px', '0px', '0px'],
                border: ['0px', '0px', '0px', '0px']
            });
        } finally {
            iframe.remove();
            pageStyle.remove();
        }
    });
});

describe('addBase', () => {
    it('inserts a <base href> at the head of the cloned document', () => {
        const doc = document.implementation.createHTMLDocument('clone');
        doc.head.appendChild(doc.createElement('title'));
        addBase(doc.documentElement as HTMLElement, 'http://localhost/page');

        const base = doc.head.querySelector('base');
        expect(base).toBeTruthy();
        expect(base!.getAttribute('href')).toBe('http://localhost/page');
        // The base must take precedence: it is inserted before existing head nodes.
        expect(doc.head.firstChild).toBe(base);
    });
});

describe('Context.adjustWindowBounds', () => {
    it('shifts windowBounds and exposes them read-only', () => {
        const config = new Html2CanvasConfig({ window: window as unknown as Window });
        const context = new Context(
            { logging: false, imageTimeout: 15000, useCORS: false, allowTaint: false },
            new Bounds(10, 20, 800, 600),
            config
        );
        expect(context.windowBounds.left).toBe(10);
        expect(context.windowBounds.top).toBe(20);

        context.adjustWindowBounds(5, -3);
        expect(context.windowBounds.left).toBe(15);
        expect(context.windowBounds.top).toBe(17);
        expect(context.windowBounds.width).toBe(800);
        expect(context.windowBounds.height).toBe(600);
    });
});

describe('cloneResourcesReady (issue #245)', () => {
    const makeLink = (doc: Document, attrs: Record<string, string>): HTMLLinkElement => {
        const link = doc.createElement('link');
        for (const [name, value] of Object.entries(attrs)) {
            link.setAttribute(name, value);
        }
        doc.head.appendChild(link);
        return link;
    };

    it('detaches earlier listeners if a later subscription throws', async () => {
        const doc = document.implementation.createHTMLDocument('clone');
        const a = makeLink(doc, { rel: 'stylesheet', href: 'a.css' });
        const b = makeLink(doc, { rel: 'stylesheet', href: 'b.css' });
        const registered = vi.spyOn(a, 'addEventListener');
        const release = vi.spyOn(a, 'removeEventListener');
        const failure = new Error('listener refused');
        vi.spyOn(b, 'addEventListener').mockImplementationOnce(() => {
            throw failure;
        });
        await expect(cloneResourcesReady(doc)).rejects.toBe(failure);
        expect(registered).toHaveBeenCalledTimes(2);
        for (const [type, fn] of registered.mock.calls) expect(release).toHaveBeenCalledWith(type, fn);
    });

    it.each(['deadline', 'poll'] as const)(
        'rejects and tears down the group when a %s callback fails',
        async (mode) => {
            const doc = document.implementation.createHTMLDocument('clone');
            const link = makeLink(doc, { rel: 'stylesheet', href: 'late.css' });
            const failure = new Error(mode);
            const release = vi.spyOn(link, 'removeEventListener');
            const controller = new AbortController();
            const detach = vi.spyOn(controller.signal, 'removeEventListener');
            const warn = vi.fn(() => {
                throw failure;
            });
            vi.useFakeTimers();
            try {
                const outcome = cloneResourcesReady(doc, {
                    stylesheetTimeout: 500,
                    signal: controller.signal,
                    logger: { warn }
                }).then(
                    () => null,
                    (error) => error
                );
                if (mode === 'poll')
                    Object.defineProperty(link, 'sheet', {
                        get() {
                            throw failure;
                        }
                    });
                await vi.advanceTimersByTimeAsync(501);
                expect(await outcome).toBe(failure);
                expect(release).toHaveBeenCalledTimes(2);
                expect(detach).toHaveBeenCalledTimes(1);
                expect(vi.getTimerCount()).toBe(0);
                expect(warn).toHaveBeenCalledTimes(mode === 'deadline' ? 1 : 0);
            } finally {
                controller.abort();
                vi.useRealTimers();
            }
        }
    );

    it('resolves immediately when the document has no pending stylesheet links', async () => {
        const doc = document.implementation.createHTMLDocument('clone');
        makeLink(doc, { rel: 'icon', href: 'favicon.ico' });
        makeLink(doc, { rel: 'preload', as: 'style', href: 'x.css' });

        await expect(cloneResourcesReady(doc)).resolves.toBeUndefined();
    });

    it('resolves immediately when every stylesheet link already has a sheet', async () => {
        const doc = document.implementation.createHTMLDocument('clone');
        const link = makeLink(doc, { rel: 'stylesheet', href: 'applied.css' });
        Object.defineProperty(link, 'sheet', { value: {} as CSSStyleSheet });

        await expect(cloneResourcesReady(doc)).resolves.toBeUndefined();
    });

    it('skips alternate and disabled links that may never fire load', async () => {
        const doc = document.implementation.createHTMLDocument('clone');
        makeLink(doc, { rel: 'stylesheet alternate', href: 'alt.css' });
        const disabled = makeLink(doc, { rel: 'stylesheet', href: 'off.css' });
        disabled.disabled = true;
        makeLink(doc, { rel: 'stylesheet' });

        await expect(cloneResourcesReady(doc)).resolves.toBeUndefined();
    });

    it('waits for the load event of a pending stylesheet', async () => {
        const doc = document.implementation.createHTMLDocument('clone');
        const link = makeLink(doc, { rel: 'stylesheet', href: 'slow.css' });

        let settled = false;
        const wait = cloneResourcesReady(doc).then(() => {
            settled = true;
        });
        await new Promise((r) => setTimeout(r, 10));
        expect(settled).toBe(false);

        link.dispatchEvent(new Event('load'));
        await expect(wait).resolves.toBeUndefined();
    });

    it('settles on error instead of waiting out the timeout', async () => {
        const doc = document.implementation.createHTMLDocument('clone');
        const link = makeLink(doc, { rel: 'stylesheet', href: 'missing.css' });

        const wait = cloneResourcesReady(doc);
        link.dispatchEvent(new Event('error'));
        await expect(wait).resolves.toBeUndefined();
    });

    it('resolves when the sheet appears without any event (already cached)', async () => {
        const doc = document.implementation.createHTMLDocument('clone');
        const link = makeLink(doc, { rel: 'stylesheet', href: 'cached.css' });

        const wait = cloneResourcesReady(doc);
        await new Promise((r) => setTimeout(r, 10));
        Object.defineProperty(link, 'sheet', { value: {} as CSSStyleSheet });
        link.dispatchEvent(new Event('load'));
        await expect(wait).resolves.toBeUndefined();
    });

    it('resolves without waiting when the signal is already aborted', async () => {
        const doc = document.implementation.createHTMLDocument('clone');
        makeLink(doc, { rel: 'stylesheet', href: 'never.css' });
        const controller = new AbortController();
        controller.abort();

        await expect(cloneResourcesReady(doc, { signal: controller.signal })).resolves.toBeUndefined();
    });

    it('waits for a sheet whose @import chain is still loading', async () => {
        const doc = document.implementation.createHTMLDocument('clone');
        const style = doc.createElement('style');
        style.textContent = '@import url("nested.css");\n.body { color: red; }';
        doc.head.appendChild(style);

        // jsdom's attached sheet rejects defineProperty, and no engine builds
        // a CSSImportRule we can mutate — replace the sheet with a stub whose
        // import rule models the spec: styleSheet is null while in flight.
        const importRule: { cssText: string; styleSheet: CSSStyleSheet | null } = {
            cssText: '@import url("nested.css");',
            styleSheet: null
        };
        Object.defineProperty(style, 'sheet', {
            configurable: true,
            value: { cssRules: [importRule] } as unknown as CSSStyleSheet
        });

        let settled = false;
        const wait = cloneResourcesReady(doc).then(() => {
            settled = true;
        });
        await new Promise((r) => setTimeout(r, 120));
        expect(settled).toBe(false);

        // The import resolves: the rule now exposes an applied inner sheet.
        importRule.styleSheet = { cssRules: [] } as unknown as CSSStyleSheet;
        await expect(wait).resolves.toBeUndefined();
    });

    it('resolves immediately for an @import chain that is already applied', async () => {
        const doc = document.implementation.createHTMLDocument('clone');
        const style = doc.createElement('style');
        style.textContent = '@import url("nested.css");';
        doc.head.appendChild(style);
        Object.defineProperty(style, 'sheet', {
            configurable: true,
            value: {
                cssRules: [
                    {
                        cssText: '@import url("nested.css");',
                        styleSheet: { cssRules: [] }
                    }
                ]
            } as unknown as CSSStyleSheet
        });

        await expect(cloneResourcesReady(doc)).resolves.toBeUndefined();
    });

    it('collects pending links inside shadow roots', async () => {
        const doc = document.implementation.createHTMLDocument('clone');
        const host = doc.createElement('div');
        doc.body.appendChild(host);
        const shadow = host.attachShadow({ mode: 'open' });
        const link = doc.createElement('link');
        link.setAttribute('rel', 'stylesheet');
        link.setAttribute('href', 'shadow.css');
        shadow.appendChild(link);

        let settled = false;
        const wait = cloneResourcesReady(doc).then(() => {
            settled = true;
        });
        await new Promise((r) => setTimeout(r, 120));
        expect(settled).toBe(false);

        link.dispatchEvent(new Event('load'));
        await expect(wait).resolves.toBeUndefined();
    });

    it('warns and resolves when the stylesheet readiness budget expires', async () => {
        const doc = document.implementation.createHTMLDocument('clone');
        makeLink(doc, { rel: 'stylesheet', href: 'hangs.css' });
        const warn = vi.fn();

        await expect(cloneResourcesReady(doc, { logger: { warn }, stylesheetTimeout: 100 })).resolves.toBeUndefined();
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0]?.[0]).toContain('hangs.css');
    });

    it.each(['load', 'error'])('ignores a stale %s for a previous image while a replacement loads', async (type) => {
        const doc = document.implementation.createHTMLDocument('clone');
        const image = doc.createElement('img');
        doc.body.appendChild(image);
        image.src = 'replacement.png';
        let complete = false;
        Object.defineProperties(image, {
            currentSrc: { get: () => (complete ? 'replacement.png' : 'old.png') },
            complete: { get: () => complete }
        });
        const cleanup = vi.spyOn(image, 'removeEventListener');
        const waiting = cloneResourcesReady(doc, { imageTimeout: 0 });
        image.dispatchEvent(new Event(type));
        expect(cleanup).not.toHaveBeenCalled();
        complete = true;
        image.dispatchEvent(new Event('load'));
        await waiting;
        expect(cleanup).toHaveBeenCalledTimes(2);
    });

    it('waits for both a nested frame and a shadow image without replacing handlers', async () => {
        const doc = document.implementation.createHTMLDocument('clone');
        const host = doc.createElement('div');
        const frame = doc.createElement('iframe');
        frame.srcdoc = '<p>nested</p>';
        doc.body.append(host, frame);
        const image = doc.createElement('img');
        image.srcset = 'avatar.png 1x';
        Object.defineProperty(image, 'complete', { value: false });
        host.attachShadow({ mode: 'open' }).append(image);
        const original = (image.onload = vi.fn());
        const settled = vi.fn();
        const waiting = cloneResourcesReady(doc).then(settled);
        frame.dispatchEvent(new Event('load'));
        await Promise.resolve();
        expect(settled).not.toHaveBeenCalled();
        image.dispatchEvent(new Event('load'));
        await waiting;
        expect(image.onload).toBe(original);
        expect(original).toHaveBeenCalledOnce();
    });

    const frameDocument = () => {
        const doc = document.implementation.createHTMLDocument('clone');
        Object.defineProperty(doc, 'defaultView', { value: { origin: 'https://capture.invalid' } });
        addBase(doc.documentElement, 'https://capture.invalid/path/');
        return doc;
    };

    it.each([
        ['relative URL', 'src="frame.html"'],
        ['same origin', 'src="https://capture.invalid:443/frame.html"'],
        ['inherited document', 'srcdoc="<link rel=stylesheet href=style.css>"'],
        ['sandbox with origin', 'sandbox="allow-same-origin" src="frame.html"']
    ])('waits for the first navigation of a captured frame with a %s', async (_, attributes) => {
        vi.useFakeTimers();
        try {
            const doc = frameDocument();
            const target = doc.createElement('div');
            doc.body.appendChild(target);
            const shadow = target.attachShadow({ mode: 'open' });
            shadow.innerHTML = `<iframe ${attributes}></iframe>`;
            const frame = shadow.querySelector('iframe')!;
            const onload = (frame.onload = vi.fn());
            const settled = vi.fn();
            const wait = cloneResourcesReady(doc, { target }).then(settled);
            await vi.advanceTimersByTimeAsync(250);
            expect(settled).not.toHaveBeenCalled();
            frame.dispatchEvent(new Event('load'));
            await wait;
            expect(onload).toHaveBeenCalledOnce();
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });

    it('keeps the short grace period for unrelated, deferred and unreadable frames', async () => {
        vi.useFakeTimers();
        try {
            const doc = frameDocument();
            doc.body.innerHTML = `<iframe src="other.html"></iframe><main>
              <iframe src="cross.html" sandbox></iframe>
              <iframe src="https://other.invalid/frame"></iframe>
              <iframe src="https://capture.invalid:9443/frame"></iframe>
              <iframe src="https://["></iframe>
              <iframe src="   "></iframe>
              <iframe src="blob:https://capture.invalid/revoked"></iframe>
              <iframe src="later.html" loading="lazy"></iframe>
              <iframe src="about:blank"></iframe>
              <iframe srcdoc="deferred" loading="LAZY"></iframe>
            </main>`;
            const settled = vi.fn();
            const wait = cloneResourcesReady(doc, { target: doc.querySelector('main')! }).then(settled);
            await vi.advanceTimersByTimeAsync(49);
            expect(settled).not.toHaveBeenCalled();
            await vi.advanceTimersByTimeAsync(1);
            expect(settled).toHaveBeenCalledOnce();
            await wait;
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });

    it('includes assigned frames when capturing an element around the slot', async () => {
        vi.useFakeTimers();
        try {
            const doc = frameDocument();
            const host = doc.createElement('div');
            doc.body.append(host);
            host.innerHTML = '<iframe src="slotted"></iframe>';
            const shadow = host.attachShadow({ mode: 'open' });
            shadow.innerHTML = '<main><slot></slot></main>';
            const settled = vi.fn();
            const wait = cloneResourcesReady(doc, { target: shadow.querySelector('main')! }).then(settled);
            await vi.advanceTimersByTimeAsync(250);
            expect(settled).not.toHaveBeenCalled();
            host.querySelector('iframe')!.dispatchEvent(new Event('load'));
            await wait;
        } finally {
            vi.useRealTimers();
        }
    });

    it.each(['abort', 'error', 'timeout'])('releases both frame listeners on %s', async (exit) => {
        vi.useFakeTimers();
        try {
            const doc = frameDocument();
            doc.body.innerHTML = '<div><iframe src="frame.html"></iframe></div>';
            const target = doc.querySelector('div')!;
            const frame = target.querySelector('iframe')!;
            const controller = new AbortController();
            const warn = vi.fn();
            const remove = vi.spyOn(frame, 'removeEventListener');
            const wait = cloneResourcesReady(doc, { target, logger: { warn }, signal: controller.signal });
            await vi.advanceTimersByTimeAsync(250);
            expect(remove).not.toHaveBeenCalled();
            if (exit === 'abort') controller.abort();
            else if (exit === 'error') frame.dispatchEvent(new Event('error'));
            else await vi.advanceTimersByTimeAsync(10000);
            await wait;
            expect(remove.mock.calls.map((args) => args[0])).toEqual(['load', 'error']);
            expect(warn).toHaveBeenCalledTimes(exit === 'timeout' ? 1 : 0);
            expect(vi.getTimerCount()).toBe(0);
        } finally {
            vi.useRealTimers();
        }
    });

    it('bounds stalled images and embeds and clears the shared timers on abort', async () => {
        vi.useFakeTimers();
        try {
            const doc = document.implementation.createHTMLDocument('clone');
            doc.body.innerHTML = '<img src="a.png"><img src="b.png"><object data="slow.pdf"></object>';
            for (const image of doc.images) Object.defineProperty(image, 'complete', { value: false });
            const remove = vi.spyOn(doc.images[0]!, 'removeEventListener');
            const wait = cloneResourcesReady(doc, { imageTimeout: 100 });
            expect(vi.getTimerCount()).toBe(2);
            await vi.advanceTimersByTimeAsync(100);
            await wait;
            expect(remove).toHaveBeenCalledTimes(2);

            makeLink(doc, { rel: 'stylesheet', href: 'pending.css' });
            const controller = new AbortController();
            const aborted = cloneResourcesReady(doc, { signal: controller.signal, imageTimeout: 0 });
            controller.abort();
            await aborted;
            expect(vi.getTimerCount()).toBe(0);
            expect(remove).toHaveBeenCalledTimes(4);
        } finally {
            vi.useRealTimers();
        }
    });

    it('waits for @import in a linked sheet even when the outer sheet is readable', async () => {
        const doc = document.implementation.createHTMLDocument('clone');
        const link = makeLink(doc, { rel: 'stylesheet', href: 'main.css' });
        const rule = { styleSheet: null as CSSStyleSheet | null };
        Object.defineProperty(link, 'sheet', { value: { cssRules: [rule] } });
        const settled = vi.fn();
        const wait = cloneResourcesReady(doc).then(settled);
        await new Promise((resolve) => setTimeout(resolve, 60));
        expect(settled).not.toHaveBeenCalled();
        rule.styleSheet = new CSSStyleSheet();
        await wait;
        expect(settled).toHaveBeenCalledOnce();
    });
});

describe('iframeLoader readiness (issue #252)', () => {
    // Stub iframe window: iframeLoader only touches contentWindow.document,
    // onload and the poll/timeout timers, so plain objects drive it fully.
    const makeStub = (rootChildren: number, bodyChildren: number, readyState: Document['readyState']) => {
        const childNodes = Array.from({ length: rootChildren }, () => ({ nodeName: 'head' }));
        const bodyChildNodes = Array.from({ length: bodyChildren }, () => ({ nodeName: 'div' }));
        const documentClone = {
            documentElement: { childNodes },
            body: { childNodes: bodyChildNodes },
            readyState
        } as unknown as Document;
        const iframe = {
            contentWindow: { document: documentClone, onload: null },
            onload: null
        } as unknown as HTMLIFrameElement;
        return { documentClone, iframe };
    };

    it('resolves at load without scheduling a poll for a ready clone with an empty body', async () => {
        // The adopted root carries the cloned <head>, the body is empty —
        // exactly the lazy-iframe / style-only-srcdoc case from issue #252.
        const { iframe } = makeStub(1, 0, 'complete');
        vi.useFakeTimers();
        try {
            const loader = iframeLoader(iframe, { warn: vi.fn() });
            (iframe.onload as () => void)();
            expect(vi.getTimerCount()).toBe(0);
            await expect(loader).resolves.toBe(iframe);
        } finally {
            vi.useRealTimers();
        }
    });

    it('does not resolve before the root is populated and only warns past the budget', async () => {
        vi.useFakeTimers();
        try {
            const { documentClone, iframe } = makeStub(0, 0, 'loading');
            const warn = vi.fn();
            const loader = iframeLoader(iframe, { warn });

            (iframe.onload as () => void)();

            // Still loading: no resolution within the first second.
            await vi.advanceTimersByTimeAsync(1000);
            let settled = false;
            void Promise.resolve(loader).then(() => (settled = true));
            await vi.advanceTimersByTimeAsync(0);
            expect(settled).toBe(false);

            // Past CLONE_READY_TIMEOUT_MS: resolves anyway, with the warning.
            await vi.advanceTimersByTimeAsync(30_000);
            await expect(loader).resolves.toBe(iframe);
            expect(warn).toHaveBeenCalledTimes(1);
            expect(documentClone.body).toBeTruthy();
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('mountCloneInIFrame failure cleanup', () => {
    const makeContext = (): Context =>
        new Context(
            { logging: false, imageTimeout: 15000, useCORS: false, allowTaint: false },
            new Bounds(0, 0, 800, 600),
            new Html2CanvasConfig({ window: window as unknown as Window })
        );

    const makeMountOptions = () => ({
        documentElement: document.createElement('div') as HTMLElement,
        clonedReferenceElement: document.createElement('div') as HTMLElement,
        referenceElementName: 'DIV',
        scrolledElements: []
    });

    const readyMount = () => {
        const mount = makeMountOptions();
        mount.documentElement = document.createElement('html');
        const body = document.createElement('body');
        body.append(mount.clonedReferenceElement);
        mount.documentElement.append(document.createElement('head'), body);
        return mount;
    };

    it.each(['webkit', 'blink', 'gecko'] as const)(
        'establishes the %s viewport before responsive selection',
        async (model) => {
            const engine = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
            const container = document.createElement('div');
            document.body.append(container);
            const append = container.appendChild.bind(container);
            const steps: string[] = [];
            vi.spyOn(container, 'appendChild').mockImplementation((child) => {
                const result = append(child);
                const frame = container.querySelector('iframe')!;
                const doc = frame.contentDocument!;
                const adopt = doc.adoptNode.bind(doc);
                vi.spyOn(frame, 'getBoundingClientRect').mockImplementation(() => {
                    steps.push('viewport');
                    return new DOMRect(0, 0, 420, 100);
                });
                vi.spyOn(doc, 'adoptNode').mockImplementation((node) => {
                    steps.push('adopt');
                    return adopt(node);
                });
                return result;
            });
            try {
                await mountCloneInIFrame(makeContext(), document, new Bounds(0, 0, 420, 100), {
                    ...readyMount(),
                    container,
                    onclone: () => {
                        steps.push('hook');
                    }
                });
                expect(steps).toEqual(model === 'webkit' ? ['viewport', 'adopt', 'hook'] : ['adopt', 'hook']);
            } finally {
                engine.mockRestore();
                container.remove();
            }
        }
    );

    it('preserves the source base both during adoption and after replacing the temporary document root', async () => {
        const url = 'https://capture.invalid/nested/images/';
        const source = vi.spyOn(document, 'baseURI', 'get').mockReturnValue(url);
        const container = document.createElement('div');
        document.body.append(container);
        const append = container.appendChild.bind(container);
        let atAdoption: string | undefined;
        vi.spyOn(container, 'appendChild').mockImplementation((child) => {
            const result = append(child);
            const doc = container.querySelector('iframe')!.contentDocument!;
            const adopt = doc.adoptNode.bind(doc);
            vi.spyOn(doc, 'adoptNode').mockImplementation((node) => {
                atAdoption = doc.baseURI;
                return adopt(node);
            });
            return result;
        });
        try {
            const frame = await mountCloneInIFrame(makeContext(), document, new Bounds(0, 0, 100, 100), {
                ...readyMount(),
                container
            });
            expect(atAdoption).toBe(url);
            expect(frame.contentDocument?.baseURI).toBe(url);
            expect(frame.contentDocument?.querySelectorAll('base')).toHaveLength(1);
        } finally {
            source.mockRestore();
            container.remove();
        }
    });

    it.each(['load', 'error', 'abort', 'timeout', 'lazy', 'shadow', 'outside', 'target'])(
        'settles images changed by onclone before returning the frame (%s)',
        async (mode) => {
            const controller = new AbortController();
            const container = document.createElement('div');
            document.body.append(container);
            const mount = readyMount();
            const image = document.createElement('img');
            if (mode === 'target') {
                mount.clonedReferenceElement.replaceWith(image);
                mount.clonedReferenceElement = image;
            }
            const remove = vi.spyOn(image, 'removeEventListener');
            const listen = vi.spyOn(image, 'addEventListener');
            const results: string[] = [];
            let trigger: ReturnType<typeof setTimeout> | undefined;
            try {
                const result = mountCloneInIFrame(makeContext(), document, new Bounds(0, 0, 420, 100), {
                    ...mount,
                    container,
                    imageTimeout: mode === 'timeout' ? 20 : 0,
                    signal: controller.signal,
                    onclone(doc, el) {
                        if (mode === 'outside') doc.body.appendChild(image);
                        else if (mode === 'shadow') el.attachShadow({ mode: 'open' }).appendChild(image);
                        else if (mode !== 'target') el.appendChild(image);
                        image.src = 'new.png';
                        Object.defineProperty(image, 'complete', { value: false });
                        if (mode === 'lazy') image.loading = 'lazy';
                        results.push('hook');
                        trigger = setTimeout(
                            () => {
                                if (mode === 'abort') controller.abort();
                                else {
                                    const type = mode === 'error' ? 'error' : 'load';
                                    results.push(type);
                                    image.dispatchEvent(new Event(type));
                                }
                            },
                            mode === 'timeout' ? 500 : 10
                        );
                    }
                });
                if (mode === 'abort') {
                    await expect(result).rejects.toMatchObject({ name: 'AbortError' });
                    expect(container.querySelector('iframe')).toBeNull();
                } else {
                    const frame = await result;
                    expect(frame.parentNode).toBe(container);
                    const expected =
                        mode === 'error' ? ['error'] : ['load', 'shadow', 'target'].includes(mode) ? ['load'] : [];
                    expect(results).toEqual(['hook', ...expected]);
                }
                for (const type of ['load', 'error']) {
                    const listeners = listen.mock.calls.filter(([name]) => name === type);
                    expect(listeners).toHaveLength(['lazy', 'outside'].includes(mode) ? 0 : 1);
                    for (const [name, fn] of listeners) expect(remove).toHaveBeenCalledWith(name, fn);
                }
            } finally {
                clearTimeout(trigger);
                controller.abort();
                container.remove();
            }
        }
    );

    it('catches cancellation inside an onclone image subscription with no timeout', async () => {
        const mount = readyMount();
        const controller = new AbortController();
        const container = document.createElement('div');
        document.body.appendChild(container);
        const image = document.createElement('img');
        const listen = image.addEventListener.bind(image);
        const detach = vi.spyOn(image, 'removeEventListener');
        let fallback: ReturnType<typeof setTimeout> | undefined;
        const unblock = vi.fn(() => image.dispatchEvent(new Event('error')));
        try {
            const pending = mountCloneInIFrame(makeContext(), document, new Bounds(0, 0, 420, 100), {
                ...mount,
                container,
                imageTimeout: 0,
                signal: controller.signal,
                onclone(_, el) {
                    image.src = 'pending.png';
                    Object.defineProperty(image, 'complete', { value: false });
                    el.appendChild(image);
                    vi.spyOn(image, 'addEventListener').mockImplementation((type, fn, options) => {
                        listen(type, fn, options);
                        if (type === 'error') controller.abort();
                    });
                    // A missed abort would leave this Promise pending forever.
                    fallback = setTimeout(unblock, 40);
                }
            });
            await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
            expect(unblock).not.toHaveBeenCalled();
            expect(detach).toHaveBeenCalledTimes(2);
            expect(container.querySelector('iframe')).toBeNull();
        } finally {
            clearTimeout(fallback);
            controller.abort();
            container.remove();
        }
    });

    it('does not restart the wait for an image that timed out before onclone', async () => {
        const mount = readyMount();
        const image = document.createElement('img');
        image.src = 'stalled.png';
        Object.defineProperty(image, 'complete', { value: false });
        mount.clonedReferenceElement.appendChild(image);
        const listen = vi.spyOn(image, 'addEventListener');
        const hook = vi.fn();
        const frame = await mountCloneInIFrame(makeContext(), document, new Bounds(0, 0, 420, 100), {
            ...mount,
            imageTimeout: 10,
            onclone: hook
        });
        try {
            expect(hook).toHaveBeenCalledOnce();
            expect(listen.mock.calls.filter(([name]) => name === 'load')).toHaveLength(1);
        } finally {
            frame.remove();
        }
    });

    it.each(['src', 'srcset', 'sizes', 'source', 'media', 'base', 'unrelated'])(
        'only suppresses the same timed-out request after an onclone change (%s)',
        async (change) => {
            const mount = readyMount();
            const picture = document.createElement('picture');
            const source = document.createElement('source');
            const image = document.createElement('img');
            source.srcset = 'original.png';
            source.media = 'print';
            image.src = 'stalled.png';
            if (change === 'sizes') image.srcset = 'stalled.png 32w, backup.png 128w';
            Object.defineProperty(image, 'complete', { value: false });
            picture.append(source, image);
            mount.clonedReferenceElement.appendChild(picture);
            const listen = vi.spyOn(image, 'addEventListener');
            const remove = vi.spyOn(image, 'removeEventListener');
            const frame = await mountCloneInIFrame(makeContext(), document, new Bounds(0, 0, 420, 100), {
                ...mount,
                imageTimeout: 10,
                onclone(doc) {
                    switch (change) {
                        case 'src':
                            image.src = 'backup.png';
                            break;
                        case 'srcset':
                            image.srcset = 'backup.png 1x';
                            break;
                        case 'sizes':
                            image.sizes = '96px';
                            break;
                        case 'source':
                            source.srcset = 'backup.png';
                            break;
                        case 'media':
                            source.media = 'all';
                            break;
                        case 'base':
                            doc.querySelector('base')!.href = 'https://new.invalid/';
                            break;
                        default:
                            image.alt = 'still loading';
                    }
                }
            });
            try {
                for (const type of ['load', 'error']) {
                    const handlers = listen.mock.calls.filter(([name]) => name === type);
                    expect(handlers).toHaveLength(change === 'unrelated' ? 1 : 2);
                    for (const [name, fn] of handlers) expect(remove).toHaveBeenCalledWith(name, fn);
                }
            } finally {
                frame.remove();
            }
        }
    );

    it.each([
        [17, 31, 0, 0],
        [-4, 0.5, -2, 0],
        [9, 3, 9, 3]
    ])(
        'uses the settled viewport for a request at (%s,%s) without WebKit in the user agent',
        async (x, y, left, top) => {
            const agent = vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Gecko/20100101 Firefox/125.0');
            const context = makeContext();
            context.adjustWindowBounds(x, y);
            const update = vi.spyOn(context, 'adjustWindowBounds');
            const move = vi.fn();
            let frame: HTMLIFrameElement | undefined;
            try {
                frame = await mountCloneInIFrame(context, document, context.windowBounds, {
                    ...readyMount(),
                    onclone(doc) {
                        Object.defineProperties(doc.defaultView!, {
                            scrollTo: { value: move },
                            scrollX: { value: left },
                            scrollY: { value: top }
                        });
                    }
                });
                expect(move).toHaveBeenCalledWith({ left: x, top: y, behavior: 'instant' });
                expect(context.windowBounds).toEqual(new Bounds(left, top, 800, 600));
                expect(update).toHaveBeenCalledTimes(x === left && y === top ? 0 : 1);
            } finally {
                frame?.remove();
                agent.mockRestore();
                update.mockRestore();
            }
        }
    );

    it.each(['webkit', 'blink', 'gecko', 'legacy', 'throws'] as const)(
        'restores nested scrolling immediately before onclone (%s)',
        async (mode) => {
            const engine = vi
                .spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get')
                .mockReturnValue(mode === 'webkit' ? 'webkit' : mode === 'gecko' ? 'gecko' : 'blink');
            const mount = readyMount();
            const a = mount.clonedReferenceElement;
            const b = a.appendChild(document.createElement('div'));
            a.style.zoom = '0.8';
            const positions: [Element, number, number][] = [
                [a, -11, 20],
                [b, 16, 16]
            ];
            const calls: string[] = [];
            for (const [node] of positions) {
                const scrollTo = ({ behavior, left = 0, top = 0 }: ScrollToOptions) => {
                    if (mode === 'throws') throw new TypeError('old scroll options');
                    if (behavior !== 'instant') return;
                    calls.push([left, top].join(','));
                    const round = (n: number) => (mode === 'webkit' ? Math.trunc(Math.trunc(n * 0.8) / 0.8) : n);
                    node.scrollLeft = round(left);
                    node.scrollTop = round(top);
                };
                Object.defineProperty(node, 'scrollTo', { value: mode === 'legacy' ? undefined : scrollTo });
            }
            let frame: HTMLIFrameElement | undefined;
            try {
                frame = await mountCloneInIFrame(makeContext(), document, new Bounds(0, 0, 100, 100), {
                    ...mount,
                    scrolledElements: positions,
                    onclone: () => {
                        for (const [node, x, y] of positions) expect([node.scrollLeft, node.scrollTop]).toEqual([x, y]);
                    }
                });
                const first = ['-11,20', '16,16'];
                expect(calls).toEqual(
                    mode === 'webkit'
                        ? [...first, '-12,20', '17,17']
                        : mode === 'legacy' || mode === 'throws'
                          ? []
                          : first
                );
            } finally {
                frame?.remove();
                engine.mockRestore();
            }
        }
    );

    it.each(['webkit', 'blink', 'gecko'] as const)(
        'restores a %s listbox with its native scroll API',
        async (model) => {
            const engine = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
            const mount = readyMount();
            const list = mount.clonedReferenceElement.appendChild(document.createElement('select'));
            list.multiple = true;
            const scrollTo = vi.fn(({ top }: ScrollToOptions) => {
                if (model !== 'webkit') list.scrollTop = top ?? 0;
            });
            Object.defineProperty(list, 'scrollTo', { value: scrollTo });
            let frame: HTMLIFrameElement | undefined;
            try {
                frame = await mountCloneInIFrame(makeContext(), document, new Bounds(0, 0, 100, 100), {
                    ...mount,
                    scrolledElements: [[list, 0, 18]],
                    onclone: () => {
                        expect(list.scrollTop).toBe(18);
                    }
                });
                expect(scrollTo).toHaveBeenCalledTimes(model === 'webkit' ? 0 : 1);
            } finally {
                frame?.remove();
                engine.mockRestore();
            }
        }
    );

    it('skips a deferred onclone when scroll restoration queues an abort', async () => {
        const controller = new AbortController();
        const onclone = vi.fn();
        const host = document.createElement('div');
        document.body.append(host);
        const mount = readyMount();
        Object.defineProperty(mount.clonedReferenceElement, 'scrollTop', {
            set: () => queueMicrotask(() => controller.abort())
        });
        try {
            await expect(
                mountCloneInIFrame(makeContext(), document, new Bounds(0, 0, 100, 100), {
                    ...mount,
                    container: host,
                    scrolledElements: [[mount.clonedReferenceElement, 0, 10]],
                    signal: controller.signal,
                    onclone
                })
            ).rejects.toMatchObject({ name: 'AbortError' });
            expect(host.querySelector('iframe')).toBeNull();
            expect(onclone).not.toHaveBeenCalled();
        } finally {
            host.remove();
        }
    });

    it('subscribes once to a shared onclone result across repeated cancellations', async () => {
        let done!: () => void;
        const work = new Promise<void>((resolve) => {
            done = resolve;
        });
        const then = vi.spyOn(work, 'then');
        const container = document.createElement('div');
        document.body.append(container);
        try {
            for (let i = 0; i < 4; i++) {
                const controller = new AbortController();
                const mount = {
                    ...readyMount(),
                    container,
                    signal: controller.signal,
                    onclone: () => {
                        queueMicrotask(() => controller.abort());
                        return work;
                    }
                };
                await expect(
                    mountCloneInIFrame(makeContext(), document, new Bounds(0, 0, 100, 100), mount)
                ).rejects.toMatchObject({
                    name: 'AbortError'
                });
                expect(container.querySelector('iframe')).toBeNull();
            }
            expect(then).toHaveBeenCalledOnce();
        } finally {
            done();
            then.mockRestore();
            container.remove();
        }
    });

    it('keeps a synchronous onclone abort ahead of a subsequent callback exception', async () => {
        const controller = new AbortController();
        const mount = {
            ...readyMount(),
            signal: controller.signal,
            onclone: () => {
                controller.abort();
                throw new Error('late failure');
            }
        };
        await expect(
            mountCloneInIFrame(makeContext(), document, new Bounds(0, 0, 100, 100), mount)
        ).rejects.toMatchObject({
            name: 'AbortError'
        });
    });

    it('removes the iframe it created from the DOM when the mount is aborted', async () => {
        const context = makeContext();
        const controller = new AbortController();
        const mount = { ...makeMountOptions(), signal: controller.signal };

        // The jsdom environment is shared across tests in this worker; track
        // only containers the mount itself adds.
        const before = new Set(document.querySelectorAll('iframe.html2canvas-container'));

        const mounted = mountCloneInIFrame(context, document, new Bounds(0, 0, 800, 600), mount);
        controller.abort();

        await expect(mounted).rejects.toThrow();
        // The appended container must be detached again — renderElement never
        // receives the reference on a rejected mount, so the mount owns this.
        const after = Array.from(document.querySelectorAll('iframe.html2canvas-container'));
        expect(after.filter((el) => !before.has(el))).toHaveLength(0);
    });

    it('detaches the iframe and cancels the watchdog if adoption fails synchronously', async () => {
        const options = makeMountOptions();
        const container = document.createElement('div');
        document.body.append(container);
        const node = options.documentElement;
        const append = container.appendChild.bind(container);
        vi.spyOn(container, 'appendChild').mockImplementation((child) => {
            const result = append(child);
            const doc = container.querySelector('iframe')!.contentDocument!;
            vi.spyOn(doc, 'adoptNode').mockImplementation(() => {
                throw new Error('adopt failed');
            });
            return result;
        });
        try {
            await expect(
                mountCloneInIFrame(makeContext(), document, new Bounds(0, 0, 800, 600), { ...options, container })
            ).rejects.toThrow('adopt failed');
            expect(node.ownerDocument).toBe(document);
            expect(container.childElementCount).toBe(0);
        } finally {
            container.remove();
        }
    });
});

describe('resolveTrustedTypesPolicy', () => {
    it('returns null when Trusted Types are unavailable', () => {
        expect(resolveTrustedTypesPolicy(null)).toBeNull();
        expect(resolveTrustedTypesPolicy({} as Window)).toBeNull();
    });

    it('creates the policy once per realm and reuses it', () => {
        const createPolicy = vi.fn(() => ({ createHTML: (s: string) => s }));
        const win = { trustedTypes: { createPolicy } } as unknown as Window;

        const first = resolveTrustedTypesPolicy(win);
        const second = resolveTrustedTypesPolicy(win);

        expect(createPolicy).toHaveBeenCalledTimes(1);
        expect(second).toBe(first);
        expect(first?.createHTML('<html></html>')).toBe('<html></html>');
    });

    it('caches failures so a refused policy does not throw again on later renders', () => {
        const createPolicy = vi.fn(() => {
            throw new TypeError('Policy names must be unique');
        });
        const win = { trustedTypes: { createPolicy } } as unknown as Window;

        expect(resolveTrustedTypesPolicy(win)).toBeNull();
        expect(resolveTrustedTypesPolicy(win)).toBeNull();
        expect(createPolicy).toHaveBeenCalledTimes(1);
    });
});
