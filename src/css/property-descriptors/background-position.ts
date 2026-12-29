import { PropertyDescriptorParsingType, IPropertyListDescriptor } from '../property-descriptor';
import { CSSValue, parseFunctionArgs } from '../syntax/parser';
import { LengthPercentageTuple, parsePosition } from '../types/length-percentage';
import { Context } from '../../core/context';

export type BackgroundPosition = BackgroundImagePosition[];

export type BackgroundImagePosition = LengthPercentageTuple;

export const parsePositionLayers = (_context: Context, tokens: CSSValue[]): BackgroundPosition =>
    parseFunctionArgs(tokens).map(parsePosition);

export const backgroundPosition: IPropertyListDescriptor<BackgroundPosition> = {
    name: 'background-position',
    initialValue: '0% 0%',
    type: PropertyDescriptorParsingType.LIST,
    prefix: false,
    parse: parsePositionLayers
};
