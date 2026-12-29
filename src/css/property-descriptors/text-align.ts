import { keyword } from '../property-descriptor';

export const enum TEXT_ALIGN {
    LEFT = 0,
    CENTER = 1,
    RIGHT = 2,
    START = 3,
    END = 4,
    // An explicitly justified control line after resolving text-align-last.
    JUSTIFY = 5
}

export const textAlign = keyword<TEXT_ALIGN>('text-align', 'left', TEXT_ALIGN.LEFT, {
    start: TEXT_ALIGN.START,
    end: TEXT_ALIGN.END,
    right: TEXT_ALIGN.RIGHT,
    center: TEXT_ALIGN.CENTER,
    justify: TEXT_ALIGN.CENTER
});
