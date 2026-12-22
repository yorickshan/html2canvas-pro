import { deepStrictEqual } from 'assert';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMockContext } from '../../__mocks__/canvas';
import { BorderImageRenderer, resolveBorderImageOutset, resolveBorderImageWidths } from '../border-image-renderer';
import { BORDER_IMAGE_REPEAT } from '../../../css/property-descriptors/border-image-repeat';
import { borderImageSlice, type BorderImageSlice } from '../../../css/property-descriptors/border-image-slice';
import { Parser } from '../../../css/syntax/parser';
import { Context } from '../../../core/context';
import { Bounds } from '../../../css/layout/bounds';

const ctx = () =>
    createMockContext() as unknown as CanvasRenderingContext2D & {
        drawImage: ReturnType<typeof vi.fn>;
    };

const image = (width: number, height: number): HTMLImageElement =>
    ({ naturalWidth: width, naturalHeight: height, width, height }) as unknown as HTMLImageElement;

const slice = (value: number, fill = false): BorderImageSlice => ({
    top: value,
    right: value,
    bottom: value,
    left: value,
    fill,
    unit: 'percent'
});

describe('resolveBorderImageWidths', () => {
    it('resolves percentages against the area height for top/bottom and width for left/right', () => {
        const widths = resolveBorderImageWidths(
            {
                top: { kind: 'percent', value: 10 },
                right: { kind: 'percent', value: 20 },
                bottom: { kind: 'percent', value: 10 },
                left: { kind: 'percent', value: 20 }
            },
            [5, 5, 5, 5],
            new Bounds(0, 0, 200, 100)
        );
        deepStrictEqual(widths, [10, 40, 10, 40]);
    });

    it('multiplies border widths for number kinds and passes lengths through', () => {
        const widths = resolveBorderImageWidths(
            {
                top: { kind: 'number', value: 2 },
                right: { kind: 'length', value: 12 },
                bottom: { kind: 'auto', value: undefined },
                left: undefined as never
            },
            [5, 6, 7, 8],
            new Bounds(0, 0, 100, 100)
        );
        deepStrictEqual(widths, [10, 12, 7, 8]);
    });
});

describe('resolveBorderImageOutset', () => {
    it('multiplies border widths for numbers and passes lengths through', () => {
        const outset = resolveBorderImageOutset(
            {
                top: { kind: 'number', value: 2 },
                right: { kind: 'length', value: 9 },
                bottom: undefined as never,
                left: { kind: 'number', value: 0 }
            },
            [5, 6, 7, 8]
        );
        deepStrictEqual(outset, { top: 10, right: 9, bottom: 0, left: 0 });
    });
});

describe('BorderImageRenderer.renderBorderImage', () => {
    afterEach(() => vi.restoreAllMocks());
    // 25×30 box with 10px borders: the top edge destination is 5 wide × 10
    // tall — narrower than it is tall, which is what used to mis-route the
    // tiling direction through the dw >= dh heuristic.
    const bounds = new Bounds(0, 0, 25, 30);
    const borders: [number, number, number, number] = [10, 10, 10, 10];
    // 8×8 image sliced at 25%: source slices are 2px, the top edge strip is
    // 4×2, the center 4×4.
    const img = image(8, 8);

    const callsOf = (c: ReturnType<typeof ctx>): number[][] =>
        (c.drawImage as ReturnType<typeof vi.fn>).mock.calls.map(
            (call: unknown[]) => (call as number[]).slice(1) // drop the image argument
        );

    const both = (mode: BORDER_IMAGE_REPEAT) => ({ horizontal: mode, vertical: mode });

    it('scales a narrow top edge by its height and centres the overflow horizontally', () => {
        const c = ctx();
        new BorderImageRenderer(c).renderBorderImage(
            bounds,
            img,
            slice(25),
            { horizontal: BORDER_IMAGE_REPEAT.REPEAT, vertical: BORDER_IMAGE_REPEAT.STRETCH },
            ...borders
        );
        // The 4x2 source fits the 10px thickness at 20x10. Only the middle
        // 5px are visible through the edge clip, even on a taller-than-wide edge.
        const topEdge = callsOf(c).filter(([sx, sy]) => sx === 2 && sy === 0);
        deepStrictEqual(topEdge, [[2, 0, 4, 2, 2.5, 0, 20, 10]]);
        expect(c.rect).toHaveBeenCalledWith(10, 0, 5, 10);
    });

    it('crops both partial end tiles without squeezing them', () => {
        const c = ctx();
        const source = image(24, 24);
        new BorderImageRenderer(c).renderBorderImage(
            bounds,
            source,
            { ...slice(10), unit: 'number' },
            both(BORDER_IMAGE_REPEAT.REPEAT),
            ...borders
        );
        const topEdge = callsOf(c).filter(([sx, sy]) => sx === 10 && sy === 0);
        expect(topEdge.map((call) => call.slice(4))).toEqual([
            [6.5, 0, 4, 10],
            [10.5, 0, 4, 10],
            [14.5, 0, 4, 10]
        ]);
    });

    it('tiles the filled centre with the scales of the adjacent edges', () => {
        const c = ctx();
        new BorderImageRenderer(c).renderBorderImage(
            new Bounds(0, 0, 70, 60),
            img,
            slice(25, true),
            both(BORDER_IMAGE_REPEAT.REPEAT),
            ...borders
        );
        const center = callsOf(c).filter(([sx, sy]) => sx === 2 && sy === 2);
        expect(center.map((call) => call.slice(4))).toEqual(
            [0, 20, 40].flatMap((y) => [5, 25, 45].map((x) => [x, y, 20, 20]))
        );
    });

    it('distributes space around whole tiles and leaves narrow regions empty', () => {
        const c = ctx();
        new BorderImageRenderer(c).renderBorderImage(
            new Bounds(0, 0, 75, 30),
            img,
            slice(25, true),
            both(BORDER_IMAGE_REPEAT.SPACE),
            ...borders
        );
        const edges = callsOf(c).filter(([sx]) => sx === 2);
        expect(edges.map((call) => call.slice(4))).toEqual([
            [15, 0, 20, 10],
            [40, 0, 20, 10],
            [15, 20, 20, 10],
            [40, 20, 20, 10]
        ]);
        expect(c.drawImage).toHaveBeenCalledTimes(8);
    });

    it('rounds to a whole number of equally sized tiles', () => {
        const c = ctx();
        new BorderImageRenderer(c).renderBorderImage(
            new Bounds(0, 0, 74, 30),
            img,
            slice(25),
            both(BORDER_IMAGE_REPEAT.ROUND),
            ...borders
        );
        const topEdge = callsOf(c).filter(([sx, sy]) => sx === 2 && sy === 0);
        expect(topEdge.map((call) => call.slice(4))).toEqual([
            [10, 0, 18, 10],
            [28, 0, 18, 10],
            [46, 0, 18, 10]
        ]);
    });

    it('resolves mixed slice units and intrinsic auto widths on the correct axes', () => {
        const c = ctx();
        const parsed = borderImageSlice.parse({} as Context, Parser.parseValues('2 20% 3 fill'));
        const auto = { kind: 'auto' };
        new BorderImageRenderer(c).renderBorderImage(
            bounds,
            image(20, 10),
            parsed,
            both(BORDER_IMAGE_REPEAT.STRETCH),
            ...borders,
            { top: auto, right: auto, bottom: auto, left: auto }
        );
        expect(c.drawImage).toHaveBeenCalledWith(expect.anything(), 4, 2, 12, 5, 4, 2, 17, 25);
    });

    it('reduces overlapping widths proportionally on every side', () => {
        const c = ctx();
        new BorderImageRenderer(c).renderBorderImage(
            new Bounds(0, 0, 10, 30),
            img,
            slice(25),
            both(BORDER_IMAGE_REPEAT.STRETCH),
            ...borders
        );
        expect(c.drawImage).toHaveBeenCalledWith(img, 0, 0, 2, 2, 0, 0, 5, 5);
        expect(c.drawImage).toHaveBeenCalledWith(img, 6, 6, 2, 2, 5, 25, 5, 5);
    });

    it.each([BORDER_IMAGE_REPEAT.REPEAT, BORDER_IMAGE_REPEAT.ROUND, BORDER_IMAGE_REPEAT.SPACE])(
        'bounds draw calls for nearly touching slices in repeat mode %s',
        (mode) => {
            const c = ctx();
            Object.defineProperty(c.canvas, 'ownerDocument', { value: document });
            const tile = ctx();
            vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(tile);
            new BorderImageRenderer(c).renderBorderImage(bounds, img, slice(49.99999, true), both(mode), ...borders);
            expect(c.drawImage).toHaveBeenCalledTimes(4);
            expect(tile.drawImage).toHaveBeenCalledTimes(5);
            expect(c.fillRect).toHaveBeenCalledTimes(5);
            expect(c.save).toHaveBeenCalledTimes(5);
            expect(c.restore).toHaveBeenCalledTimes(5);
        }
    );

    it('restores the clip when a repeated tile cannot be drawn', () => {
        const c = ctx();
        vi.mocked(c.drawImage)
            .mockImplementationOnce(() => {})
            .mockImplementationOnce(() => {
                throw new Error('tile failed');
            });
        expect(() =>
            new BorderImageRenderer(c).renderBorderImage(
                bounds,
                img,
                slice(25),
                both(BORDER_IMAGE_REPEAT.REPEAT),
                ...borders
            )
        ).toThrow('tile failed');
        expect(c.restore).toHaveBeenCalledOnce();
    });

    it('stretches the filled center region for the default repeat', () => {
        const c = ctx();
        new BorderImageRenderer(c).renderBorderImage(
            bounds,
            img,
            slice(25, true),
            { horizontal: BORDER_IMAGE_REPEAT.STRETCH, vertical: BORDER_IMAGE_REPEAT.STRETCH },
            ...borders
        );
        const center = callsOf(c).filter(([sx, sy, sw, sh]) => sx === 2 && sy === 2 && sw === 4 && sh === 4);
        expect(center.length).toBe(1);
        deepStrictEqual(center[0]?.slice(4), [10, 10, 5, 10]);
    });
});
