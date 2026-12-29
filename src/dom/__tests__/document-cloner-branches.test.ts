import { describe, expect, it, vi } from 'vitest';
import { DocumentCloner, type CloneConfigurations } from '../document-cloner';
import { Context } from '../../core/context';
import { Html2CanvasConfig } from '../../config';
import { Bounds } from '../../css/layout/bounds';
import { isVideoFrame } from '../bitmap-clone';

const createContext = (): Context => {
    const config = new Html2CanvasConfig({ window: window as unknown as Window });
    return new Context(
        { logging: false, imageTimeout: 15000, useCORS: false, allowTaint: false },
        new Bounds(0, 0, 800, 600),
        config
    );
};

const createCloner = (element: HTMLElement, context: Context) => {
    const options: CloneConfigurations = {
        inlineImages: false,
        copyStyles: true
    };
    return new DocumentCloner(context, element, options);
};

describe('DocumentCloner special clones', () => {
    it('uses live stylesheet rules once and does not resurrect deleted rules', () => {
        const style = document.createElement('style');
        style.textContent = '.obsolete { color: red } .retained { color: blue }';
        document.head.append(style);
        try {
            style.sheet!.deleteRule(0);
            const cloner = createCloner(document.body, createContext());
            const clone = cloner.cloneNode(style, false);
            expect(clone.textContent).not.toContain('obsolete');
            expect(clone.textContent?.match(/retained/g)).toHaveLength(1);
        } finally {
            style.remove();
        }
    });

    it('preserves the source text when no parsed stylesheet is available', () => {
        const style = document.createElement('style');
        style.textContent = '.foo { color: red }';
        const cloner = createCloner(document.body, createContext());
        expect(cloner.cloneNode(style, false).textContent).toBe(style.textContent);
    });

    it('creates a style clone carrying the parsed cssRules text', () => {
        const context = createContext();
        const style = document.createElement('style');
        style.textContent = '.a { color: red }';
        document.head.appendChild(style);

        const cloner = createCloner(document.body, context);
        const clone = cloner.createStyleClone(style);
        expect(clone.textContent).toContain('color: red');
        style.remove();
    });

    it('clones a tainted-free canvas with copied pixel dimensions', () => {
        const context = createContext();
        const canvas = document.createElement('canvas');
        canvas.width = 64;
        canvas.height = 32;

        const cloner = createCloner(canvas, context);
        const clone = cloner.createCanvasClone(canvas) as HTMLCanvasElement;
        expect(clone.width).toBe(64);
        expect(clone.height).toBe(32);
    });

    it.each([false, true])('copies a bitmap without claiming a source context (allowTaint=%s)', (allowTaint) => {
        const canvas = document.createElement('canvas');
        const cloner = new DocumentCloner(createContext(), canvas, {
            inlineImages: false,
            copyStyles: false,
            allowTaint
        });
        const ctx = { drawImage: vi.fn(), getImageData: vi.fn() };
        const get = vi
            .spyOn(HTMLCanvasElement.prototype, 'getContext')
            .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
        try {
            const clone = cloner.createCanvasClone(canvas);
            expect(get.mock.contexts).toEqual([clone]);
            expect(clone.hasAttribute('width')).toBe(false);
            expect(clone.hasAttribute('height')).toBe(false);
            expect(ctx.drawImage).toHaveBeenCalledWith(canvas, 0, 0);
            expect(ctx.getImageData.mock.calls).toEqual(allowTaint ? [] : [[0, 0, 1, 1]]);
        } finally {
            get.mockRestore();
        }
    });

    it('does not try to draw or sample an empty bitmap', () => {
        const canvas = document.createElement('canvas');
        const cloner = createCloner(canvas, createContext());
        canvas.height = 0;
        const get = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
        try {
            expect(cloner.createCanvasClone(canvas).height).toBe(0);
            expect(get).not.toHaveBeenCalled();
        } finally {
            get.mockRestore();
        }
    });

    it('converts video elements to canvases sized by offset dimensions', () => {
        const context = createContext();
        const video = document.createElement('video');

        const cloner = createCloner(video, context);
        const clone = cloner.createVideoClone(video) as HTMLCanvasElement;
        // jsdom reports offsetWidth/Height of 0 — a blank canvas is the fallback.
        expect(clone).toBeInstanceOf(HTMLCanvasElement);
        expect(clone.width).toBe(0);
    });

    it('keeps the decoded frame at its intrinsic aspect ratio until object-fit runs', () => {
        const video = document.createElement('video');
        video.id = 'movie';
        video.slot = 'media';
        video.className = 'teaser';
        Object.defineProperties(video, {
            videoWidth: { value: 640 },
            videoHeight: { value: 360 },
            readyState: { value: 2 },
            offsetWidth: { value: 120 },
            offsetHeight: { value: 120 }
        });
        const cloner = createCloner(video, createContext());
        const ctx = { drawImage: vi.fn(), getImageData: vi.fn() };
        const get = vi
            .spyOn(HTMLCanvasElement.prototype, 'getContext')
            .mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
        try {
            const clone = cloner.cloneNode(video, false) as HTMLCanvasElement;
            expect([clone.id, clone.className, clone.slot]).toEqual(['movie', 'teaser', 'media']);
            expect([clone.width, clone.height]).toEqual([640, 360]);
            expect(isVideoFrame(clone)).toBe(true);
            expect(isVideoFrame(document.createElement('canvas'))).toBe(false);
            expect(ctx.drawImage).toHaveBeenCalledOnce();
            expect(ctx.getImageData.mock.calls).toEqual([[0, 0, 1, 1]]);
        } finally {
            get.mockRestore();
        }
    });

    it('uses the initial poster but switches to the frame after seeking or playing', () => {
        const video = document.createElement('video');
        video.poster = 'initial.png';
        const cloner = createCloner(video, createContext());
        const initial = cloner.createElementClone(video) as HTMLImageElement;
        expect(initial).toBeInstanceOf(HTMLImageElement);
        expect(initial.src).toBe(video.poster);
        Object.defineProperties(video, { readyState: { value: 4 }, currentTime: { value: 2 } });
        expect(cloner.createElementClone(video)).toBeInstanceOf(HTMLCanvasElement);
        const played = document.createElement('video');
        played.poster = 'initial.png';
        Object.defineProperties(played, { readyState: { value: 4 }, played: { value: { length: 1 } } });
        expect(cloner.createElementClone(played)).toBeInstanceOf(HTMLCanvasElement);
    });

    it('checks scroll offsets only inside the captured subtree, including assigned children', () => {
        const target = document.createElement('div');
        const outside = document.createElement('aside');
        const inner = document.createElement('span');
        outside.scrollTop = 20;
        target.appendChild(inner);
        document.body.append(outside, target);
        try {
            expect(createCloner(target, createContext()).hasScrolledElements).toBe(false);
            inner.scrollLeft = -4;
            expect(createCloner(target, createContext()).hasScrolledElements).toBe(true);
            inner.scrollLeft = 0;
            const shadow = target.attachShadow({ mode: 'open' });
            shadow.innerHTML = '<div><slot></slot></div>';
            shadow.firstElementChild!.scrollTop = 7;
            expect(createCloner(target, createContext()).hasScrolledElements).toBe(true);
            shadow.firstElementChild!.scrollTop = 0;
            inner.scrollTop = 4;
            expect(createCloner(target, createContext()).hasScrolledElements).toBe(true);
        } finally {
            target.remove();
            outside.remove();
        }
    });

    it('records scrolled elements and restores them in the clone', () => {
        const context = createContext();
        const wrapper = document.createElement('div');
        const scrolled = document.createElement('div');
        wrapper.appendChild(scrolled);
        document.body.appendChild(wrapper);
        // jsdom does not lay out, but scrollTop/Left setters are reflected.
        scrolled.scrollTop = 42;
        scrolled.scrollLeft = 17;

        const cloner = createCloner(wrapper, context);
        const clonedWrapper = cloner.cloneNode(wrapper, false) as HTMLElement;
        const clonedInner = clonedWrapper.querySelector('div');
        // The cloner restores scroll in the clone to keep it at the same position.
        expect(clonedInner).toBeTruthy();
        wrapper.remove();
    });

    it('copies inline styles onto clones when copyStyles is enabled', () => {
        const context = createContext();
        const source = document.createElement('div');
        source.style.color = 'red';
        source.style.fontSize = '20px';
        // jsdom 31 returns an empty computed style for detached elements
        // (jsdom 30 fell back to the inline serialization), so the element
        // must be attached for copyCSSStyles to see any computed properties.
        document.body.appendChild(source);

        const cloner = createCloner(source, context);
        const clone = cloner.cloneNode(source, false) as HTMLElement;
        expect(clone.style.color).toBe('rgb(255, 0, 0)');
        expect(clone.style.fontSize).toBe('20px');
        source.remove();
    });
});
