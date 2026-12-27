import { IPropertyListDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { CSSValue, isIdentToken, parseFunctionArgs } from '../syntax/parser';
import { Context } from '../../core/context';
export type BackgroundRepeat = BACKGROUND_REPEAT[];

export const enum REPEAT_STYLE {
    REPEAT = 0,
    NO_REPEAT = 1,
    SPACE = 2,
    ROUND = 3
}

/**
 * The horizontal style takes the lower two bits, the vertical style the next two.
 * Only the pairs without `space` and `round` have a name.
 */
export const enum BACKGROUND_REPEAT {
    REPEAT = 0,
    REPEAT_Y = 1,
    REPEAT_X = 4,
    NO_REPEAT = 5
}

export const backgroundRepeat: IPropertyListDescriptor<BackgroundRepeat> = {
    name: 'background-repeat',
    initialValue: 'repeat',
    prefix: false,
    type: PropertyDescriptorParsingType.LIST,
    parse: (_context: Context, tokens: CSSValue[]): BackgroundRepeat => {
        return parseFunctionArgs(tokens)
            .map((values) =>
                values
                    .filter(isIdentToken)
                    .map((token) => token.value)
                    .join(' ')
            )
            .map(parseBackgroundRepeat);
    }
};

export const combineRepeat = (x: REPEAT_STYLE, y: REPEAT_STYLE): BACKGROUND_REPEAT => x | (y << 2);

export const splitRepeat = (repeat: BACKGROUND_REPEAT): [REPEAT_STYLE, REPEAT_STYLE] => [repeat & 3, repeat >> 2];

const parseBackgroundRepeat = (value: string): BACKGROUND_REPEAT => {
    if (value === 'repeat-x') return BACKGROUND_REPEAT.REPEAT_X;
    if (value === 'repeat-y') return BACKGROUND_REPEAT.REPEAT_Y;
    const [x, y = x] = value.split(' ').map(parseRepeatStyle);
    return combineRepeat(x!, y!);
};

const parseRepeatStyle = (value: string): REPEAT_STYLE => {
    switch (value) {
        case 'no-repeat':
            return REPEAT_STYLE.NO_REPEAT;
        case 'space':
            return REPEAT_STYLE.SPACE;
        case 'round':
            return REPEAT_STYLE.ROUND;
        default:
            return REPEAT_STYLE.REPEAT;
    }
};
