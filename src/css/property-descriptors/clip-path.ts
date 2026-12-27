import { IPropertyListDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { at } from '../../core/util';
import { CSSValue, isIdentToken, isIdentWithValue, nonWhiteSpace, parseFunctionArgs } from '../syntax/parser';
import { StringValueToken, TokenType } from '../syntax/tokenizer';
import {
    LengthPercentage,
    parsePosition,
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
export type ShapeRadius = LengthPercentage | 'closest-side' | 'farthest-side';

export interface NoneClipPath {
    type: CLIP_PATH_TYPE.NONE;
}

/**
 * inset(top right bottom left [ round <border-radius> ]?)
 * Amounts to cut from each side of the reference box.
 */
export interface InsetClipPath {
    type: CLIP_PATH_TYPE.INSET;
    /** rect() measures all edges from the top left, unlike inset(). */
    fromOrigin?: boolean;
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
    fillRule: CanvasFillRule;
    points: [LengthPercentage, LengthPercentage][];
}

/**
 * path( [ <fill-rule>, ]? <string> )
 * The string contains SVG path data in the element's local coordinate space.
 */
export interface PathClipPath {
    type: CLIP_PATH_TYPE.PATH;
    fillRule: CanvasFillRule;
    d: string;
}

/**
 * xywh( <length-percentage>{2} <length-percentage>{2} [ round <'border-radius'> ]? )
 * A rectangle at (x, y) with the given width and height, from the top-left
 * corner of the reference box. The optional round clause is parsed but
 * ignored (same as inset).
 */
export interface XywhClipPath {
    type: CLIP_PATH_TYPE.XYWH;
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

/**
 * Parse a shape-radius token: <length-percentage> | closest-side | farthest-side.
 * Defaults to 'closest-side' when no tokens are provided.
 */
const parseShapeRadius = (tokens: CSSValue[]): ShapeRadius => {
    const [first] = tokens;
    if (!first) return 'closest-side';
    if (isIdentToken(first)) {
        // Any unrecognised keyword (e.g. 'closest-corner') intentionally falls back to
        // 'closest-side' as the CSS spec requires unknown values to be treated as invalid
        // and the initial value of <shape-radius> is 'closest-side'.
        return first.value === 'farthest-side' ? 'farthest-side' : 'closest-side';
    }
    return parseOptionalCalcOrLength(first) ?? 'closest-side';
};

/**
 * inset( <length-percentage>{1,4} [ round <'border-radius'> ]? )
 * The 1-4 shorthand follows the same expansion as margin/padding:
 *   1 value  → all four sides
 *   2 values → top/bottom | left/right
 *   3 values → top | left/right | bottom
 *   4 values → top | right | bottom | left
 * The optional `round` clause (border-radius) is parsed but ignored.
 */
const parseInset = (values: CSSValue[]): InsetClipPath => {
    const lengths: LengthPercentage[] = [];
    for (const token of values) {
        if (token.type === TokenType.WHITESPACE_TOKEN) continue;
        if (isIdentToken(token) && token.value === 'round') break;
        const length = parseOptionalCalcOrLength(token);
        if (length) lengths.push(length);
    }
    const v0 = lengths[0] ?? ZERO_LENGTH;
    const v1 = lengths[1] ?? v0;
    const v2 = lengths[2] ?? v0;
    const v3 = lengths[3] ?? v1;
    return { type: CLIP_PATH_TYPE.INSET, top: v0, right: v1, bottom: v2, left: v3 };
};

/**
 * circle( [ <shape-radius> ]? [ at <position> ]? )
 */
const parseCircle = (values: CSSValue[]): CircleClipPath => {
    const nonWs = values.filter(nonWhiteSpace);
    const atIdx = nonWs.findIndex((t) => isIdentWithValue(t, 'at'));
    const radiusTokens = atIdx === -1 ? nonWs : nonWs.slice(0, atIdx);
    const [cx, cy] = parsePosition(atIdx === -1 ? [] : nonWs.slice(atIdx + 1));
    return {
        type: CLIP_PATH_TYPE.CIRCLE,
        radius: parseShapeRadius(radiusTokens),
        cx,
        cy
    };
};

/**
 * ellipse( [ <shape-radius>{2} ]? [ at <position> ]? )
 */
const parseEllipse = (values: CSSValue[]): EllipseClipPath => {
    const nonWs = values.filter(nonWhiteSpace);
    const atIdx = nonWs.findIndex((t) => isIdentWithValue(t, 'at'));
    const radiusTokens = atIdx === -1 ? nonWs : nonWs.slice(0, atIdx);
    const [cx, cy] = parsePosition(atIdx === -1 ? [] : nonWs.slice(atIdx + 1));
    return {
        type: CLIP_PATH_TYPE.ELLIPSE,
        rx: parseShapeRadius(radiusTokens.slice(0, 1)),
        ry: parseShapeRadius(radiusTokens.slice(1, 2)),
        cx,
        cy
    };
};

/** A leading `evenodd` or `nonzero` keyword, nonzero by default. */
const parseFillRule = (values: CSSValue[]): CanvasFillRule =>
    values.some((token) => isIdentWithValue(token, 'evenodd')) ? 'evenodd' : 'nonzero';

/**
 * polygon( [ <fill-rule>, ]? [ <length-percentage> <length-percentage> ]# )
 * Each comma-separated group defines one vertex (x y).
 */
const parsePolygon = (values: CSSValue[]): PolygonClipPath => {
    const args = parseFunctionArgs(values);
    const points: [LengthPercentage, LengthPercentage][] = [];
    for (const arg of args) {
        if (arg.length === 1 && arg[0] && isIdentToken(arg[0])) continue; // fill-rule
        const x = arg[0] && parseOptionalCalcOrLength(arg[0]);
        const y = arg[1] && parseOptionalCalcOrLength(arg[1]);
        if (x && y) points.push([x, y]);
    }
    return { type: CLIP_PATH_TYPE.POLYGON, fillRule: parseFillRule(values), points };
};

/**
 * path( [ <fill-rule>, ]? <string> )
 * The string value is the SVG path data (coordinates in the element's local space).
 */
const parsePath = (values: CSSValue[]): PathClipPath | NoneClipPath => {
    const stringToken = values.find((t) => t.type === TokenType.STRING_TOKEN) as StringValueToken | undefined;
    if (!stringToken) return NONE;
    return { type: CLIP_PATH_TYPE.PATH, fillRule: parseFillRule(values), d: stringToken.value };
};

/**
 * xywh( <length-percentage>{2} <length-percentage>{2} [ round <'border-radius'> ]? )
 * Values are x, y, width, height in that order. All four are required for a
 * valid shape; anything else falls back to NONE.
 */
const parseXywh = (values: CSSValue[]): XywhClipPath | NoneClipPath => {
    const lengths: LengthPercentage[] = [];
    for (const token of values) {
        if (token.type === TokenType.WHITESPACE_TOKEN) continue;
        if (isIdentToken(token) && token.value === 'round') break;
        const length = parseOptionalCalcOrLength(token);
        if (length) lengths.push(length);
    }
    if (lengths.length < 4) return NONE;
    return {
        type: CLIP_PATH_TYPE.XYWH,
        x: at(lengths, 0),
        y: at(lengths, 1),
        width: at(lengths, 2),
        height: at(lengths, 3)
    };
};

/**
 * rect( [ <length-percentage> | auto ]{4} [ round <'border-radius'> ]? )
 * Distances from the top/right/bottom/left edges — the same shape as inset,
 * except `auto` means zero inset for top/left and full extent for
 * right/bottom. Expressed as an InsetClipPath, so it reuses the inset
 * renderer untouched.
 */
const parseRect = (values: CSSValue[]): InsetClipPath | NoneClipPath => {
    const lengths: (LengthPercentage | 'auto')[] = [];
    for (const token of values) {
        if (token.type === TokenType.WHITESPACE_TOKEN) continue;
        if (isIdentToken(token)) {
            if (token.value === 'round') break;
            if (token.value === 'auto') {
                lengths.push('auto');
                continue;
            }
            return NONE;
        }
        const length = parseOptionalCalcOrLength(token);
        if (length) lengths.push(length);
    }
    if (lengths.length !== 4) return NONE;

    // auto resolves per-edge at parse time using absolute percentages.
    const resolve = (value: LengthPercentage | 'auto', edge: 'top' | 'right' | 'bottom' | 'left'): LengthPercentage => {
        if (value !== 'auto') return value;
        return edge === 'top' || edge === 'left' ? ZERO_LENGTH : HUNDRED_PERCENT;
    };
    return {
        type: CLIP_PATH_TYPE.INSET,
        fromOrigin: true,
        top: resolve(at(lengths, 0), 'top'),
        right: resolve(at(lengths, 1), 'right'),
        bottom: resolve(at(lengths, 2), 'bottom'),
        left: resolve(at(lengths, 3), 'left')
    };
};

const parseShape = (token: CSSValue): ClipPathValue => {
    if (token.type !== TokenType.FUNCTION) return NONE;
    switch (token.name) {
        case 'inset':
            return parseInset(token.values);
        case 'circle':
            return parseCircle(token.values);
        case 'ellipse':
            return parseEllipse(token.values);
        case 'polygon':
            return parsePolygon(token.values);
        case 'path':
            return parsePath(token.values);
        case 'xywh':
            return parseXywh(token.values);
        case 'rect':
            return parseRect(token.values);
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
        return { ...(shape ?? parseInset([])), box };
    }
};
