import { IPropertyIdentValueDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { Context } from '../../core/context';

// Containment on either html or body prevents propagation of the
// body's background and overflow to the viewport.
export const contained = (style: CSSStyleDeclaration): boolean =>
    (!!style.contain && style.contain !== 'none') ||
    style.contentVisibility === 'auto' ||
    style.contentVisibility === 'hidden' ||
    !!style.containerType?.includes('size');

export const enum CONTAIN {
    NONE = 0,
    /** `paint`, `layout`, `strict`, `content` or `size paint`-style combos. */
    PAINT_ISOLATION = 1
}

export const contain: IPropertyIdentValueDescriptor<CONTAIN> = {
    name: 'contain',
    initialValue: 'none',
    prefix: false,
    type: PropertyDescriptorParsingType.IDENT_VALUE,
    parse: (_context: Context, value: string): CONTAIN => {
        // The computed value can be a space-separated list (strict, content,
        // size paint, …). Layout and paint containment isolate the
        // element's painting into its own stacking context; `size` and
        // `style` alone do not. Layout/size effects are already correct in
        // the clone because the browser lays it out.
        return /\b(layout|paint|strict|content)\b/.test(value) ? CONTAIN.PAINT_ISOLATION : CONTAIN.NONE;
    }
};
