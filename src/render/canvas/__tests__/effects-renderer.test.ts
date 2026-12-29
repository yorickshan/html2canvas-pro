import { ok, strictEqual } from 'assert';
import { EffectsRenderer, EffectsRendererDependencies, EffectsPathCallback } from '../effects-renderer';
import { rectanglePath } from '../../vector';
import { ClipEffect, ClipPathEffect, EffectPath, EffectTarget, OpacityEffect, TransformEffect } from '../../effects';
import { createMockContext } from '../../__mocks__/canvas';

describe('EffectsRenderer', () => {
    it.each(['x', 'y'] as const)('maps an open overflow axis into the current bitmap (clip %s)', (axis) => {
        const ctx = createMockContext();
        ctx.canvas.width = 48;
        ctx.canvas.height = 96;
        // The user-space viewport is x=10..58 and y=4..28.
        ctx.getTransform = () => ({ a: 0, b: 2, c: -2, d: 0, e: 56, f: -20 }) as DOMMatrix;
        const path = vi.fn();
        const renderer = new EffectsRenderer({ ctx }, { path });
        const strip = { axis, start: 14, size: 6 };
        const effect = new ClipEffect(rectanglePath(14, 14, 20, 20), EffectTarget.CONTENT, strip);
        renderer.applyPath(new EffectPath(undefined, effect));
        expect(path).not.toHaveBeenCalled();
        expect(ctx.rect).toHaveBeenCalledWith(...(axis === 'x' ? [14, 4, 6, 24] : [10, 14, 48, 6]));
        expect(ctx.clip).toHaveBeenCalledOnce();
        renderer.applyPath(undefined);
        expect(ctx.restore).toHaveBeenCalledOnce();
    });
    it('keeps the original padding clip if the transform cannot be inverted', () => {
        const ctx = createMockContext();
        ctx.canvas.width = 100;
        ctx.canvas.height = 50;
        ctx.getTransform = () => ({ a: 0, b: 0, c: 0, d: 0, e: 0, f: 0 }) as DOMMatrix;
        const path = vi.fn();
        const renderer = new EffectsRenderer({ ctx }, { path });
        const points = rectanglePath(1, 2, 5, 6);
        renderer.applyEffects([new ClipEffect(points, EffectTarget.CONTENT, { axis: 'y', start: 2, size: 4 })]);
        expect(path).toHaveBeenCalledWith(points);
        expect(ctx.clip).toHaveBeenCalledOnce();
        expect(ctx.rect).not.toHaveBeenCalled();
    });

    it('checks background coverage against all active overflow clips', () => {
        const renderer = new EffectsRenderer({ ctx: createMockContext() }, { path: () => {} });
        const box = { left: 4, top: 5, width: 48, height: 36 };
        const clip = new ClipEffect(rectanglePath(4, 5, 52, 41), EffectTarget.CONTENT);
        const path = new EffectPath(undefined, clip);
        expect(renderer.unclipped(box)).toBe(true);
        renderer.applyPath(new EffectPath(path, new OpacityEffect(0.5)));
        expect(renderer.unclipped(box)).toBe(true);
        for (const change of [{ left: 3 }, { top: 4 }, { width: 49 }, { height: 37 }])
            expect(renderer.unclipped({ ...box, ...change })).toBe(false);
        renderer.applyPath(new EffectPath(path, new ClipPathEffect((ctx) => ctx.clip())));
        expect(renderer.unclipped(box)).toBe(false);
        renderer.applyPath(new EffectPath(path, new TransformEffect(0, 0, [1, 0, 0, 1, 4, 0])));
        expect(renderer.unclipped(box)).toBe(false);
        renderer.applyEffects([clip]);
        expect(renderer.unclipped(box)).toBe(false);
        renderer.applyPath(undefined);
        expect(renderer.unclipped(box)).toBe(true);
    });

    it('restores a shared prefix on failure and replays it on recovery', () => {
        const ctx = createMockContext();
        const renderer = new EffectsRenderer({ ctx }, { path: () => {} });
        const path = new EffectPath(undefined, new ClipPathEffect((ctx) => ctx.clip()));
        renderer.applyPath(path);
        renderer.applyPath(path);
        expect(ctx.clip).toHaveBeenCalledOnce();
        const failed = new EffectPath(
            path,
            new ClipPathEffect(() => {
                throw new Error('child clip failed');
            })
        );
        expect(() => renderer.applyPath(failed)).toThrow('child clip failed');
        expect(renderer.hasActiveEffects()).toBe(false);
        expect(ctx.restore).toHaveBeenCalledOnce();
        renderer.applyPath(path);
        renderer.applyPath(undefined);
        expect(ctx.clip).toHaveBeenCalledTimes(2);
        expect(ctx.restore).toHaveBeenCalledTimes(2);
    });

    it('does not carry an unrelated batch across an empty path', () => {
        const ctx = createMockContext();
        const renderer = new EffectsRenderer({ ctx }, { path: () => {} });
        renderer.applyEffects([new OpacityEffect(0.5)]);
        renderer.applyPath(undefined);
        expect(ctx.globalAlpha).toBe(1);
        expect(renderer.hasActiveEffects()).toBe(false);
    });
    it('balances one save and restore for a mixed batch including multiple clips', () => {
        const ctx = createMockContext();
        const renderer = new EffectsRenderer({ ctx }, { path: () => {} });
        const clip = new ClipPathEffect((c) => c.clip());
        renderer.applyEffects([new OpacityEffect(0.5), clip, new TransformEffect(0, 0, [1, 0, 0, 1, 2, 0]), clip]);
        expect(renderer.getActiveEffectCount()).toBe(4);
        expect(ctx.save).toHaveBeenCalledTimes(1);
        expect(ctx.clip).toHaveBeenCalledTimes(2);
        renderer.applyEffects([]);
        renderer.applyEffects([]);
        expect(ctx.restore).toHaveBeenCalledTimes(1);
        expect(renderer.hasActiveEffects()).toBe(false);
    });

    it.each([true, false])('unwinds the saved state if a clip throws (first = %s)', (first) => {
        const ctx = createMockContext();
        const renderer = new EffectsRenderer({ ctx }, { path: () => {} });
        const clip = new ClipPathEffect(() => {
            throw new Error('clip failed');
        });
        const effects = first ? [clip] : [new TransformEffect(0, 0, [1, 0, 0, 1, 2, 0]), clip];
        expect(() => renderer.applyEffects(effects)).toThrow('clip failed');
        renderer.applyEffects([]);
        expect(ctx.save).toHaveBeenCalledTimes(1);
        expect(ctx.restore).toHaveBeenCalledTimes(1);
        expect(renderer.hasActiveEffects()).toBe(false);
    });

    it('should be instantiated', () => {
        const ctx = {
            shadowOffsetX: 0,
            shadowOffsetY: 0,
            shadowBlur: 0,
            shadowColor: '',
            globalAlpha: 1,
            save: () => {},
            restore: () => {}
        } as unknown as CanvasRenderingContext2D;

        const deps: EffectsRendererDependencies = {
            ctx
        };

        const pathCallback: EffectsPathCallback = {
            path: () => {}
        };

        const renderer = new EffectsRenderer(deps, pathCallback);
        ok(renderer);

        // Test public methods exist
        strictEqual(typeof renderer.applyEffects, 'function');
        const internals = renderer as unknown as Record<string, unknown>;
        strictEqual(typeof internals.applyEffect, 'function');
        strictEqual(typeof internals.popEffect, 'function');
    });
});
