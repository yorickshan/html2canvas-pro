import { RenderConfigurations } from './canvas-renderer';
import { releaseSurface } from './filter-surface';
import { createForeignObjectSVG, loadSerializedSVG } from '../../core/features';
import { asString } from '../../css/types/color-utilities';
import { Context } from '../../core/context';
import { throwIfAborted, waitWithAbort } from '../../core/abort-helper';

export class ForeignObjectRenderer {
    canvas: HTMLCanvasElement;
    ctx: CanvasRenderingContext2D;
    options: RenderConfigurations;
    private readonly context: Context;

    constructor(context: Context, options: RenderConfigurations) {
        this.context = context;
        this.options = options;
        this.canvas = options.canvas ? options.canvas : context.resourceDocument.createElement('canvas');
        const ctx = this.canvas.getContext('2d');
        if (!ctx) {
            throw new Error('Failed to get 2D rendering context from canvas');
        }
        this.ctx = ctx;
        if (!options.canvas) {
            this.canvas.width = Math.floor(options.width * options.scale);
            this.canvas.height = Math.floor(options.height * options.scale);
            this.canvas.style.width = `${options.width}px`;
            this.canvas.style.height = `${options.height}px`;
        }
        this.context.logger.debug(
            `EXPERIMENTAL ForeignObject renderer initialized (${options.width}x${options.height} at ${options.x},${options.y}) with scale ${options.scale}`
        );
    }

    async render(element: HTMLElement): Promise<HTMLCanvasElement> {
        const { x, y, width, height, scale, signal, backgroundColor } = this.options;
        try {
            throwIfAborted(signal);
            // Inside the SVG, the element is its own root. Apply only the
            // crop relative to that root and keep enough layout space for it.
            const parent = element.parentNode;
            const next = element.nextSibling;
            const inline = element.getAttribute('style');
            let image: Promise<HTMLImageElement>;
            try {
                element.style.setProperty('margin', '0px', 'important');
                element.style.setProperty('inset', 'auto', 'important');
                const svg = createForeignObjectSVG(width, height, -x, -y, element);
                const foreignObject = svg.firstElementChild!;
                foreignObject.setAttribute('width', String(Math.max(width, width + x)));
                foreignObject.setAttribute('height', String(Math.max(height, height + y)));
                image = loadSerializedSVG(svg);
            } finally {
                // Serialization is synchronous. Leave a retained clone in
                // its original place, including style priorities and order.
                if (inline === null) element.removeAttribute('style');
                else element.setAttribute('style', inline);
                if (parent && element.parentNode !== parent) parent.insertBefore(element, next);
            }
            const img = await waitWithAbort(image, signal);
            throwIfAborted(signal);
            this.ctx.save();
            try {
                this.ctx.scale(scale, scale);
                if (backgroundColor) {
                    this.ctx.fillStyle = asString(backgroundColor);
                    this.ctx.fillRect(0, 0, width, height);
                }
                this.ctx.drawImage(img, 0, 0, width, height);
            } finally {
                this.ctx.restore();
            }
            return this.canvas;
        } catch (error) {
            if (!this.options.canvas) releaseSurface(this.canvas);
            throw error;
        }
    }
}
