import { afterEach, describe, expect, it, vi } from 'vitest';
import { Html2CanvasConfig } from '../../../config';
import { Context } from '../../../core/context';
import { Bounds } from '../../../css/layout/bounds';
import { TextBounds } from '../../../css/layout/text';
import { ElementContainer } from '../../../dom/element-container';
import { parseTree } from '../../../dom/node-parser';
import { createMockContext } from '../../__mocks__/canvas';
import { ElementPaint } from '../../stacking-context';
import { CanvasRenderer } from '../canvas-renderer';

const findText = (container: ElementContainer): ElementContainer | undefined =>
    container.textNodes.length ? container : container.elements.map(findText).find(Boolean);

/** Colors of the lines drawn on the only text of the markup, in paint order. */
const drawnLines = async (markup: string): Promise<string[]> => {
    const ctx = createMockContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => ctx);
    const lines: string[] = [];
    vi.mocked(ctx.fillRect).mockImplementation(() => {
        lines.push(String(ctx.fillStyle));
    });
    const context = new Context(
        { logging: false, imageTimeout: 0, useCORS: false, allowTaint: false },
        new Bounds(0, 0, 100, 40),
        new Html2CanvasConfig({ window })
    );
    const root = document.createElement('div');
    root.innerHTML = markup;
    document.body.appendChild(root);
    try {
        const container = findText(parseTree(context, root)) as ElementContainer;
        // jsdom has no layout.
        for (const text of container.textNodes) {
            text.textBounds = [new TextBounds(text.text, new Bounds(10, 5, 40, 20))];
        }
        const renderer = new CanvasRenderer(context, {
            backgroundColor: null,
            width: 100,
            height: 40,
            x: 0,
            y: 0,
            scale: 1
        });
        await renderer.renderNodeContent(new ElementPaint(container, null));
        return lines;
    } finally {
        root.remove();
    }
};

const RED = 'rgb(255,0,0)';
const BLUE = 'rgb(0,0,255)';
const underlined = (child: string): string => `<div style="text-decoration: underline red">${child}</div>`;

describe('text-decoration of ancestors', () => {
    afterEach(() => vi.restoreAllMocks());

    it.each([
        ['inline', '<span>text</span>'],
        ['nested', '<b><i>text</i></b>'],
        ['block', '<p>text</p>'],
        ['relative', '<span style="position: relative">text</span>'],
        ['contents', '<span style="display: contents"><b>text</b></span>'],
        ['none', '<span style="text-decoration: none">text</span>']
    ])('is drawn on the text of a descendant: %s', async (_name, child) => {
        expect(await drawnLines(underlined(child))).toEqual([RED]);
    });

    it('is drawn below the lines of the descendant itself', async () => {
        const child = '<span style="text-decoration: line-through blue">text</span>';
        expect(await drawnLines(underlined(child))).toEqual([RED, BLUE]);
    });

    it.each([
        ['its own text', 'text'],
        ['the text of a descendant', '<b>text</b>']
    ])('is not drawn for an element with display: contents on %s', async (_name, child) => {
        const markup = `<div style="display: contents; text-decoration: underline blue">${child}</div>`;
        expect(await drawnLines(markup)).toEqual([]);
        expect(await drawnLines(underlined(markup))).toEqual([RED]);
    });

    it.each([
        'display: inline-block',
        'display: inline-flex',
        'display: inline-grid',
        'display: inline-table',
        'display: ruby-text',
        'float: left',
        'position: absolute',
        'position: fixed',
        'writing-mode: vertical-rl'
    ])('is not drawn in a descendant with %s', async (style) => {
        expect(await drawnLines(underlined(`<span style="${style}">text</span>`))).toEqual([]);
        expect(await drawnLines(underlined(`<span style="${style}"><b>text</b></span>`))).toEqual([]);
    });
});
