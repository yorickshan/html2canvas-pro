import { ElementContainer, ElementContainerOptions, hasListMarker } from '../element-container';
import { FEATURES } from '../../core/features';
import { LIST_STYLE_POSITION } from '../../css/property-descriptors/list-style-position';
import { Context } from '../../core/context';
import { hasListValue } from '../list-item-counter';
export class LIElementContainer extends ElementContainer {
    readonly value: number;
    readonly hasValue: boolean;

    constructor(context: Context, element: HTMLLIElement, options: ElementContainerOptions = {}) {
        super(context, element, options);
        // Some engines lay out a standalone list item with an inside
        // marker even though its computed position is outside. Blink
        // exposes this inline box as auto instead of a used width.
        if (
            this.styles.listStylePosition === LIST_STYLE_POSITION.OUTSIDE &&
            hasListMarker(this) &&
            !element.closest('ol,ul')
        ) {
            const model = FEATURES.CSS_PAINT_MODEL;
            if (
                (model === 'blink' && context.config.window.getComputedStyle(element, '::marker').width === 'auto') ||
                (model === 'webkit' && FEATURES.WEBKIT_MARKERS.standaloneInside)
            )
                this.styles.listStylePosition = LIST_STYLE_POSITION.INSIDE;
        }
        this.value = element.value;
        this.hasValue = hasListValue(element);
    }
}
