import { keyword } from '../property-descriptor';

export const enum TEXT_DECORATION_STYLE {
    SOLID = 0,
    DOUBLE = 1,
    DOTTED = 2,
    DASHED = 3,
    WAVY = 4
}

export const textDecorationStyle = keyword<TEXT_DECORATION_STYLE>(
    'text-decoration-style',
    'solid',
    TEXT_DECORATION_STYLE.SOLID,
    {
        double: TEXT_DECORATION_STYLE.DOUBLE,
        dotted: TEXT_DECORATION_STYLE.DOTTED,
        dashed: TEXT_DECORATION_STYLE.DASHED,
        wavy: TEXT_DECORATION_STYLE.WAVY
    }
);
