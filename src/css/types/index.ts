import { at } from '../../core/util';

export type CSSTypes = 'angle' | 'color' | 'image' | 'length' | 'length-percentage' | 'time';

// CSS uses the same clockwise expansion for sides and corner radii.
export const expandBorderSides = <T>(values: T[]): [T, T, T, T] => {
    const first = at(values, 0);
    const second = values[1] ?? first;
    return [first, second, values[2] ?? first, values[3] ?? second];
};
