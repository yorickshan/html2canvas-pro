/**
 * Regression tests for issue #228: textareas must wrap their value at the
 * element width (or honour wrap="off" / white-space: pre by not wrapping).
 */
import { describe, it, expect } from 'vitest';
import { wrapTextToWidth } from '../content-renderer';
import { OVERFLOW_WRAP } from '../../../css/property-descriptors/overflow-wrap';
import { WORD_BREAK } from '../../../css/property-descriptors/word-break';
import { segmentGraphemes } from '../../../css/layout/text';

const mockCtx = (widthPerChar = 8): CanvasRenderingContext2D =>
    ({ measureText: (text: string) => ({ width: text.length * widthPerChar }) }) as unknown as CanvasRenderingContext2D;

describe('wrapTextToWidth (issue #228)', () => {
    it('wraps a long paragraph at word boundaries to fit the width', () => {
        const text = 'Lorem ipsum dolor sit amet consectetur';
        const lines = wrapTextToWidth(mockCtx(), text, 80, false);
        // 8px/char, 80px max -> ~10 chars per line
        expect(lines.length).toBeGreaterThan(1);
        // re-joining the wrapped lines reconstructs the original text
        expect(lines.join('').replace(/\s+/g, ' ').trim()).toBe(text);
        // every line except a possible final over-wide word fits the width
        expect(lines.slice(0, -1).every((line) => line.length * 8 <= 80)).toBe(true);
    });

    it('preserves hard line breaks', () => {
        const lines = wrapTextToWidth(mockCtx(), 'first line\nsecond line', 1000, false);
        expect(lines).toEqual(['first line', 'second line']);
    });

    it('does not wrap when noWrap is set (white-space: pre / wrap="off")', () => {
        const text = 'this is a very long line that must not wrap anywhere';
        const lines = wrapTextToWidth(mockCtx(), text, 40, true);
        expect(lines).toEqual([text]);
    });

    it('keeps a word wider than the width on its own line (overflow)', () => {
        const lines = wrapTextToWidth(mockCtx(), 'supercalifragilistic short', 50, false);
        expect(lines[0]).toBe('supercalifragilistic');
        expect(lines[1]).toBe(' short');
    });

    it('handles empty text', () => {
        expect(wrapTextToWidth(mockCtx(), '', 100, false)).toEqual(['']);
    });

    const wrapping = { overflowWrap: OVERFLOW_WRAP.BREAK_WORD, wordBreak: WORD_BREAK.NORMAL, letterSpacing: 0 };

    it('tracks paragraph endings only in the visible window, including blank lines', () => {
        const paragraphEnds: boolean[] = [];
        const lines = wrapTextToWidth(mockCtx(), 'hidden\none two ab\n\ncd\nlast line', 64, false, {
            ...wrapping,
            first: 1,
            end: 6,
            hangSpaces: true,
            paragraphEnds
        });
        expect(lines).toEqual(['one two', 'ab', '', 'cd', 'last']);
        expect(paragraphEnds).toEqual([false, true, true, true, false]);
    });

    it('takes ordinary breaks before splitting an overflowing word, except for break-all', () => {
        const ctx = mockCtx();
        expect(wrapTextToWidth(ctx, 'A longerword', 48, false, wrapping)).toEqual(['A ', 'longer', 'word']);
        expect(
            wrapTextToWidth(ctx, 'A longerword', 48, false, { ...wrapping, wordBreak: WORD_BREAK.BREAK_ALL })
        ).toEqual(['A long', 'erword']);
        expect(wrapTextToWidth(ctx, 'A time-sensitive note', 56, false, wrapping)).toEqual([
            'A time-',
            'sensiti',
            've note'
        ]);
    });

    it('does not turn a non-breaking space into a preferred line break', () => {
        expect(wrapTextToWidth(mockCtx(), 'ab cd\u00a0ef', 40, false, wrapping)).toEqual(['ab ', 'cd\u00a0ef']);
    });

    it('breaks an overflowing run at grapheme boundaries without splitting emoji or combining marks', () => {
        const ctx = mockCtx();
        ctx.measureText = (s: string) => ({ width: 8 * segmentGraphemes(s).length }) as TextMetrics;
        const text = '👩‍🚀中文🇨🇳e\u0301';
        expect(wrapTextToWidth(ctx, text, 16, false, wrapping)).toEqual(['👩‍🚀中', '文🇨🇳', 'e\u0301']);
        expect(wrapTextToWidth(ctx, text, 0, false, wrapping)).toEqual(segmentGraphemes(text));
        expect(wrapTextToWidth(ctx, text, 16, true, wrapping)).toEqual([text]);
    });

    it('allows a soft break after each preserved space and retains paragraph ends', () => {
        const paragraphEnds: boolean[] = [];
        const options = { ...wrapping, breakSpaces: true, paragraphEnds };
        expect(wrapTextToWidth(mockCtx(), 'ab        z\n abc', 40, false, options)).toEqual([
            'ab   ',
            '     ',
            'z',
            ' abc'
        ]);
        expect(paragraphEnds).toEqual([false, false, true, true]);
    });

    it('limits a long break-spaces value to the requested window', () => {
        const options = { ...wrapping, breakSpaces: true, first: 3, end: 5 };
        expect(wrapTextToWidth(mockCtx(), ' '.repeat(5000) + 'Z', 24, false, options)).toEqual(['   ', '   ']);
    });

    it('preserves hard lines, whitespace and letter spacing while wrapping', () => {
        expect(wrapTextToWidth(mockCtx(), 'abcde\n\nfgh', 24, false, { ...wrapping, letterSpacing: 2 })).toEqual([
            'ab',
            'cd',
            'e',
            '',
            'fg',
            'h'
        ]);
        expect(wrapTextToWidth(mockCtx(), 'ab cd efg', 40, false, wrapping)).toEqual(['ab cd ', 'efg']);
    });

    it('allows Chinese breaks without overflow-wrap, unless keep-all is requested', () => {
        const normal = { ...wrapping, overflowWrap: OVERFLOW_WRAP.NORMAL };
        expect(wrapTextToWidth(mockCtx(), '中文测验', 16, false, normal)).toEqual(['中文', '测验']);
        expect(
            wrapTextToWidth(mockCtx(), '中文测验', 16, false, { ...normal, wordBreak: WORD_BREAK.KEEP_ALL })
        ).toEqual(['中文测验']);
    });
});
