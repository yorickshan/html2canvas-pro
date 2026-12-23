/**
 * Border Renderer
 *
 * Handles rendering of element borders including:
 * - Solid borders
 * - Double borders
 * - Dashed borders
 * - Dotted borders
 * - 3D borders (groove, ridge, inset, outset)
 */

import { Color } from '../../css/types/color';
import { at } from '../../core/util';
import { asString, pack } from '../../css/types/color-utilities';
import { rgb2rgbLinear, rgbLinear2xyz } from '../../css/types/color-spaces/srgb';
import { BoundCurves } from '../bound-curves';
import { BORDER_STYLE } from '../../css/property-descriptors/border-style';
import {
    parsePathForBorder,
    parsePathForBorderDoubleInner,
    parsePathForBorderDoubleOuter,
    parsePathForBorderInnerHalf,
    parsePathForBorderOuterHalf,
    parsePathForBorderStroke
} from '../border';
import { isBezierCurve, BezierCurve } from '../bezier-curve';
import { Vector } from '../vector';
import { Path } from '../path';

/**
 * Dependencies required for BorderRenderer
 */
export interface BorderRendererDependencies {
    ctx: CanvasRenderingContext2D;
}

/**
 * Path creation callbacks
 * The main CanvasRenderer retains path() and formatPath() methods,
 * so we inject them as callbacks to avoid duplication
 */
export interface PathCallbacks {
    path(paths: Path[]): void;
    formatPath(paths: Path[]): void;
}

/**
 * Border Renderer
 *
 * Specialized renderer for element borders.
 * Extracted from CanvasRenderer to improve code organization and maintainability.
 */
export class BorderRenderer {
    private readonly ctx: CanvasRenderingContext2D;
    private pathCallbacks: PathCallbacks;

    constructor(deps: BorderRendererDependencies, pathCallbacks: PathCallbacks) {
        this.ctx = deps.ctx;
        this.pathCallbacks = pathCallbacks;
    }

    /**
     * Render a solid border
     *
     * @param color - Border color
     * @param side - Border side (0=top, 1=right, 2=bottom, 3=left)
     * @param curvePoints - Border curve points
     */
    async renderSolidBorder(color: Color, side: number, curvePoints: BoundCurves): Promise<void> {
        this.pathCallbacks.path(parsePathForBorder(curvePoints, side));
        this.ctx.fillStyle = asString(color);
        this.ctx.fill();
    }

    /**
     * Render a double border
     * Falls back to solid border if width is too small
     *
     * @param color - Border color
     * @param width - Border width
     * @param side - Border side (0=top, 1=right, 2=bottom, 3=left)
     * @param curvePoints - Border curve points
     */
    async renderDoubleBorder(color: Color, width: number, side: number, curvePoints: BoundCurves): Promise<void> {
        if (width < 3) {
            await this.renderSolidBorder(color, side, curvePoints);
            return;
        }

        const outerPaths = parsePathForBorderDoubleOuter(curvePoints, side);
        this.pathCallbacks.path(outerPaths);
        this.ctx.fillStyle = asString(color);
        this.ctx.fill();
        const innerPaths = parsePathForBorderDoubleInner(curvePoints, side);
        this.pathCallbacks.path(innerPaths);
        this.ctx.fill();
    }

    /**
     * Render a groove, ridge, inset or outset border
     *
     * @param color - Border color
     * @param width - Border width
     * @param side - Border side (0=top, 1=right, 2=bottom, 3=left)
     * @param curvePoints - Border curve points
     * @param style - Border style (GROOVE, RIDGE, INSET or OUTSET)
     */
    async render3DBorder(
        color: Color,
        width: number,
        side: number,
        curvePoints: BoundCurves,
        style: BORDER_STYLE
    ): Promise<void> {
        const halved = style === BORDER_STYLE.GROOVE || style === BORDER_STYLE.RIDGE;
        if (halved && width < 2) {
            await this.renderSolidBorder(color, side, curvePoints);
            return;
        }

        const { dark, light } = getBorderShades(color);
        const isTopOrLeft = side === 0 || side === 3;
        // A groove is an inset border around an outset one, a ridge the reverse.
        const outerIsInset = style === BORDER_STYLE.GROOVE || style === BORDER_STYLE.INSET;
        const outerColor = isTopOrLeft === outerIsInset ? dark : light;

        if (!halved) {
            await this.renderSolidBorder(outerColor, side, curvePoints);
            return;
        }

        this.pathCallbacks.path(parsePathForBorderOuterHalf(curvePoints, side));
        this.ctx.fillStyle = asString(outerColor);
        this.ctx.fill();
        this.pathCallbacks.path(parsePathForBorderInnerHalf(curvePoints, side));
        this.ctx.fillStyle = asString(outerColor === dark ? light : dark);
        this.ctx.fill();
    }

    /**
     * Render a dashed or dotted border
     *
     * @param color - Border color
     * @param width - Border width
     * @param side - Border side (0=top, 1=right, 2=bottom, 3=left)
     * @param curvePoints - Border curve points
     * @param style - Border style (DASHED or DOTTED)
     */
    async renderDashedDottedBorder(
        color: Color,
        width: number,
        side: number,
        curvePoints: BoundCurves,
        style: BORDER_STYLE
    ): Promise<void> {
        this.ctx.save();

        const strokePaths = parsePathForBorderStroke(curvePoints, side);
        const boxPaths = parsePathForBorder(curvePoints, side);

        if (style === BORDER_STYLE.DASHED) {
            this.pathCallbacks.path(boxPaths);
            this.ctx.clip();
        }

        // Extract start and end coordinates
        let startX, startY, endX, endY;
        if (isBezierCurve(at(boxPaths, 0))) {
            startX = (at(boxPaths, 0) as BezierCurve).start.x;
            startY = (at(boxPaths, 0) as BezierCurve).start.y;
        } else {
            startX = (at(boxPaths, 0) as Vector).x;
            startY = (at(boxPaths, 0) as Vector).y;
        }
        if (isBezierCurve(at(boxPaths, 1))) {
            endX = (at(boxPaths, 1) as BezierCurve).end.x;
            endY = (at(boxPaths, 1) as BezierCurve).end.y;
        } else {
            endX = (at(boxPaths, 1) as Vector).x;
            endY = (at(boxPaths, 1) as Vector).y;
        }

        // Calculate border length
        let length;
        if (side === 0 || side === 2) {
            length = Math.abs(startX - endX);
        } else {
            length = Math.abs(startY - endY);
        }

        this.ctx.beginPath();
        if (style === BORDER_STYLE.DOTTED) {
            this.pathCallbacks.formatPath(strokePaths);
        } else {
            this.pathCallbacks.formatPath(boxPaths.slice(0, 2));
        }

        // Calculate dash and space lengths
        let dashLength = width < 3 ? width * 3 : width * 2;
        let spaceLength = width < 3 ? width * 2 : width;
        if (style === BORDER_STYLE.DOTTED) {
            dashLength = width;
            spaceLength = width;
        }

        // Adjust dash pattern for border length
        let useLineDash = true;
        if (length <= dashLength * 2) {
            useLineDash = false;
        } else if (length <= dashLength * 2 + spaceLength) {
            const multiplier = length / (2 * dashLength + spaceLength);
            dashLength *= multiplier;
            spaceLength *= multiplier;
        } else {
            const numberOfDashes = Math.floor((length + spaceLength) / (dashLength + spaceLength));
            const minSpace = (length - numberOfDashes * dashLength) / (numberOfDashes - 1);
            const maxSpace = (length - (numberOfDashes + 1) * dashLength) / numberOfDashes;
            spaceLength =
                maxSpace <= 0 || Math.abs(spaceLength - minSpace) < Math.abs(spaceLength - maxSpace)
                    ? minSpace
                    : maxSpace;
        }

        // Apply line dash pattern
        if (useLineDash) {
            if (style === BORDER_STYLE.DOTTED) {
                this.ctx.setLineDash([0, dashLength + spaceLength]);
            } else {
                this.ctx.setLineDash([dashLength, spaceLength]);
            }
        }

        // Set line style and stroke
        if (style === BORDER_STYLE.DOTTED) {
            this.ctx.lineCap = 'round';
            this.ctx.lineWidth = width;
        } else {
            this.ctx.lineWidth = width * 2 + 1.1;
        }
        this.ctx.strokeStyle = asString(color);
        this.ctx.stroke();
        this.ctx.setLineDash([]);

        // Fill dashed round edge gaps
        if (style === BORDER_STYLE.DASHED) {
            if (isBezierCurve(at(boxPaths, 0))) {
                const path1 = at(boxPaths, 3) as BezierCurve;
                const path2 = at(boxPaths, 0) as BezierCurve;
                this.ctx.beginPath();
                this.pathCallbacks.formatPath([
                    new Vector(path1.end.x, path1.end.y),
                    new Vector(path2.start.x, path2.start.y)
                ]);
                this.ctx.stroke();
            }
            if (isBezierCurve(at(boxPaths, 1))) {
                const path1 = at(boxPaths, 1) as BezierCurve;
                const path2 = at(boxPaths, 2) as BezierCurve;
                this.ctx.beginPath();
                this.pathCallbacks.formatPath([
                    new Vector(path1.end.x, path1.end.y),
                    new Vector(path2.start.x, path2.start.y)
                ]);
                this.ctx.stroke();
            }
        }

        this.ctx.restore();
    }
}

// CSS leaves the shades of 3D borders to the browser. These values reproduce
// the ones Chromium paints.
const SHADE_STEP = 0.33;
const DARKEST_SHADED_LUMINANCE = 0.014;
const LIGHTEST_SHADED_LUMINANCE = 0.83;

const shadeColor = (color: Color, step: number): Color => {
    const channels = [(color >>> 24) & 0xff, (color >>> 16) & 0xff, (color >>> 8) & 0xff];
    const alpha = (color & 0xff) / 255;
    const brightest = Math.max(...channels) / 255;
    if (brightest === 0) {
        const gray = Math.round(Math.max(0, step) * 255);
        return pack(gray, gray, gray, alpha);
    }
    const ratio = Math.min(1, Math.max(0, brightest + step)) / brightest;
    return pack(
        Math.round(at(channels, 0) * ratio),
        Math.round(at(channels, 1) * ratio),
        Math.round(at(channels, 2) * ratio),
        alpha
    );
};

/**
 * Shades for the edges of a 3D border that face away from the light and towards it
 */
export const getBorderShades = (color: Color): { dark: Color; light: Color } => {
    const [, luminance] = rgbLinear2xyz(
        rgb2rgbLinear([((color >>> 24) & 0xff) / 255, ((color >>> 16) & 0xff) / 255, ((color >>> 8) & 0xff) / 255])
    );
    if (luminance < DARKEST_SHADED_LUMINANCE) {
        // There is no room for a darker shade, so both edges get lighter.
        const dark = shadeColor(color, SHADE_STEP);
        return { dark, light: shadeColor(dark, SHADE_STEP) };
    }
    return {
        dark: shadeColor(color, -SHADE_STEP),
        light: luminance > LIGHTEST_SHADED_LUMINANCE ? color : shadeColor(color, SHADE_STEP)
    };
};
