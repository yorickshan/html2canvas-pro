import { describe, it, expect } from 'vitest';
import { PathType, equalPath, expandPath, transformPath } from '../path';
import { BezierCurve } from '../bezier-curve';
import { Vector } from '../vector';

describe('PathType', () => {
    it('has VECTOR and BEZIER_CURVE values', () => {
        expect(PathType.VECTOR).toBe(0);
        expect(PathType.BEZIER_CURVE).toBe(1);
    });
});

describe('equalPath', () => {
    it('returns false for two empty arrays (due to .some() semantics)', () => {
        expect(equalPath([], [])).toBe(false);
    });

    it('returns false for different length arrays', () => {
        const a = [new Vector(0, 0)];
        expect(equalPath(a, [])).toBe(false);
    });

    it('returns true when arrays share reference-equal elements', () => {
        const v1 = new Vector(1, 2);
        const v2 = new Vector(3, 4);
        const a = [v1, v2];
        const b = [v1, v2];
        expect(equalPath(a, b)).toBe(true);
    });

    it('returns false for different Vector instances', () => {
        const a = [new Vector(1, 2)];
        const b = [new Vector(1, 3)];
        expect(equalPath(a, b)).toBe(false);
    });
});

describe('transformPath', () => {
    it('translates vectors at index 0 with deltaX and deltaY', () => {
        const path = [new Vector(10, 20)];
        const result = transformPath(path, 5, 5, 2, 2);
        expect((result[0] as Vector | undefined)?.x).toBe(15);
        expect((result[0] as Vector | undefined)?.y).toBe(25);
    });

    it('handles empty path', () => {
        expect(transformPath([], 0, 0, 1, 1)).toEqual([]);
    });
});

describe('expandPath', () => {
    const corner = (radiusX: number, radiusY: number) =>
        new BezierCurve(
            new Vector(0, radiusY),
            new Vector(0, radiusY / 2),
            new Vector(radiusX / 2, 0),
            new Vector(radiusX, 0)
        );
    const square = [new Vector(0, 0), new Vector(100, 0), new Vector(100, 80), new Vector(0, 80)];

    it('moves every edge outwards or inwards', () => {
        expect(expandPath(square, 5, 10)).toEqual([
            new Vector(-5, -10),
            new Vector(105, -10),
            new Vector(105, 90),
            new Vector(-5, 90)
        ]);
        expect(expandPath(square, -5, -10)).toEqual([
            new Vector(5, 10),
            new Vector(95, 10),
            new Vector(95, 70),
            new Vector(5, 70)
        ]);
    });

    it('changes the radius of a rounded corner around its centre', () => {
        const [outer] = expandPath([corner(20, 20)], 10, 10) as [BezierCurve];
        expect(outer.start).toEqual(new Vector(-10, 20));
        expect(outer.end).toEqual(new Vector(20, -10));
        const [inner] = expandPath([corner(20, 20)], -5, -5) as [BezierCurve];
        expect(inner.start).toEqual(new Vector(5, 20));
        expect(inner.end).toEqual(new Vector(20, 5));
    });

    it('returns a square corner when no radius is left', () => {
        expect(expandPath([corner(20, 20)], -30, -30)).toEqual([new Vector(30, 30)]);
        expect(expandPath([corner(20, 0)], 5, 5)).toEqual([new Vector(-5, -5)]);
    });
});
