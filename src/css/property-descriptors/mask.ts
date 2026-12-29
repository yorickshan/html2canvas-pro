import { IPropertyListDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { backgroundImage } from './background-image';
import { parsePositionLayers, type BackgroundPosition } from './background-position';
import { parseRepeatLayers, type BackgroundRepeat } from './background-repeat';
import { parseSizeLayers, type BackgroundSize } from './background-size';
import { isIdentToken } from '../syntax/parser';
import { BACKGROUND_CLIP } from './background-clip';
import { isBlink } from '../../core/paint-model';
import { ICSSImage, isSupportedImage } from '../types/image';

/**
 * CSS Masking (mask-image / mask-position / mask-repeat / mask-size).
 *
 * Value grammars are identical to their background counterparts, so the
 * background parsers are reused verbatim — including the addImage side
 * effect that requires `skipCache` on mask-image. -webkit-mask-* aliases
 * resolve to these properties in computed style.
 *
 * CSS compositing names map to the corresponding Canvas operations.
 */

export type MaskImage = ICSSImage[];
export type MaskPosition = BackgroundPosition;
export type MaskRepeat = BackgroundRepeat;
export type MaskSize = BackgroundSize;

export const maskImage: IPropertyListDescriptor<MaskImage> = {
    name: 'mask-image',
    initialValue: 'none',
    prefix: false,
    type: PropertyDescriptorParsingType.LIST,
    skipCache: true,
    parse: (context, tokens) => {
        // A list of literal "none" has no effect. An image-set with no
        // usable candidate is still a transparent mask layer.
        return tokens.some(isSupportedImage) ? backgroundImage.parse(context, tokens) : [];
    }
};

export const maskPosition: IPropertyListDescriptor<MaskPosition> = {
    name: 'mask-position',
    initialValue: '0%',
    prefix: false,
    type: PropertyDescriptorParsingType.LIST,
    parse: parsePositionLayers
};

export const maskRepeat: IPropertyListDescriptor<MaskRepeat> = {
    name: 'mask-repeat',
    initialValue: 'repeat',
    prefix: false,
    type: PropertyDescriptorParsingType.LIST,
    parse: parseRepeatLayers
};

export const maskSize: IPropertyListDescriptor<MaskSize> = {
    name: 'mask-size',
    initialValue: 'auto',
    prefix: false,
    type: PropertyDescriptorParsingType.LIST,
    parse: parseSizeLayers
};

// Ordinary images and gradients use their alpha for match-source.
// An SVG <mask> fragment would need its own mask-type resolution.
export type MaskMode = boolean[];

export const maskMode: IPropertyListDescriptor<MaskMode> = {
    name: 'mask-mode',
    initialValue: 'match-source',
    prefix: false,
    type: PropertyDescriptorParsingType.LIST,
    parse: (_, tokens) => tokens.filter(isIdentToken).map(({ value }) => value === 'luminance')
};

export type MaskComposite = GlobalCompositeOperation[];

export const maskComposite: IPropertyListDescriptor<MaskComposite> = {
    name: 'mask-composite',
    initialValue: 'add',
    prefix: false,
    type: PropertyDescriptorParsingType.LIST,
    parse: (_, tokens) =>
        tokens.filter(isIdentToken).map(({ value }): GlobalCompositeOperation => {
            switch (value) {
                case 'subtract':
                    return 'source-out';
                case 'intersect':
                    return 'source-in';
                case 'exclude':
                    return 'xor';
                // Computed -webkit-mask-composite can use Porter-Duff names.
                case 'source-out':
                case 'source-in':
                case 'destination-out':
                case 'destination-in':
                case 'xor':
                    return value;
                default:
                    return 'source-over';
            }
        })
};

export type MaskOrigin = BACKGROUND_CLIP[];
export type MaskClip = (BACKGROUND_CLIP | 'no-clip')[];

// For an HTML layout box stroke-box and view-box use the border box.
// Gecko applies fill-box to mask-clip but uses border-box for mask-origin.
const maskBox = (value: string, origin: boolean) => {
    switch (value) {
        case 'padding-box':
            return BACKGROUND_CLIP.PADDING_BOX;
        case 'content-box':
            return BACKGROUND_CLIP.CONTENT_BOX;
        case 'fill-box':
            if (!origin || isBlink()) return BACKGROUND_CLIP.CONTENT_BOX;
    }
    return BACKGROUND_CLIP.BORDER_BOX;
};

export const maskOrigin: IPropertyListDescriptor<MaskOrigin> = {
    name: 'mask-origin',
    initialValue: 'border-box',
    prefix: false,
    type: PropertyDescriptorParsingType.LIST,
    parse: (_, tokens) => tokens.filter(isIdentToken).map(({ value }) => maskBox(value, true))
};

export const maskClip: IPropertyListDescriptor<MaskClip> = {
    name: 'mask-clip',
    initialValue: 'border-box',
    prefix: false,
    type: PropertyDescriptorParsingType.LIST,
    parse: (_, tokens) =>
        tokens.filter(isIdentToken).map(({ value }) => (value === 'no-clip' ? 'no-clip' : maskBox(value, false)))
};
