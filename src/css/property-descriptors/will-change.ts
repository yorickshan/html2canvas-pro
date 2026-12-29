import { IPropertyListDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { CSSValue, isIdentToken } from '../syntax/parser';
import { Context } from '../../core/context';

export const enum WILL_CHANGE {
    AUTO = 0,
    /** Any paint-affecting hint: the element creates a stacking context. */
    STACKING = 1,
    /** Creates both a stacking context and a containing block for positioned descendants. */
    CONTAINING_BLOCK = 2
}

// Positioning depends on the hint itself. For example, opacity isolates
// paint but leaves fixed descendants attached to the viewport.
const CONTAINING_BLOCK_HINTS = new Set([
    'transform',
    'transform-style',
    'translate',
    'rotate',
    'scale',
    'filter',
    'backdrop-filter',
    'perspective',
    'contain'
]);

const STACKING_HINTS = new Set([
    'opacity',
    'mix-blend-mode',
    'isolation',
    'clip-path',
    'mask',
    'mask-image',
    'mask-border',
    'offset-path',
    'offset-distance',
    'offset-rotate',
    'top',
    'left',
    'bottom',
    'right',
    'z-index'
]);

export const willChange: IPropertyListDescriptor<WILL_CHANGE> = {
    name: 'will-change',
    initialValue: 'auto',
    prefix: false,
    type: PropertyDescriptorParsingType.LIST,
    parse: (_context: Context, tokens: CSSValue[]): WILL_CHANGE => {
        let result = WILL_CHANGE.AUTO;
        for (const token of tokens) {
            if (!isIdentToken(token)) continue;
            if (CONTAINING_BLOCK_HINTS.has(token.value)) return WILL_CHANGE.CONTAINING_BLOCK;
            if (STACKING_HINTS.has(token.value)) result = WILL_CHANGE.STACKING;
        }
        return result;
    }
};
