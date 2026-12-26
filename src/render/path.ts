import { BezierCurve, isBezierCurve } from './bezier-curve';
import { Vector } from './vector';
export const enum PathType {
    VECTOR = 0,
    BEZIER_CURVE = 1
}

export interface IPath {
    type: PathType;
    add(deltaX: number, deltaY: number): IPath;
}

export const equalPath = (a: Path[], b: Path[]): boolean => {
    if (a.length === b.length) {
        return a.some((v, i) => v === b[i]);
    }

    return false;
};

export const transformPath = (path: Path[], deltaX: number, deltaY: number, deltaW: number, deltaH: number): Path[] => {
    return path.map((point, index) => {
        switch (index) {
            case 0:
                return point.add(deltaX, deltaY);
            case 1:
                return point.add(deltaX + deltaW, deltaY);
            case 2:
                return point.add(deltaX + deltaW, deltaY + deltaH);
            case 3:
                return point.add(deltaX, deltaY + deltaH);
        }
        return point;
    });
};

/**
 * Move the edges of a border box path outwards, or inwards for negative
 * values. Rounded corners keep their centre, so their radii change as well.
 */
export const expandPath = (path: Path[], deltaX: number, deltaY: number): Path[] =>
    path.map((point, index) => {
        const x = index === 0 || index === 3 ? -deltaX : deltaX;
        const y = index < 2 ? -deltaY : deltaY;
        if (!isBezierCurve(point)) {
            return point.add(x, y);
        }
        const { start, end } = point;
        const even = index % 2 === 0;
        const center = even ? new Vector(end.x, start.y) : new Vector(start.x, end.y);
        const corner = even ? new Vector(start.x, end.y) : new Vector(end.x, start.y);
        const radiusX = Math.abs(corner.x - center.x);
        const radiusY = Math.abs(corner.y - center.y);
        if (Math.min(radiusX, radiusY, radiusX + deltaX, radiusY + deltaY) <= 0) {
            return corner.add(x, y);
        }
        return point.scale(center, 1 + deltaX / radiusX, 1 + deltaY / radiusY);
    });

export type Path = Vector | BezierCurve;
