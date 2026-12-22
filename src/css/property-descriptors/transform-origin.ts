import { IPropertyListDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { CSSValue } from '../syntax/parser';
import { LengthPercentage, parsePosition } from '../types/length-percentage';
import { Context } from '../../core/context';

export type TransformOrigin = [LengthPercentage, LengthPercentage];

export const transformOrigin: IPropertyListDescriptor<TransformOrigin> = {
    name: 'transform-origin',
    initialValue: '50% 50%',
    prefix: true,
    type: PropertyDescriptorParsingType.LIST,
    parse: (_context: Context, tokens: CSSValue[]) => parsePosition(tokens)
};
