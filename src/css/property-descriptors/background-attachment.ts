import { IPropertyListDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { isIdentToken } from '../syntax/parser';

export type BackgroundAttachment = 'scroll' | 'fixed' | 'local';

export const backgroundAttachment: IPropertyListDescriptor<BackgroundAttachment[]> = {
    name: 'background-attachment',
    initialValue: 'scroll',
    prefix: false,
    type: PropertyDescriptorParsingType.LIST,
    parse: (_context, tokens) =>
        tokens.filter(isIdentToken).map(({ value }) => (value === 'fixed' || value === 'local' ? value : 'scroll'))
};
