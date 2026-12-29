/**
 * Border Renderer
 *
 * Handles rendering of element borders including:
 * - Solid borders
 * - Double borders
 * - Dashed borders
 * - Dotted borders
 * - Inset, outset, groove and ridge borders
 */

import { Bounds } from '../../css/layout/bounds';
import { OUTLINE_STYLE } from '../../css/property-descriptors/outline';
import type { BorderRadius } from '../../css/property-descriptors/border-radius';
import { ZERO_LENGTH } from '../../css/types/length-percentage';
import { Color } from '../../css/types/color';
import { at } from '../../core/util';
import { asString, isTransparent } from '../../css/types/color-utilities';
import { borderShades, drawReliefBox } from './border-relief';
import { BoundCurves, calculateBorderBoxPath, calculatePaddingBoxPath } from '../bound-curves';
import { BORDER_STYLE, isReliefStyle } from '../../css/property-descriptors/border-style';
import { isBlink, isWebKit, isGecko, paintModel } from '../../core/paint-model';
import {
    type BorderPaint,
    parsePathForBorder,
    parsePathForBorderDoubleInner,
    parsePathForBorderDoubleOuter,
    parsePathForBorderStroke,
    sidePath
} from '../border';
import { isBezierCurve } from '../bezier-curve';
import { drawDottedBox, drawPatternedSide, fitDashes } from './border-pattern';
import type { SurfaceBudget } from './surface-budget';
import { drawDoubleBorder } from './border-double';
import { appendRoundRect } from './canvas-path';
import { Path } from '../path';
import { blinkLayoutGrid, hasBorder, snapBox } from '../box-sizing';

import type { CSSParsedDeclaration } from '../../css';
import { IFrameElementContainer } from '../../dom/replaced-elements/iframe-element-container';
import type { ElementPaint } from '../stacking-context';

interface Border {
    style: BORDER_STYLE;
    color: Color;
    width: number;
    innerColor?: Color;
}

const isVisible = (side: Border) => side.width > 0 && side.style !== BORDER_STYLE.NONE && !isTransparent(side.color);
const joinedSides = (sides: Border[], { width, color, style }: Border) =>
    sides.every((side) => side.width === width && side.color === color && side.style === style);

// Resolve each relief side once. A single device-pixel groove/ridge
// collapses to one band, which can use the ordinary solid ring.
const resolveRelief = (
    borders: Border[],
    { curves, container }: BorderPaint,
    scale: number
): readonly Path[] | undefined => {
    const gecko = isGecko();
    const webkit = isWebKit();
    const grid = gecko || webkit ? 1 : blinkLayoutGrid(container);
    let lastColor: Color | undefined;
    let shades: [Color, Color] | undefined;
    let middle: readonly Path[] | undefined;
    for (let i = 0; i < borders.length; i++) {
        const side = at(borders, i);
        const { style, color, width } = side;
        if (!isRelief(side)) continue;
        const twoBands = style === BORDER_STYLE.GROOVE || style === BORDER_STYLE.RIDGE;
        if (twoBands && (grid === 1 ? width : Math.round(width * grid)) < 2 && (!webkit || width * scale < 2)) {
            side.style = BORDER_STYLE.SOLID;
            if (!webkit) continue;
        }
        if (!shades || lastColor !== color) {
            shades = borderShades(color, gecko, webkit);
            lastColor = color;
        }
        const inset = style === BORDER_STYLE.INSET || style === BORDER_STYLE.GROOVE;
        const shaded = side.style === BORDER_STYLE.SOLID ? inset : (i === 0 || i === 3) === inset;
        side.color = shaded ? shades[0] : shades[1];
        if (twoBands && side.style !== BORDER_STYLE.SOLID) {
            side.innerColor = shaded ? shades[1] : shades[0];
            // Curved bands follow an inset path rather than two snapped rectangles.
            middle ??=
                (webkit && scale >= 2) || (grid !== 1 && !curves.rectangle)
                    ? curves.borderStroke
                    : curves.borderMidpoint(gecko, grid);
        }
    }
    return middle;
};

const isRelief = ({ style }: Border) => isReliefStyle(style);

export const visibleBorders = (styles: CSSParsedDeclaration): Border[] | null => {
    if (!hasBorder(styles)) return null;
    const borders = [
        { style: styles.borderTopStyle, color: styles.borderTopColor, width: styles.borderTopWidth },
        { style: styles.borderRightStyle, color: styles.borderRightColor, width: styles.borderRightWidth },
        { style: styles.borderBottomStyle, color: styles.borderBottomColor, width: styles.borderBottomWidth },
        { style: styles.borderLeftStyle, color: styles.borderLeftColor, width: styles.borderLeftWidth }
    ];

    return borders.some(isVisible) ? borders : null;
};

/**
 * Dependencies required for BorderRenderer
 */
export interface BorderRendererDependencies {
    ctx: CanvasRenderingContext2D;
    budget?: SurfaceBudget;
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
    private readonly pathCallbacks: PathCallbacks;
    private readonly budget?: SurfaceBudget;

    constructor(deps: BorderRendererDependencies, pathCallbacks: PathCallbacks) {
        this.ctx = deps.ctx;
        this.budget = deps.budget;
        this.pathCallbacks = pathCallbacks;
    }

    renderOutline({ curves, container }: ElementPaint, scale: number): void {
        const { styles, layoutZoom, blinkGrid } = container;
        const color = styles.outlineColor ?? styles.color;
        if (isTransparent(color)) return;
        const { outlineWidth: width, outlineOffset: offset, outlineStyle: style } = styles;
        const box = curves.rectangle ?? container.bounds;
        const model = paintModel();
        // Blink and Gecko stop each pair of inner edges at the centre.
        // WebKit lets opposite sides overlap until the outer box vanishes.
        if (model === 'webkit' && offset + width <= -Math.min(box.width, box.height) / 2) return;
        const inset = (size: number) =>
            model === 'webkit'
                ? Math.min(-offset - width, size + offset)
                : Math.min(-offset, model === 'blink' ? Math.floor(size / 2) : size / 2) - width;
        const x = inset(box.width);
        const y = inset(box.height);
        const bounds = new Bounds(box.left + x, box.top + y, box.width - 2 * x, box.height - 2 * y);

        const square = curves.rectangle || curves.radii.every(([rx, ry]) => !rx || !ry);
        // A double outline needs three pixels on the engine's paint grid.
        // WebKit still paints rounded corners side by side below this width.
        let solid = style === OUTLINE_STYLE.SOLID;
        if (style === OUTLINE_STYLE.DOUBLE) {
            const pixels = model === 'blink' ? Math.round(width * blinkLayoutGrid(container)) : width;
            solid = model === 'webkit' ? !!square && width * scale < 3 : pixels < 3;
        }

        // Fill both edges together, including the case where the inner
        // opening has zero area. A centred stroke can leave corner seams.
        if (solid) {
            const edge = (depth: number) => {
                const w = bounds.width - 2 * depth;
                const h = bounds.height - 2 * depth;
                if (w <= 0 || h <= 0) return;
                const left = bounds.left + depth;
                const top = bounds.top + depth;
                if (square) this.ctx.rect(left, top, w, h);
                else
                    this.ctx.roundRect(
                        left,
                        top,
                        w,
                        h,
                        curves.radii.map(([rx, ry]) =>
                            rx && ry && rx > x + depth && ry > y + depth ? { x: rx - x - depth, y: ry - y - depth } : 0
                        )
                    );
            };
            this.ctx.beginPath();
            edge(0);
            edge(width);
            this.ctx.fillStyle = asString(color);
            this.ctx.fill('evenodd');
            return;
        }

        // Resolve percentages against the original box just once. The
        // existing border painter then fits dashes, dots and double bands.
        const radius = ([rx, ry]: readonly [number, number]): BorderRadius =>
            rx && ry && rx > x && ry > y
                ? [
                      { ...ZERO_LENGTH, number: rx - x },
                      { ...ZERO_LENGTH, number: ry - y }
                  ]
                : [ZERO_LENGTH];
        const edge = {
            bounds,
            layoutZoom,
            blinkGrid,
            styles: {
                borderTopWidth: width,
                borderRightWidth: width,
                borderBottomWidth: width,
                borderLeftWidth: width,
                borderTopLeftRadius: radius(curves.radii[0]),
                borderTopRightRadius: radius(curves.radii[1]),
                borderBottomRightRadius: radius(curves.radii[2]),
                borderBottomLeftRadius: radius(curves.radii[3]),
                paddingTop: ZERO_LENGTH,
                paddingRight: ZERO_LENGTH,
                paddingBottom: ZERO_LENGTH,
                paddingLeft: ZERO_LENGTH,
                maskImage: []
            }
        };
        const side = {
            color,
            width,
            style:
                style === OUTLINE_STYLE.DASHED
                    ? BORDER_STYLE.DASHED
                    : style === OUTLINE_STYLE.DOTTED
                      ? BORDER_STYLE.DOTTED
                      : BORDER_STYLE.DOUBLE
        };
        const outer = new BoundCurves(edge, blinkGrid ?? scale);
        this.render({ container: edge, curves: outer }, [side, side, side, side], scale);
    }

    render(paint: BorderPaint, borders: Border[], scale = 1): void {
        const { bounds, legendBounds, controlBorder } = paint.container;
        const { curves } = paint;
        // The theme paints a 1px outline while text and clipping still
        // use the control's full 2px CSS border.
        if (controlBorder !== undefined) {
            const box = curves.rectangle ?? bounds;
            this.ctx.beginPath();
            this.ctx.rect(box.left, box.top, box.width, box.height);
            if (box.width > 2 && box.height > 2)
                this.ctx.rect(box.left + 1, box.top + 1, box.width - 2, box.height - 2);
            this.ctx.fillStyle = asString(controlBorder);
            this.ctx.fill('evenodd');
            return;
        }
        const first = at(borders, 0);
        if (
            (first.style === BORDER_STYLE.GROOVE || first.style === BORDER_STYLE.RIDGE) &&
            !legendBounds &&
            joinedSides(borders, first) &&
            drawReliefBox(this.ctx, paint, first)
        )
            return;
        const middle = borders.some(isRelief) ? resolveRelief(borders, paint, scale) : undefined;
        const { color, width } = first;
        if (
            first.style === BORDER_STYLE.DOUBLE &&
            !legendBounds &&
            width > 0 &&
            joinedSides(borders, first) &&
            drawDoubleBorder(this.ctx, paint, first, scale, (path) => this.fillBorder(color, path))
        )
            return;
        if (
            first.style === BORDER_STYLE.DOTTED &&
            !legendBounds &&
            paint.container.blinkGrid &&
            isVisible(first) &&
            joinedSides(borders, first) &&
            drawDottedBox(this.ctx, paint, first, scale, this.budget)
        )
            return;
        const solid = borders.every(
            (side) => side.style === BORDER_STYLE.SOLID && side.width > 0 && side.color === color
        );
        const uniform = solid && borders.every((side) => side.width === width);
        const { roundedBorder } = curves;
        if (uniform && roundedBorder && !legendBounds) {
            // Preserve per-side antialiasing off the device pixel grid.
            const m = this.ctx.getTransform();
            if (m.a === scale && m.d === scale && !m.b && !m.c && Number.isInteger(m.e) && Number.isInteger(m.f)) {
                this.ctx.beginPath();
                appendRoundRect(this.ctx, roundedBorder, curves.radii);
                appendRoundRect(this.ctx, roundedBorder, curves.radii, width);
                this.ctx.fillStyle = asString(color);
                this.ctx.fill('evenodd');
                return;
            }
        }
        // The padding path already includes each side's width. Fill
        // one ring to avoid antialiased seams at the corners. The
        // intrinsic rectangle and legend cutout use a single width.
        if (
            solid &&
            (paint.container instanceof IFrameElementContainer ||
                (curves.rectangle && !legendBounds && !('intrinsicWidth' in paint.container)) ||
                (uniform &&
                    !isBezierCurve(curves.topLeftBorderBox) &&
                    !isBezierCurve(curves.topRightBorderBox) &&
                    !isBezierCurve(curves.bottomRightBorderBox) &&
                    !isBezierCurve(curves.bottomLeftBorderBox)))
        ) {
            if ('intrinsicWidth' in paint.container && bounds.width >= width * 2 && bounds.height >= width * 2) {
                // A replaced image and its frame must start on the same layout
                // pixel, including CSS zoom on a 1x display.
                const display = paint.container.blinkGrid;
                const box = display
                    ? (curves.rectangle ?? snapBox(bounds, display))
                    : snapBox(bounds, isBlink() ? 1 : scale);
                if (display && !legendBounds && !Number.isInteger(scale / display)) {
                    // A rectangular stroke and two even-odd subpaths have
                    // different coverage when the edges split an output pixel.
                    this.ctx.save();
                    try {
                        this.ctx.strokeStyle = asString(color);
                        this.ctx.lineJoin = 'miter';
                        this.ctx.miterLimit = 10;
                        this.ctx.setLineDash([]);
                        this.ctx.lineWidth = width;
                        this.ctx.strokeRect(
                            box.left + width / 2,
                            box.top + width / 2,
                            box.width - width,
                            box.height - width
                        );
                    } finally {
                        this.ctx.restore();
                    }
                    return;
                }
                this.ctx.beginPath();
                this.ctx.rect(box.left, box.top, box.width, box.height);
                this.ctx.rect(box.left + width, box.top + width, box.width - 2 * width, box.height - 2 * width);
            } else {
                this.pathCallbacks.path(calculateBorderBoxPath(curves));
                this.pathCallbacks.formatPath(calculatePaddingBoxPath(curves));
            }
            this.ctx.closePath();
            if (legendBounds) {
                const left = Math.max(bounds.left + width, legendBounds.left);
                const right = Math.min(bounds.left + bounds.width - width, legendBounds.left + legendBounds.width);
                if (right > left) this.ctx.rect(left, bounds.top, right - left, width);
            }
            this.ctx.fillStyle = asString(color);
            this.ctx.fill('evenodd');
            return;
        }

        for (let i = 0; i < borders.length; i++) {
            const side = at(borders, i);
            if (!isVisible(side)) continue;
            if (i !== 0 || !legendBounds) {
                this.renderSide(borders, i, paint, scale, middle);
                continue;
            }
            // Clip both visible segments in one pass to preserve dash phase.
            const left = legendBounds.left - bounds.left;
            const right = legendBounds.left + legendBounds.width;
            const remaining = bounds.left + bounds.width - right;
            if (left <= 0 && remaining <= 0) continue;
            this.ctx.save();
            try {
                this.ctx.beginPath();
                if (left > 0) this.ctx.rect(bounds.left, bounds.top, left, bounds.height);
                if (remaining > 0) this.ctx.rect(right, bounds.top, remaining, bounds.height);
                this.ctx.clip();
                this.renderSide(borders, i, paint, scale, middle);
            } finally {
                this.ctx.restore();
            }
        }
    }

    private renderSide(
        borders: Border[],
        side: number,
        paint: BorderPaint,
        scale: number,
        middle?: readonly Path[]
    ): void {
        const { curves } = paint;
        const border = at(borders, side);
        const { style, width, color, innerColor } = border;
        if (style === BORDER_STYLE.DASHED || style === BORDER_STYLE.DOTTED) {
            const joined = joinedSides(borders, border);
            const isolated = !at(borders, (side + 3) % 4).width && !at(borders, (side + 1) % 4).width;
            if ((joined || isolated) && drawPatternedSide(this.ctx, paint, side, border, joined, scale)) return;
            this.renderDashedDottedBorder(color, width, side, curves, style);
        } else if (style === BORDER_STYLE.DOUBLE) {
            this.renderDoubleBorder(color, width, side, curves);
        } else if (middle && innerColor !== undefined) {
            // Blink paints in increasing coordinate order. At fractional
            // seams the second band contributes more of the final pixel.
            const innerFirst =
                (side === 1 || side === 2) && !!curves.rectangle && paint.container.blinkGrid !== undefined;
            const inner = sidePath(middle, curves.paddingBox, side);
            if (innerFirst) this.fillBorder(innerColor, inner);
            this.fillBorder(color, sidePath(curves.borderBox, middle, side));
            if (!innerFirst) this.fillBorder(innerColor, inner);
        } else {
            this.renderSolidBorder(color, side, curves);
        }
    }

    /**
     * Render a solid border
     *
     * @param color - Border color
     * @param side - Border side (0=top, 1=right, 2=bottom, 3=left)
     * @param curvePoints - Border curve points
     */
    renderSolidBorder(color: Color, side: number, curvePoints: BoundCurves): void {
        this.fillBorder(color, parsePathForBorder(curvePoints, side));
    }

    private fillBorder(color: Color, path: Path[]): void {
        this.pathCallbacks.path(path);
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
    renderDoubleBorder(color: Color, width: number, side: number, curvePoints: BoundCurves): void {
        if (width < 3) {
            this.renderSolidBorder(color, side, curvePoints);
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
     * Render a dashed or dotted border
     *
     * @param color - Border color
     * @param width - Border width
     * @param side - Border side (0=top, 1=right, 2=bottom, 3=left)
     * @param curvePoints - Border curve points
     * @param style - Border style (DASHED or DOTTED)
     */
    renderDashedDottedBorder(
        color: Color,
        width: number,
        side: number,
        curvePoints: BoundCurves,
        style: BORDER_STYLE
    ): void {
        this.ctx.save();
        try {
            const box = parsePathForBorder(curvePoints, side);
            const dotted = style === BORDER_STYLE.DOTTED;
            if (!dotted) {
                this.pathCallbacks.path(box);
                this.ctx.clip();
            }

            const first = at(box, 0);
            const last = at(box, 1);
            const start = isBezierCurve(first) ? first.start : first;
            const end = isBezierCurve(last) ? last.end : last;
            const axis = side % 2 === 0 ? 'x' : 'y';
            const pattern = fitDashes(Math.abs(start[axis] - end[axis]), width, dotted);
            this.ctx.beginPath();
            this.pathCallbacks.formatPath(dotted ? parsePathForBorderStroke(curvePoints, side) : [first, last]);
            this.ctx.setLineDash(!pattern ? [] : dotted ? [0, pattern[0] + pattern[1]] : pattern);
            this.ctx.lineDashOffset = 0;
            this.ctx.lineCap = dotted ? 'round' : 'butt';
            this.ctx.lineWidth = dotted ? width : width * 2 + 1.1;
            this.ctx.strokeStyle = asString(color);
            this.ctx.stroke();

            // Close the two gaps where the stroke meets a curved edge.
            if (!dotted) {
                this.ctx.setLineDash([]);
                if (isBezierCurve(first)) {
                    const inner = at(box, 3);
                    this.ctx.beginPath();
                    this.pathCallbacks.formatPath([isBezierCurve(inner) ? inner.end : inner, start]);
                    this.ctx.stroke();
                }
                if (isBezierCurve(last)) {
                    const inner = at(box, 2);
                    this.ctx.beginPath();
                    this.pathCallbacks.formatPath([end, isBezierCurve(inner) ? inner.start : inner]);
                    this.ctx.stroke();
                }
            }
        } finally {
            this.ctx.restore();
        }
    }
}
