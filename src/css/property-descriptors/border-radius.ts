import { IPropertyListDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { CSSValue } from '../syntax/parser';
import { getAbsoluteValue, LengthPercentageTuple, parseLengthPercentageTuple } from '../types/length-percentage';
import { Context } from '../../core/context';
export type BorderRadius = LengthPercentageTuple;

// A computed calc() can become negative only after percentages resolve.
// Clamp radii here so ordinary translations can retain negative lengths.
export const resolveRadius = ([x, y = x]: BorderRadius, width: number, height: number): [number, number] => [
    Math.max(0, getAbsoluteValue(x, width)),
    Math.max(0, getAbsoluteValue(y, height))
];

/* @__NO_SIDE_EFFECTS__ */
const borderRadiusForSide = (side: string): IPropertyListDescriptor<BorderRadius> => ({
    name: `border-${side}-radius`,
    initialValue: '0 0',
    prefix: false,
    type: PropertyDescriptorParsingType.LIST,
    parse: (_context: Context, tokens: CSSValue[]): BorderRadius => parseLengthPercentageTuple(tokens)
});

export const borderTopLeftRadius: IPropertyListDescriptor<BorderRadius> = borderRadiusForSide('top-left');
export const borderTopRightRadius: IPropertyListDescriptor<BorderRadius> = borderRadiusForSide('top-right');
export const borderBottomRightRadius: IPropertyListDescriptor<BorderRadius> = borderRadiusForSide('bottom-right');
export const borderBottomLeftRadius: IPropertyListDescriptor<BorderRadius> = borderRadiusForSide('bottom-left');
