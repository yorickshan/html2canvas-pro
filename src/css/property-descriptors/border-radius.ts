import { IPropertyListDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { CSSValue, nonWhiteSpace } from '../syntax/parser';
import {
    LengthPercentageTuple,
    parseLengthPercentageTuple,
    parseOptionalCalcOrLength,
    ZERO_LENGTH
} from '../types/length-percentage';
import { Context } from '../../core/context';
export type BorderRadius = LengthPercentageTuple;

const borderRadiusForSide = (side: string): IPropertyListDescriptor<BorderRadius> => ({
    name: `border-${side}-radius`,
    initialValue: '0 0',
    prefix: false,
    type: PropertyDescriptorParsingType.LIST,
    parse: (_context: Context, tokens: CSSValue[]): BorderRadius =>
        parseLengthPercentageTuple(
            tokens.filter(nonWhiteSpace).map((token) => parseOptionalCalcOrLength(token) ?? ZERO_LENGTH)
        )
});

export const borderTopLeftRadius: IPropertyListDescriptor<BorderRadius> = borderRadiusForSide('top-left');
export const borderTopRightRadius: IPropertyListDescriptor<BorderRadius> = borderRadiusForSide('top-right');
export const borderBottomRightRadius: IPropertyListDescriptor<BorderRadius> = borderRadiusForSide('bottom-right');
export const borderBottomLeftRadius: IPropertyListDescriptor<BorderRadius> = borderRadiusForSide('bottom-left');
