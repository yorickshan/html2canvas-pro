import { keyword } from '../property-descriptor';

export const enum VISIBILITY {
    VISIBLE = 0,
    HIDDEN = 1,
    COLLAPSE = 2
}

export const visibility = keyword<VISIBILITY>('visibility', 'none', VISIBILITY.VISIBLE, {
    hidden: VISIBILITY.HIDDEN,
    collapse: VISIBILITY.COLLAPSE
});
