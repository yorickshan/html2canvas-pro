import { keyword } from '../property-descriptor';

export const enum OVERFLOW_WRAP {
    NORMAL = 'normal',
    BREAK_WORD = 'break-word'
}

export const overflowWrap = keyword<OVERFLOW_WRAP>('overflow-wrap', 'normal', OVERFLOW_WRAP.NORMAL, {
    anywhere: OVERFLOW_WRAP.BREAK_WORD,
    'break-word': OVERFLOW_WRAP.BREAK_WORD
});
