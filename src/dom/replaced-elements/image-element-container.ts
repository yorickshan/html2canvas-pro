import { ElementContainer, ElementContainerOptions } from '../element-container';
import { displayedImage } from '../responsive-images';
import { recordImagePolicy } from '../../core/cache-storage';
import { Context } from '../../core/context';

export class ImageElementContainer extends ElementContainer {
    src: string;
    intrinsicWidth: number;
    intrinsicHeight: number;
    readonly missing: boolean;

    constructor(
        context: Context,
        img: HTMLImageElement | HTMLObjectElement | HTMLEmbedElement,
        options: ElementContainerOptions = {}
    ) {
        super(context, img, options);
        if ('naturalWidth' in img) {
            const bitmap = displayedImage(context, img);
            this.src = bitmap.currentSrc || img.src;
            this.intrinsicWidth = bitmap.naturalWidth;
            this.intrinsicHeight = bitmap.naturalHeight;
            // A cache error says nothing about what the page displayed.
            this.missing = img.complete && !this.intrinsicWidth && !this.intrinsicHeight && !img.alt;
        } else {
            this.src = 'data' in img ? img.data : img.src;
            // Use the decoded dimensions in the replaced-image painter.
            this.intrinsicWidth = this.intrinsicHeight = 0;
            this.missing = false;
        }
        if (this.src && this.styles.isVisible()) {
            if ('naturalWidth' in img) recordImagePolicy(context, this.src, img);
            this.context.cache.addImage(this.src);
        }
    }
}
