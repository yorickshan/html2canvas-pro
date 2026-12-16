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
            const restore = stripRootOffsets(element);
            let image: Promise<HTMLImageElement>;
            try {
                const svg = createForeignObjectSVG(width, height, -x, -y, element);
                const foreignObject = svg.firstElementChild!;
                foreignObject.setAttribute('width', String(Math.max(width, width + x)));
                foreignObject.setAttribute('height', String(Math.max(height, height + y)));
                image = loadSerializedSVG(svg);
            } finally {
                restore();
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

/**
 * Temporarily neutralize the root element's layout offsets for SVG
 * serialization. `top/right/bottom/left` reset to `auto` (inset values of
 * positioned elements are baked into the capture rect); margins to `0`.
 */
const ROOT_OFFSET_PROPERTIES = [
    'marginTop',
    'marginRight',
    'marginBottom',
    'marginLeft',
    'top',
    'right',
    'bottom',
    'left'
] as const;

const stripRootOffsets = (element: HTMLElement): (() => void) => {
    const style = element.style;
    const previous = ROOT_OFFSET_PROPERTIES.map((property) => [property, style[property]] as const);
    for (const property of ROOT_OFFSET_PROPERTIES) {
        style[property] = property.startsWith('margin') ? '0px' : 'auto';
    }
    return () => {
        for (const [property, value] of previous) {
            style[property] = value;
        }
    };
};
