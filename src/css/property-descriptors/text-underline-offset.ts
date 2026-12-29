import { IPropertyValueDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { CSSValue, isDimensionToken } from '../syntax/parser';
import { LengthPercentage, parseOptionalCalcOrLength } from '../types/length-percentage';
import { Context } from '../../core/context';

export type TextUnderlineOffset = number | 'auto';

export const textUnderlineOffset: IPropertyValueDescriptor<TextUnderlineOffset | LengthPercentage> = {
    name: 'text-underline-offset',
    initialValue: 'auto',
    prefix: false,
    type: PropertyDescriptorParsingType.VALUE,
    parse: (_context: Context, token: CSSValue) => {
        if (isDimensionToken(token)) return token.number;
        return parseOptionalCalcOrLength(token) ?? 'auto';
    }
};
