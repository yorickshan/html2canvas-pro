import { keyword } from '../property-descriptor';

export const enum FLOAT {
    NONE = 0,
    LEFT = 1,
    RIGHT = 2,
    INLINE_START = 3,
    INLINE_END = 4
}

export const float = keyword<FLOAT>('float', 'none', FLOAT.NONE, {
    left: FLOAT.LEFT,
    right: FLOAT.RIGHT,
    'inline-start': FLOAT.INLINE_START,
    'inline-end': FLOAT.INLINE_END
});
