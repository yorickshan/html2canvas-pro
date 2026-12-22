import { IPropertyListDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { CSSValue, isIdentWithValue, isNumberToken, nonWhiteSpace } from '../syntax/parser';
import { TokenType } from '../syntax/tokenizer';
import { Context } from '../../core/context';
import { angle } from '../types/angle';

export type Rotate = number | null;

export const rotate: IPropertyListDescriptor<Rotate> = {
    name: 'rotate',
    initialValue: 'none',
    prefix: false,
    type: PropertyDescriptorParsingType.LIST,
    parse: (context: Context, tokens: CSSValue[]): Rotate => {
        const values = tokens.filter(nonWhiteSpace);
        const rotation = values.pop();
        if (!rotation) return null;
        // Only rotations around the z axis are 2D. Leave other axes in
        // browser layout instead of interpreting their angles as z rotations.
        let sign = 1;
        if (values.length === 3) {
            const [x, y, z] = values;
            if (
                !x ||
                !y ||
                !z ||
                !isNumberToken(x) ||
                !isNumberToken(y) ||
                !isNumberToken(z) ||
                x.number !== 0 ||
                y.number !== 0 ||
                z.number === 0
            )
                return null;
            sign = Math.sign(z.number);
        } else if (values.length && (values.length !== 1 || !isIdentWithValue(values[0]!, 'z'))) {
            return null;
        }
        if (isNumberToken(rotation) && rotation.number === 0) return 0;
        return rotation.type === TokenType.DIMENSION_TOKEN
            ? (sign * angle.parse(context, rotation) * 180) / Math.PI
            : null;
    }
};
