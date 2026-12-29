import { IPropertyListDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { expandBorderSides } from '../types';
import { CSSValue, isIdentToken, isIdentWithValue, parseFunctionArgs } from '../syntax/parser';
import { StringValueToken, TokenType } from '../syntax/tokenizer';
import {
    LengthPercentage,
    parsePosition,
    FIFTY_PERCENT,
    HUNDRED_PERCENT,
    ZERO_LENGTH,
    parseOptionalCalcOrLength
} from '../types/length-percentage';
import { Context } from '../../core/context';

export const enum CLIP_PATH_TYPE {
    NONE = 0,
    INSET = 1,
    CIRCLE = 2,
    ELLIPSE = 3,
    POLYGON = 4,
    PATH = 5,
    XYWH = 6
}

/** Radius keyword or length-percentage for circle/ellipse. */
export type ShapeRadius = LengthPercentage | 'closest-side' | 'farthest-side' | 'closest-corner' | 'farthest-corner';
type Corner = [LengthPercentage, LengthPercentage];
export type ClipRadii = [Corner, Corner, Corner, Corner];

export interface NoneClipPath {
    type: CLIP_PATH_TYPE.NONE;
}

/**
 * inset(top right bottom left [ round <border-radius> ]?)
 * Amounts to cut from each side of the reference box.
 */
export interface InsetClipPath {
    type: CLIP_PATH_TYPE.INSET;
    /** A geometry box without a shape can inherit the box's corner curves. */
    boxOnly?: true;
    /** rect() measures all edges from the top left, unlike inset(). */
    fromOrigin?: boolean;
    radii?: ClipRadii;
    top: LengthPercentage;
    right: LengthPercentage;
    bottom: LengthPercentage;
    left: LengthPercentage;
}

/**
 * circle( [ <shape-radius> ]? [ at <position> ]? )
 */
export interface CircleClipPath {
    type: CLIP_PATH_TYPE.CIRCLE;
    radius: ShapeRadius;
    cx: LengthPercentage;
    cy: LengthPercentage;
}

/**
 * ellipse( [ <shape-radius>{2} ]? [ at <position> ]? )
 */
export interface EllipseClipPath {
    type: CLIP_PATH_TYPE.ELLIPSE;
    rx: ShapeRadius;
    ry: ShapeRadius;
    cx: LengthPercentage;
    cy: LengthPercentage;
}

/**
 * polygon( [ <fill-rule>, ]? [ <length-percentage> <length-percentage> ]# )
 */
export interface PolygonClipPath {
    type: CLIP_PATH_TYPE.POLYGON;
    points: [LengthPercentage, LengthPercentage][];
    fillRule?: CanvasFillRule;
}

/**
 * path( [ <fill-rule>, ]? <string> )
 * The string contains SVG path data in the element's local coordinate space.
 */
export interface PathClipPath {
    type: CLIP_PATH_TYPE.PATH;
    d: string;
    fillRule?: CanvasFillRule;
}

/**
 * xywh( <length-percentage>{2} <length-percentage>{2} [ round <'border-radius'> ]? )
 * A rectangle at (x, y) with the given width and height, from the top-left
 * corner of the reference box.
 */
export interface XywhClipPath {
    type: CLIP_PATH_TYPE.XYWH;
    radii?: ClipRadii;
    x: LengthPercentage;
    y: LengthPercentage;
    width: LengthPercentage;
    height: LengthPercentage;
}

type ReferenceBox = 'border-box' | 'padding-box' | 'content-box';
export type ClipPathValue = (
    NoneClipPath | InsetClipPath | CircleClipPath | EllipseClipPath | PolygonClipPath | PathClipPath | XywhClipPath
) & { box?: ReferenceBox };

const NONE: NoneClipPath = { type: CLIP_PATH_TYPE.NONE };

// Keep percentages unresolved. CSS resolves each axis against the reference
// box, then scales overlapping corners into the smaller clipped rectangle.
const parseRadii = (values: CSSValue[], start: number): ClipRadii | undefined => {
    const horizontal: LengthPercentage[] = [];
    let axis = horizontal;
    for (let i = start; i < values.length; i++) {
        const token = values[i]!;
        if (token.type === TokenType.WHITESPACE_TOKEN) continue;
        if (token.type === TokenType.DELIM_TOKEN && token.value === '/') {
            if (axis !== horizontal || !axis.length) return;
            axis = [];
            continue;
        }
        const length = parseOptionalCalcOrLength(token);
        if (!length || axis.length === 4) return;
        axis.push(length);
    }
    if (!axis.length) return;
    const x = expandBorderSides(horizontal);
    const y = axis === horizontal ? x : expandBorderSides(axis);
    return [
        [x[0], y[0]],
        [x[1], y[1]],
        [x[2], y[2]],
        [x[3], y[3]]
    ];
};

const parseRectangle = (name: string, values: CSSValue[]): InsetClipPath | XywhClipPath | NoneClipPath => {
    const lengths: LengthPercentage[] = [];
    let radii: ClipRadii | undefined;
    for (let i = 0; i < values.length; i++) {
        const token = values[i]!;
        if (token.type === TokenType.WHITESPACE_TOKEN) continue;
        if (isIdentToken(token)) {
            if (token.value === 'round') {
                radii = parseRadii(values, i + 1);
                break;
            }
            if (name === 'rect') {
                if (token.value !== 'auto') return NONE;
                // rect() measures every edge from the top-left corner.
                lengths.push(lengths.length === 1 || lengths.length === 2 ? HUNDRED_PERCENT : ZERO_LENGTH);
                continue;
            }
        }
        const length = parseOptionalCalcOrLength(token);
        if (length) lengths.push(length);
    }
    if (name !== 'inset' && lengths.length !== 4) return NONE;
    if (name === 'xywh') {
        const [x, y, width, height] = lengths;
        if (!x || !y || !width || !height) return NONE;
        const shape: XywhClipPath = { type: CLIP_PATH_TYPE.XYWH, x, y, width, height };
        if (radii) shape.radii = radii;
        return shape;
    }
    const [top, right, bottom, left] = expandBorderSides(lengths.length ? lengths : [ZERO_LENGTH]);
    const shape: InsetClipPath = { type: CLIP_PATH_TYPE.INSET, top, right, bottom, left };
    if (name === 'rect') shape.fromOrigin = true;
    if (radii) shape.radii = radii;
    return shape;
};

const parseRadial = (name: string, values: CSSValue[]): CircleClipPath | EllipseClipPath => {
    let rx: ShapeRadius | undefined;
    let ry: ShapeRadius | undefined;
    let cx: LengthPercentage = FIFTY_PERCENT;
    let cy: LengthPercentage = FIFTY_PERCENT;
    for (let i = 0; i < values.length; i++) {
        const token = values[i]!;
        if (token.type === TokenType.WHITESPACE_TOKEN) continue;
        if (isIdentWithValue(token, 'at')) {
            [cx, cy] = parsePosition(values.slice(i + 1));
            break;
        }
        const radius = isIdentToken(token)
            ? token.value === 'farthest-side' || token.value === 'closest-corner' || token.value === 'farthest-corner'
                ? token.value
                : 'closest-side'
            : (parseOptionalCalcOrLength(token) ?? 'closest-side');
        if (rx === undefined) rx = radius;
        else ry ??= radius;
    }
    rx ??= 'closest-side';
    return name === 'circle'
        ? { type: CLIP_PATH_TYPE.CIRCLE, radius: rx, cx, cy }
        : { type: CLIP_PATH_TYPE.ELLIPSE, rx, ry: ry ?? 'closest-side', cx, cy };
};

/**
 * polygon( [ <fill-rule>, ]? [ <length-percentage> <length-percentage> ]# )
 * Each comma-separated group defines one vertex (x y).
 */
const parsePolygon = (values: CSSValue[]): PolygonClipPath => {
    const args = parseFunctionArgs(values);
    const points: [LengthPercentage, LengthPercentage][] = [];
    let fillRule: CanvasFillRule = 'nonzero';
    for (const arg of args) {
        if (arg.length === 1 && arg[0] && isIdentWithValue(arg[0], 'evenodd')) {
            fillRule = 'evenodd';
            continue;
        }
        const x = arg[0] && parseOptionalCalcOrLength(arg[0]);
        const y = arg[1] && parseOptionalCalcOrLength(arg[1]);
        if (x && y) points.push([x, y]);
    }
    return { type: CLIP_PATH_TYPE.POLYGON, points, fillRule };
};

/**
 * path( [ <fill-rule>, ]? <string> )
 * The string value is the SVG path data (coordinates in the element's local space).
 */
const parsePath = (values: CSSValue[]): PathClipPath | NoneClipPath => {
    const stringToken = values.find((t) => t.type === TokenType.STRING_TOKEN) as StringValueToken | undefined;
    if (!stringToken) return NONE;
    const fillRule = values.some((t) => isIdentWithValue(t, 'evenodd')) ? 'evenodd' : 'nonzero';
    return { type: CLIP_PATH_TYPE.PATH, d: stringToken.value, fillRule };
};

const parseShape = (token: CSSValue): ClipPathValue => {
    if (token.type !== TokenType.FUNCTION) return NONE;
    switch (token.name) {
        case 'inset':
        case 'xywh':
        case 'rect':
            return parseRectangle(token.name, token.values);
        case 'circle':
        case 'ellipse':
            return parseRadial(token.name, token.values);
        case 'polygon':
            return parsePolygon(token.values);
        case 'path':
            return parsePath(token.values);
        default:
            return NONE;
    }
};

export const clipPath: IPropertyListDescriptor<ClipPathValue> = {
    name: 'clip-path',
    initialValue: 'none',
    prefix: false,
    type: PropertyDescriptorParsingType.LIST,
    parse: (_context: Context, tokens: CSSValue[]): ClipPathValue => {
        // Computed values can put the reference box on either side of a shape.
        let box: ReferenceBox | undefined;
        let shape: ClipPathValue | undefined;
        for (const token of tokens) {
            if (token.type === TokenType.WHITESPACE_TOKEN) continue;
            if (
                isIdentToken(token) &&
                (token.value === 'content-box' || token.value === 'padding-box' || token.value === 'border-box')
            ) {
                box = token.value;
            } else {
                shape = parseShape(token);
            }
        }
        if (!box) return shape ?? NONE;
        if (shape?.type === CLIP_PATH_TYPE.NONE) return NONE;
        if (shape) return { ...shape, box };
        return {
            type: CLIP_PATH_TYPE.INSET,
            box,
            boxOnly: true,
            top: ZERO_LENGTH,
            right: ZERO_LENGTH,
            bottom: ZERO_LENGTH,
            left: ZERO_LENGTH
        };
    }
};
