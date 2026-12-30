/**
 * CSS property readers and the shared LRU value cache. Keep the cache
 * policy here so ordinary styles, counters and pseudo-elements agree.
 */
import { FEATURES } from '../core/features';
import { isBlink } from '../core/paint-model';
import type { CSSParsedDeclaration } from './index';
import { CSSPropertyDescriptor, PropertyDescriptorParsingType } from './property-descriptor';
import { backgroundClip } from './property-descriptors/background-clip';
import { backgroundColor } from './property-descriptors/background-color';
import { backgroundImage } from './property-descriptors/background-image';
import { backgroundOrigin } from './property-descriptors/background-origin';
import { backgroundPosition } from './property-descriptors/background-position';
import { backgroundRepeat } from './property-descriptors/background-repeat';
import { backgroundSize } from './property-descriptors/background-size';
import {
    borderBottomColor,
    borderLeftColor,
    borderRightColor,
    borderTopColor
} from './property-descriptors/border-color';
import {
    borderBottomLeftRadius,
    borderBottomRightRadius,
    borderTopLeftRadius,
    borderTopRightRadius
} from './property-descriptors/border-radius';
import {
    BORDER_STYLE,
    borderBottomStyle,
    borderLeftStyle,
    borderRightStyle,
    borderTopStyle
} from './property-descriptors/border-style';
import {
    borderBottomWidth,
    borderLeftWidth,
    borderRightWidth,
    borderTopWidth
} from './property-descriptors/border-width';
import { clipPath } from './property-descriptors/clip-path';
import { color } from './property-descriptors/color';
import { direction } from './property-descriptors/direction';
import { fontFamily } from './property-descriptors/font-family';
import { fontSize } from './property-descriptors/font-size';
import { letterSpacing } from './property-descriptors/letter-spacing';
import { lineBreak } from './property-descriptors/line-break';
import { lineHeight } from './property-descriptors/line-height';
import { listStyleImage } from './property-descriptors/list-style-image';
import { listStylePosition } from './property-descriptors/list-style-position';
import { LIST_STYLE_TYPE, listStyleType } from './property-descriptors/list-style-type';
import { marginBottom, marginLeft, marginRight, marginTop } from './property-descriptors/margin';
import { overflowWrap } from './property-descriptors/overflow-wrap';
import { paddingBottom, paddingLeft, paddingRight, paddingTop } from './property-descriptors/padding';
import { textAlign } from './property-descriptors/text-align';
import { position } from './property-descriptors/position';
import { textShadow } from './property-descriptors/text-shadow';
import { textSecurity, textTransform } from './property-descriptors/text-transform';
import { transform } from './property-descriptors/transform';
import { transformOrigin } from './property-descriptors/transform-origin';
import { rotate } from './property-descriptors/rotate';
import { visibility } from './property-descriptors/visibility';
import { wordBreak } from './property-descriptors/word-break';
import { whiteSpace } from './property-descriptors/white-space';
import { writingMode } from './property-descriptors/writing-mode';
import { zIndex } from './property-descriptors/z-index';
import { Parser, type CSSValue } from './syntax/parser';
import { TokenType } from './syntax/token-types';
import { LRUMap } from '../core/lru-map';
import { color as colorType, TRANSPARENT_COLOR, type Color } from './types/color';
import { angle } from './types/angle';
import { image } from './types/image';
import { type CSSGradientImage, isGradient } from './types/image-types';
import { time } from './types/time';
import { opacity } from './property-descriptors/opacity';
import { textDecorationStyle } from './property-descriptors/text-decoration-style';
import { textDecorationThickness } from './property-descriptors/text-decoration-thickness';
import { textUnderlineOffset } from './property-descriptors/text-underline-offset';
import { type LengthPercentage, isLengthPercentage, ZERO_LENGTH } from './types/length-percentage';
import { isLength } from './types/length';
import { fontWeight } from './property-descriptors/font-weight';
import { fontVariant } from './property-descriptors/font-variant';
import { fontStyle } from './property-descriptors/font-style';
import { animationDuration } from './property-descriptors/animation-duration';
import { boxShadow } from './property-descriptors/box-shadow';
import { paintOrder } from './property-descriptors/paint-order';
import { webkitTextStrokeColor } from './property-descriptors/webkit-text-stroke-color';
import { webkitTextStrokeWidth } from './property-descriptors/webkit-text-stroke-width';
import { webkitLineClamp } from './property-descriptors/webkit-line-clamp';
import { Context } from '../core/context';
import { objectFit } from './property-descriptors/object-fit';
import { textOverflow } from './property-descriptors/text-overflow';
import { imageRendering } from './property-descriptors/image-rendering';
import { mixBlendMode } from './property-descriptors/mix-blend-mode';
import { filter } from './property-descriptors/filter';
import { fontVariantLigatures } from './property-descriptors/font-variant-ligatures';
import { zoom } from './property-descriptors/zoom';
import { objectPosition } from './property-descriptors/object-position';
import { backgroundBlendMode } from './property-descriptors/background-blend-mode';
import { borderImageSource } from './property-descriptors/border-image-source';
import { borderImageSlice } from './property-descriptors/border-image-slice';
import { borderImageRepeat } from './property-descriptors/border-image-repeat';
import { boxDecorationBreak } from './property-descriptors/box-decoration-break';
import { accentColor } from './property-descriptors/accent-color';
import { webkitTextFillColor } from './property-descriptors/webkit-text-fill-color';
import { isolation } from './property-descriptors/isolation';
import { willChange } from './property-descriptors/will-change';
import { contain } from './property-descriptors/contain';
import { OUTLINE_STYLE, outlineColor, outlineOffset, outlineStyle, outlineWidth } from './property-descriptors/outline';
import { backdropFilter } from './property-descriptors/backdrop-filter';
import {
    maskImage,
    maskMode,
    maskClip,
    maskOrigin,
    maskComposite,
    maskPosition,
    maskRepeat,
    maskSize
} from './property-descriptors/mask';
import { textEmphasisColor, textEmphasisPosition, textEmphasisStyle } from './property-descriptors/text-emphasis';
import { borderImageOutset, borderImageWidth } from './property-descriptors/border-image-width';
import { webkitBoxReflect } from './property-descriptors/webkit-box-reflect';
import { translate } from './property-descriptors/translate';
import { scale } from './property-descriptors/scale';
import { PARSE_CACHE_MAX_PER_DESCRIPTOR } from '../core/constants';

const parseCache = new WeakMap<CSSPropertyDescriptor<unknown>, LRUMap<string, unknown>>();

const cacheFor = (descriptor: CSSPropertyDescriptor<unknown>): LRUMap<string, unknown> | undefined => {
    // Images register URLs with the current cache and image-set depends on
    // this window's DPR. Always run descriptors with side effects.
    if (
        descriptor.skipCache ||
        (descriptor.type === PropertyDescriptorParsingType.TYPE_VALUE && descriptor.format === 'image')
    )
        return undefined;
    let values = parseCache.get(descriptor);
    if (!values) {
        values = new LRUMap(PARSE_CACHE_MAX_PER_DESCRIPTOR);
        parseCache.set(descriptor, values);
    }
    return values;
};

export const parse = <T>(context: Context, descriptor: CSSPropertyDescriptor<T>, style?: string | null): T =>
    readValue(context, descriptor, style, cacheFor(descriptor)) as T;

const readValue = (
    context: Context,
    descriptor: CSSPropertyDescriptor<unknown>,
    style: string | null | undefined,
    values: LRUMap<string, unknown> | undefined
): unknown => {
    // Most computed strings are already canonical. Avoid converting and
    // trimming them on cache hits. Only the normalised key enters the LRU.
    const raw = style ?? descriptor.initialValue;
    const cached = values?.get(raw);
    if (cached !== undefined) return cached;
    // Whitespace-only computed values in shadow trees (#225) mean "initial".
    const rawValue = raw.toString().trim() || descriptor.initialValue;
    if (values && rawValue !== raw) {
        const normalised = values.get(rawValue);
        if (normalised !== undefined) return normalised;
    }
    const result = parseValue(context, descriptor, rawValue);
    values?.set(rawValue, result);
    return result;
};

const parseValue = (context: Context, descriptor: CSSPropertyDescriptor<unknown>, rawValue: string): unknown => {
    // Computed keyword properties may contain several components, e.g.
    // "layout paint" or "oblique 15deg". Let the descriptor read the whole
    // value instead of requiring a single identifier.
    if (descriptor.type === PropertyDescriptorParsingType.IDENT_VALUE) {
        return descriptor.parse(context, rawValue);
    }
    // Image descriptors run on every element. The default keyword needs
    // only a fresh identifier, with no tokenizer or parser allocation.
    if (rawValue === 'none') {
        const token = { type: TokenType.IDENT_TOKEN, value: rawValue } as const;
        if (descriptor.type === PropertyDescriptorParsingType.VALUE) return descriptor.parse(context, token);
        if (descriptor.type === PropertyDescriptorParsingType.LIST) return descriptor.parse(context, [token]);
    }
    const parser = Parser.create(rawValue);
    switch (descriptor.type) {
        case PropertyDescriptorParsingType.VALUE:
            return descriptor.parse(context, parser.parseComponentValue());
        case PropertyDescriptorParsingType.LIST:
            return descriptor.parse(context, parser.parseComponentValues());
        case PropertyDescriptorParsingType.TOKEN_VALUE:
            return parser.parseComponentValue();
        case PropertyDescriptorParsingType.TYPE_VALUE: {
            const value = parser.parseComponentValue();
            switch (descriptor.format) {
                case 'angle':
                    return angle.parse(context, value);
                case 'color':
                    return colorType.parse(context, value);
                case 'image':
                    return image.parse(context, value);
                case 'length':
                    return isLength(value) ? value : ZERO_LENGTH;
                case 'length-percentage':
                    return isLengthPercentage(value) ? value : ZERO_LENGTH;
                case 'time':
                    return time.parse(context, value);
            }
        }
    }
};

// Bind each descriptor to its value cache once. Readers never close over
// a capture or a document. Resource descriptors still run on every element.
// Dropping an unused binding is safe. cacheFor also initializes the
// private cache on first use, and only calling the reader parses a value.
/* @__NO_SIDE_EFFECTS__ */
const reader = <T>(descriptor: CSSPropertyDescriptor<T>) => {
    const values = cacheFor(descriptor);
    let initial: T | undefined;
    return (context: Context, style?: string): T => {
        // Inactive groups share a single, context-independent initial
        // value. Exclude all descriptors that register or select images.
        if (style === undefined && values) {
            if (initial === undefined) initial = readValue(context, descriptor, style, values) as T;
            return initial;
        }
        return readValue(context, descriptor, style, values) as T;
    };
};

// Repeated backgrounds often differ only in their position. Reuse a
// single pure gradient, never the layer list. An image-set() can itself
// select a gradient, so the outer function must also be a gradient.
const gradients = new WeakMap<Context, LRUMap<string, CSSGradientImage>>();
const readLayers = reader(backgroundImage);
const readBackgroundImage = (context: Context, style?: string) => {
    if (!style || style === 'none' || !/^[a-z-]+-gradient\(/.test(style)) return readLayers(context, style);
    let cache = gradients.get(context);
    const hit = cache?.get(style);
    if (hit) return [hit];
    const layers = readLayers(context, style);
    if (layers.length === 1 && isGradient(layers[0]!)) {
        if (!cache) gradients.set(context, (cache = new LRUMap(16)));
        cache.set(style, layers[0]!);
    }
    return layers;
};

const readAnimationDuration = reader(animationDuration);
const readBackgroundClip = reader(backgroundClip);
const readBackgroundColor = reader<Color>(backgroundColor);
const readBackgroundOrigin = reader(backgroundOrigin);
const readBackgroundPosition = reader(backgroundPosition);
const readBackgroundRepeat = reader(backgroundRepeat);
const readBackgroundSize = reader(backgroundSize);
const readBorderTopColor = reader<Color>(borderTopColor);
const readBorderRightColor = reader<Color>(borderRightColor);
const readBorderBottomColor = reader<Color>(borderBottomColor);
const readBorderLeftColor = reader<Color>(borderLeftColor);
const readBorderTopLeftRadius = reader(borderTopLeftRadius);
const readBorderTopRightRadius = reader(borderTopRightRadius);
const readBorderBottomRightRadius = reader(borderBottomRightRadius);
const readBorderBottomLeftRadius = reader(borderBottomLeftRadius);
const readBorderTopStyle = reader(borderTopStyle);
const readBorderRightStyle = reader(borderRightStyle);
const readBorderBottomStyle = reader(borderBottomStyle);
const readBorderLeftStyle = reader(borderLeftStyle);
const readBorderTopWidth = reader(borderTopWidth);
const readBorderRightWidth = reader(borderRightWidth);
const readBorderBottomWidth = reader(borderBottomWidth);
const readBorderLeftWidth = reader(borderLeftWidth);
const readBoxShadow = reader(boxShadow);
const readClipPath = reader(clipPath);
const readColor = reader<Color>(color);
const readDirection = reader(direction);
const readFontFamily = reader(fontFamily);
const readFontSize = reader<LengthPercentage>(fontSize);
const readFontStyle = reader(fontStyle);
const readFontVariant = reader(fontVariant);
const readFontWeight = reader(fontWeight);
const readLetterSpacing = reader(letterSpacing);
const readLineBreak = reader(lineBreak);
const readLineHeight = reader<CSSValue>(lineHeight);
const readListStyleImage = reader(listStyleImage);
const readListStylePosition = reader(listStylePosition);
const readListStyleType = reader(listStyleType);
const readMarginTop = reader<CSSValue>(marginTop);
const readMarginRight = reader<CSSValue>(marginRight);
const readMarginBottom = reader<CSSValue>(marginBottom);
const readMarginLeft = reader<CSSValue>(marginLeft);
const readOpacity = reader(opacity);
const readOverflowWrap = reader(overflowWrap);
const readPaddingTop = reader<LengthPercentage>(paddingTop);
const readPaddingRight = reader<LengthPercentage>(paddingRight);
const readPaddingBottom = reader<LengthPercentage>(paddingBottom);
const readPaddingLeft = reader<LengthPercentage>(paddingLeft);
const readPaintOrder = reader(paintOrder);
const readPosition = reader(position);
const readTextAlign = reader(textAlign);
const readTextDecorationStyle = reader(textDecorationStyle);
const readTextDecorationThickness = reader(textDecorationThickness);
const readTextUnderlineOffset = reader(textUnderlineOffset);
const readTextShadow = reader(textShadow);
const readTextTransform = reader(textTransform);
const readTextMask = reader(textSecurity);
const readTextOverflow = reader(textOverflow);
const readTransform = reader(transform);
const readTransformOrigin = reader(transformOrigin);
const readRotate = reader(rotate);
const readTranslate = reader(translate);
const readScale = reader(scale);
const readVisibility = reader(visibility);
const readWebkitTextStrokeColor = reader<Color>(webkitTextStrokeColor);
const readWebkitTextStrokeWidth = reader(webkitTextStrokeWidth);
const readWebkitLineClamp = reader(webkitLineClamp);
const readWordBreak = reader(wordBreak);
const readWhiteSpace = reader(whiteSpace);
const readWritingMode = reader(writingMode);
const readZIndex = reader(zIndex);
const readObjectFit = reader(objectFit);
const readImageRendering = reader(imageRendering);
const readMixBlendMode = reader(mixBlendMode);
const readFilter = reader(filter);
const readFontVariantLigatures = reader(fontVariantLigatures);
const readZoom = reader(zoom);
const readObjectPosition = reader(objectPosition);
const readBackgroundBlendMode = reader(backgroundBlendMode);
const readBorderImageSource = reader(borderImageSource);
const readBorderImageSlice = reader(borderImageSlice);
const readBorderImageRepeat = reader(borderImageRepeat);
const readBoxDecorationBreak = reader(boxDecorationBreak);
const readAccentColor = reader(accentColor);
const readWebkitTextFillColor = reader(webkitTextFillColor);
const readIsolation = reader(isolation);
const readWillChange = reader(willChange);
// Only some stacking hints bound backdrop sampling. Match complete items
// in the computed list, including aliases that Blink still honours.
const backdropHint = (hints: string): boolean =>
    /(?:^|,)\s*(?:(?:-webkit-)?(?:filter|opacity)|backdrop-filter)\s*(?:,|$)/i.test(hints) ||
    (FEATURES.BACKDROP_ROOTS.blendHint && /(?:^|,)\s*(?:clip-path|mix-blend-mode)\s*(?:,|$)/i.test(hints)) ||
    (FEATURES.BACKDROP_ROOTS.maskHint && /(?:^|,)\s*mask(?:-image)?\s*(?:,|$)/i.test(hints)) ||
    (FEATURES.BACKDROP_ROOTS.aliases && /(?:^|,)\s*-webkit-(?:clip-path|mask(?:-image)?)\s*(?:,|$)/i.test(hints));
const readContain = reader(contain);
const readOutlineColor = reader(outlineColor);
const readOutlineStyle = reader(outlineStyle);
const readOutlineWidth = reader<number>(outlineWidth);
const readOutlineOffset = reader<number>(outlineOffset);
const readBackdropFilter = reader(backdropFilter);
const readMaskImage = reader(maskImage);
const readMaskMode = reader(maskMode);
const readMaskComposite = reader(maskComposite);
const readMaskClip = reader(maskClip);
const readMaskOrigin = reader(maskOrigin);
const readMaskPosition = reader(maskPosition);
const readMaskRepeat = reader(maskRepeat);
const readMaskSize = reader(maskSize);
const readTextEmphasisStyle = reader(textEmphasisStyle);
const readTextEmphasisColor = reader(textEmphasisColor);
const readTextEmphasisPosition = reader(textEmphasisPosition);
const readBorderImageWidth = reader(borderImageWidth);
const readBorderImageOutset = reader(borderImageOutset);
const readWebkitBoxReflect = reader(webkitBoxReflect);

type ComputedStyle = CSSStyleDeclaration & {
    webkitFontSmoothing?: string;
    webkitTextSecurity?: string;
    webkitBoxReflect?: string;
    'will-change'?: string;
};

// A detached canvas does not inherit -webkit-font-smoothing from the
// source. Explicitly reset the next run when it uses normal smoothing.
export const canvasTextRendering = (source: ComputedStyle | null): CanvasTextRendering | undefined =>
    FEATURES.MAC_FONT_SMOOTHING && source
        ? source.webkitFontSmoothing === 'antialiased'
            ? 'geometricPrecision'
            : 'auto'
        : undefined;

// Native list rows paint only a fill and a label. Do not register images
// or parse the full box, transform and compositing styles for each option.
export const parseSelectRow = (context: Context, source: ComputedStyle) => ({
    backgroundColor: readBackgroundColor(context, source.backgroundColor),
    color: readColor(context, source.color),
    direction: readDirection(context, source.direction),
    fontFamily: readFontFamily(context, source.fontFamily),
    fontKerning: source.fontKerning || 'auto',
    canvasTextRendering: canvasTextRendering(source),
    fontSize: readFontSize(context, source.fontSize),
    fontStyle: readFontStyle(context, source.fontStyle),
    fontVariant: readFontVariant(context, source.fontVariant),
    fontWeight: readFontWeight(context, source.fontWeight),
    letterSpacing: readLetterSpacing(context, source.letterSpacing),
    paddingTop: readPaddingTop(context, source.paddingTop),
    paddingRight: readPaddingRight(context, source.paddingRight),
    paddingLeft: readPaddingLeft(context, source.paddingLeft),
    textAlign: readTextAlign(context, source.textAlign),
    textTransform: readTextTransform(context, source.textTransform),
    textMask: readTextMask(context, source.webkitTextSecurity),
    webkitTextFillColor: readWebkitTextFillColor(context, source.webkitTextFillColor),
    writingMode: readWritingMode(context, source.writingMode)
});

// Direct property access keeps the hot CSSOM reads and object writes
// monomorphic. The compiler checks both names and the parsed result,
// including properties whose CSSOM name differs from the target field.
export const parseStandardProperties = (
    context: Context,
    source: ComputedStyle | null,
    target: CSSParsedDeclaration,
    box: ComputedStyle | null = source,
    computedOpacity = box?.opacity,
    skipContents = false
): void => {
    target.animationDuration = readAnimationDuration(context, box?.animationDuration);
    target.backgroundClip = readBackgroundClip(context, box?.backgroundClip);
    target.backgroundColor = readBackgroundColor(context, box?.backgroundColor);
    // Register every source. Inactive groups use descriptor defaults
    // without asking CSSOM for their sizes, positions or colours.
    target.backgroundImage = readBackgroundImage(context, box?.backgroundImage);
    const background = target.backgroundImage.length ? box : null;
    target.backgroundOrigin = readBackgroundOrigin(context, background?.backgroundOrigin);
    target.backgroundPosition = readBackgroundPosition(context, background?.backgroundPosition);
    target.backgroundRepeat = readBackgroundRepeat(context, background?.backgroundRepeat);
    target.backgroundSize = readBackgroundSize(context, background?.backgroundSize);
    target.backgroundBlendMode = readBackgroundBlendMode(context, background?.backgroundBlendMode);
    // Computed styles may be live and expensive to serialize. Only skip
    // ordinary border paint when all four widths are explicitly zero.
    // Missing values in partial declarations must keep their fallbacks.
    const top = box?.borderTopWidth;
    const right = box?.borderRightWidth;
    const bottom = box?.borderBottomWidth;
    const left = box?.borderLeftWidth;
    if (top === '0px' && right === '0px' && bottom === '0px' && left === '0px') {
        target.borderTopWidth = target.borderRightWidth = target.borderBottomWidth = target.borderLeftWidth = 0;
        target.borderTopColor =
            target.borderRightColor =
            target.borderBottomColor =
            target.borderLeftColor =
                TRANSPARENT_COLOR;
        target.borderTopStyle =
            target.borderRightStyle =
            target.borderBottomStyle =
            target.borderLeftStyle =
                BORDER_STYLE.NONE;
    } else {
        target.borderTopColor = readBorderTopColor(context, box?.borderTopColor);
        target.borderRightColor = readBorderRightColor(context, box?.borderRightColor);
        target.borderBottomColor = readBorderBottomColor(context, box?.borderBottomColor);
        target.borderLeftColor = readBorderLeftColor(context, box?.borderLeftColor);
        target.borderTopStyle = readBorderTopStyle(context, box?.borderTopStyle);
        target.borderRightStyle = readBorderRightStyle(context, box?.borderRightStyle);
        target.borderBottomStyle = readBorderBottomStyle(context, box?.borderBottomStyle);
        target.borderLeftStyle = readBorderLeftStyle(context, box?.borderLeftStyle);
        target.borderTopWidth = readBorderTopWidth(context, top);
        target.borderRightWidth = readBorderRightWidth(context, right);
        target.borderBottomWidth = readBorderBottomWidth(context, bottom);
        target.borderLeftWidth = readBorderLeftWidth(context, left);
    }
    // Radii still clip backgrounds and descendants without a border.
    target.borderTopLeftRadius = readBorderTopLeftRadius(context, box?.borderTopLeftRadius);
    target.borderTopRightRadius = readBorderTopRightRadius(context, box?.borderTopRightRadius);
    target.borderBottomRightRadius = readBorderBottomRightRadius(context, box?.borderBottomRightRadius);
    target.borderBottomLeftRadius = readBorderBottomLeftRadius(context, box?.borderBottomLeftRadius);
    target.boxShadow = readBoxShadow(context, box?.boxShadow);
    target.clipPath = readClipPath(context, box?.clipPath);
    target.color = readColor(context, source?.color);
    target.direction = readDirection(context, source?.direction);
    target.fontFamily = readFontFamily(context, source?.fontFamily);
    target.fontSize = readFontSize(context, source?.fontSize);
    target.fontStyle = readFontStyle(context, source?.fontStyle);
    target.fontVariant = readFontVariant(context, source?.fontVariant);
    target.fontWeight = readFontWeight(context, source?.fontWeight);
    target.letterSpacing = readLetterSpacing(context, source?.letterSpacing);
    target.lineBreak = readLineBreak(context, source?.lineBreak);
    target.lineHeight = readLineHeight(context, source?.lineHeight);
    // A skipped list item still advances the counter but has no painted marker.
    target.listStyleImage = skipContents ? null : readListStyleImage(context, box?.listStyleImage);
    target.listStylePosition = readListStylePosition(context, source?.listStylePosition);
    target.listStyleType = skipContents ? LIST_STYLE_TYPE.NONE : readListStyleType(context, source?.listStyleType);
    target.marginTop = readMarginTop(context, box?.marginTop);
    target.marginRight = readMarginRight(context, box?.marginRight);
    target.marginBottom = readMarginBottom(context, box?.marginBottom);
    target.marginLeft = readMarginLeft(context, box?.marginLeft);
    target.opacity = readOpacity(context, computedOpacity);
    target.overflowWrap = readOverflowWrap(context, source?.overflowWrap);
    target.paddingTop = readPaddingTop(context, box?.paddingTop);
    target.paddingRight = readPaddingRight(context, box?.paddingRight);
    target.paddingBottom = readPaddingBottom(context, box?.paddingBottom);
    target.paddingLeft = readPaddingLeft(context, box?.paddingLeft);
    target.paintOrder = readPaintOrder(context, source?.paintOrder);
    target.position = readPosition(context, box?.position);
    target.textAlign = readTextAlign(context, source?.textAlign);
    target.textDecorationStyle = readTextDecorationStyle(context, source?.textDecorationStyle);
    target.textDecorationThickness = readTextDecorationThickness(context, source?.textDecorationThickness);
    target.textUnderlineOffset = readTextUnderlineOffset(context, source?.textUnderlineOffset);
    target.textShadow = readTextShadow(context, source?.textShadow);
    target.textTransform = readTextTransform(context, source?.textTransform);
    target.textMask = readTextMask(context, source?.webkitTextSecurity);
    target.textOverflow = readTextOverflow(context, box?.textOverflow);
    target.transform = readTransform(context, box?.transform);
    target.rotate = readRotate(context, box?.rotate);
    target.translate = readTranslate(context, box?.translate);
    target.scale = readScale(context, box?.scale);
    target.transformOrigin = readTransformOrigin(context, target.isTransformed() ? box?.transformOrigin : undefined);
    target.visibility = readVisibility(context, source?.visibility);
    target.webkitTextStrokeColor = readWebkitTextStrokeColor(context, source?.webkitTextStrokeColor);
    target.webkitTextStrokeWidth = readWebkitTextStrokeWidth(context, source?.webkitTextStrokeWidth);
    target.webkitLineClamp = readWebkitLineClamp(context, box?.webkitLineClamp);
    target.wordBreak = readWordBreak(context, source?.wordBreak);
    target.whiteSpace = readWhiteSpace(context, source?.whiteSpace);
    target.writingMode = readWritingMode(context, source?.writingMode);
    target.zIndex = readZIndex(context, box?.zIndex);
    target.objectFit = readObjectFit(context, box?.objectFit);
    target.imageRendering = readImageRendering(context, source?.imageRendering);
    target.mixBlendMode = readMixBlendMode(context, box?.mixBlendMode);
    target.filter = readFilter(context, box?.filter);
    target.fontVariantLigatures = readFontVariantLigatures(context, source?.fontVariantLigatures);
    target.zoom = readZoom(context, source?.zoom);
    target.objectPosition = readObjectPosition(context, box?.objectPosition);
    target.borderImageSource = readBorderImageSource(context, box?.borderImageSource);
    const edge = target.borderImageSource ? box : null;
    target.borderImageSlice = readBorderImageSlice(context, edge?.borderImageSlice);
    target.borderImageRepeat = readBorderImageRepeat(context, edge?.borderImageRepeat);
    target.borderImageWidth = readBorderImageWidth(context, edge?.borderImageWidth);
    target.borderImageOutset = readBorderImageOutset(context, edge?.borderImageOutset);
    target.boxDecorationBreak = readBoxDecorationBreak(context, box?.boxDecorationBreak);
    target.accentColor = readAccentColor(context, source?.accentColor);
    target.webkitTextFillColor = readWebkitTextFillColor(context, source?.webkitTextFillColor);
    target.isolation = readIsolation(context, box?.isolation);
    const hints = box?.['will-change'];
    target.willChange = readWillChange(context, hints);
    if (hints && hints !== 'auto' && isBlink() && backdropHint(hints)) target.willChangeBackdrop = true;
    target.contain = readContain(context, box?.contain);
    target.outlineStyle = readOutlineStyle(context, box?.outlineStyle);
    const outline = target.outlineStyle !== OUTLINE_STYLE.NONE ? box : null;
    target.outlineColor = readOutlineColor(context, outline?.outlineColor);
    target.outlineWidth = readOutlineWidth(context, outline?.outlineWidth);
    target.outlineOffset = readOutlineOffset(context, outline?.outlineOffset);
    target.backdropFilter = readBackdropFilter(context, box?.backdropFilter);
    target.maskImage = readMaskImage(context, box?.maskImage);
    const mask = target.maskImage.length ? box : null;
    target.maskPosition = readMaskPosition(context, mask?.maskPosition);
    target.maskRepeat = readMaskRepeat(context, mask?.maskRepeat);
    target.maskSize = readMaskSize(context, mask?.maskSize);
    if (mask) {
        target.maskMode = readMaskMode(context, mask.maskMode);
        target.maskOrigin = readMaskOrigin(context, mask.maskOrigin);
        target.maskClip = readMaskClip(context, mask.maskClip);
    }
    if (target.maskImage.length > 1) {
        target.maskComposite = readMaskComposite(context, box?.webkitMaskComposite || box?.maskComposite);
    }
    target.textEmphasisStyle = readTextEmphasisStyle(context, source?.textEmphasisStyle);
    const emphasis = target.textEmphasisStyle ? source : null;
    target.textEmphasisColor = readTextEmphasisColor(context, emphasis?.textEmphasisColor);
    target.textEmphasisPosition = readTextEmphasisPosition(context, emphasis?.textEmphasisPosition);
    target.webkitBoxReflect = readWebkitBoxReflect(context, box?.webkitBoxReflect);
};
