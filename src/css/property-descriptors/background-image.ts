import { CSSImageType, ICSSImage, image, isSupportedImage } from '../types/image';
import { IPropertyListDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { CSSValue, nonFunctionArgSeparator } from '../syntax/parser';
import { Context } from '../../core/context';

export const backgroundImage: IPropertyListDescriptor<ICSSImage[]> = {
    name: 'background-image',
    initialValue: 'none',
    type: PropertyDescriptorParsingType.LIST,
    prefix: false,
    skipCache: true,
    parse: (context: Context, tokens: CSSValue[]) => {
        // Even a transparent layer occupies a slot in the position, size,
        // clip and blend-mode lists. Skip allocating for the default "none".
        if (tokens.length === 1 && !isSupportedImage(tokens[0]!)) return [];
        const layers: ICSSImage[] = [];
        for (const value of tokens) {
            if (!nonFunctionArgSeparator(value)) continue;
            layers.push(isSupportedImage(value) ? image.parse(context, value) : { type: CSSImageType.NONE });
        }
        return layers;
    }
};
