import { IPropertyValueDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { CSSValue, isIdentToken, isDimensionToken } from '../syntax/parser';
import { LengthPercentage, parseOptionalCalcOrLength } from '../types/length-percentage';
import { Context } from '../../core/context';

export type TextDecorationThickness = number | 'auto' | 'from-font';

export const textDecorationThickness: IPropertyValueDescriptor<TextDecorationThickness | LengthPercentage> = {
    name: 'text-decoration-thickness',
    initialValue: 'auto',
    prefix: false,
    type: PropertyDescriptorParsingType.VALUE,
    parse: (_context: Context, token: CSSValue) => {
        if (isIdentToken(token) && token.value === 'from-font') return 'from-font';
        if (isDimensionToken(token)) return token.number;
        return parseOptionalCalcOrLength(token) ?? 'auto';
    }
};
