import { keyword } from '../property-descriptor';

export enum LINE_BREAK {
    NORMAL = 'normal',
    STRICT = 'strict'
}

export const lineBreak = keyword<LINE_BREAK>('line-break', 'normal', LINE_BREAK.NORMAL, {
    strict: LINE_BREAK.STRICT
});
