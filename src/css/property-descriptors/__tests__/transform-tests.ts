import { transform } from '../transform';
import { Parser } from '../../syntax/parser';
import { deepStrictEqual, throws } from 'assert';
import { Context } from '../../../core/context';
const parseValue = (value: string) => transform.parse({} as Context, Parser.parseValue(value));

describe('property-descriptors', () => {
    describe('transform', () => {
        it('none', () => deepStrictEqual(parseValue('none'), null));
        it.each(['constructor', 'toString', '__proto__', 'valueOf', 'future-transform'])(
            'rejects unsupported %s()',
            (name) => throws(() => parseValue(`${name}(1)`), /unsupported transform function/)
        );
        it('matrix(1.0, 2.0, 3.0, 4.0, 5.0, 6.0)', () =>
            deepStrictEqual(parseValue('matrix(1.0, 2.0, 3.0, 4.0, 5.0, 6.0)'), [1, 2, 3, 4, 5, 6]));
        it('matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)', () =>
            deepStrictEqual(
                parseValue('matrix3d(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1)'),
                [1, 0, 0, 1, 0, 0]
            ));
        it('preserves the projected 2D components and translation in column order', () =>
            deepStrictEqual(parseValue('matrix3d(1,2,0,0,3,4,0,0,0,0,1,0,-7,8,0,1)'), [1, 2, 3, 4, -7, 8]));
        it.each(['matrix(1,2,3,4,5)', 'matrix(1,2,3,4,5,6,7)', 'matrix3d(1,2,3,4,5,6)', 'rotate()'])(
            'ignores malformed %s',
            (value) => deepStrictEqual(parseValue(value), null)
        );
        it('accepts a unitless zero angle', () => deepStrictEqual(parseValue('rotate(0)'), [1, 0, -0, 1, 0, 0]));
    });
});
