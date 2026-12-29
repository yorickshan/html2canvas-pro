import { IPropertyListDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { CSSValue, isIdentToken } from '../syntax/parser';
import { isWebKit } from '../../core/paint-model';
import { contained } from './contain';
import { Context } from '../../core/context';
export const enum OVERFLOW {
    VISIBLE = 0,
    HIDDEN = 1,
    SCROLL = 2,
    CLIP = 3,
    AUTO = 4
}

// The iframe bitmap already clips to the viewport. Blink and Gecko
// retain a separate root clip for paint containment. WebKit does not.
export const rootPaintClip = (style: CSSStyleDeclaration): boolean =>
    (style.contentVisibility === 'auto' || /paint|strict|content/.test(style.contain)) && !isWebKit();

export const bodyOverflowPropagates = (root: CSSStyleDeclaration, body: CSSStyleDeclaration): boolean =>
    root.overflowX === 'visible' &&
    (root.overflowY === 'visible' || (root.overflowY === 'clip' && isWebKit())) &&
    !contained(root) &&
    !contained(body);

export const overflow: IPropertyListDescriptor<OVERFLOW[]> = {
    name: 'overflow',
    initialValue: 'visible',
    prefix: false,
    type: PropertyDescriptorParsingType.LIST,
    parse: (_context: Context, tokens: CSSValue[]): OVERFLOW[] => {
        return tokens.filter(isIdentToken).map((overflow) => {
            switch (overflow.value) {
                case 'hidden':
                    return OVERFLOW.HIDDEN;
                case 'scroll':
                    return OVERFLOW.SCROLL;
                case 'clip':
                    return OVERFLOW.CLIP;
                case 'auto':
                    return OVERFLOW.AUTO;
                case 'visible':
                default:
                    return OVERFLOW.VISIBLE;
            }
        });
    }
};
