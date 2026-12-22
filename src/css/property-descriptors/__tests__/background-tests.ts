import { deepStrictEqual } from 'assert';
import { Parser } from '../../syntax/parser';
import { backgroundOrigin, BACKGROUND_ORIGIN } from '../background-origin';
import { backgroundImage } from '../background-image';
import { backgroundClip, BACKGROUND_CLIP } from '../background-clip';
import { CSSImageType } from '../../types/image';
import { pack } from '../../types/color-utilities';
import { deg } from '../../types/angle';

vi.mock('../../../core/context');
import { Context } from '../../../core/context';

vi.mock('../../../core/features');

const backgroundImageParse = (context: Context, value: string) =>
    backgroundImage.parse(context, Parser.parseValues(value));

const backgroundClipParse = (context: Context, value: string) =>
    backgroundClip.parse(context, Parser.parseValues(value));

import { Html2CanvasConfig } from '../../../config';

describe('property-descriptors', () => {
    let context: Context;
    beforeEach(() => {
        const mockWindow = {
            location: { href: 'http://example.com' },
            document: { createElement: () => ({ href: '' }) }
        } as any;
        const config = new Html2CanvasConfig({ window: mockWindow });
        context = new Context({} as any, {} as any, config);
    });
    describe('background-image', () => {
        it('uses one entry per layer including transparent and unsupported images', () => {
            const layers = backgroundImageParse(context, 'none, unknown(image), url(icon.svg), none');
            expect(layers.map((layer) => layer.type)).toEqual([
                CSSImageType.NONE,
                CSSImageType.NONE,
                CSSImageType.URL,
                CSSImageType.NONE
            ]);
            expect(context.cache.addImage).toHaveBeenCalledTimes(1);
        });

        it('does not treat inherited object names as image functions', () => {
            expect(backgroundImageParse(context, 'constructor(icon)')).toEqual([]);
        });

        it('ignores list separators when resolving clip and origin', () => {
            const values = Parser.parseValues('padding-box, content-box');
            expect(backgroundClip.parse(context, values)).toEqual([
                BACKGROUND_CLIP.PADDING_BOX,
                BACKGROUND_CLIP.CONTENT_BOX
            ]);
            expect(backgroundOrigin.parse(context, values)).toEqual([
                BACKGROUND_ORIGIN.PADDING_BOX,
                BACKGROUND_ORIGIN.CONTENT_BOX
            ]);
        });

        it('none', () => {
            deepStrictEqual(backgroundImageParse(context, 'none'), []);
            expect(context.cache.addImage).not.toHaveBeenCalled();
        });

        it('url(test.jpg), url(test2.jpg)', () => {
            deepStrictEqual(
                backgroundImageParse(context, 'url(http://example.com/test.jpg), url(http://example.com/test2.jpg)'),
                [
                    { url: 'http://example.com/test.jpg', type: CSSImageType.URL },
                    { url: 'http://example.com/test2.jpg', type: CSSImageType.URL }
                ]
            );
            expect(context.cache.addImage).toHaveBeenCalledWith('http://example.com/test.jpg');
            expect(context.cache.addImage).toHaveBeenCalledWith('http://example.com/test2.jpg');
        });

        it(`linear-gradient(to bottom, rgba(255,255,0,0.5), rgba(0,0,255,0.5)), url('https://html2canvas.hertzen.com')`, () =>
            deepStrictEqual(
                backgroundImageParse(
                    context,
                    `linear-gradient(to bottom, rgba(255,255,0,0.5), rgba(0,0,255,0.5)), url('https://html2canvas.hertzen.com')`
                ),
                [
                    {
                        angle: deg(180),
                        type: CSSImageType.LINEAR_GRADIENT,
                        stops: [
                            { color: pack(255, 255, 0, 0.5), stop: null },
                            { color: pack(0, 0, 255, 0.5), stop: null }
                        ]
                    },
                    { url: 'https://html2canvas.hertzen.com', type: CSSImageType.URL }
                ]
            ));
    });
    describe('background-clip', () => {
        it('border-box (default)', () => {
            deepStrictEqual(backgroundClipParse(context, 'border-box'), [BACKGROUND_CLIP.BORDER_BOX]);
        });

        it('padding-box', () => {
            deepStrictEqual(backgroundClipParse(context, 'padding-box'), [BACKGROUND_CLIP.PADDING_BOX]);
        });

        it('content-box', () => {
            deepStrictEqual(backgroundClipParse(context, 'content-box'), [BACKGROUND_CLIP.CONTENT_BOX]);
        });

        it('text', () => {
            deepStrictEqual(backgroundClipParse(context, 'text'), [BACKGROUND_CLIP.TEXT]);
        });

        it('unknown value falls back to border-box', () => {
            deepStrictEqual(backgroundClipParse(context, 'invalid'), [BACKGROUND_CLIP.BORDER_BOX]);
        });
    });
});
