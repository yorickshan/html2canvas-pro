import { IPropertyListDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { CSSValue, isIdentToken, nonFunctionArgSeparator } from '../syntax/parser';
import { Context } from '../../core/context';
export const enum BACKGROUND_CLIP {
    BORDER_BOX = 0,
    PADDING_BOX = 1,
    CONTENT_BOX = 2,
    TEXT = 3
}

export type BackgroundClip = BACKGROUND_CLIP[];

// Extra clip values without a corresponding image layer have no effect.
export const hasTextBackgroundClip = (clips: BackgroundClip, images: number): boolean =>
    clips[0] === BACKGROUND_CLIP.TEXT ||
    (images > 1 && clips.some((clip, i) => clip === BACKGROUND_CLIP.TEXT && i < images));

export const backgroundClip: IPropertyListDescriptor<BackgroundClip> = {
    name: 'background-clip',
    initialValue: 'border-box',
    prefix: false,
    type: PropertyDescriptorParsingType.LIST,
    parse: (_context: Context, tokens: CSSValue[]): BackgroundClip => {
        return tokens.filter(nonFunctionArgSeparator).map((token) => {
            if (isIdentToken(token)) {
                switch (token.value) {
                    case 'padding-box':
                        return BACKGROUND_CLIP.PADDING_BOX;
                    case 'content-box':
                        return BACKGROUND_CLIP.CONTENT_BOX;
                    case 'text':
                        return BACKGROUND_CLIP.TEXT;
                }
            }
            return BACKGROUND_CLIP.BORDER_BOX;
        });
    }
};
