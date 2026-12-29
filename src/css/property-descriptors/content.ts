import { TokenType } from '../syntax/tokenizer';
import { IPropertyListDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { CSSValue } from '../syntax/parser';
import { Context } from '../../core/context';

export type Content = CSSValue[];

export const content: IPropertyListDescriptor<Content> = {
    name: 'content',
    initialValue: 'none',
    type: PropertyDescriptorParsingType.LIST,
    prefix: false,
    parse: (_context: Context, tokens: CSSValue[]) => {
        if (tokens.length === 0) {
            return [];
        }

        const first = tokens[0];

        if (first && first.type === TokenType.IDENT_TOKEN && first.value === 'none') {
            return [];
        }

        // A top-level slash introduces the non-visual alternative. Slashes
        // in strings, URLs and function arguments are part of those tokens.
        const separator = tokens.findIndex((token) => token.type === TokenType.DELIM_TOKEN && token.value === '/');
        return separator < 0 ? tokens : tokens.slice(0, separator);
    }
};
