import { PropertyDescriptorParsingType, IPropertyListDescriptor } from '../property-descriptor';
import { CSSValue } from '../syntax/parser';
import { LengthPercentage, parsePosition } from '../types/length-percentage';
import { Context } from '../../core/context';

export type ObjectPosition = [LengthPercentage, LengthPercentage];

export const objectPosition: IPropertyListDescriptor<ObjectPosition> = {
    name: 'object-position',
    initialValue: '50% 50%',
    prefix: false,
    type: PropertyDescriptorParsingType.LIST,
    parse: (_context: Context, tokens: CSSValue[]): ObjectPosition => parsePosition(tokens)
};
