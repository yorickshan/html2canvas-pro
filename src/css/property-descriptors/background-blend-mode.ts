import { IPropertyListDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { CSSValue, isIdentToken } from '../syntax/parser';
import { Context } from '../../core/context';
import { type BlendMode, isBlendMode } from './mix-blend-mode';

export { MIX_BLEND_MODE } from './mix-blend-mode';
export type BackgroundBlendMode = BlendMode[];

export const backgroundBlendMode: IPropertyListDescriptor<BackgroundBlendMode> = {
    name: 'background-blend-mode',
    initialValue: 'normal',
    prefix: false,
    type: PropertyDescriptorParsingType.LIST,
    parse: (_context: Context, tokens: CSSValue[]): BackgroundBlendMode => {
        const modes: BackgroundBlendMode = [];
        for (const token of tokens) {
            if (isIdentToken(token) && isBlendMode(token.value)) modes.push(token.value);
        }

        return modes.length > 0 ? modes : ['normal'];
    }
};
