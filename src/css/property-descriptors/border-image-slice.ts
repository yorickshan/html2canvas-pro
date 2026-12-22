import { IPropertyListDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { expandBorderSides } from './border-image-width';
import { CSSValue, isIdentToken } from '../syntax/parser';
import { TokenType } from '../syntax/tokenizer';
import { Context } from '../../core/context';

type SliceUnit = 'number' | 'percent';

export interface BorderImageSlice {
    top: number;
    right: number;
    bottom: number;
    left: number;
    fill: boolean;
    unit: SliceUnit;
    // A single unit covers most declarations. Only mixed shorthands need one per side.
    units?: [SliceUnit, SliceUnit, SliceUnit, SliceUnit];
}

export const borderImageSlice: IPropertyListDescriptor<BorderImageSlice> = {
    name: 'border-image-slice',
    initialValue: '100%',
    prefix: false,
    type: PropertyDescriptorParsingType.LIST,
    parse: (_context: Context, tokens: CSSValue[]): BorderImageSlice => {
        const values: number[] = [];
        const units: SliceUnit[] = [];
        let fill = false;
        for (const token of tokens) {
            if (isIdentToken(token) && token.value === 'fill') fill = true;
            if (token.type === TokenType.NUMBER_TOKEN || token.type === TokenType.PERCENTAGE_TOKEN) {
                values.push(token.number);
                units.push(token.type === TokenType.NUMBER_TOKEN ? 'number' : 'percent');
            }
        }
        const [top, right, bottom, left] = expandBorderSides(values.length ? values : [100]);
        const unit = units[0] ?? 'percent';
        const slice: BorderImageSlice = { top, right, bottom, left, fill, unit };
        if (units.some((u) => u !== unit)) slice.units = expandBorderSides(units);
        return slice;
    }
};
