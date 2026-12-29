import { IPropertyIdentValueDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { Context } from '../../core/context';

export const MIX_BLEND_MODE = {
    NORMAL: 'normal',
    MULTIPLY: 'multiply',
    SCREEN: 'screen',
    OVERLAY: 'overlay',
    DARKEN: 'darken',
    LIGHTEN: 'lighten',
    COLOR_DODGE: 'color-dodge',
    COLOR_BURN: 'color-burn',
    HARD_LIGHT: 'hard-light',
    SOFT_LIGHT: 'soft-light',
    DIFFERENCE: 'difference',
    EXCLUSION: 'exclusion',
    HUE: 'hue',
    SATURATION: 'saturation',
    COLOR: 'color',
    LUMINOSITY: 'luminosity'
} as const;

export type BlendMode = (typeof MIX_BLEND_MODE)[keyof typeof MIX_BLEND_MODE];
// plus-lighter is a compositing operator, valid only on mix-blend-mode.
export type MixBlendMode = BlendMode | 'plus-lighter';

const VALID_VALUES = /* @__PURE__ */ new Set<string>(/* @__PURE__ */ Object.values(MIX_BLEND_MODE));
export const isBlendMode = (value: string): value is BlendMode => VALID_VALUES.has(value);

export const mixBlendMode: IPropertyIdentValueDescriptor<MixBlendMode> = {
    name: 'mix-blend-mode',
    initialValue: 'normal',
    type: PropertyDescriptorParsingType.IDENT_VALUE,
    prefix: false,
    parse: (_context: Context, token: string): MixBlendMode => {
        return token === 'plus-lighter' || isBlendMode(token) ? token : MIX_BLEND_MODE.NORMAL;
    }
};
