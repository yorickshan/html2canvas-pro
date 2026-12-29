import { afterEach, describe, expect, it, vi } from 'vitest';
import { FEATURES } from '../../core/features';
import { Bounds } from '../../css/layout/bounds';
import { ElementContainer } from '../../dom/element-container';
import { Context } from '../../core/context';
import { Parser } from '../../css/syntax/parser';
import { FLAG_INTEGER, TokenType } from '../../css/syntax/tokenizer';
import { BACKGROUND_CLIP } from '../../css/property-descriptors/background-clip';
import { BACKGROUND_ORIGIN } from '../../css/property-descriptors/background-origin';
import { IMAGE_RENDERING } from '../../css/property-descriptors/image-rendering';
import { CSSImageType, type CSSLinearGradientImage } from '../../css/types/image';
import { backgroundPosition } from '../../css/property-descriptors/background-position';
import { BACKGROUND_REPEAT, backgroundRepeat } from '../../css/property-descriptors/background-repeat';
import { backgroundSize, BackgroundSizeInfo } from '../../css/property-descriptors/background-size';
import { LengthPercentage } from '../../css/types/length-percentage';
import {
    calculateBackgroundPaintingArea,
    calculateBackgroundPositioningArea,
    calculateBackgroundRendering,
    calculateBackgroundRepeatPath,
    calculateBackgroundSize,
    type IntrinsicSize,
    calculateTileLayout,
    getBackgroundValueForIndex,
    isAuto,
    tileOrigin
} from '../background';
import { Vector } from '../vector';

const px = (n: number): LengthPercentage => ({
    type: TokenType.DIMENSION_TOKEN,
    number: n,
    flags: FLAG_INTEGER,
    unit: 'px'
});

const pct = (n: number): LengthPercentage => ({
    type: TokenType.PERCENTAGE_TOKEN,
    number: n,
    flags: FLAG_INTEGER
});

/** Parses a single layer of a background-size value (e.g. '50% 50%') into tokens. */
const parseSizeLayer = (value: string): BackgroundSizeInfo[] =>
    backgroundSize.parse({} as Context, Parser.parseValues(value))[0]!;

/** Parses a single layer of a background-position value (e.g. '10px 20px'). */
const parsePositionLayer = (value: string): LengthPercentage[] =>
    backgroundPosition.parse({} as Context, Parser.parseValues(value))[0]!;

interface ContainerStyleOverrides {
    backgroundOrigin?: BACKGROUND_ORIGIN[];
    backgroundClip?: BACKGROUND_CLIP[];
    backgroundSize?: BackgroundSizeInfo[][];
    backgroundPosition?: LengthPercentage[][];
    backgroundRepeat?: BACKGROUND_REPEAT[];
    borderLeftWidth?: number;
    borderTopWidth?: number;
    borderRightWidth?: number;
    borderBottomWidth?: number;
    paddingLeft?: LengthPercentage;
    paddingRight?: LengthPercentage;
    paddingTop?: LengthPercentage;
    paddingBottom?: LengthPercentage;
}

const container = (bounds: Bounds, overrides: ContainerStyleOverrides = {}): ElementContainer =>
    ({
        bounds,
        styles: {
            backgroundOrigin: [BACKGROUND_ORIGIN.BORDER_BOX],
            backgroundClip: [BACKGROUND_CLIP.BORDER_BOX],
            backgroundSize: [parseSizeLayer('auto')],
            backgroundPosition: [parsePositionLayer('0px 0px')],
            backgroundRepeat: [BACKGROUND_REPEAT.REPEAT],
            borderLeftWidth: 0,
            borderTopWidth: 0,
            borderRightWidth: 0,
            borderBottomWidth: 0,
            paddingLeft: px(0),
            paddingRight: px(0),
            paddingTop: px(0),
            paddingBottom: px(0),
            ...overrides
        }
    }) as unknown as ElementContainer;

// 100x50 box offset at (10, 20)
const BOX = new Bounds(10, 20, 100, 50);

describe('background rendering calculations', () => {
    describe('calculateBackgroundPositioningArea', () => {
        it('uses the border box for BORDER_BOX origin', () => {
            const element = container(BOX, { backgroundOrigin: [BACKGROUND_ORIGIN.BORDER_BOX] });
            expect(calculateBackgroundPositioningArea(BACKGROUND_ORIGIN.BORDER_BOX, element)).toEqual(BOX);
        });

        it('excludes borders and padding for CONTENT_BOX origin', () => {
            const element = container(BOX, {
                borderLeftWidth: 2,
                borderTopWidth: 2,
                borderRightWidth: 2,
                borderBottomWidth: 2,
                paddingLeft: px(10),
                paddingRight: px(10),
                paddingTop: px(10),
                paddingBottom: px(10)
            });
            expect(calculateBackgroundPositioningArea(BACKGROUND_ORIGIN.CONTENT_BOX, element)).toEqual(
                new Bounds(22, 32, 76, 26)
            );
        });

        it('resolves percentage padding against the border box width', () => {
            const element = container(BOX, {
                paddingLeft: pct(10),
                paddingRight: pct(10),
                paddingTop: pct(10),
                paddingBottom: pct(10)
            });
            // 10% of 100 for both axes -> 10px
            expect(calculateBackgroundPositioningArea(BACKGROUND_ORIGIN.CONTENT_BOX, element)).toEqual(
                new Bounds(20, 30, 80, 30)
            );
        });

        it('excludes only borders for PADDING_BOX origin', () => {
            const element = container(BOX, {
                borderLeftWidth: 2,
                borderTopWidth: 3,
                borderRightWidth: 4,
                borderBottomWidth: 5
            });
            expect(calculateBackgroundPositioningArea(BACKGROUND_ORIGIN.PADDING_BOX, element)).toEqual(
                new Bounds(12, 23, 94, 42)
            );
        });
    });

    describe('calculateBackgroundPaintingArea', () => {
        it('uses the border box for BORDER_BOX clip', () => {
            const element = container(BOX, { backgroundClip: [BACKGROUND_CLIP.BORDER_BOX] });
            expect(calculateBackgroundPaintingArea(BACKGROUND_CLIP.BORDER_BOX, element)).toEqual(BOX);
        });

        it('uses the content box for CONTENT_BOX clip', () => {
            const element = container(BOX, {
                borderLeftWidth: 1,
                borderTopWidth: 1,
                borderRightWidth: 1,
                borderBottomWidth: 1,
                paddingLeft: px(5),
                paddingRight: px(5),
                paddingTop: px(5),
                paddingBottom: px(5)
            });
            expect(calculateBackgroundPaintingArea(BACKGROUND_CLIP.CONTENT_BOX, element)).toEqual(
                new Bounds(16, 26, 88, 38)
            );
        });

        it('uses the padding box for any other clip value', () => {
            const element = container(BOX, {
                borderLeftWidth: 2,
                borderTopWidth: 2,
                borderRightWidth: 2,
                borderBottomWidth: 2
            });
            expect(calculateBackgroundPaintingArea(BACKGROUND_CLIP.PADDING_BOX, element)).toEqual(
                new Bounds(12, 22, 96, 46)
            );
        });
    });

    describe('calculateBackgroundSize', () => {
        const bounds = new Bounds(0, 0, 100, 50);

        it('returns a zero size for an empty layer', () => {
            expect(calculateBackgroundSize([], [null, null, null], bounds)).toEqual([0, 0]);
        });

        it('resolves percentage pairs against the positioning area', () => {
            expect(calculateBackgroundSize(parseSizeLayer('50% 25%'), [null, null, null], bounds)).toEqual([50, 12.5]);
        });

        it('resolves px pairs directly', () => {
            expect(calculateBackgroundSize(parseSizeLayer('30px 40px'), [null, null, null], bounds)).toEqual([30, 40]);
        });

        it('resolves calc() sizes against the positioning area', () => {
            expect(
                calculateBackgroundSize(parseSizeLayer('calc(50% + 10px) 20px'), [null, null, null], bounds)
            ).toEqual([60, 20]);
        });

        it('fills the remaining height for a single percentage size without intrinsic dimensions', () => {
            expect(calculateBackgroundSize(parseSizeLayer('50%'), [null, null, null], bounds)).toEqual([50, 50]);
        });

        it('scales a single percentage size using intrinsic proportions', () => {
            expect(calculateBackgroundSize(parseSizeLayer('50%'), [40, 20, null], bounds)).toEqual([50, 25]);
        });

        it('clamps a zero percentage width to the positioning area height', () => {
            expect(calculateBackgroundSize(parseSizeLayer('0%'), [null, null, null], bounds)).toEqual([0, 50]);
        });

        it('uses the WebKit default object ratio only for one automatic tile axis', () => {
            const tile: IntrinsicSize = [null, null, null, 2, { fromArea: true }];
            expect(calculateBackgroundSize(parseSizeLayer('auto 14px'), tile, bounds)).toEqual([28, 14]);
            expect(calculateBackgroundSize(parseSizeLayer('68% auto'), tile, bounds)).toEqual([68, 34]);
            expect(calculateBackgroundSize(parseSizeLayer('auto'), tile, bounds)).toEqual([50, 25]);
            expect(calculateBackgroundSize(parseSizeLayer('contain'), tile, bounds)).toEqual([100, 50]);
            expect(calculateBackgroundSize(parseSizeLayer('cover'), tile, bounds)).toEqual([100, 50]);
            expect(calculateBackgroundSize(parseSizeLayer('45px 31px'), tile, bounds)).toEqual([45, 31]);
            expect(
                calculateBackgroundSize(parseSizeLayer('auto 14px'), [null, null, null, 2, { fromArea: false }], bounds)
            ).toEqual([50, 14]);
            expect(calculateBackgroundSize(parseSizeLayer('auto 14px'), tile, { width: 0, height: 0 })).toEqual([
                0, 14
            ]);
        });

        it('derives a missing WebKit tile axis from a declared size without changing automatic sizing', () => {
            const width: IntrinsicSize = [16, null, null, 2, { fromArea: true }];
            const height: IntrinsicSize = [null, 12, null, 2, { fromArea: true }];
            const place = (spec: string, axes: IntrinsicSize) =>
                calculateBackgroundSize(parseSizeLayer(spec), axes, { width: 80, height: 32 });
            expect(place('auto', width)).toEqual([16, 16]);
            // With two fallback axes the density cancels before layout-unit conversion.
            expect(place('auto 14px', [null, null, null, 1.5, { fromArea: true }])).toEqual([35, 14]);
            expect(place('contain', width)).toEqual([32, 32]);
            expect(place('cover', width)).toEqual([80, 80]);
            expect(place('auto 14px', width)).toEqual([14, 14]);
            expect(place('auto', height)).toEqual([40, 12]);
            expect(place('contain', height)).toEqual([80, 24]);
            expect(place('40px auto', height)).toEqual([40, 12]);
            expect(place('32px 14px', width)).toEqual([32, 14]);
            const intrinsic: IntrinsicSize = [32, null, null, 1, { fromArea: false, fractional: true }];
            expect(place('auto', intrinsic)).toEqual([32, 32]);
            expect(place('contain', intrinsic)).toEqual([32, 32]);
            expect(place('auto 14px', intrinsic)).toEqual([80, 14]);
            expect(place('auto 14px', [32, null, null])).toEqual([32, 14]);
            expect(place('auto 14px', [null, null, 2, 1, { fractional: true }])).toEqual([28, 14]);
        });

        it('uses the positioning area for contain without intrinsic proportions', () => {
            expect(calculateBackgroundSize(parseSizeLayer('contain'), [null, null, null], bounds)).toEqual([100, 50]);
            expect(calculateBackgroundSize(parseSizeLayer('cover'), [40, 20, null], bounds)).toEqual([100, 50]);
        });

        it('fits contain inside the positioning area when it is wider than the image', () => {
            // target ratio 2 < intrinsic ratio 4 -> width-bound
            expect(calculateBackgroundSize(parseSizeLayer('contain'), [40, 10, 4], bounds)).toEqual([100, 25]);
        });

        it('letterboxes contain when the positioning area is narrower than the image', () => {
            // target ratio 2 is not < intrinsic ratio 1 -> height-bound
            expect(calculateBackgroundSize(parseSizeLayer('contain'), [10, 10, 1], bounds)).toEqual([50, 50]);
        });

        it('covers the positioning area when it is wider than the image', () => {
            // target ratio 2 < intrinsic ratio 4, but cover inverts the test -> height-bound
            expect(calculateBackgroundSize(parseSizeLayer('cover'), [40, 10, 4], bounds)).toEqual([200, 50]);
        });

        it('covers by width when the positioning area is narrower than the image', () => {
            // target ratio 2 is not < intrinsic ratio 1 -> width-bound
            expect(calculateBackgroundSize(parseSizeLayer('cover'), [10, 10, 1], bounds)).toEqual([100, 100]);
        });

        it('renders auto/auto at the intrinsic size', () => {
            expect(calculateBackgroundSize(parseSizeLayer('auto auto'), [30, 20, null], bounds)).toEqual([30, 20]);
            expect(calculateBackgroundSize(parseSizeLayer('auto'), [30, 20, null], bounds)).toEqual([30, 20]);
        });

        it('renders images without intrinsic dimensions at the positioning area size', () => {
            expect(calculateBackgroundSize(parseSizeLayer('auto'), [null, null, null], bounds)).toEqual([100, 50]);
        });

        it('fits a ratio-only image when its aspect ratio matches the positioning area', () => {
            expect(calculateBackgroundSize(parseSizeLayer('auto'), [null, null, 2], bounds)).toEqual([100, 50]);
        });

        it('contains a narrow ratio-only image when both axes are auto', () => {
            expect(calculateBackgroundSize(parseSizeLayer('auto auto'), [null, null, 1], bounds)).toEqual([50, 50]);
        });

        it('contains a wide ratio-only image when the second auto is implicit', () => {
            expect(calculateBackgroundSize(parseSizeLayer('auto'), [null, null, 4], bounds)).toEqual([100, 25]);
        });

        it('uses the natural height for an auto height without an aspect ratio', () => {
            expect(calculateBackgroundSize(parseSizeLayer('50% auto'), [null, 26, null], bounds)).toEqual([50, 26]);
            expect(calculateBackgroundSize(parseSizeLayer('50%'), [null, 0, null], bounds)).toEqual([50, 0]);
        });

        it('uses the natural width for an auto width without an aspect ratio', () => {
            expect(calculateBackgroundSize(parseSizeLayer('auto 50%'), [28, null, null], bounds)).toEqual([28, 25]);
            expect(calculateBackgroundSize(parseSizeLayer('auto 50%'), [0, null, null], bounds)).toEqual([0, 25]);
        });

        it('scales a single intrinsic dimension using intrinsic proportions', () => {
            expect(calculateBackgroundSize(parseSizeLayer('auto'), [30, null, 2], bounds)).toEqual([30, 15]);
            expect(calculateBackgroundSize(parseSizeLayer('auto'), [null, 20, 2], bounds)).toEqual([40, 20]);
        });

        it('pairs a single intrinsic dimension with the positioning area when no proportions exist', () => {
            expect(calculateBackgroundSize(parseSizeLayer('auto'), [30, null, null], bounds)).toEqual([30, 50]);
            expect(calculateBackgroundSize(parseSizeLayer('auto'), [null, 20, null], bounds)).toEqual([100, 20]);
        });

        it('stretches to a specified dimension along the intrinsic proportion', () => {
            expect(calculateBackgroundSize(parseSizeLayer('50% auto'), [null, null, 2], bounds)).toEqual([50, 25]);
            expect(calculateBackgroundSize(parseSizeLayer('auto 50%'), [null, null, 2], bounds)).toEqual([50, 25]);
        });

        it('stretches to a specified dimension without intrinsic proportions', () => {
            expect(calculateBackgroundSize(parseSizeLayer('50% auto'), [null, null, null], bounds)).toEqual([50, 50]);
            expect(calculateBackgroundSize(parseSizeLayer('auto 50%'), [null, null, null], bounds)).toEqual([100, 25]);
        });

        it('scales both dimensions from one specified dimension and intrinsic dimensions', () => {
            expect(calculateBackgroundSize(parseSizeLayer('50% auto'), [40, 20, null], bounds)).toEqual([50, 25]);
            expect(calculateBackgroundSize(parseSizeLayer('auto 50%'), [40, 20, null], bounds)).toEqual([50, 25]);
        });

        it('throws when the size cannot be resolved', () => {
            // 'auto cover' - neither a length/percentage pair nor resolvable
            expect(() => calculateBackgroundSize(parseSizeLayer('auto cover'), [null, null, null], bounds)).toThrow(
                'Unable to calculate background-size for element'
            );
            // width resolved but the second token is neither auto nor a length
            expect(() => calculateBackgroundSize(parseSizeLayer('50% cover'), [null, null, null], bounds)).toThrow(
                'Unable to calculate background-size for element'
            );
            // unrecognised identifier
            expect(() => calculateBackgroundSize(parseSizeLayer('stretch'), [null, null, null], bounds)).toThrow(
                'Unable to calculate background-size for element'
            );
        });
    });

    describe('getBackgroundValueForIndex', () => {
        it('returns the value at the index when present', () => {
            expect(getBackgroundValueForIndex(['a', 'b'], 1)).toBe('b');
            expect(getBackgroundValueForIndex(['a', 'b'], 0)).toBe('a');
        });

        it('cycles shorter lists across all layers', () => {
            expect(getBackgroundValueForIndex(['a', 'b'], 5)).toBe('b');
        });
    });

    describe('isAuto', () => {
        it('matches the auto ident', () => {
            expect(isAuto(parseSizeLayer('auto')[0]!)).toBe(true);
        });

        it('rejects other idents and length tokens', () => {
            expect(isAuto(parseSizeLayer('contain')[0]!)).toBe(false);
            expect(isAuto(parseSizeLayer('50%')[0]!)).toBe(false);
        });
    });

    describe('background and mask tiling', () => {
        const parseRepeat = (value: string) => backgroundRepeat.parse({} as Context, Parser.parseValues(value));
        const layout = (mode: string, size: string) =>
            calculateTileLayout(
                new Bounds(0, 0, 100, 40),
                parseSizeLayer(size),
                backgroundPosition.parse({} as Context, Parser.parseValues('6px 8px'))[0]!,
                parseRepeat(mode)[0]!,
                [24, 12, 2]
            );

        it('keeps per-axis keywords through layer parsing', () => {
            expect(
                parseRepeat('no-repeat no-repeat, repeat-x, no-repeat repeat, repeat repeat, space round, space')
            ).toEqual([
                BACKGROUND_REPEAT.NO_REPEAT,
                BACKGROUND_REPEAT.REPEAT_X,
                BACKGROUND_REPEAT.REPEAT_Y,
                BACKGROUND_REPEAT.REPEAT,
                ['space', 'round'],
                ['space', 'space']
            ]);
        });

        it('pins the outer tiles of a spaced axis and keeps the position for a single tile', () => {
            expect(layout('space', '28px 24px')).toEqual({
                x: 0,
                y: 8,
                width: 28,
                height: 24,
                gapX: 8,
                gapY: 0,
                repeat: BACKGROUND_REPEAT.REPEAT_X
            });
            expect(layout('space', '60px 46px')).toMatchObject({ x: 6, y: 8, repeat: BACKGROUND_REPEAT.NO_REPEAT });
            expect(layout('no-repeat space', '50px 16px')).toMatchObject({
                x: 6,
                y: 0,
                gapY: 8,
                repeat: BACKGROUND_REPEAT.REPEAT_Y
            });
        });

        it('restores an automatic dimension after rounding only one axis', () => {
            expect(layout('round no-repeat', '22px')).toMatchObject({ width: 20, height: 10 });
            expect(layout('no-repeat round', 'auto 19px')).toMatchObject({ width: 40, height: 20 });
            expect(layout('round', '22px 18px')).toMatchObject({ width: 20, height: 20 });
            expect(layout('round space', '22px auto')).toMatchObject({ width: 20, height: 10, gapY: 0 });
        });

        it('keeps fractional periods, clamps to at least one round tile and skips zero dimensions', () => {
            expect(layout('round', '33px 200px')).toMatchObject({ width: 100 / 3, height: 40 });
            expect(layout('round space', '0px auto')).toMatchObject({ width: 0, height: 0, gapX: 0, gapY: 0 });
        });
    });

    describe('calculateBackgroundRepeatPath', () => {
        const positioning = new Bounds(0, 0, 100, 50);
        const painting = new Bounds(0, 0, 100, 50);
        const position: [number, number] = [5, 6];
        const size: [number, number] = [30, 40];

        it('spans the positioning area horizontally for repeat-x', () => {
            expect(
                calculateBackgroundRepeatPath(BACKGROUND_REPEAT.REPEAT_X, position, size, positioning, painting)
            ).toEqual([new Vector(0, 6), new Vector(100, 6), new Vector(100, 46), new Vector(0, 46)]);
        });

        it('spans the positioning area vertically for repeat-y', () => {
            expect(
                calculateBackgroundRepeatPath(BACKGROUND_REPEAT.REPEAT_Y, position, size, positioning, painting)
            ).toEqual([new Vector(5, 0), new Vector(35, 0), new Vector(35, 50), new Vector(5, 50)]);
        });

        it('draws a single tile for no-repeat', () => {
            expect(
                calculateBackgroundRepeatPath(BACKGROUND_REPEAT.NO_REPEAT, position, size, positioning, painting)
            ).toEqual([new Vector(5, 6), new Vector(35, 6), new Vector(35, 46), new Vector(5, 46)]);
        });

        it('fills the whole painting area for repeat', () => {
            const offsetPainting = new Bounds(10, 10, 100, 50);
            expect(
                calculateBackgroundRepeatPath(BACKGROUND_REPEAT.REPEAT, position, size, positioning, offsetPainting)
            ).toEqual([new Vector(10, 10), new Vector(110, 10), new Vector(110, 60), new Vector(10, 60)]);
        });
    });

    describe('mixed-axis gradient tile origins', () => {
        afterEach(() => vi.restoreAllMocks());
        const area = new Bounds(5, 7, 90, 60);
        const tile = {
            x: 0.375,
            y: 0.625,
            width: 14,
            height: 20,
            repeat: BACKGROUND_REPEAT.REPEAT,
            gapX: 2,
            gapY: 0
        };
        const horizontal: CSSLinearGradientImage = {
            type: CSSImageType.LINEAR_GRADIENT,
            angle: Math.PI / 2,
            stops: [
                { color: 0xff0000ff, stop: pct(50) },
                { color: 0, stop: pct(50) }
            ]
        };

        it.each([IMAGE_RENDERING.AUTO, 'mask'] as const)(
            'aligns only the constant, gapless axis in Blink (%s)',
            (mode) => {
                vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
                expect(tileOrigin(area, tile, 2, mode, 1, horizontal)).toEqual([5.375, 7.5]);
                const vertical = { ...horizontal, angle: Math.PI };
                expect(tileOrigin(area, { ...tile, gapX: 0, gapY: 2 }, 2, mode, 1, vertical)).toEqual([5.5, 7.625]);
            }
        );

        it('keeps the original sampling phase for fractional texture periods', () => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
            const unchanged = [5.375, 7.625];
            expect(tileOrigin(area, { ...tile, height: 53 / 3 }, 2, 'mask', 1, horizontal)).toEqual(unchanged);
            const half = { ...tile, gapX: 2.5 };
            expect(tileOrigin(area, half, 1, 'mask', 1, horizontal)).toEqual(unchanged);
            expect(tileOrigin(area, half, 2, 'mask', 1, horizontal)).toEqual([5.375, 7.5]);
        });

        it('does not move the sampling origin of a dithered gradient at a half-pixel tie', () => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
            const position = { ...tile, y: 2.25 };
            const sample = (stops: CSSLinearGradientImage['stops']) => {
                const gradient = { ...horizontal, stops };
                return tileOrigin(area, position, 2, IMAGE_RENDERING.AUTO, 1, gradient);
            };
            const red = { color: 0xff0000ff, stop: pct(50) };
            expect(sample([red, { color: 0, stop: pct(100) }])).toEqual([5.375, 9.25]);
            expect(sample([red, { color: 0x12345680, stop: pct(50) }])).toEqual([5.375, 9.25]);
            expect(sample([red, { color: 0x0000ffff, stop: null }])).toEqual([5.375, 9.25]);
            expect(
                sample([
                    { ...red, stop: null },
                    { color: 0, stop: null }
                ])
            ).toEqual([5.375, 9.25]);
            expect(sample([red, { color: 0, stop: px(7) }])).toEqual([5.375, 9.5]);
        });

        it('keeps the phase of diagonal, repeating, unspaced and two-gap patterns', () => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
            const unchanged = [5.375, 7.625];
            const diagonal = { ...horizontal, angle: Math.PI / 4 };
            const repeating: CSSLinearGradientImage = { ...horizontal, type: CSSImageType.REPEATING_LINEAR_GRADIENT };
            expect(tileOrigin(area, tile, 2, 'mask', 1, diagonal)).toEqual(unchanged);
            expect(tileOrigin(area, tile, 2, 'mask', 1, repeating)).toEqual(unchanged);
            expect(tileOrigin(area, { ...tile, gapX: 0 }, 2, 'mask', 1, horizontal)).toEqual(unchanged);
            expect(tileOrigin(area, { ...tile, gapY: 2 }, 2, 'mask', 1, horizontal)).toEqual(unchanged);
        });
    });

    describe('calculateBackgroundRendering', () => {
        afterEach(() => vi.restoreAllMocks());

        it('absorbs only subpixel gaps in a Gecko contain layer', () => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
            const fit = (width: number, height: number, size = 'contain') => {
                const layer = container(new Bounds(0, 0, width, height), {
                    backgroundSize: [parseSizeLayer(size)],
                    backgroundRepeat: [BACKGROUND_REPEAT.NO_REPEAT],
                    backgroundPosition: [parsePositionLayer('center')]
                });
                return calculateBackgroundRendering(layer, 0, [300, 120, 2.5], 1, new DOMMatrix());
            };
            expect(fit(98, 40)).toMatchObject({ x: 0, y: 0, width: 98, height: 40 });
            expect(fit(100, 39.75)).toMatchObject({ x: 0, y: 0, width: 100, height: 39.75 });
            expect(fit(100, 41)).toMatchObject({ y: 0.5, width: 100, height: 40 });
            expect(fit(101, 40)).toMatchObject({ x: 0.5, width: 100, height: 40 });
            expect(fit(98, 40, 'cover')).toMatchObject({ x: -1, width: 100, height: 40 });
            // The fractional width maps to exactly 59 CSS pixels in layout units.
            expect(fit(60, 23.605).width).toBeCloseTo(59.0125);
        });

        it('uses a single contained bitmap only if no neighbouring tile is visible', () => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
            const tile = (position: string, padding = 0) => {
                const layer = container(new Bounds(0, 0, 98, 40), {
                    backgroundSize: [parseSizeLayer('contain')],
                    backgroundPosition: [parsePositionLayer(position)],
                    backgroundOrigin: [BACKGROUND_ORIGIN.CONTENT_BOX],
                    paddingLeft: px(padding)
                });
                return calculateBackgroundRendering(layer, 0, [300, 120, 2.5], 1, new DOMMatrix());
            };
            expect(tile('right bottom')).toMatchObject({ x: 0, y: 0, width: 98, height: 40, direct: true });
            expect(tile('2px 0').direct).toBe(false);
            expect(tile('center', 0.25).direct).toBe(false);
        });

        it('resolves a local layer against scrolled content and repeats up to the visible padding edge', () => {
            const element = container(BOX, {
                backgroundOrigin: [BACKGROUND_ORIGIN.CONTENT_BOX],
                backgroundClip: [BACKGROUND_CLIP.CONTENT_BOX],
                borderLeftWidth: 2,
                borderRightWidth: 4,
                paddingLeft: px(5),
                paddingRight: px(9),
                backgroundPosition: [parsePositionLayer('50% 50%')],
                backgroundSize: [parseSizeLayer('50% 50%')]
            });
            element.styles.backgroundAttachment = ['local', 'scroll'];
            element.backgroundScroll = new Bounds(-20, -12, 220, 180);
            expect(calculateBackgroundRendering(element, 0, [null, null, null])).toMatchObject({
                x: 37,
                y: 33,
                width: 100,
                height: 90,
                path: [new Vector(12, 20), new Vector(106, 20), new Vector(106, 70), new Vector(12, 70)]
            });
            expect(calculateBackgroundRendering(element, 1, [null, null, null])).toMatchObject({ x: 37, width: 40 });
        });

        it('positions a fixed layer in the scrolled viewport while retaining its element clip', () => {
            const element = container(BOX, {
                backgroundOrigin: [BACKGROUND_ORIGIN.CONTENT_BOX],
                paddingLeft: px(8),
                backgroundPosition: [parsePositionLayer('25% 50%')],
                backgroundSize: [parseSizeLayer('50% 50%')]
            });
            element.styles.backgroundAttachment = ['scroll', 'fixed'];
            element.backgroundViewport = new Bounds(4, 6, 240, 160);
            expect(calculateBackgroundRendering(element, 3, [null, null, null])).toMatchObject({
                x: 34,
                y: 46,
                width: 120,
                height: 80,
                path: [new Vector(10, 20), new Vector(110, 20), new Vector(110, 70), new Vector(10, 70)]
            });
            expect(calculateBackgroundRendering(element, 2, [null, null, null])).toMatchObject({
                width: 46,
                height: 25
            });
        });

        it.each([
            ['webkit', 0.5, 0, 1, 1],
            ['webkit', 0.5, 0.5, 1, 2],
            ['webkit', 0.25, 0.25, 1, -0],
            ['webkit', 0.25, -0.25, 2, 0.5],
            ['blink', 0.5, 0.5, 1, 1.5],
            ['blink', 0.25, 0, 2, 0],
            ['gecko', 0.25, 0.25, 1, 1],
            ['gecko', 0.25, 0.25, 2, 0.5]
        ] as const)('anchors a %s tile at %s plus %s at %sx', (model, origin, shift, scale, expected) => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
            const element = container(new Bounds(origin, origin, 100, 50), {
                backgroundPosition: [[px(shift), px(shift)]]
            });
            expect(calculateBackgroundRendering(element, 0, [8, 8, 1], scale)).toMatchObject({
                x: expected,
                y: expected
            });
        });

        it('snaps both edges of a natural WebKit tile below one device pixel', () => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            const bounds = new Bounds(0, 0, 24, 24);
            const atCenter = (size: string, repeat = BACKGROUND_REPEAT.NO_REPEAT) =>
                calculateTileLayout(bounds, parseSizeLayer(size), [pct(50), pct(50)], repeat, [1 / 3, 2 / 3, 0.5]);
            expect(atCenter('auto')).toMatchObject({ width: 0, height: 0 });
            expect(atCenter('auto auto', BACKGROUND_REPEAT.REPEAT_X)).toMatchObject({ width: 1, height: 0 });
            expect(atCenter('auto', BACKGROUND_REPEAT.REPEAT)).toMatchObject({ width: 1, height: 1 });
            expect(atCenter('0.5px 0.5px')).toMatchObject({ width: 1, height: 1 });
        });

        it('preserves a WebKit auto tile whose far edge lands exactly on a half pixel', () => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            const layout = calculateTileLayout(
                new Bounds(150, 30, 24, 24),
                parseSizeLayer('auto'),
                [pct(100), pct(100)],
                BACKGROUND_REPEAT.NO_REPEAT,
                [2 / 3, 2 / 3, 1],
                1.25
            );
            expect(layout.width).toBeCloseTo(0.8);
            expect(layout.height).toBeCloseTo(0.8);
        });

        it('resolves a definite WebKit length before snapping its two edges', () => {
            const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            const center = (scale: number, edge = 0, mode = BACKGROUND_REPEAT.NO_REPEAT) =>
                calculateTileLayout(
                    new Bounds(0, edge, 24, 24),
                    parseSizeLayer('8px 0.25px'),
                    [pct(50), pct(50)],
                    mode,
                    [8, 8, 1],
                    scale
                );
            expect(center(1)).toMatchObject({ y: 12, height: 1 });
            expect(center(1.5)).toMatchObject({ y: 12, height: 0 });
            expect(center(2)).toMatchObject({ y: 12, height: 0.5 });
            expect(center(1.25, 2, BACKGROUND_REPEAT.REPEAT).height).toBe(0);
            model.mockReturnValue('gecko');
            expect(center(1.5)).toMatchObject({ y: 11.875, height: 0.25 });
            model.mockReturnValue('blink');
            expect(center(1.5)).toMatchObject({ y: 11.875, height: 0.25 });
        });

        it('preserves the ratio when just one axis is automatic in WebKit', () => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            const auto = (value: string, scale: number) =>
                calculateTileLayout(
                    new Bounds(0, 0, 24, 24),
                    parseSizeLayer(value),
                    [pct(50), pct(50)],
                    BACKGROUND_REPEAT.NO_REPEAT,
                    [8, 1, 8],
                    scale
                );
            expect(auto('2px auto', 1)).toMatchObject({ width: 2, height: 0 });
            expect(auto('2px', 2)).toMatchObject({ width: 2, height: 0 });
            expect(auto('2px 0.25px', 2)).toMatchObject({ width: 2, height: 0.5 });
            expect(auto('0px 0.25px', 2).width).toBe(0);
        });

        it('positions fractional SVGs before minimum-size adjustment on WebKit with fractional tiles', () => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            const place = (size: string, scale: number, x = pct(50), y = pct(50), legacy = true) =>
                calculateTileLayout(
                    new Bounds(0, 0, 48, 24),
                    parseSizeLayer(size),
                    [x, y],
                    BACKGROUND_REPEAT.NO_REPEAT,
                    [8, 4, 2, 1, { fractional: legacy }],
                    scale
                );
            for (const scale of [1, 2]) {
                expect(place('8px 0.25px', scale).height).toBe(0);
                expect(place('8px 0.25px', scale, px(0), px(-0.25)).height).toBe(0);
                expect(place('8px 0.25px', scale, pct(50), pct(50), false).height).toBe(1 / scale);
            }
            // The same half-device-pixel strip covers the top pixel
            // when positioned flush with the upper edge.
            const strip = place('8px 0.25px', 2, px(0), px(0));
            expect(strip).toMatchObject({ width: 8, height: 0.5 });
            expect(strip.emptyViewport).toBeUndefined();
            expect(place('0.25px auto', 2).emptyViewport).toBe(true);
            expect(place('8px 0.25px', 3).emptyViewport).toBe(true);
            expect(place('8px 0px', 2).height).toBe(0);
            expect(place('8px 0.005px', 2).height).toBe(0);
            expect(place('8px 0.51px', 2)).toEqual(place('8px 0.51px', 2, pct(50), pct(50), false));
        });

        it('measures the visible end of a negative WebKit offset on the layout grid', () => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            const place = (h: string, pos: number, scale: number) =>
                calculateTileLayout(
                    new Bounds(6, 2, 24, 24),
                    parseSizeLayer('8px ' + h),
                    [px(0), px(pos)],
                    BACKGROUND_REPEAT.NO_REPEAT,
                    [8, 8, 1],
                    scale
                );
            expect(place('0.25px', -0.25, 2)).toMatchObject({ y: 0, height: 0.5 });
            expect(place('0.25px', -0.5, 2).height).toBe(0);
            expect(place('0.999px', -2 / 3, 1.5).height).toBe(0);
            const clipped = place('1px', -2 / 3, 1.5);
            expect(clipped.height).toBeCloseTo(4 / 3);
            expect(clipped.y + clipped.height).toBeCloseTo(2 / 3);
        });

        it('preserves a zero length and scales the other axis from a nonempty length', () => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            const place = (size: string) =>
                calculateTileLayout(
                    new Bounds(0, 0, 16, 8),
                    parseSizeLayer(size),
                    [pct(50), pct(50)],
                    BACKGROUND_REPEAT.NO_REPEAT,
                    [8, 4, 2],
                    2
                );
            expect(place('0.005px 8px').width).toBe(0);
            expect(place('0.01% 8px').width).toBe(0);
            expect(place('auto 0.25px')).toMatchObject({ width: 1, height: 0.5 });
            expect(place('0.25px auto')).toMatchObject({ height: 0, emptyViewport: true });
        });

        it('measures the WebKit tile and the distance to its predecessor from the same edge', () => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            const element = container(new Bounds(0.5, 0.5, 60.5, 33.75), {
                backgroundPosition: [parsePositionLayer('1px -2.5px')],
                backgroundSize: [parseSizeLayer('10.5px 9px')],
                backgroundRepeat: [BACKGROUND_REPEAT.REPEAT_X]
            });
            expect(calculateBackgroundRendering(element, 0, [8, 8, 1])).toMatchObject({
                x: -8,
                y: -1,
                width: 10,
                height: 9
            });
        });

        it('resolves WebKit percentage positions inside the snapped positioning area', () => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            const element = container(new Bounds(0, 0.25, 60.5, 33.75), {
                backgroundPosition: [parsePositionLayer('50% 100%')],
                backgroundRepeat: [BACKGROUND_REPEAT.NO_REPEAT]
            });
            expect(calculateBackgroundRendering(element, 0, [8, 8, 1])).toMatchObject({ x: 27, y: 26 });
        });

        it('keeps a negative Blink phase on the non-repeating axis of a pattern', () => {
            vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
            const element = container(new Bounds(0.5, 0.5, 100, 50), {
                backgroundPosition: [parsePositionLayer('2px -2.5px')],
                backgroundRepeat: [BACKGROUND_REPEAT.REPEAT_X]
            });
            expect(calculateBackgroundRendering(element, 0, [8, 8, 1])).toMatchObject({ x: 3, y: -1.5 });
        });

        it('positions and sizes a no-repeat layer within the positioning area', () => {
            const element = container(BOX, {
                backgroundSize: [parseSizeLayer('50% 50%')],
                backgroundPosition: [parsePositionLayer('10px 20px')],
                backgroundRepeat: [BACKGROUND_REPEAT.NO_REPEAT]
            });

            const {
                path,
                x: offsetX,
                y: offsetY,
                width,
                height
            } = calculateBackgroundRendering(element, 0, [40, 20, null]);

            // size 50% x 50% of 100x50 -> 50x25; position 10px/20px from the top-left
            expect(path).toEqual([new Vector(20, 40), new Vector(70, 40), new Vector(70, 65), new Vector(20, 65)]);
            expect(offsetX).toBe(20);
            expect(offsetY).toBe(40);
            expect(width).toBe(50);
            expect(height).toBe(25);
        });

        it('centers a layer with a 50% position relative to the free space', () => {
            const element = container(BOX, {
                backgroundSize: [parseSizeLayer('50% 50%')],
                backgroundPosition: [parsePositionLayer('50% 50%')],
                backgroundRepeat: [BACKGROUND_REPEAT.NO_REPEAT]
            });

            const { x: offsetX, y: offsetY } = calculateBackgroundRendering(element, 0, [null, null, null]);

            // free space (100-50, 50-25) -> position (25, 12.5) -> offset (35, 32.5->33)
            expect(offsetX).toBe(35);
            expect(offsetY).toBe(33);
        });

        it('shifts the offset by the padding box when the origin is padding-box', () => {
            const element = container(BOX, {
                backgroundOrigin: [BACKGROUND_ORIGIN.PADDING_BOX],
                borderLeftWidth: 2,
                borderTopWidth: 3,
                backgroundSize: [parseSizeLayer('50% 50%')],
                backgroundPosition: [parsePositionLayer('0px 0px')],
                backgroundRepeat: [BACKGROUND_REPEAT.NO_REPEAT]
            });

            const { x: offsetX, y: offsetY } = calculateBackgroundRendering(element, 0, [null, null, null]);
            expect(offsetX).toBe(12);
            expect(offsetY).toBe(23);
        });

        it('restricts the repeat path to the content box when the clip is content-box', () => {
            const element = container(BOX, {
                backgroundClip: [BACKGROUND_CLIP.CONTENT_BOX],
                borderLeftWidth: 2,
                borderTopWidth: 2,
                borderRightWidth: 2,
                borderBottomWidth: 2,
                paddingLeft: px(10),
                paddingRight: px(10),
                paddingTop: px(10),
                paddingBottom: px(10),
                backgroundSize: [parseSizeLayer('50% 50%')],
                backgroundPosition: [parsePositionLayer('0px 0px')],
                backgroundRepeat: [BACKGROUND_REPEAT.REPEAT]
            });

            const { path } = calculateBackgroundRendering(element, 0, [null, null, null]);
            // content box (22, 32, 76, 26)
            expect(path).toEqual([new Vector(22, 32), new Vector(98, 32), new Vector(98, 58), new Vector(22, 58)]);
        });

        it('preserves zero sizes so the renderer can skip invisible tiles', () => {
            const element = container(BOX, {
                backgroundSize: [parseSizeLayer('0%')]
            });

            const {
                x: offsetX,
                y: offsetY,
                width,
                height
            } = calculateBackgroundRendering(element, 0, [null, null, null]);
            expect(width).toBe(0);
            expect(height).toBe(50);
            expect(offsetX).toBe(10);
            expect(offsetY).toBe(20);
        });

        it('falls back to the first layer value for layers without their own style', () => {
            const element = container(BOX, {
                backgroundSize: [parseSizeLayer('50% 50%')],
                backgroundPosition: [parsePositionLayer('10px 20px')],
                backgroundRepeat: [BACKGROUND_REPEAT.NO_REPEAT]
            });

            // Second layer has no per-layer styles -> falls back to index 0 values
            const { path, x: offsetX, width } = calculateBackgroundRendering(element, 1, [null, null, null]);

            expect(width).toBe(50);
            expect(offsetX).toBe(20);
            expect(path[0]).toEqual(new Vector(20, 40));
        });
    });
});
