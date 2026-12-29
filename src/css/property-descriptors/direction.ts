import { keyword } from '../property-descriptor';

export const enum DIRECTION {
    LTR = 0,
    RTL = 1
}

export const direction = keyword<DIRECTION>('direction', 'ltr', DIRECTION.LTR, {
    rtl: DIRECTION.RTL
});
