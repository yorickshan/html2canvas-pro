import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FEATURES } from '../../core/features';
import { BoundCurves } from '../bound-curves';
import { BezierCurve, isBezierCurve } from '../bezier-curve';
import { ElementContainer } from '../../dom/element-container';
import { Bounds } from '../../css/layout/bounds';
import { TokenType } from '../../css/syntax/tokenizer';
import { Vector } from '../vector';
import {
    parsePathForBorder,
    parsePathForBorderDoubleInner,
    parsePathForBorderDoubleOuter,
    parsePathForBorderStroke
} from '../border';

const px = (n: number) => ({ type: TokenType.DIMENSION_TOKEN, flags: 0, unit: 'px', number: n });
const ZERO: ReturnType<typeof px>[] = [px(0)];

const container = (radii: {
    topLeft?: ReturnType<typeof px>[];
    topRight?: ReturnType<typeof px>[];
    bottomRight?: ReturnType<typeof px>[];
    bottomLeft?: ReturnType<typeof px>[];
}): ElementContainer =>
    ({
        bounds: new Bounds(0, 0, 100, 100),
        styles: {
            borderTopLeftRadius: radii.topLeft ?? ZERO,
            borderTopRightRadius: radii.topRight ?? ZERO,
            borderBottomRightRadius: radii.bottomRight ?? ZERO,
            borderBottomLeftRadius: radii.bottomLeft ?? ZERO,
            borderTopWidth: 4,
            borderRightWidth: 4,
            borderBottomWidth: 4,
            borderLeftWidth: 4,
            paddingTop: px(0),
            paddingRight: px(0),
            paddingBottom: px(0),
            paddingLeft: px(0)
        }
    }) as unknown as ElementContainer;

describe('BoundCurves', () => {
    beforeEach(() => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
    });
    afterEach(() => vi.restoreAllMocks());

    it('aligns shared edges without changing layout or collapsing subpixel ink', () => {
        const node = container({});
        node.bounds = new Bounds(2.25, 6.75, 20.25, 13.5);
        const c = new BoundCurves(node, 1);
        expect(c.topLeftBorderBox).toEqual(new Vector(2, 7));
        expect(c.bottomRightBorderBox).toEqual(new Vector(23, 20));
        expect(c.bottomRightPaddingBox).toEqual(new Vector(19, 16));
        expect(c.contentBox).toBe(c.paddingBox);
        expect(node.bounds).toEqual(new Bounds(2.25, 6.75, 20.25, 13.5));
        expect(new BoundCurves(node, 2).bottomRightBorderBox).toEqual(new Vector(22.5, 20.5));
        node.bounds = new Bounds(0, 0, 0.2, 1);
        expect(new BoundCurves(node, 1).topRightBorderBox).toEqual(new Vector(0.2, 0));
    });

    it('keeps fractional coordinates for curved Gecko borders', () => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const node = container({ topLeft: [px(5)] });
        node.bounds = new Bounds(2.25, 6.75, 20.25, 13.5);
        expect(new BoundCurves(node, 1).topLeftBorderBox).toEqual(new BoundCurves(node).topLeftBorderBox);
    });

    it.each(['blink', 'webkit'] as const)('aligns curved borders on the %s paint grid', (model) => {
        vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
        const node = container({ topLeft: [px(5)] });
        node.bounds = new Bounds(2.25, 6.75, 20.25, 13.5);
        const aligned = container({ topLeft: [px(5)] });
        aligned.bounds = new Bounds(2, 7, 21, 13);
        expect(new BoundCurves(node, 1).borderBox).toEqual(new BoundCurves(aligned).borderBox);
        expect(node.bounds).toEqual(new Bounds(2.25, 6.75, 20.25, 13.5));
        node.controlBounds = new Bounds(2.5, 7.5, 21.25, 14);
        expect(new BoundCurves(node, 1).borderBox).toEqual(new BoundCurves(node).borderBox);
    });

    it.each([0, 1, 2, 3])('walks the outer edge clockwise and inner edge back on side %i', (side) => {
        const c = new BoundCurves(container({}));
        const edge = (offset: number) => {
            const corners = [
                new Vector(offset, offset),
                new Vector(100 - offset, offset),
                new Vector(100 - offset, 100 - offset),
                new Vector(offset, 100 - offset)
            ];
            return [corners[side], corners[(side + 1) % 4]];
        };
        expect(parsePathForBorder(c, side)).toEqual([...edge(0), ...edge(4).reverse()]);
        expect(parsePathForBorderDoubleOuter(c, side)).toEqual([...edge(0), ...edge(4 / 3).reverse()]);
        expect(parsePathForBorderDoubleInner(c, side)).toEqual([...edge(8 / 3), ...edge(4).reverse()]);
        expect(parsePathForBorderStroke(c, side)).toEqual(edge(2));
    });
    it('insets content corners by the matching side, clamping collapsed radii', () => {
        const radius = [px(30), px(20)];
        const el = container({ topLeft: radius, topRight: radius, bottomRight: radius, bottomLeft: radius });
        Object.assign(el.styles, {
            borderLeftWidth: 3,
            borderRightWidth: 7,
            paddingLeft: px(9),
            paddingRight: px(5),
            paddingBottom: px(18),
            paddingTop: px(1)
        });
        const curves = new BoundCurves(el);
        const right = curves.topRightContentBox as BezierCurve;
        expect(right.start).toEqual(new Vector(70, 5));
        expect(right.end).toEqual(new Vector(88, 20));
        expect((curves.topLeftContentBox as BezierCurve).start).toEqual(new Vector(12, 20));
        expect(curves.bottomRightContentBox).toEqual(new Vector(88, 78));
        expect(curves.bottomLeftContentBox).toEqual(new Vector(12, 78));
    });

    it('keeps stroke and double borders inside their corners when a radius is smaller than the border', () => {
        const curves = new BoundCurves(container({ topRight: [px(1)] }));
        expect(curves.topRightBorderDoubleOuterBox).toEqual(new Vector(100 - 4 / 3, 4 / 3));
        expect(curves.topRightBorderDoubleInnerBox).toEqual(new Vector(100 - 8 / 3, 8 / 3));
        expect(curves.topRightBorderStroke).toEqual(new Vector(98, 2));
    });

    it('only resolves padding for the content path, once per box', () => {
        const el = container({ topRight: [px(30)] });
        const read = vi.fn(() => px(1));
        Object.defineProperty(el.styles, 'paddingTop', { get: read });
        const curves = new BoundCurves(el);
        expect(isBezierCurve(curves.topRightBorderBox)).toBe(true);
        expect(read).not.toHaveBeenCalled();
        expect(curves.topRightContentBox).toBe(curves.topRightContentBox);
        expect(read).toHaveBeenCalledOnce();
    });
    it('builds curved double/stroke boxes for a top-right-only radius (regression)', () => {
        // The top-right double-outer/double-inner/stroke boxes used to be
        // gated on the TOP-LEFT radii (upstream copy-paste), falling back to
        // straight Vector corners whenever only the top-right corner was
        // rounded — square corners under `border: double`.
        const curves = new BoundCurves(container({ topRight: [px(30), px(30)] }));

        expect(isBezierCurve(curves.topRightBorderDoubleOuterBox)).toBe(true);
        expect(isBezierCurve(curves.topRightBorderDoubleInnerBox)).toBe(true);
        expect(isBezierCurve(curves.topRightBorderStroke)).toBe(true);
    });

    it('preserves the join point of a border when only one axis collapses', () => {
        const curves = new BoundCurves(container({ topRight: [px(3), px(12)] }));
        const path = curves.topRightPaddingBox as BezierCurve;
        expect(path.start).toEqual(new Vector(96, 4));
        expect(path.end).toEqual(new Vector(96, 12));
    });

    it('keeps straight Vector corners for unrounded corners', () => {
        const curves = new BoundCurves(container({}));

        expect(isBezierCurve(curves.topRightBorderDoubleOuterBox)).toBe(false);
        expect(isBezierCurve(curves.topLeftBorderBox)).toBe(false);
    });

    it('scales all radii down proportionally when adjacent corners overlap', () => {
        // 40+40 = 80 < 100 fits; 60+60 = 120 > 100 must be scaled by 100/120.
        const curves = new BoundCurves(container({ topLeft: [px(60), px(60)], topRight: [px(60), px(60)] }));
        const outer = curves.topLeftBorderBox as BezierCurve;
        // curve start x is bounds.left (0); the horizontal radius is the
        // curve's extent from (0, ym) to (xm, y).
        expect(outer.end.x).toBeCloseTo(60 * (100 / 120), 6);
    });
});
