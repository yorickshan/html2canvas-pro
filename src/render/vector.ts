import { IPath, Path, PathType } from './path';

export class Vector implements IPath {
    type: PathType;
    x: number;
    y: number;

    constructor(x: number, y: number) {
        this.type = PathType.VECTOR;
        this.x = x;
        this.y = y;
    }

    add(deltaX: number, deltaY: number): Vector {
        return new Vector(this.x + deltaX, this.y + deltaY);
    }
}

export const isVector = (path: Path): path is Vector => path.type === PathType.VECTOR;

export const rectanglePath = (
    left: number,
    top: number,
    right: number,
    bottom: number
): [Vector, Vector, Vector, Vector] => [
    new Vector(left, top),
    new Vector(right, top),
    new Vector(right, bottom),
    new Vector(left, bottom)
];
