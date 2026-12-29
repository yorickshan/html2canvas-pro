import { IPropertyValueDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { at } from '../../core/util';
import { CSSValue } from '../syntax/parser';
import { TokenType } from '../syntax/tokenizer';
import { Context } from '../../core/context';
import { angle } from '../types/angle';
export type Matrix = [number, number, number, number, number, number];
export type Transform = Matrix | null;

export const transform: IPropertyValueDescriptor<Transform> = {
    name: 'transform',
    initialValue: 'none',
    prefix: true,
    type: PropertyDescriptorParsingType.VALUE,
    parse: (context: Context, token: CSSValue) => {
        if (token.type === TokenType.FUNCTION) {
            switch (token.name) {
                case 'matrix':
                case 'matrix3d':
                    return matrix(token.values, token.name === 'matrix3d');
                case 'rotate':
                    return rotate(context, token.values);
                default:
                    throw new Error(`Attempting to parse an unsupported transform function "${token.name}"`);
            }
        }

        return null;
    }
};

const matrix = (args: CSSValue[], is3D: boolean): Transform => {
    const size = is3D ? 16 : 6;
    const values = new Array<number>(size);
    let count = 0;
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (arg?.type === TokenType.NUMBER_TOKEN) {
            if (count === size) return null;
            values[count++] = arg.number;
        }
    }
    if (count !== size) return null;
    if (!is3D) return values as Matrix;

    // Project the column-major matrix onto the 2D components used by Canvas.
    return [at(values, 0), at(values, 1), at(values, 4), at(values, 5), at(values, 12), at(values, 13)];
};

const rotate = (context: Context, args: CSSValue[]): Transform => {
    if (args.length !== 1) {
        return null;
    }

    const arg = at(args, 0);
    let radians = 0;

    if (arg.type === TokenType.NUMBER_TOKEN && arg.number === 0) {
        radians = 0;
    } else if (arg.type === TokenType.DIMENSION_TOKEN) {
        radians = angle.parse(context, arg);
    } else {
        return null;
    }

    const cos = Math.cos(radians);
    const sin = Math.sin(radians);

    return [cos, sin, -sin, cos, 0, 0];
};
