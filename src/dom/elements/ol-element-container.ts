import { ElementContainer, ElementContainerOptions } from '../element-container';
import { hasListStart } from '../list-item-counter';
import { Context } from '../../core/context';
export class OLElementContainer extends ElementContainer {
    readonly start: number;
    readonly reversed: boolean;
    // `element.start` is 1 when the attribute is missing, even for a reversed list,
    // which instead starts at its number of items.
    readonly hasStart: boolean;

    constructor(context: Context, element: HTMLOListElement, options: ElementContainerOptions = {}) {
        super(context, element, options);
        this.start = element.start;
        this.reversed = typeof element.reversed === 'boolean' && element.reversed === true;
        this.hasStart = hasListStart(element);
    }
}
