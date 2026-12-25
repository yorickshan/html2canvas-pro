import { ok } from 'assert';
import { BorderRenderer, BorderRendererDependencies, getBorderShades, PathCallbacks } from '../border-renderer';
import { BORDER_STYLE } from '../../../css/property-descriptors/border-style';
import { BoundCurves } from '../../bound-curves';
import { ElementContainer } from '../../../dom/element-container';
import { Bounds } from '../../../css/layout/bounds';
import { ZERO_LENGTH } from '../../../css/types/length-percentage';

const RED = 0xff0000ff;
const DARK_RED = 'rgb(171,0,0)';
const LIGHT_RED = 'rgb(255,0,0)';

const curves = new BoundCurves({
    bounds: new Bounds(0, 0, 100, 40),
    styles: {
        borderTopLeftRadius: [ZERO_LENGTH, ZERO_LENGTH],
        borderTopRightRadius: [ZERO_LENGTH, ZERO_LENGTH],
        borderBottomRightRadius: [ZERO_LENGTH, ZERO_LENGTH],
        borderBottomLeftRadius: [ZERO_LENGTH, ZERO_LENGTH],
        borderTopWidth: 10,
        borderRightWidth: 10,
        borderBottomWidth: 10,
        borderLeftWidth: 10,
        paddingTop: ZERO_LENGTH,
        paddingRight: ZERO_LENGTH,
        paddingBottom: ZERO_LENGTH,
        paddingLeft: ZERO_LENGTH
    }
} as unknown as ElementContainer);

describe('BorderRenderer', () => {
    it('should be instantiated', () => {
        const ctx = {
            strokeStyle: '',
            save: () => {},
            restore: () => {}
        } as unknown as CanvasRenderingContext2D;

        const deps: BorderRendererDependencies = {
            ctx
        };

        const pathCallbacks: PathCallbacks = {
            path: () => {},
            formatPath: () => {}
        };

        const renderer = new BorderRenderer(deps, pathCallbacks);
        ok(renderer);
    });

    describe('render3DBorder', () => {
        const fillsFor = async (style: BORDER_STYLE, side: number, width = 10): Promise<string[]> => {
            const fills: string[] = [];
            const ctx = {
                fillStyle: '',
                fill() {
                    fills.push(this.fillStyle);
                }
            };
            const renderer = new BorderRenderer(
                { ctx: ctx as unknown as CanvasRenderingContext2D },
                { path: () => {}, formatPath: () => {} }
            );
            await renderer.render3DBorder(RED, width, side, curves, style);
            return fills;
        };

        it.each([
            [BORDER_STYLE.INSET, [DARK_RED], [LIGHT_RED]],
            [BORDER_STYLE.OUTSET, [LIGHT_RED], [DARK_RED]],
            [BORDER_STYLE.GROOVE, [DARK_RED, LIGHT_RED], [LIGHT_RED, DARK_RED]],
            [BORDER_STYLE.RIDGE, [LIGHT_RED, DARK_RED], [DARK_RED, LIGHT_RED]]
        ])('shades style %i by side', async (style, topLeft, bottomRight) => {
            expect(await fillsFor(style, 0)).toEqual(topLeft);
            expect(await fillsFor(style, 3)).toEqual(topLeft);
            expect(await fillsFor(style, 1)).toEqual(bottomRight);
            expect(await fillsFor(style, 2)).toEqual(bottomRight);
        });

        it('draws a groove that is too thin to split as a solid border', async () => {
            expect(await fillsFor(BORDER_STYLE.GROOVE, 0, 1)).toEqual([LIGHT_RED]);
        });
    });

    describe('getBorderShades', () => {
        it('lightens both shades of a black border', () => {
            expect(getBorderShades(0x000000ff)).toEqual({ dark: 0x545454ff, light: 0xa8a8a8ff });
        });

        it('darkens and lightens a mid tone', () => {
            expect(getBorderShades(0x3c3c3cff)).toEqual({ dark: 0x000000ff, light: 0x909090ff });
        });

        it('keeps a near-white border as its light shade', () => {
            expect(getBorderShades(0xeeeeeeff)).toEqual({ dark: 0x9a9a9aff, light: 0xeeeeeeff });
        });

        it('keeps the alpha channel', () => {
            expect(getBorderShades(0xff000080).dark & 0xff).toBe(0x80);
        });
    });
});
