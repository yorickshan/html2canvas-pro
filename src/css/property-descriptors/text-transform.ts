import { IPropertyIdentValueDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { Context } from '../../core/context';
export const enum TEXT_TRANSFORM {
    NONE = 0,
    LOWERCASE = 1,
    UPPERCASE = 2,
    CAPITALIZE = 3
}

export const textTransform: IPropertyIdentValueDescriptor<TEXT_TRANSFORM> = {
    name: 'text-transform',
    initialValue: 'none',
    prefix: false,
    type: PropertyDescriptorParsingType.IDENT_VALUE,
    parse: (_context: Context, textTransform: string) => {
        // Casing can be combined with full-width and full-size-kana.
        switch (textTransform.split(' ', 1)[0]) {
            case 'uppercase':
                return TEXT_TRANSFORM.UPPERCASE;
            case 'lowercase':
                return TEXT_TRANSFORM.LOWERCASE;
            case 'capitalize':
                return TEXT_TRANSFORM.CAPITALIZE;
        }

        return TEXT_TRANSFORM.NONE;
    }
};

export const textSecurity: IPropertyIdentValueDescriptor<string> = {
    name: '-webkit-text-security',
    initialValue: 'none',
    prefix: true,
    type: PropertyDescriptorParsingType.IDENT_VALUE,
    parse: (_context, value) => {
        switch (value) {
            case 'disc':
                return '•';
            case 'circle':
                return '◦';
            case 'square':
                return '■';
            default:
                return '';
        }
    }
};
