import { keyword } from '../property-descriptor';

export const enum TEXT_OVERFLOW {
    CLIP = 0,
    ELLIPSIS = 1
}

export const textOverflow = keyword<TEXT_OVERFLOW>('text-overflow', 'clip', TEXT_OVERFLOW.CLIP, {
    'clip ellipsis': TEXT_OVERFLOW.ELLIPSIS,
    'ellipsis ellipsis': TEXT_OVERFLOW.ELLIPSIS,
    ellipsis: TEXT_OVERFLOW.ELLIPSIS
});
