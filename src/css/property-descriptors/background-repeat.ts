import { IPropertyListDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { CSSValue, isIdentToken, parseFunctionArgs } from '../syntax/parser';
import { Context } from '../../core/context';

export const enum BACKGROUND_REPEAT {
    REPEAT = 0,
    NO_REPEAT = 1,
    REPEAT_X = 2,
    REPEAT_Y = 3
}

// The common modes map directly to Canvas. Space and round depend on
// the used tile size and must keep both axes until layout.
type Axis = 'repeat' | 'no-repeat' | 'round' | 'space';
export type RepeatStyle = BACKGROUND_REPEAT | readonly [Axis, Axis];
export type BackgroundRepeat = RepeatStyle[];

export const repeatAxes = (x: boolean, y: boolean): BACKGROUND_REPEAT =>
    x
        ? y
            ? BACKGROUND_REPEAT.REPEAT
            : BACKGROUND_REPEAT.REPEAT_X
        : y
          ? BACKGROUND_REPEAT.REPEAT_Y
          : BACKGROUND_REPEAT.NO_REPEAT;

const axis = (value?: string): Axis =>
    value === 'space' || value === 'round' || value === 'no-repeat' ? value : 'repeat';

const parseBackgroundRepeat = (values: CSSValue[]): RepeatStyle => {
    const [first, second] = values.filter(isIdentToken);
    if (first?.value === 'repeat-x') return BACKGROUND_REPEAT.REPEAT_X;
    if (first?.value === 'repeat-y') return BACKGROUND_REPEAT.REPEAT_Y;
    const x = axis(first?.value);
    const y = second ? axis(second.value) : x;
    if (x === 'round' || y === 'round' || x === 'space' || y === 'space') return [x, y];
    return repeatAxes(x === 'repeat', y === 'repeat');
};

export const parseRepeatLayers = (_context: Context, tokens: CSSValue[]): BackgroundRepeat =>
    parseFunctionArgs(tokens).map(parseBackgroundRepeat);

export const backgroundRepeat: IPropertyListDescriptor<BackgroundRepeat> = {
    name: 'background-repeat',
    initialValue: 'repeat',
    prefix: false,
    type: PropertyDescriptorParsingType.LIST,
    parse: parseRepeatLayers
};
