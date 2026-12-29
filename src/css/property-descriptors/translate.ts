import { IPropertyListDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { CSSValue, nonWhiteSpace } from '../syntax/parser';
import { parseOptionalCalcOrLength, LengthPercentage, ZERO_LENGTH } from '../types/length-percentage';
import { Context } from '../../core/context';

/**
 * CSS Transforms Level 2 independent `translate` property.
 * Computed values: `none`, `<length-percentage>`, `<length-percentage> <length-percentage>`
 * (a third z length may appear in computed values and is ignored — 2D renderer).
 * Percentages are resolved against the element bounds at paint time.
 */
export type TranslateValue = [LengthPercentage, LengthPercentage] | null;

export const translate: IPropertyListDescriptor<TranslateValue> = {
    name: 'translate',
    initialValue: 'none',
    prefix: false,
    type: PropertyDescriptorParsingType.LIST,
    parse: (_context: Context, tokens: CSSValue[]): TranslateValue => {
        // Leave the computed translation in layout if either axis cannot
        // be evaluated. Replacing that axis with zero moves the entire box.
        let x: LengthPercentage | undefined;
        for (const token of tokens) {
            if (!nonWhiteSpace(token)) continue;
            const value = parseOptionalCalcOrLength(token);
            if (!value) return null;
            if (x) return [x, value];
            x = value;
        }
        return x ? [x, ZERO_LENGTH] : null;
    }
};
