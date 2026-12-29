/**
 * Scale `blur(<n>px)` radii in a ctx.filter string by the device-pixel
 * ratio. Other filter functions (brightness, saturate, …) take
 * unitless values and are unaffected.
 */
const BLUR_PX_RE = /blur\((\d+(?:\.\d+)?)px\)/gi;
const scaleFilterBlur = (filter: string, scale: number): string =>
    scale === 1
        ? filter
        : filter.replace(BLUR_PX_RE, (_match, value: string) => `blur(${parseFloat(value) * scale}px)`);

/**
 * Effects Renderer
 *
 * Handles rendering effects including:
 * - Opacity effects
 * - Transform effects (matrix transformations)
 * - Clip effects (overflow / border-radius clipping via Path[])
 * - Clip-path effects (CSS clip-path shapes: inset, circle, ellipse, polygon, path)
 * - Blend effects (mix-blend-mode)
 * - Filter effects (CSS filter functions)
 */

import {
    EffectPath,
    IElementEffect,
    isBlendEffect,
    isClipEffect,
    isClipPathEffect,
    isFilterEffect,
    isOpacityEffect,
    isTransformEffect
} from '../effects';
import { Path } from '../path';
import { isVector } from '../vector';
import type { Box } from '../box-sizing';
import { applyTransform } from '../element-transform';
import { beginOverflowStrip } from './canvas-path';

/**
 * Dependencies required for EffectsRenderer
 */
export interface EffectsRendererDependencies {
    ctx: CanvasRenderingContext2D;
    /**
     * Device-pixel ratio of the bound context. Canvas shadow metrics
     * (offset/blur) live in device space, unaffected by the context
     * transform, so drop-shadow() blur must be scaled like the offsets.
     * Defaults to 1.
     */
    scale?: number;
}

/**
 * Path callback for clip effects
 */
export interface EffectsPathCallback {
    path(paths: Path[]): void;
}

const requiresSave = (effect: IElementEffect) =>
    isTransformEffect(effect) || isClipEffect(effect) || isClipPathEffect(effect);

/**
 * Transforms and clips share a single canvas save. Descending to a child
 * can extend that state. A branch change restores the original batch.
 */
export class EffectsRenderer {
    private readonly ctx: CanvasRenderingContext2D;
    private readonly pathCallback: EffectsPathCallback;
    private readonly scale: number;
    private activeCount = 0;
    private saved = false;
    private currentPath?: EffectPath;

    constructor(deps: EffectsRendererDependencies, pathCallback: EffectsPathCallback) {
        this.ctx = deps.ctx;
        this.pathCallback = pathCallback;
        this.scale = deps.scale ?? 1;
    }

    // A partial repaint can change the native repeat grid. Only
    // axis-aligned rectangular clips can establish full coverage here.
    unclipped({ left, top, width, height }: Box): boolean {
        if (!this.currentPath) return !this.activeCount;
        for (let node: EffectPath | undefined = this.currentPath; node; node = node.parent) {
            const { effect } = node;
            if (isClipPathEffect(effect) || isTransformEffect(effect)) return false;
            if (!isClipEffect(effect)) continue;
            const { path } = effect;
            if (path.length !== 4 || !path.every(isVector)) return false;
            const a = path[0]!;
            const b = path[2]!;
            if (a.x > left || a.y > top || b.x < left + width || b.y < top + height) return false;
        }
        return true;
    }

    applyPath(path?: EffectPath): void {
        if (!path && !this.activeCount) return;
        if (path && this.currentPath && this.saved) {
            if (path === this.currentPath) return;
            if (path.parent === this.currentPath) {
                try {
                    this.applyEffect(path.effect);
                    this.currentPath = path;
                    this.activeCount++;
                    return;
                } catch (error) {
                    this.popEffect();
                    throw error;
                }
            }
        }
        this.applyEffects(path?.toArray() ?? []);
        this.currentPath = path;
    }

    applyEffects(effects: readonly IElementEffect[]): void {
        if (this.activeCount) this.popEffect();
        if (!effects.length) return;
        this.saved = effects.some(requiresSave);
        if (this.saved) this.ctx.save();
        try {
            for (const effect of effects) this.applyEffect(effect);
            this.activeCount = effects.length;
        } catch (error) {
            // A failing clip/path can throw before the first effect completes.
            this.popEffect();
            throw error;
        }
    }

    private applyEffect(effect: IElementEffect): void {
        if (isTransformEffect(effect)) {
            applyTransform(this.ctx, effect);
        } else if (isClipEffect(effect)) {
            if (!effect.strip || !beginOverflowStrip(this.ctx, effect.strip)) this.pathCallback.path(effect.path);
            this.ctx.clip();
        } else if (isClipPathEffect(effect)) {
            effect.applyClip(this.ctx);
        } else if (isOpacityEffect(effect)) {
            // Multiply into current globalAlpha so nested opacity works
            // without save/restore overhead.
            this.ctx.globalAlpha *= effect.opacity;
        } else if (isBlendEffect(effect)) {
            this.ctx.globalCompositeOperation = effect.compositeOperation;
        } else if (isFilterEffect(effect)) {
            // drop-shadow() is rendered via ctx.shadow* to avoid canvas
            // taint; remaining filters go through ctx.filter. Filter
            // lengths are applied in device space (unaffected by the
            // context transform — verified in Chromium), so blur radii
            // must be scaled like the shadow metrics below.
            this.ctx.filter = scaleFilterBlur(effect.safeFilterString, this.scale) || 'none';

            if (effect.shadow) {
                this.ctx.shadowOffsetX = effect.shadow.offsetX * this.scale;
                this.ctx.shadowOffsetY = effect.shadow.offsetY * this.scale;
                this.ctx.shadowBlur = effect.shadow.blur * this.scale;
                this.ctx.shadowColor = effect.shadow.color;
            }
        }
    }

    /** Release the active batch, including partially applied effects. */
    private popEffect(): void {
        this.currentPath = undefined;
        this.activeCount = 0;
        if (this.saved) {
            this.saved = false;
            this.ctx.restore();
            return;
        }
        this.ctx.globalAlpha = 1;
        this.ctx.globalCompositeOperation = 'source-over';
        this.ctx.filter = 'none';
        this.ctx.shadowOffsetX = 0;
        this.ctx.shadowOffsetY = 0;
        this.ctx.shadowBlur = 0;
        this.ctx.shadowColor = 'rgba(0, 0, 0, 0)';
    }

    getActiveEffectCount(): number {
        return this.activeCount;
    }

    hasActiveEffects(): boolean {
        return this.activeCount > 0;
    }
}
