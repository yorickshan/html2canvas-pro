import { getAbsoluteValue } from '../css/types/length-percentage';
import { resolveRadius } from '../css/property-descriptors/border-radius';
import { BACKGROUND_CLIP } from '../css/property-descriptors/background-clip';
import { Vector } from './vector';
import { BezierCurve } from './bezier-curve';
import { Path } from './path';
import { GECKO_CLIENT_ERROR, hasBorder, snapBox, usedBorderWidth, type Box, type BoxGeometry } from './box-sizing';
import { isBlink, isWebKit, isGecko } from '../core/paint-model';

type Radius = readonly [number, number];
type Corners = readonly [Path, Path, Path, Path];
const square = ([rx, ry]: Radius) => !rx && !ry;

// A float32 coordinate has 24 significant bits. Below 2^8 it retains
// all 16 fractional bits of a Gecko client edge in the local layer.
const fitsClientGrid = (start: number, size: number, offset: number): boolean =>
    Math.abs(start * 2 + offset) + size * 2 < 256;

// Fit all four corners with one common factor. Both the border and
// clip-path may have radii measured against a larger reference box.
type Pair = [number, number];
export const fitRadii = (width: number, height: number, radii: readonly [Pair, Pair, Pair, Pair]): void => {
    const [tl, tr, br, bl] = radii;
    const factor =
        width > 0 && height > 0
            ? Math.max(
                  (tl[0] + tr[0]) / width,
                  (bl[0] + br[0]) / width,
                  (tl[1] + bl[1]) / height,
                  (tr[1] + br[1]) / height
              )
            : Infinity;
    if (factor > 1) {
        for (const radius of radii) {
            radius[0] /= factor;
            radius[1] /= factor;
        }
    }
};

export const insetCorners = (
    bounds: Box,
    radii: BoundCurves['radii'],
    top = 0,
    right = 0,
    bottom = 0,
    left = 0,
    borderJoin = false
): Corners => {
    const x1 = bounds.left + left;
    const y1 = bounds.top + top;
    const x2 = bounds.left + bounds.width - right;
    const y2 = bounds.top + bounds.height - bottom;
    const [tl, tr, br, bl] = radii;
    return [
        corner(x1, y1, tl[0] - left, tl[1] - top, CORNER.TOP_LEFT, borderJoin),
        corner(x2, y1, tr[0] - right, tr[1] - top, CORNER.TOP_RIGHT, borderJoin),
        corner(x2, y2, br[0] - right, br[1] - bottom, CORNER.BOTTOM_RIGHT, borderJoin),
        corner(x1, y2, bl[0] - left, bl[1] - bottom, CORNER.BOTTOM_LEFT, borderJoin)
    ];
};

// One clockwise set of radii, normalised once for the outer border. All
// inset boxes subtract their own side widths from the matching axes.
// https://drafts.csswg.org/css-backgrounds-3/#corner-shaping
export class BoundCurves {
    readonly radii: readonly [Radius, Radius, Radius, Radius];
    private readonly bounds: Box;
    readonly rectangle?: Box;
    readonly rounded?: Box;
    readonly roundedBorder?: Box;
    private readonly styles: BoxGeometry['styles'];
    private outer?: Corners;
    private padding?: Corners;
    private content?: Corners;
    private stroke?: Corners;
    private doubleOuter?: Corners;
    private doubleInner?: Corners;

    constructor(
        { styles, bounds: box, controlBounds: bounds = box, layoutZoom, paintOffset }: BoxGeometry,
        grid = 0,
        zoomedFrame = false
    ) {
        this.styles = styles;
        const borderless = !hasBorder(styles);
        // CSS paints the rounded border and background on the same grid.
        // Gecko retains fractional bordered curves. A native control or a
        // mask supplies its own edge, independent of the CSS layout grid.
        const snap = grid && bounds === box && !styles.maskImage?.length && (borderless || !isGecko());
        const origin = paintOffset ?? layoutZoom;
        // Gecko rounds client edges to 1/65536 CSS px. In a filter layer
        // this can move an exact half pixel just below the local tie.
        // Nested filters and shadows have their own edge coverage.
        const client =
            snap && layoutZoom && !styles.filter && !styles.boxShadow?.length && isGecko() && grid === Math.fround(grid)
                ? origin
                : undefined;
        const error =
            client &&
            paintOffset &&
            Number.isInteger(bounds.width * client.scale * grid) &&
            Number.isInteger(bounds.height * client.scale * grid)
                ? grid * GECKO_CLIENT_ERROR
                : 0;
        this.bounds = snap ? snapBox(bounds, grid, origin, error) : bounds;
        const { width, height } = this.bounds;
        const radii = [
            resolveRadius(styles.borderTopLeftRadius, width, height),
            resolveRadius(styles.borderTopRightRadius, width, height),
            resolveRadius(styles.borderBottomRightRadius, width, height),
            resolveRadius(styles.borderBottomLeftRadius, width, height)
        ] as const;
        this.radii = radii;
        if (grid && radii.every(square)) {
            // Background, border and overflow clips must agree on the
            // outer edge. Keep the layout box intact for text and transforms.
            if (!snap) this.bounds = snapBox(bounds, grid, origin);
            // Doubling a half-integral grid gives an odd whole scale.
            // A solid rectangle can snap each edge independently, even
            // if its width is fractional. Textures and curves cannot.
            else if (
                !error &&
                client?.scale === 2 &&
                grid % 1 === 0.5 &&
                !styles.backgroundImage?.length &&
                fitsClientGrid(bounds.left, bounds.width, client.x) &&
                fitsClientGrid(bounds.top, bounds.height, client.y)
            ) {
                // The leading edges come directly from the client origin.
                // A trailing edge alone can be off because the fractional
                // width or height was rounded independently.
                const aligned = snapBox(bounds, grid, client, grid * GECKO_CLIENT_ERROR);
                if (aligned.left !== this.bounds.left || aligned.top !== this.bounds.top) this.bounds = aligned;
            }
            this.rectangle = this.bounds;
            if ((layoutZoom || zoomedFrame) && isWebKit()) this.borderGrid = grid * (layoutZoom?.scale ?? 1);
            return;
        }
        if (snap && borderless && width > 0 && height > 0) this.rounded = this.bounds;
        // Blink paints a regular solid border in one pass. Thin borders,
        // touching corners and ovals use different edge coverage.
        if (
            snap &&
            styles.borderTopWidth >= 2 &&
            isBlink() &&
            width > 2 * styles.borderTopWidth &&
            height > 2 * styles.borderTopWidth &&
            radii.every(([x, y]) => x * 2 < width && y * 2 < height)
        ) {
            this.roundedBorder = this.bounds;
        }
        fitRadii(width, height, radii);
    }

    private readonly borderGrid?: number;

    private borderInset(fraction: number): Corners {
        const s = this.styles;
        if (!s.borderTopWidth && !s.borderRightWidth && !s.borderBottomWidth && !s.borderLeftWidth)
            return this.borderBox;
        return insetCorners(
            this.bounds,
            this.radii,
            usedBorderWidth(s.borderTopWidth, this.borderGrid) * fraction,
            usedBorderWidth(s.borderRightWidth, this.borderGrid) * fraction,
            usedBorderWidth(s.borderBottomWidth, this.borderGrid) * fraction,
            usedBorderWidth(s.borderLeftWidth, this.borderGrid) * fraction,
            true
        );
    }

    get borderBox(): Corners {
        return (this.outer ??= insetCorners(this.bounds, this.radii));
    }
    get paddingBox(): Corners {
        return (this.padding ??= this.borderInset(1));
    }
    get borderStroke(): Corners {
        return (this.stroke ??= this.borderInset(0.5));
    }
    // The two bands of a groove/ridge must meet on a pixel boundary.
    borderMidpoint(roundOuterBandUp: boolean, grid = 1): Corners {
        const s = this.styles;
        const trailing = roundOuterBandUp ? Math.ceil : Math.floor;
        // Recover layout pixels before splitting CSSOM's rounded decimals.
        const half = (width: number) => (grid === 1 ? width : Math.round(width * grid)) / 2;
        return insetCorners(
            this.bounds,
            this.radii,
            Math.ceil(half(s.borderTopWidth)) / grid,
            trailing(half(s.borderRightWidth)) / grid,
            trailing(half(s.borderBottomWidth)) / grid,
            Math.ceil(half(s.borderLeftWidth)) / grid,
            true
        );
    }
    get borderDoubleOuterBox(): Corners {
        return (this.doubleOuter ??= this.borderInset(1 / 3));
    }
    get borderDoubleInnerBox(): Corners {
        return (this.doubleInner ??= this.borderInset(2 / 3));
    }

    get contentBox(): Corners {
        if (!this.content) {
            const {
                styles: s,
                bounds: { width }
            } = this;
            const top = getAbsoluteValue(s.paddingTop, width);
            const right = getAbsoluteValue(s.paddingRight, width);
            const bottom = getAbsoluteValue(s.paddingBottom, width);
            const left = getAbsoluteValue(s.paddingLeft, width);
            this.content =
                top || right || bottom || left
                    ? insetCorners(
                          this.bounds,
                          this.radii,
                          usedBorderWidth(s.borderTopWidth, this.borderGrid) + top,
                          usedBorderWidth(s.borderRightWidth, this.borderGrid) + right,
                          usedBorderWidth(s.borderBottomWidth, this.borderGrid) + bottom,
                          usedBorderWidth(s.borderLeftWidth, this.borderGrid) + left
                      )
                    : this.paddingBox;
        }
        return this.content;
    }

    // Keep named corner access for existing renderers and type consumers.
    get topLeftBorderBox(): Path {
        return this.borderBox[0];
    }
    get topRightBorderBox(): Path {
        return this.borderBox[1];
    }
    get bottomRightBorderBox(): Path {
        return this.borderBox[2];
    }
    get bottomLeftBorderBox(): Path {
        return this.borderBox[3];
    }
    get topLeftPaddingBox(): Path {
        return this.paddingBox[0];
    }
    get topRightPaddingBox(): Path {
        return this.paddingBox[1];
    }
    get bottomRightPaddingBox(): Path {
        return this.paddingBox[2];
    }
    get bottomLeftPaddingBox(): Path {
        return this.paddingBox[3];
    }
    get topLeftContentBox(): Path {
        return this.contentBox[0];
    }
    get topRightContentBox(): Path {
        return this.contentBox[1];
    }
    get bottomRightContentBox(): Path {
        return this.contentBox[2];
    }
    get bottomLeftContentBox(): Path {
        return this.contentBox[3];
    }
    get topLeftBorderStroke(): Path {
        return this.borderStroke[0];
    }
    get topRightBorderStroke(): Path {
        return this.borderStroke[1];
    }
    get bottomRightBorderStroke(): Path {
        return this.borderStroke[2];
    }
    get bottomLeftBorderStroke(): Path {
        return this.borderStroke[3];
    }
    get topLeftBorderDoubleOuterBox(): Path {
        return this.borderDoubleOuterBox[0];
    }
    get topRightBorderDoubleOuterBox(): Path {
        return this.borderDoubleOuterBox[1];
    }
    get bottomRightBorderDoubleOuterBox(): Path {
        return this.borderDoubleOuterBox[2];
    }
    get bottomLeftBorderDoubleOuterBox(): Path {
        return this.borderDoubleOuterBox[3];
    }
    get topLeftBorderDoubleInnerBox(): Path {
        return this.borderDoubleInnerBox[0];
    }
    get topRightBorderDoubleInnerBox(): Path {
        return this.borderDoubleInnerBox[1];
    }
    get bottomRightBorderDoubleInnerBox(): Path {
        return this.borderDoubleInnerBox[2];
    }
    get bottomLeftBorderDoubleInnerBox(): Path {
        return this.borderDoubleInnerBox[3];
    }
}

const corner = (x: number, y: number, rx: number, ry: number, index: CORNER, borderJoin: boolean): Path => {
    if (rx <= 0 || ry <= 0) {
        if (!borderJoin || (rx <= 0 && ry <= 0)) return new Vector(x, y);
        // A zero-radius axis is straight. Preserve the segment on the
        // other axis so adjacent border sides meet at the same midpoint.
        rx = Math.max(0, rx);
        ry = Math.max(0, ry);
    }
    if (index === CORNER.TOP_RIGHT || index === CORNER.BOTTOM_RIGHT) x -= rx;
    if (index === CORNER.BOTTOM_LEFT || index === CORNER.BOTTOM_RIGHT) y -= ry;
    return getCurvePoints(x, y, rx, ry, index);
};

enum CORNER {
    TOP_LEFT = 0,
    TOP_RIGHT = 1,
    BOTTOM_RIGHT = 2,
    BOTTOM_LEFT = 3
}

const getCurvePoints = (x: number, y: number, r1: number, r2: number, position: CORNER): BezierCurve => {
    const kappa = 4 * ((Math.sqrt(2) - 1) / 3);
    const ox = r1 * kappa; // control point offset horizontal
    const oy = r2 * kappa; // control point offset vertical
    const xm = x + r1; // x-middle
    const ym = y + r2; // y-middle

    switch (position) {
        case CORNER.TOP_LEFT:
            return new BezierCurve(
                new Vector(x, ym),
                new Vector(x, ym - oy),
                new Vector(xm - ox, y),
                new Vector(xm, y)
            );
        case CORNER.TOP_RIGHT:
            return new BezierCurve(
                new Vector(x, y),
                new Vector(x + ox, y),
                new Vector(xm, ym - oy),
                new Vector(xm, ym)
            );
        case CORNER.BOTTOM_RIGHT:
            return new BezierCurve(
                new Vector(xm, y),
                new Vector(xm, y + oy),
                new Vector(x + ox, ym),
                new Vector(x, ym)
            );
        case CORNER.BOTTOM_LEFT:
        default:
            return new BezierCurve(
                new Vector(xm, ym),
                new Vector(xm - ox, ym),
                new Vector(x, y + oy),
                new Vector(x, y)
            );
    }
};

export const calculateBorderBoxPath = (curves: BoundCurves): Path[] => {
    return [curves.topLeftBorderBox, curves.topRightBorderBox, curves.bottomRightBorderBox, curves.bottomLeftBorderBox];
};

export const calculateContentBoxPath = (curves: BoundCurves): Path[] => {
    return [
        curves.topLeftContentBox,
        curves.topRightContentBox,
        curves.bottomRightContentBox,
        curves.bottomLeftContentBox
    ];
};

export const calculatePaddingBoxPath = (curves: BoundCurves): Path[] => {
    return [
        curves.topLeftPaddingBox,
        curves.topRightPaddingBox,
        curves.bottomRightPaddingBox,
        curves.bottomLeftPaddingBox
    ];
};

export const calculateBackgroundCurvedPaintingArea = (clip: BACKGROUND_CLIP, curves: BoundCurves): Path[] => {
    switch (clip) {
        case BACKGROUND_CLIP.BORDER_BOX:
            return calculateBorderBoxPath(curves);
        case BACKGROUND_CLIP.CONTENT_BOX:
            return calculateContentBoxPath(curves);
        case BACKGROUND_CLIP.PADDING_BOX:
        default:
            return calculatePaddingBoxPath(curves);
    }
};
