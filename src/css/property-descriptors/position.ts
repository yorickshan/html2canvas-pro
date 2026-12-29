import { keyword } from '../property-descriptor';

export const enum POSITION {
    STATIC = 0,
    RELATIVE = 1,
    ABSOLUTE = 2,
    FIXED = 3,
    STICKY = 4
}

export const position = keyword<POSITION>('position', 'static', POSITION.STATIC, {
    relative: POSITION.RELATIVE,
    absolute: POSITION.ABSOLUTE,
    fixed: POSITION.FIXED,
    sticky: POSITION.STICKY
});
