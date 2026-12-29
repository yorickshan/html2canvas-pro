import type { Color } from './color';
import type { RGBA4 } from './color-math';
import type { ColorInterpolation } from './functions/color-mix';
import type { LengthPercentage } from './length-percentage';

export const enum CSSImageType {
    URL,
    LINEAR_GRADIENT,
    RADIAL_GRADIENT,
    REPEATING_LINEAR_GRADIENT,
    REPEATING_RADIAL_GRADIENT,
    CONIC_GRADIENT,
    REPEATING_CONIC_GRADIENT,
    NONE
}

export const isLinearGradient = (background: ICSSImage): background is CSSLinearGradientImage => {
    return background.type === CSSImageType.LINEAR_GRADIENT;
};

export const isRadialGradient = (background: ICSSImage): background is CSSRadialGradientImage => {
    return background.type === CSSImageType.RADIAL_GRADIENT;
};

export const isRepeatingLinearGradient = (background: ICSSImage): background is CSSLinearGradientImage => {
    return background.type === CSSImageType.REPEATING_LINEAR_GRADIENT;
};

export const isRepeatingRadialGradient = (background: ICSSImage): background is CSSRadialGradientImage => {
    return background.type === CSSImageType.REPEATING_RADIAL_GRADIENT;
};

export const isConicGradient = (background: ICSSImage): background is CSSConicGradientImage => {
    return background.type === CSSImageType.CONIC_GRADIENT;
};

export const isRepeatingConicGradient = (background: ICSSImage): background is CSSConicGradientImage => {
    return background.type === CSSImageType.REPEATING_CONIC_GRADIENT;
};

export type CSSGradientImage = CSSLinearGradientImage | CSSRadialGradientImage | CSSConicGradientImage;

export const isGradient = (image: ICSSImage): image is CSSGradientImage =>
    isLinearGradient(image) ||
    isRepeatingLinearGradient(image) ||
    isRadialGradient(image) ||
    isRepeatingRadialGradient(image) ||
    isConicGradient(image) ||
    isRepeatingConicGradient(image);

export interface UnprocessedGradientColorStop {
    color: Color;
    stop: LengthPercentage | null;
    /** A standalone position between two colors controls the halfway point. */
    hint?: true;
    /** Keep OKLab coordinates through interpolation, including colors outside sRGB. */
    oklab?: RGBA4;
}

export interface GradientColorStop {
    color: Color;
    stop: number;
    /** A sample within a colour transition cannot end a CSS repeat. */
    sampled?: true;
}

export interface ICSSImage {
    type: CSSImageType;
}

export interface CSSURLImage extends ICSSImage {
    url: string;
    /** Source pixels per CSS pixel for a selected image-set() URL. */
    resolution?: number;
    type: CSSImageType.URL;
}

// interface ICSSGeneratedImage extends ICSSImage {}

export type GradientCorner = [LengthPercentage, LengthPercentage];

interface ICSSGradientImage extends ICSSImage {
    interpolation?: ColorInterpolation;
    stops: UnprocessedGradientColorStop[];
}

export interface CSSLinearGradientImage extends ICSSGradientImage {
    angle: number | GradientCorner;
    /** Endpoints of an explicit legacy gradient line, resolved against each tile. */
    line?: [GradientCorner, GradientCorner];
    type: CSSImageType.LINEAR_GRADIENT | CSSImageType.REPEATING_LINEAR_GRADIENT;
}

export const enum CSSRadialShape {
    CIRCLE,
    ELLIPSE
}

export const enum CSSRadialExtent {
    CLOSEST_SIDE,
    FARTHEST_SIDE,
    CLOSEST_CORNER,
    FARTHEST_CORNER
}

export type CSSRadialSize = CSSRadialExtent | LengthPercentage[];

export interface CSSRadialGradientImage extends ICSSGradientImage {
    type: CSSImageType.RADIAL_GRADIENT | CSSImageType.REPEATING_RADIAL_GRADIENT;
    shape: CSSRadialShape;
    size: CSSRadialSize;
    position: LengthPercentage[];
    /** Legacy gradients can move the centre while the radius changes. */
    startCircle?: { position: GradientCorner; radius: number };
}

/**
 * conic-gradient( [ from <angle> ]? [ at <position> ]?, <color-stop-list> )
 * `angle` is the `from` angle in radians, measured clockwise from 12 o'clock.
 */
export interface CSSConicGradientImage extends ICSSGradientImage {
    type: CSSImageType.CONIC_GRADIENT | CSSImageType.REPEATING_CONIC_GRADIENT;
    angle: number;
    position: LengthPercentage[];
}
