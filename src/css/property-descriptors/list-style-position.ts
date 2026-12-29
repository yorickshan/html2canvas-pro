import { keyword } from '../property-descriptor';

export const enum LIST_STYLE_POSITION {
    INSIDE = 0,
    OUTSIDE = 1
}

export const listStylePosition = keyword<LIST_STYLE_POSITION>(
    'list-style-position',
    'outside',
    LIST_STYLE_POSITION.OUTSIDE,
    {
        inside: LIST_STYLE_POSITION.INSIDE
    }
);
