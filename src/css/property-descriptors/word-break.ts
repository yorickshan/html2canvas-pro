import { keyword } from '../property-descriptor';

export enum WORD_BREAK {
    NORMAL = 'normal',
    BREAK_ALL = 'break-all',
    KEEP_ALL = 'keep-all'
}

export const wordBreak = keyword<WORD_BREAK>('word-break', 'normal', WORD_BREAK.NORMAL, {
    'break-all': WORD_BREAK.BREAK_ALL,
    'keep-all': WORD_BREAK.KEEP_ALL
});
