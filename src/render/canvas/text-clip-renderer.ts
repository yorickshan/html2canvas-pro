import type { CanvasLanguage } from '../../css/grouped/font-styles';
import { Context } from '../../core/context';
import { throwIfAborted } from '../../core/abort-helper';
import { CSSParsedDeclaration } from '../../css';
import { Bounds } from '../../css/layout/bounds';
import { BACKGROUND_CLIP } from '../../css/property-descriptors/background-clip';
import { POSITION } from '../../css/property-descriptors/position';
import { asString, isTransparent } from '../../css/types/color-utilities';
import { ElementContainer } from '../../dom/element-container';
import { EffectTarget, isClipEffect, isClipPathEffect, isTransformEffect } from '../effects';
import { applyTransform } from '../element-transform';
import { ElementPaint } from '../stacking-context';
import { BackgroundRenderer } from './background-renderer';
import { shadowSpace } from './box-shadow-transform';
import { beginOverflowStrip, createCanvasPath } from './canvas-path';
import { FilterSurfaceError, releaseSurface } from './filter-surface';
import {
    cropSurface,
    MAX_SURFACE_PIXELS,
    MAX_SURFACE_SIDE,
    releaseImageSample,
    reserveSurface,
    SurfaceBudget
} from './surface-bounds';
import { TextRenderer } from './text-renderer';

export interface TextClipRendererDependencies {
    ctx: CanvasRenderingContext2D;
    context: Context;
    scale: number;
    signal?: AbortSignal;
    imageSmoothingQuality?: ImageSmoothingQuality;
    languages?: CanvasLanguage;
    textOverflow?: 'auto' | 'clip';
}

interface Layer {
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
}

// Use the ordinary text renderer for shaping, stroke, decoration, emphasis,
// clamping and ellipsis. Only coverage matters here. The content pass paints
// actual text and its shadows above this background.
const drawMask = (
    renderer: TextRenderer,
    ctx: CanvasRenderingContext2D,
    container: ElementContainer,
    layerGrid: number
): void => {
    const styles = container.styles;
    if (container.textNodes.length && styles.isVisible()) {
        const ink = 0x000000ff;
        const mask = Object.assign(Object.create(styles) as CSSParsedDeclaration, {
            color: ink,
            webkitTextFillColor: ink,
            webkitTextStrokeColor: ink,
            textDecorationColor: ink,
            textEmphasisColor: ink,
            textShadow: []
        });
        renderer.renderTextNodes(container, mask);
    }

    // The text clip includes in-flow and floated descendants. Their own
    // backgrounds and out-of-flow subtrees are not part of the mask.
    for (const child of container.elements) {
        const position = child.styles.position;
        if (position === POSITION.ABSOLUTE || position === POSITION.FIXED) continue;
        const paint = new ElementPaint(child, null, layerGrid);
        ctx.save();
        try {
            for (const effect of paint.getEffects(EffectTarget.CONTENT)) {
                if (isTransformEffect(effect)) applyTransform(ctx, effect);
                if (isClipEffect(effect)) {
                    if (!effect.strip || !beginOverflowStrip(ctx, effect.strip)) createCanvasPath(ctx, effect.path);
                    ctx.clip();
                }
                if (isClipPathEffect(effect)) effect.applyClip(ctx);
            }
            drawMask(renderer, ctx, child, layerGrid);
        } finally {
            ctx.restore();
        }
    }
};

export class TextClipRenderer {
    constructor(private readonly deps: TextClipRendererDependencies) {}

    async render(paint: ElementPaint, budget: SurfaceBudget = { pixels: 0 }): Promise<void> {
        const { ctx } = this.deps;
        const { bounds, styles, textNodes, elements } = paint.container;
        if (bounds.width <= 0 || bounds.height <= 0) return;
        const mixed =
            styles.backgroundImage.length > 1 && styles.backgroundClip.some((clip) => clip !== BACKGROUND_CLIP.TEXT);
        if (!mixed && !textNodes.length && !elements.length) return;

        const space = shadowSpace(ctx.getTransform(), ctx.canvas.width, ctx.canvas.height);
        if (!space) return;
        const scale = Math.max(this.deps.scale, space.scale);
        const visible = cropSurface(bounds, space.viewport, 0, scale);
        const width = Math.round(visible.width * scale);
        const height = Math.round(visible.height * scale);
        if (!width || !height) return;

        // A clipped paragraph may span an entire tall page. Keep a single
        // tile live, including its mask and optional mixed background layer.
        releaseImageSample(budget);
        const available = Math.floor((MAX_SURFACE_PIXELS - budget.pixels) / 4);
        if (available < Math.min(4096, width * height))
            throw new FilterSurfaceError('Text clip surface budget exceeded');
        const stepX = Math.min(width, MAX_SURFACE_SIDE, available);
        const stepY = Math.min(height, MAX_SURFACE_SIDE, Math.floor(available / stepX));
        for (let y = 0; y < height; y += stepY) {
            for (let x = 0; x < width; x += stepX) {
                throwIfAborted(this.deps.signal);
                const w = Math.min(width - x, stepX);
                const h = Math.min(height - y, stepY);
                const region = new Bounds(visible.left + x / scale, visible.top + y / scale, w / scale, h / scale);
                const reserved = reserveSurface(budget, w, h);
                if (!reserved) throw new FilterSurfaceError('Text clip surface budget exceeded');
                try {
                    await this.renderTile(paint, region, w, h, scale, mixed, budget);
                } finally {
                    budget.pixels -= reserved;
                }
            }
        }
    }

    private async renderTile(
        paint: ElementPaint,
        region: Bounds,
        width: number,
        height: number,
        scale: number,
        mixed: boolean,
        budget: SurfaceBudget
    ): Promise<void> {
        const { ctx, context, textOverflow } = this.deps;
        const { container } = paint;
        const { styles } = container;
        const { left, top } = region;
        const layers: HTMLCanvasElement[] = [];
        const createLayer = (): Layer | null => {
            const canvas = (ctx.canvas.ownerDocument ?? context.resourceDocument).createElement('canvas');
            layers.push(canvas);
            canvas.width = width;
            canvas.height = height;
            const layer = canvas.getContext('2d');
            if (!layer) return null;
            layer.scale(scale, scale);
            layer.imageSmoothingEnabled = ctx.imageSmoothingEnabled;
            layer.imageSmoothingQuality = ctx.imageSmoothingQuality;
            return { canvas, ctx: layer };
        };
        const background = (layer: Layer) =>
            new BackgroundRenderer({
                ...layer,
                context,
                budget,
                options: {
                    width: region.width,
                    height: region.height,
                    scale,
                    signal: this.deps.signal,
                    imageSmoothingQuality: this.deps.imageSmoothingQuality
                }
            });
        try {
            const output = createLayer();
            const mask = output && createLayer();
            if (!output || !mask) return;
            mask.ctx.translate(-left, -top);
            drawMask(
                new TextRenderer({ ctx: mask.ctx, options: { scale, textOverflow, languages: this.deps.languages } }),
                mask.ctx,
                container,
                paint.layerGrid
            );

            // Accumulate every glyph first. Applying destination-in once per
            // fragment would erase all the other words. Device dimensions
            // divided by scale also avoid a second resize at fractional sizes.
            const clip = (layer: Layer): void => {
                layer.ctx.globalCompositeOperation = 'destination-in';
                layer.ctx.drawImage(mask.canvas, 0, 0, region.width, region.height);
            };
            const fill = (layer: Layer): void => {
                layer.ctx.fillStyle = asString(styles.backgroundColor);
                layer.ctx.fillRect(0, 0, region.width, region.height);
            };

            if (mixed) {
                const scratch = createLayer();
                if (!scratch) return;
                const images = background(scratch);
                output.ctx.translate(-left, -top);
                // Keep box-clipped layers intact and use the same glyph
                // coverage for each text-clipped image or colour.
                await background(output).paintBackground(container, paint.curves, true, async (index) => {
                    scratch.ctx.globalCompositeOperation = 'source-over';
                    scratch.ctx.clearRect(0, 0, region.width, region.height);
                    if (index === undefined) fill(scratch);
                    else {
                        scratch.ctx.save();
                        try {
                            scratch.ctx.translate(-left, -top);
                            await images.paintImageLayer(container, index);
                        } finally {
                            scratch.ctx.restore();
                        }
                    }
                    clip(scratch);
                    output.ctx.drawImage(scratch.canvas, left, top, region.width, region.height);
                });
            } else {
                if (!isTransparent(styles.backgroundColor)) fill(output);
                if (styles.backgroundImage.length) {
                    output.ctx.save();
                    try {
                        output.ctx.translate(-left, -top);
                        await background(output).renderBackgroundImage(container);
                    } finally {
                        output.ctx.restore();
                    }
                }
                clip(output);
            }
            throwIfAborted(this.deps.signal);
            ctx.drawImage(output.canvas, left, top, region.width, region.height);
        } finally {
            layers.forEach(releaseSurface);
        }
    }
}
