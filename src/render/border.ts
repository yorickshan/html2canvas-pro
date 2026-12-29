import { Path } from './path';
import { BoundCurves } from './bound-curves';
import { isBezierCurve } from './bezier-curve';

import { at } from '../core/util';
import type { ElementContainer } from '../dom/element-container';

// An outline shares border geometry and painting, but has no control
// theme, fieldset legend, content or stacking context of its own.
export interface BorderPaint {
    readonly curves: BoundCurves;
    readonly container: Pick<
        ElementContainer,
        'bounds' | 'layoutZoom' | 'controlBorder' | 'legendBounds' | 'blinkGrid'
    >;
}

export const sidePath = (outer: readonly Path[], inner: readonly Path[], side: number): Path[] => {
    const next = (side + 1) % 4;
    return createPathFromCurves(at(outer, side), at(inner, side), at(outer, next), at(inner, next));
};

export const parsePathForBorder = (curves: BoundCurves, side: number): Path[] =>
    sidePath(curves.borderBox, curves.paddingBox, side);

export const parsePathForBorderDoubleOuter = (curves: BoundCurves, side: number): Path[] =>
    sidePath(curves.borderBox, curves.borderDoubleOuterBox, side);

export const parsePathForBorderDoubleInner = (curves: BoundCurves, side: number): Path[] =>
    sidePath(curves.borderDoubleInnerBox, curves.paddingBox, side);

export const parsePathForBorderStroke = (curves: BoundCurves, side: number): Path[] =>
    createStrokePathFromCurves(at(curves.borderStroke, side), at(curves.borderStroke, (side + 1) % 4));

const createStrokePathFromCurves = (outer1: Path, outer2: Path): Path[] => {
    const path = [];
    if (isBezierCurve(outer1)) {
        path.push(outer1.subdivide(0.5, false));
    } else {
        path.push(outer1);
    }

    if (isBezierCurve(outer2)) {
        path.push(outer2.subdivide(0.5, true));
    } else {
        path.push(outer2);
    }

    return path;
};

const createPathFromCurves = (outer1: Path, inner1: Path, outer2: Path, inner2: Path): Path[] => {
    const path = createStrokePathFromCurves(outer1, outer2);

    if (isBezierCurve(inner2)) {
        path.push(inner2.subdivide(0.5, true).reverse());
    } else {
        path.push(inner2);
    }

    if (isBezierCurve(inner1)) {
        path.push(inner1.subdivide(0.5, false).reverse());
    } else {
        path.push(inner1);
    }

    return path;
};
