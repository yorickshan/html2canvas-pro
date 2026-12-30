import { CSSValue } from './syntax/parser';
import { isWebKit } from '../core/paint-model';
import { FEATURES } from '../core/features';
import { Color } from './types/color';
import { isTransparent } from './types/color-utilities';
import { display, DISPLAY } from './property-descriptors/display';
import { float, FLOAT } from './property-descriptors/float';
import { overflow, OVERFLOW } from './property-descriptors/overflow';
import { textDecorationColor } from './property-descriptors/text-decoration-color';
import { textDecorationLine } from './property-descriptors/text-decoration-line';
import { content } from './property-descriptors/content';
import { quotes } from './property-descriptors/quotes';
import { counterIncrement } from './property-descriptors/counter-increment';
import { counterReset } from './property-descriptors/counter-reset';
import { contains } from '../core/bitwise';
import { Context } from '../core/context';
import { canvasTextRendering, parse, parseStandardProperties } from './parse';
import { BorderStyles } from './grouped/border-styles';
import { BackgroundStyles } from './grouped/background-styles';
import { FontStyles } from './grouped/font-styles';
import { LayoutStyles } from './grouped/layout-styles';

// Descriptors referenced by the special-case declarations below and by the
// pseudo/counter declaration classes.
import { position, POSITION } from './property-descriptors/position';
import { visibility, VISIBILITY } from './property-descriptors/visibility';
import { letterSpacing } from './property-descriptors/letter-spacing';
import { lineBreak } from './property-descriptors/line-break';
import { listStyleImage } from './property-descriptors/list-style-image';
import { listStylePosition } from './property-descriptors/list-style-position';
import { listStyleType } from './property-descriptors/list-style-type';
import { opacity } from './property-descriptors/opacity';
import { textShadow } from './property-descriptors/text-shadow';
import { textTransform } from './property-descriptors/text-transform';
import { textDecorationStyle } from './property-descriptors/text-decoration-style';
import { textDecorationThickness } from './property-descriptors/text-decoration-thickness';
import { textUnderlineOffset } from './property-descriptors/text-underline-offset';
import { paintOrder } from './property-descriptors/paint-order';
import { webkitLineClamp } from './property-descriptors/webkit-line-clamp';
import { wordBreak } from './property-descriptors/word-break';
import { whiteSpace } from './property-descriptors/white-space';
import { writingMode } from './property-descriptors/writing-mode';
import { zIndex } from './property-descriptors/z-index';
import { MixBlendMode } from './property-descriptors/mix-blend-mode';
import { filter } from './property-descriptors/filter';
import { zoom } from './property-descriptors/zoom';
import { clipPath, ClipPathValue } from './property-descriptors/clip-path';
import {
    borderBottomLeftRadius,
    borderBottomRightRadius,
    borderTopLeftRadius,
    borderTopRightRadius
} from './property-descriptors/border-radius';
import {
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
import { backgroundAttachment, type BackgroundAttachment } from './property-descriptors/background-attachment';
import { backgroundClip } from './property-descriptors/background-clip';
import { backgroundImage } from './property-descriptors/background-image';
import { backgroundOrigin } from './property-descriptors/background-origin';
import { backgroundPosition } from './property-descriptors/background-position';
import { backgroundRepeat } from './property-descriptors/background-repeat';
import { backgroundSize } from './property-descriptors/background-size';
import { boxShadow } from './property-descriptors/box-shadow';
import { direction } from './property-descriptors/direction';
import { fontFamily } from './property-descriptors/font-family';
import { fontStyle } from './property-descriptors/font-style';
import { fontVariant } from './property-descriptors/font-variant';
import { fontWeight } from './property-descriptors/font-weight';
import { animationDuration } from './property-descriptors/animation-duration';
import { overflowWrap } from './property-descriptors/overflow-wrap';
import { textAlign } from './property-descriptors/text-align';
import { transform } from './property-descriptors/transform';
import { transformOrigin } from './property-descriptors/transform-origin';
import { rotate } from './property-descriptors/rotate';
import { translate } from './property-descriptors/translate';
import { scale } from './property-descriptors/scale';
import { getAbsoluteValue, LengthPercentage } from './types/length-percentage';
import { webkitTextStrokeWidth } from './property-descriptors/webkit-text-stroke-width';
import { objectFit } from './property-descriptors/object-fit';
import { textOverflow } from './property-descriptors/text-overflow';
import { imageRendering } from './property-descriptors/image-rendering';
import { fontVariantLigatures } from './property-descriptors/font-variant-ligatures';
import { objectPosition } from './property-descriptors/object-position';
import { backgroundBlendMode } from './property-descriptors/background-blend-mode';
import { borderImageSource } from './property-descriptors/border-image-source';
import { borderImageSlice } from './property-descriptors/border-image-slice';
import { borderImageRepeat } from './property-descriptors/border-image-repeat';
import { boxDecorationBreak } from './property-descriptors/box-decoration-break';
import { type AccentColor } from './property-descriptors/accent-color';
import { type WebkitTextFillColor } from './property-descriptors/webkit-text-fill-color';
import { type ISOLATION } from './property-descriptors/isolation';
import { type WILL_CHANGE } from './property-descriptors/will-change';
import { CONTAIN } from './property-descriptors/contain';
import { type OUTLINE_STYLE, type OutlineColor } from './property-descriptors/outline';
import { type FilterValue } from './property-descriptors/filter';
import {
    type MaskImage,
    type MaskMode,
    type MaskComposite,
    type MaskOrigin,
    type MaskClip,
    type MaskPosition,
    type MaskRepeat,
    type MaskSize
} from './property-descriptors/mask';
import {
    type TextEmphasisColor,
    type TextEmphasisPosition as TextEmphasisPositionValue,
    type TextEmphasisStyle
} from './property-descriptors/text-emphasis';
import { type BorderImageOutset, type BorderImageWidthSide } from './property-descriptors/border-image-width';
import { type BoxReflectValue } from './property-descriptors/webkit-box-reflect';

export class CSSParsedDeclaration {
    animationDuration!: ReturnType<typeof animationDuration.parse>;
    declare backgroundAttachment?: BackgroundAttachment[];
    backgroundClip!: ReturnType<typeof backgroundClip.parse>;
    backgroundColor!: Color;
    backgroundImage!: ReturnType<typeof backgroundImage.parse>;
    backgroundOrigin!: ReturnType<typeof backgroundOrigin.parse>;
    backgroundPosition!: ReturnType<typeof backgroundPosition.parse>;
    backgroundRepeat!: ReturnType<typeof backgroundRepeat.parse>;
    backgroundSize!: ReturnType<typeof backgroundSize.parse>;
    borderTopColor!: Color;
    borderRightColor!: Color;
    borderBottomColor!: Color;
    borderLeftColor!: Color;
    borderTopLeftRadius!: ReturnType<typeof borderTopLeftRadius.parse>;
    borderTopRightRadius!: ReturnType<typeof borderTopRightRadius.parse>;
    borderBottomRightRadius!: ReturnType<typeof borderBottomRightRadius.parse>;
    borderBottomLeftRadius!: ReturnType<typeof borderBottomLeftRadius.parse>;
    borderTopStyle!: ReturnType<typeof borderTopStyle.parse>;
    borderRightStyle!: ReturnType<typeof borderRightStyle.parse>;
    borderBottomStyle!: ReturnType<typeof borderBottomStyle.parse>;
    borderLeftStyle!: ReturnType<typeof borderLeftStyle.parse>;
    borderTopWidth!: ReturnType<typeof borderTopWidth.parse>;
    borderRightWidth!: ReturnType<typeof borderRightWidth.parse>;
    borderBottomWidth!: ReturnType<typeof borderBottomWidth.parse>;
    borderLeftWidth!: ReturnType<typeof borderLeftWidth.parse>;
    boxShadow!: ReturnType<typeof boxShadow.parse>;
    clipPath!: ClipPathValue;
    readonly clip?: ClipPathValue;
    color!: Color;
    declare markerColor?: Color;
    direction!: ReturnType<typeof direction.parse>;
    display!: ReturnType<typeof display.parse>;
    float!: ReturnType<typeof float.parse>;
    fontFamily!: ReturnType<typeof fontFamily.parse>;
    fontKerning: string;
    declare canvasTextRendering?: CanvasTextRendering;
    /** Effective HTML language for shaping and generic font selection. */
    declare language?: string;
    declare bidiOverride?: boolean;
    wordSpacing: string;
    fontSize!: LengthPercentage;
    fontStyle!: ReturnType<typeof fontStyle.parse>;
    fontVariant!: ReturnType<typeof fontVariant.parse>;
    fontWeight!: ReturnType<typeof fontWeight.parse>;
    letterSpacing!: ReturnType<typeof letterSpacing.parse>;
    lineBreak!: ReturnType<typeof lineBreak.parse>;
    lineHeight!: CSSValue;
    listStyleImage!: ReturnType<typeof listStyleImage.parse>;
    listStylePosition!: ReturnType<typeof listStylePosition.parse>;
    listStyleType!: ReturnType<typeof listStyleType.parse>;
    marginTop!: CSSValue;
    marginRight!: CSSValue;
    marginBottom!: CSSValue;
    marginLeft!: CSSValue;
    opacity!: ReturnType<typeof opacity.parse>;
    overflowX!: OVERFLOW;
    overflowY!: OVERFLOW;
    declare paintOverflow?: boolean;
    overflowWrap!: ReturnType<typeof overflowWrap.parse>;
    paddingTop!: LengthPercentage;
    paddingRight!: LengthPercentage;
    paddingBottom!: LengthPercentage;
    paddingLeft!: LengthPercentage;
    paintOrder!: ReturnType<typeof paintOrder.parse>;
    position!: ReturnType<typeof position.parse>;
    textAlign!: ReturnType<typeof textAlign.parse>;
    textDecorationColor!: Color;
    textDecorationLine!: ReturnType<typeof textDecorationLine.parse>;
    /** In-flow path to the decorating boxes. CSSOM reports only local lines. */
    declare decorationParent?: CSSParsedDeclaration;
    textDecorationStyle!: ReturnType<typeof textDecorationStyle.parse>;
    textDecorationThickness!: ReturnType<typeof textDecorationThickness.parse>;
    textUnderlineOffset!: ReturnType<typeof textUnderlineOffset.parse>;
    declare textUnderlinePosition?: string;
    textShadow!: ReturnType<typeof textShadow.parse>;
    textTransform!: ReturnType<typeof textTransform.parse>;
    textMask!: string;
    textOverflow!: ReturnType<typeof textOverflow.parse>;
    transform!: ReturnType<typeof transform.parse>;
    transformOrigin!: ReturnType<typeof transformOrigin.parse>;
    rotate!: ReturnType<typeof rotate.parse>;
    translate!: ReturnType<typeof translate.parse>;
    scale!: ReturnType<typeof scale.parse>;
    visibility!: ReturnType<typeof visibility.parse>;
    webkitTextStrokeColor!: Color;
    webkitTextStrokeWidth!: ReturnType<typeof webkitTextStrokeWidth.parse>;
    webkitLineClamp!: ReturnType<typeof webkitLineClamp.parse>;
    wordBreak!: ReturnType<typeof wordBreak.parse>;
    whiteSpace!: ReturnType<typeof whiteSpace.parse>;
    writingMode!: ReturnType<typeof writingMode.parse>;
    zIndex!: ReturnType<typeof zIndex.parse>;
    objectFit!: ReturnType<typeof objectFit.parse>;
    imageRendering!: ReturnType<typeof imageRendering.parse>;
    mixBlendMode!: MixBlendMode;
    filter!: ReturnType<typeof filter.parse>;
    fontVariantLigatures!: ReturnType<typeof fontVariantLigatures.parse>;
    zoom!: ReturnType<typeof zoom.parse>;
    objectPosition!: ReturnType<typeof objectPosition.parse>;
    backgroundBlendMode!: ReturnType<typeof backgroundBlendMode.parse>;
    borderImageSource!: ReturnType<typeof borderImageSource.parse>;
    borderImageSlice!: ReturnType<typeof borderImageSlice.parse>;
    borderImageRepeat!: ReturnType<typeof borderImageRepeat.parse>;
    boxDecorationBreak!: ReturnType<typeof boxDecorationBreak.parse>;
    accentColor!: AccentColor;
    webkitTextFillColor!: WebkitTextFillColor;
    isolation!: ISOLATION;
    willChange!: WILL_CHANGE;
    declare transformContext?: true;
    declare willChangeBackdrop?: true;
    contain!: CONTAIN;
    outlineColor!: OutlineColor;
    outlineStyle!: OUTLINE_STYLE;
    outlineWidth!: number;
    outlineOffset!: number;
    backdropFilter!: FilterValue;
    maskImage!: MaskImage;
    declare maskMode?: MaskMode;
    declare maskComposite?: MaskComposite;
    declare maskOrigin?: MaskOrigin;
    declare maskClip?: MaskClip;
    maskPosition!: MaskPosition;
    maskRepeat!: MaskRepeat;
    maskSize!: MaskSize;
    textEmphasisStyle!: TextEmphasisStyle;
    textEmphasisColor!: TextEmphasisColor;
    textEmphasisPosition!: TextEmphasisPositionValue;
    borderImageWidth!: {
        top: BorderImageWidthSide;
        right: BorderImageWidthSide;
        bottom: BorderImageWidthSide;
        left: BorderImageWidthSide;
    };
    borderImageOutset!: BorderImageOutset;
    webkitBoxReflect!: BoxReflectValue;

    // ── Grouped read-only accessors ──────────────────────────────
    private _border?: BorderStyles;
    private _background?: BackgroundStyles;
    private _font?: FontStyles;
    private _layout?: LayoutStyles;

    get border(): BorderStyles {
        return this._border ?? (this._border = new BorderStyles(this));
    }
    get background(): BackgroundStyles {
        return this._background ?? (this._background = new BackgroundStyles(this));
    }
    get font(): FontStyles {
        return this._font ?? (this._font = new FontStyles(this));
    }
    get layout(): LayoutStyles {
        return this._layout ?? (this._layout = new LayoutStyles(this));
    }

    readonly order: number;

    constructor(
        context: Context,
        declaration: CSSStyleDeclaration,
        visibility?: Pick<CSSStyleDeclaration, 'display' | 'opacity'> & { skipContents?: boolean }
    ) {
        const rawDisplay = visibility?.display ?? declaration.display;
        this.display = rawDisplay === 'none' ? DISPLAY.NONE : parse(context, display, rawDisplay);
        // Hidden elements need initial values, but reading their computed
        // properties or registering their images would do unnecessary work.
        const source = rawDisplay === 'none' || visibility?.opacity === '0' ? null : declaration;
        // display:contents contributes inherited text properties and zoom,
        // but has no box on which to paint or group descendants.
        const box = this.display === DISPLAY.CONTENTS ? null : source;
        this.order = box ? Number.parseInt(box.order, 10) || 0 : 0;
        parseStandardProperties(context, source, this, box, visibility?.opacity, visibility?.skipContents);
        // These affect paint order and positioning even when there is no
        // matrix to apply. Keep them out of 2D transform normalization.
        if (box && this.display !== DISPLAY.INLINE) {
            const perspective = box.perspective;
            if ((perspective && perspective !== 'none') || box.transformStyle === 'preserve-3d')
                this.transformContext = true;
            if (box.containerType?.includes('size') && FEATURES.CONTAINING_BLOCKS.size)
                this.contain = CONTAIN.PAINT_ISOLATION;
        }
        this.fontKerning = source?.fontKerning || 'auto';
        this.canvasTextRendering = canvasTextRendering(source);
        this.wordSpacing = source?.wordSpacing || 'normal';
        if (source?.unicodeBidi?.endsWith('override')) this.bidiOverride = true;
        // Keep the cached percentage or calc() relative until we know the
        // declaring element's font size. Never mutate the shared token.
        if (typeof this.textDecorationThickness === 'object') {
            this.textDecorationThickness = getAbsoluteValue(this.textDecorationThickness, this.fontSize.number);
        }
        if (typeof this.textUnderlineOffset === 'object') {
            this.textUnderlineOffset = getAbsoluteValue(this.textUnderlineOffset, this.fontSize.number);
        }
        // Legacy clip applies to absolutely positioned boxes only. Its
        // rect() coordinates use the same top-left origin as the basic shape.
        if (this.position === POSITION.ABSOLUTE || this.position === POSITION.FIXED) {
            const clip = source?.clip;
            if (clip && clip !== 'auto') this.clip = parse(context, clipPath, clip);
        }
        this.float = parse(context, float, box?.cssFloat);
        this.textDecorationColor = parse(context, textDecorationColor, source?.textDecorationColor ?? source?.color);
        this.textDecorationLine = parse(context, textDecorationLine, box?.textDecorationLine ?? box?.textDecoration);
        if (this.textDecorationLine.length) this.textUnderlinePosition = box?.textUnderlinePosition;
        const axes = parse(context, overflow, box?.overflow);
        this.overflowX = axes[0] ?? OVERFLOW.VISIBLE;
        this.overflowY = axes[1] ?? this.overflowX;
        // Paint containment clips descendants at the padding edge even
        // with visible overflow. Layout containment alone only isolates.
        // Non-atomic inline and internal table boxes (except cells) do
        // not establish this clip. Keep actual scroll containers intact.
        if (
            box &&
            (box.contentVisibility === 'auto' ||
                (this.contain === CONTAIN.PAINT_ISOLATION && /paint|strict|content/.test(box.contain))) &&
            rawDisplay !== 'inline' &&
            rawDisplay !== 'inline list-item' &&
            !rawDisplay.startsWith('ruby') &&
            (!rawDisplay.startsWith('table-') || rawDisplay === 'table-cell' || rawDisplay === 'table-caption')
        ) {
            this.contain = CONTAIN.PAINT_ISOLATION;
            // WebKit keeps the open axis of a single explicit clip.
            if (
                ((this.overflowX === OVERFLOW.CLIP && this.overflowY === OVERFLOW.VISIBLE) ||
                    (this.overflowY === OVERFLOW.CLIP && this.overflowX === OVERFLOW.VISIBLE)) &&
                isWebKit()
            ) {
                this.paintOverflow = true;
            } else {
                if (this.overflowX === OVERFLOW.VISIBLE) this.overflowX = OVERFLOW.CLIP;
                if (this.overflowY === OVERFLOW.VISIBLE) this.overflowY = OVERFLOW.CLIP;
            }
        }
        // A local colour alone can move the content clip or leave a
        // transparent border unpainted. Ignore inactive backgrounds.
        if (
            this.backgroundImage.length ||
            ((this.overflowX !== OVERFLOW.VISIBLE || this.overflowY !== OVERFLOW.VISIBLE) && !this.isTransparent())
        ) {
            const attachment = box?.backgroundAttachment;
            if (attachment && attachment !== 'scroll')
                this.backgroundAttachment = parse(context, backgroundAttachment, attachment);
        }
    }

    isVisible(): boolean {
        return this.isSubtreeVisible() && this.visibility === VISIBILITY.VISIBLE;
    }

    // Descendants can override inherited visibility, unlike display:none and opacity:0.
    isSubtreeVisible(): boolean {
        return this.display !== DISPLAY.NONE && this.opacity > 0;
    }

    isFlexOrGrid(): boolean {
        return contains(this.display, DISPLAY.FLEX | DISPLAY.INLINE_FLEX | DISPLAY.GRID | DISPLAY.INLINE_GRID);
    }

    isTransparent(): boolean {
        return isTransparent(this.backgroundColor);
    }

    isTransformed(): boolean {
        return this.transform !== null || this.rotate !== null || this.translate !== null || this.scale !== null;
    }

    isPositioned(): boolean {
        return this.position !== POSITION.STATIC;
    }

    isPositionedWithZIndex(): boolean {
        return this.isPositioned() && !this.zIndex.auto;
    }

    isFloating(): boolean {
        return this.float !== FLOAT.NONE;
    }

    isInlineLevel(): boolean {
        return (
            contains(this.display, DISPLAY.INLINE) ||
            contains(this.display, DISPLAY.INLINE_BLOCK) ||
            contains(this.display, DISPLAY.INLINE_FLEX) ||
            contains(this.display, DISPLAY.INLINE_GRID) ||
            contains(this.display, DISPLAY.INLINE_LIST_ITEM) ||
            contains(this.display, DISPLAY.INLINE_TABLE)
        );
    }
}

export class CSSParsedPseudoDeclaration {
    content: ReturnType<typeof content.parse>;
    quotes: ReturnType<typeof quotes.parse>;

    constructor(context: Context, declaration: CSSStyleDeclaration, value = declaration.content) {
        this.content = parse(context, content, value);
        this.quotes = parse(context, quotes, declaration.quotes);
    }
}

export class CSSParsedCounterDeclaration {
    counterIncrement: ReturnType<typeof counterIncrement.parse>;
    counterReset: ReturnType<typeof counterReset.parse>;
    counterSet: ReturnType<typeof counterReset.parse>;

    static from(context: Context, declaration: CSSStyleDeclaration): CSSParsedCounterDeclaration | undefined {
        // Most elements have no counters. Avoid constructing a declaration
        // and consulting three descriptor caches for every cloned node.
        const set = declaration.counterSet;
        if (declaration.counterIncrement === 'none' && declaration.counterReset === 'none' && (!set || set === 'none'))
            return undefined;
        return new CSSParsedCounterDeclaration(context, declaration);
    }

    constructor(context: Context, declaration: CSSStyleDeclaration) {
        this.counterIncrement = parse(context, counterIncrement, declaration.counterIncrement);
        this.counterReset = parse(context, counterReset, declaration.counterReset);
        // Both properties use name-integer pairs with a default of zero.
        this.counterSet = parse(context, counterReset, declaration.counterSet);
    }
}
