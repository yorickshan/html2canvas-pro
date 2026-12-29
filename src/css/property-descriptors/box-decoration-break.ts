import { keyword } from '../property-descriptor';

export const enum BOX_DECORATION_BREAK {
    SLICE = 0,
    CLONE = 1
}

export const boxDecorationBreak = keyword<BOX_DECORATION_BREAK>(
    'box-decoration-break',
    'slice',
    BOX_DECORATION_BREAK.SLICE,
    {
        clone: BOX_DECORATION_BREAK.CLONE
    }
);
