import { describe, it, expect, vi } from 'vitest';
import { FEATURES } from '../../../../core/features';
import { CounterState, createCounterText, disclosureGlyph } from '../counter';
import { LIST_STYLE_TYPE } from '../../../property-descriptors/list-style-type';

type CounterStyle = NonNullable<Parameters<CounterState['enter']>[0]>;

const asStyle = (
    counterIncrement: { counter: string; increment: number }[] | null,
    counterReset: { counter: string; reset: number }[],
    counterSet: { counter: string; reset: number }[] = []
): CounterStyle => ({ counterIncrement, counterReset, counterSet });

describe('CounterState', () => {
    it('restarts section numbers for each chapter and pops them with the parent', () => {
        const state = new CounterState();
        const numbers: string[] = [];
        const inc = (counter: string) => asStyle([{ counter, increment: 1 }], []);
        const start = (counter: string) => asStyle(null, [{ counter, reset: 0 }]);
        state.enter(start('chapter'));
        for (const heading of ['chapter', 'section', 'section', 'chapter', 'section', 'section']) {
            state.enter(heading === 'chapter' ? start('section') : undefined);
            state.enter(inc(heading));
            if (heading === 'section')
                numbers.push(state.getCounterValue('chapter') + '.' + state.getCounterValue('section'));
            state.leave();
            state.leave();
        }
        expect(numbers).toEqual(['1.1', '1.2', '2.1', '2.2']);
        state.leave();
        expect(state.getCounterValue('section')).toBe(0);
    });

    it('inherits the Gecko list direction across siblings and restores it after a nested reset', () => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        try {
            const state = new CounterState();
            const counter = 'list-item';
            const reversed: CounterStyle = {
                ...asStyle(null, []),
                counterReset: [{ counter, reset: 7, reversed: 'explicit' }]
            };
            state.enter();
            state.enter(reversed);
            state.leave();
            expect(state.listStep).toBe(-1);
            state.enter(asStyle([{ counter, increment: state.listStep }], []));
            expect(state.getCounterValue(counter)).toBe(6);
            state.enter(asStyle(null, [{ counter, reset: 3 }]));
            expect(state.listStep).toBe(1);
            state.leave();
            expect(state.listStep).toBe(1);
            state.leave();
            expect(state.listStep).toBe(-1);
            expect(state.getCounterValue(counter)).toBe(6);
            state.leave();
            expect(state.listStep).toBe(1);
        } finally {
            model.mockRestore();
        }
    });

    it('uses zero when a counter is first referenced', () => {
        const state = new CounterState();
        expect(state.getCounterValue('missing')).toBe(0);
        expect(state.getCounterValues('missing')).toEqual([0]);
    });

    it('instantiates a missing counter for counters()', () => {
        const state = new CounterState();
        expect(state.getCounterValues('missing')).toEqual([0]);
        state.enter(asStyle([{ counter: 'missing', increment: 2 }], []));
        expect(state.getCounterValues('missing')).toEqual([2]);
    });

    it.each(['blink', 'gecko', 'webkit'] as const)('scopes a missing generated reference in %s', (model) => {
        const spy = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
        try {
            const state = new CounterState();
            state.enter(); // parent
            state.enter(); // ::before
            expect(state.getCounterValue('n')).toBe(0);
            state.leave();
            const child = () => {
                state.enter();
                state.enter(asStyle([{ counter: 'n', increment: 1 }], []));
                const n = state.getCounterValue('n');
                state.leave();
                state.leave();
                return n;
            };
            expect(child()).toBe(1);
            expect(child()).toBe(model === 'blink' ? 1 : 2);
            state.leave();
            expect(state.getCounterValue('n')).toBe(0);
        } finally {
            spy.mockRestore();
        }
    });

    it('does not establish a Gecko prefix through a display:none reference', () => {
        const spy = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        try {
            const state = new CounterState();
            state.enter(asStyle(null, [{ counter: 'n', reset: 7 }]));
            state.isolate();
            state.enter(undefined, 'none');
            state.getCounterValues('n');
            state.leave();
            state.enter(asStyle([{ counter: 'n', increment: 1 }], []));
            expect(state.getCounterValues('n')).toEqual([1]);
            state.leave();
            state.leave();
            expect(state.getCounterValues('n')).toEqual([7]);
        } finally {
            spy.mockRestore();
        }
    });

    it.each(['list-item', 'constructor', 'toString', '__proto__'])('resets the CSS identifier %s', (counter) => {
        const state = new CounterState();
        state.enter(asStyle(null, [{ counter, reset: 3 }]));
        expect(state.getCounterValue(counter)).toBe(3);
        expect(state.getCounterValues(counter)).toEqual([3]);
    });

    it('applies multiple resets including a zero reset', () => {
        const state = new CounterState();
        state.enter(
            asStyle(null, [
                { counter: 'a', reset: 0 },
                { counter: 'b', reset: 5 }
            ])
        );
        expect(state.getCounterValue('a')).toBe(0);
        expect(state.getCounterValue('b')).toBe(5);
    });

    it('pushes a nested reset and replaces a sibling reset at the same depth', () => {
        const state = new CounterState();
        state.enter(asStyle(null, [{ counter: 'c', reset: 1 }]));
        state.enter(asStyle(null, [{ counter: 'c', reset: 10 }]));
        expect(state.getCounterValues('c')).toEqual([1, 10]);
        expect(state.getCounterValue('c')).toBe(10);
        state.leave();
        state.enter(
            asStyle(null, [
                { counter: 'c', reset: 15 },
                { counter: 'c', reset: 20 }
            ])
        );
        expect(state.getCounterValues('c')).toEqual([1, 20]);
    });

    it('applies resets before increments to the innermost counter', () => {
        const state = new CounterState();
        state.enter(asStyle(null, [{ counter: 'c', reset: 2 }]));
        state.enter(asStyle([{ counter: 'c', increment: 3 }], [{ counter: 'c', reset: 99 }]));
        expect(state.getCounterValue('c')).toBe(102);
        expect(state.getCounterValues('c')).toEqual([2, 102]);
    });

    it('a zero counter-increment does not block the reset', () => {
        const state = new CounterState();
        state.enter(asStyle([{ counter: 'c', increment: 0 }], [{ counter: 'c', reset: 7 }]));
        expect(state.getCounterValue('c')).toBe(7);
    });

    it('implicitly resets to zero when incrementing a new counter', () => {
        const state = new CounterState();
        state.enter(asStyle([{ counter: 'ghost', increment: 2 }], [{ counter: 'c', reset: 7 }]));
        expect(state.getCounterValue('c')).toBe(7);
        expect(state.getCounterValue('ghost')).toBe(2);
    });

    it('starts from a fresh value after the enclosing scope ends', () => {
        const state = new CounterState();
        state.enter();
        state.enter(asStyle(null, [{ counter: 'c', reset: 4 }]));
        state.leave();
        state.leave();
        expect(state.getCounterValues('c')).toEqual([0]);
        state.enter(asStyle([{ counter: 'c', increment: 5 }], [{ counter: 'c', reset: 42 }]));
        expect(state.getCounterValue('c')).toBe(47);
    });

    it('increments existing and new counters without suppressing unrelated resets', () => {
        const state = new CounterState();
        state.enter(asStyle(null, [{ counter: 'a', reset: 1 }]));
        state.enter(
            asStyle(
                [
                    { counter: 'a', increment: 2 },
                    { counter: 'missing', increment: 9 }
                ],
                [{ counter: 'b', reset: 5 }]
            )
        );
        expect(state.getCounterValue('a')).toBe(3);
        expect(state.getCounterValues('b')).toEqual([5]);
        expect(state.getCounterValues('missing')).toEqual([9]);
    });

    it('drops child scopes before the next sibling of the parent', () => {
        const state = new CounterState();
        state.enter(asStyle(null, [{ counter: 'c', reset: 1 }]));
        state.enter(asStyle(null, [{ counter: 'c', reset: 2 }]));
        state.leave();
        expect(state.getCounterValues('c')).toEqual([1, 2]);
        state.leave();
        expect(state.getCounterValues('c')).toEqual([1]);
        expect(state.getCounterValue('c')).toBe(1);
    });

    it('can restore a shadowed parent counter for engines with older inheritance rules', () => {
        const state = new CounterState(() => false);
        state.enter(asStyle(null, [{ counter: 'n', reset: 1 }]));
        state.enter(
            asStyle(null, [
                { counter: 'n', reset: 2 },
                { counter: 'fresh', reset: 4 }
            ])
        );
        expect(state.getCounterValues('n')).toEqual([1, 2]);
        state.leave();
        expect(state.getCounterValues('n')).toEqual([1]);
        expect(state.getCounterValue('fresh')).toBe(4);
    });

    it('uses the final set value after all increments', () => {
        const state = new CounterState();
        state.enter(
            asStyle(
                [
                    { counter: 'n', increment: 2 },
                    { counter: 'n', increment: 3 }
                ],
                [{ counter: 'n', reset: 3 }],
                [
                    { counter: 'n', reset: 18 },
                    { counter: 'n', reset: -2 }
                ]
            )
        );
        expect(state.getCounterValues('n')).toEqual([-2]);
    });

    it('ignores descendants of display:none but counts visible descendants of display:contents', () => {
        const state = new CounterState();
        const increment = asStyle([{ counter: 'n', increment: 1 }], []);
        state.enter(asStyle(null, [{ counter: 'n', reset: 4 }]));
        state.enter(increment, 'none');
        state.enter(increment);
        state.leave();
        state.leave();
        expect(state.getCounterValue('n')).toBe(4);
        state.enter(increment, 'contents');
        state.enter(increment);
        expect(state.getCounterValue('n')).toBe(5);
    });
});

type CounterCase = [LIST_STYLE_TYPE, number, boolean, string];

const counterCases: CounterCase[] = [
    // bullets
    [LIST_STYLE_TYPE.DISC, 1, true, '• '],
    [LIST_STYLE_TYPE.DISC, 1, false, '•'],
    [LIST_STYLE_TYPE.CIRCLE, 1, true, '◦ '],
    [LIST_STYLE_TYPE.CIRCLE, 1, false, '◦'],
    [LIST_STYLE_TYPE.SQUARE, 1, true, '■ '],
    [LIST_STYLE_TYPE.SQUARE, 1, false, '■'],
    [LIST_STYLE_TYPE.DISCLOSURE_OPEN, 5, true, '▾ '],
    [LIST_STYLE_TYPE.DISCLOSURE_CLOSED, 5, true, '▸ '],
    [LIST_STYLE_TYPE.DISCLOSURE_OPEN, 0, false, '▾'],
    [LIST_STYLE_TYPE.DISCLOSURE_CLOSED, 0, false, '▸'],

    // decimal (explicit case + default fallbacks)
    [LIST_STYLE_TYPE.DECIMAL, 0, true, '0. '],
    [LIST_STYLE_TYPE.DECIMAL, 5, true, '5. '],
    [LIST_STYLE_TYPE.DECIMAL, 12, true, '12. '],
    [LIST_STYLE_TYPE.DECIMAL, -3, true, '-3. '],
    [LIST_STYLE_TYPE.DECIMAL, 5, false, '5'],
    [LIST_STYLE_TYPE.NONE, 5, true, '5. '],

    // CSS Counter Styles 3 #ethiopic-numeric. The marker suffix varies by engine.
    [LIST_STYLE_TYPE.ETHIOPIC_NUMERIC, 5, true, '፭/ '],
    [LIST_STYLE_TYPE.ETHIOPIC_NUMERIC, 1, false, '፩'],
    [LIST_STYLE_TYPE.ETHIOPIC_NUMERIC, 0, false, '0'],
    [LIST_STYLE_TYPE.ETHIOPIC_NUMERIC, -1, false, '-1'],
    [LIST_STYLE_TYPE.ETHIOPIC_NUMERIC, 100, false, '፻'],
    [LIST_STYLE_TYPE.ETHIOPIC_NUMERIC, 101, false, '፻፩'],
    [LIST_STYLE_TYPE.ETHIOPIC_NUMERIC, 1200, false, '፲፪፻'],
    [LIST_STYLE_TYPE.ETHIOPIC_NUMERIC, 10000, false, '፼'],
    [LIST_STYLE_TYPE.ETHIOPIC_NUMERIC, 1010101, false, '፻፩፼፻፩'],
    [LIST_STYLE_TYPE.MALAYALAM, 5, true, '൫. '],

    // decimal-leading-zero pads to two characters before adding the suffix.
    [LIST_STYLE_TYPE.DECIMAL_LEADING_ZERO, 5, true, '05. '],
    [LIST_STYLE_TYPE.DECIMAL_LEADING_ZERO, 12, true, '12. '],
    [LIST_STYLE_TYPE.DECIMAL_LEADING_ZERO, -5, true, '-5. '],
    [LIST_STYLE_TYPE.DECIMAL_LEADING_ZERO, 5, false, '05'],
    // without the suffix (counter() in content) only one-digit numbers are padded
    [LIST_STYLE_TYPE.DECIMAL_LEADING_ZERO, 0, false, '00'],
    [LIST_STYLE_TYPE.DECIMAL_LEADING_ZERO, 12, false, '12'],
    [LIST_STYLE_TYPE.DECIMAL_LEADING_ZERO, 100, false, '100'],
    [LIST_STYLE_TYPE.DECIMAL_LEADING_ZERO, -5, false, '-5'],
    [LIST_STYLE_TYPE.DECIMAL_LEADING_ZERO, -12, false, '-12'],

    // CSS Counter Styles 3 §6.1. Zero is the first digit, including in
    // compound numbers. Negative values fall back to decimal.
    [LIST_STYLE_TYPE.CJK_DECIMAL, 0, true, '〇、'],
    [LIST_STYLE_TYPE.CJK_DECIMAL, 5, true, '五、'],
    [LIST_STYLE_TYPE.CJK_DECIMAL, 12, true, '一二、'],
    [LIST_STYLE_TYPE.CJK_DECIMAL, 5, false, '五'],
    [LIST_STYLE_TYPE.CJK_DECIMAL, -1, true, '-1、'],
    [LIST_STYLE_TYPE.CJK_DECIMAL, 10001, false, '一〇〇〇一'],

    // Mixed counter systems at the upper end of the CSS integer range.
    [LIST_STYLE_TYPE.CJK_DECIMAL, 2147483647, false, '二一四七四八三六四七'],
    [LIST_STYLE_TYPE.LOWER_ALPHA, 2147483647, false, 'fxshrxw'],
    [LIST_STYLE_TYPE.LOWER_GREEK, 2147483647, false, 'λεππξεη'],
    [LIST_STYLE_TYPE.HIRAGANA, 2147483647, false, 'くとはうはま'],
    [LIST_STYLE_TYPE.MALAYALAM, 2147483647, false, '൨൧൪൭൪൮൩൬൪൭'],
    [LIST_STYLE_TYPE.ETHIOPIC_NUMERIC, 2147483647, false, '፳፩፼፵፯፻፵፰፼፴፮፻፵፯'],

    // roman
    [LIST_STYLE_TYPE.LOWER_ROMAN, 4, true, 'iv. '],
    [LIST_STYLE_TYPE.LOWER_ROMAN, 9, true, 'ix. '],
    [LIST_STYLE_TYPE.LOWER_ROMAN, 1990, true, 'mcmxc. '],
    [LIST_STYLE_TYPE.LOWER_ROMAN, 3888, true, 'mmmdccclxxxviii. '],
    [LIST_STYLE_TYPE.LOWER_ROMAN, 0, true, '0. '],
    [LIST_STYLE_TYPE.LOWER_ROMAN, 4000, true, '4000. '],
    [LIST_STYLE_TYPE.LOWER_ROMAN, 4, false, 'iv'],
    [LIST_STYLE_TYPE.UPPER_ROMAN, 4, true, 'IV. '],
    [LIST_STYLE_TYPE.UPPER_ROMAN, 1990, true, 'MCMXC. '],
    [LIST_STYLE_TYPE.UPPER_ROMAN, 3888, true, 'MMMDCCCLXXXVIII. '],
    [LIST_STYLE_TYPE.UPPER_ROMAN, 0, true, '0. '],
    [LIST_STYLE_TYPE.UPPER_ROMAN, 4000, true, '4000. '],

    // greek / alpha
    [LIST_STYLE_TYPE.LOWER_GREEK, 1, true, 'α. '],
    [LIST_STYLE_TYPE.LOWER_GREEK, 3, true, 'γ. '],
    [LIST_STYLE_TYPE.LOWER_GREEK, 18, true, 'σ. '],
    [LIST_STYLE_TYPE.LOWER_GREEK, 24, true, 'ω. '],
    [LIST_STYLE_TYPE.LOWER_GREEK, 25, false, 'αα'],
    [LIST_STYLE_TYPE.LOWER_GREEK, 26, true, 'αβ. '],
    [LIST_STYLE_TYPE.LOWER_GREEK, -1, true, '-1. '],
    [LIST_STYLE_TYPE.LOWER_ALPHA, 0, true, '0. '],
    [LIST_STYLE_TYPE.LOWER_ALPHA, Infinity, false, '0'],
    [LIST_STYLE_TYPE.UPPER_ALPHA, -1, false, '-1'],
    [LIST_STYLE_TYPE.LOWER_ALPHA, 1, true, 'a. '],
    [LIST_STYLE_TYPE.LOWER_ALPHA, 26, true, 'z. '],
    [LIST_STYLE_TYPE.LOWER_ALPHA, 27, true, 'aa. '],
    [LIST_STYLE_TYPE.UPPER_ALPHA, 1, true, 'A. '],
    [LIST_STYLE_TYPE.UPPER_ALPHA, 26, true, 'Z. '],
    [LIST_STYLE_TYPE.UPPER_ALPHA, 27, true, 'AA. '],

    // Blink extends Armenian with a combining circumflex per high letter.
    [LIST_STYLE_TYPE.ARMENIAN, 1, true, 'Ա. '],
    [LIST_STYLE_TYPE.ARMENIAN, 20, true, 'Ի. '],
    [LIST_STYLE_TYPE.ARMENIAN, 9999, true, 'ՔՋՂԹ. '],
    [LIST_STYLE_TYPE.ARMENIAN, 0, true, '0. '],
    [LIST_STYLE_TYPE.ARMENIAN, 10000, true, 'Ա̂. '],
    [LIST_STYLE_TYPE.ARMENIAN, 99999999, false, 'Ք̂Ջ̂Ղ̂Թ̂ՔՋՂԹ'],
    [LIST_STYLE_TYPE.ARMENIAN, 100000000, true, '100000000. '],
    [LIST_STYLE_TYPE.UPPER_ARMENIAN, 123456, false, 'Ժ̂Բ̂ՎՆԾԶ'],
    [LIST_STYLE_TYPE.LOWER_ARMENIAN, 11000, true, 'ա̂ռ. '],
    [LIST_STYLE_TYPE.UPPER_ARMENIAN, 1, true, 'Ա. '],
    [LIST_STYLE_TYPE.UPPER_ARMENIAN, 4, true, 'Դ. '],
    [LIST_STYLE_TYPE.LOWER_ARMENIAN, 1, true, 'ա. '],
    [LIST_STYLE_TYPE.LOWER_ARMENIAN, 9999, true, 'քջղթ. '],

    // numeric digit-range styles
    [LIST_STYLE_TYPE.ARABIC_INDIC, 1, true, '١. '],
    [LIST_STYLE_TYPE.ARABIC_INDIC, 15, true, '١٥. '],
    [LIST_STYLE_TYPE.BENGALI, 1, true, '১. '],
    [LIST_STYLE_TYPE.BENGALI, 12, true, '১২. '],
    [LIST_STYLE_TYPE.CAMBODIAN, 1, true, '១. '],
    [LIST_STYLE_TYPE.CAMBODIAN, 12, true, '១២. '],
    [LIST_STYLE_TYPE.KHMER, 5, true, '៥. '],
    [LIST_STYLE_TYPE.DEVANAGARI, 1, true, '१. '],
    [LIST_STYLE_TYPE.DEVANAGARI, 12, true, '१२. '],
    [LIST_STYLE_TYPE.GUJARATI, 1, true, '૧. '],
    [LIST_STYLE_TYPE.GURMUKHI, 1, true, '੧. '],
    [LIST_STYLE_TYPE.KANNADA, 1, true, '೧. '],
    [LIST_STYLE_TYPE.LAO, 1, true, '໑. '],
    [LIST_STYLE_TYPE.MONGOLIAN, 1, true, '᠑. '],
    [LIST_STYLE_TYPE.MYANMAR, 1, true, '၁. '],
    [LIST_STYLE_TYPE.ORIYA, 1, true, '୧. '],
    [LIST_STYLE_TYPE.PERSIAN, 1, true, '۱. '],
    [LIST_STYLE_TYPE.PERSIAN, 12, true, '۱۲. '],
    [LIST_STYLE_TYPE.TAMIL, 1, true, '௧. '],
    [LIST_STYLE_TYPE.TELUGU, 1, true, '౧. '],
    [LIST_STYLE_TYPE.THAI, 1, true, '๑. '],
    [LIST_STYLE_TYPE.THAI, 12, true, '๑๒. '],
    [LIST_STYLE_TYPE.TIBETAN, 1, true, '༡. '],

    // CSS Counter Styles 3 §6.4. Fixed symbols fall back to cjk-decimal.
    [LIST_STYLE_TYPE.CJK_EARTHLY_BRANCH, 0, false, '〇'],
    [LIST_STYLE_TYPE.CJK_EARTHLY_BRANCH, 1, true, '子、'],
    [LIST_STYLE_TYPE.CJK_EARTHLY_BRANCH, 2, true, '丑、'],
    [LIST_STYLE_TYPE.CJK_EARTHLY_BRANCH, 12, true, '亥、'],
    [LIST_STYLE_TYPE.CJK_EARTHLY_BRANCH, 13, true, '一三、'],
    [LIST_STYLE_TYPE.CJK_HEAVENLY_STEM, 1, true, '甲、'],
    [LIST_STYLE_TYPE.CJK_HEAVENLY_STEM, 10, true, '癸、'],
    [LIST_STYLE_TYPE.CJK_HEAVENLY_STEM, 11, true, '一一、'],
    [LIST_STYLE_TYPE.HIRAGANA, 1, true, 'あ、'],
    [LIST_STYLE_TYPE.HIRAGANA, 5, true, 'お、'],
    [LIST_STYLE_TYPE.HIRAGANA, 11, true, 'さ、'],
    [LIST_STYLE_TYPE.HIRAGANA, 2, false, 'い'],
    [LIST_STYLE_TYPE.HIRAGANA_IROHA, 1, true, 'い、'],
    [LIST_STYLE_TYPE.HIRAGANA_IROHA, 3, true, 'は、'],
    [LIST_STYLE_TYPE.HIRAGANA_IROHA, 1, false, 'い'],
    [LIST_STYLE_TYPE.KATAKANA, 1, true, 'ア、'],
    [LIST_STYLE_TYPE.KATAKANA, 5, true, 'オ、'],
    [LIST_STYLE_TYPE.KATAKANA, 1, false, 'ア'],
    [LIST_STYLE_TYPE.KATAKANA_IROHA, 1, true, 'イ、'],
    [LIST_STYLE_TYPE.KATAKANA_IROHA, 3, true, 'ハ、'],

    // georgian (additive with decimal fallback outside 1..19999)
    [LIST_STYLE_TYPE.GEORGIAN, 1, true, 'ა. '],
    [LIST_STYLE_TYPE.GEORGIAN, 3, true, 'გ. '],
    [LIST_STYLE_TYPE.GEORGIAN, 10000, true, 'ჵ. '],
    [LIST_STYLE_TYPE.GEORGIAN, 19999, true, 'ჵჰშჟთ. '],
    [LIST_STYLE_TYPE.GEORGIAN, 0, true, '0. '],
    [LIST_STYLE_TYPE.GEORGIAN, 20000, true, '20000. '],

    // Hebrew uses the same special forms in both groups.
    [LIST_STYLE_TYPE.HEBREW, 1, true, 'א. '],
    [LIST_STYLE_TYPE.HEBREW, 10, true, 'י. '],
    [LIST_STYLE_TYPE.HEBREW, 15, true, 'טו. '],
    [LIST_STYLE_TYPE.HEBREW, 18, true, 'יח. '],
    [LIST_STYLE_TYPE.HEBREW, 20, true, 'כ. '],
    [LIST_STYLE_TYPE.HEBREW, 0, true, 'אפס. '],
    [LIST_STYLE_TYPE.HEBREW, -1, true, '-1. '],
    [LIST_STYLE_TYPE.HEBREW, 1000, false, 'א׳'],
    [LIST_STYLE_TYPE.HEBREW, 11000, true, 'יא׳. '],
    [LIST_STYLE_TYPE.HEBREW, 15000, true, 'טו׳. '],
    [LIST_STYLE_TYPE.HEBREW, 16000, false, 'טז׳'],
    [LIST_STYLE_TYPE.HEBREW, 123456, false, 'קכג׳תנו'],
    [LIST_STYLE_TYPE.HEBREW, 999999, false, 'תתקצט׳תתקצט'],
    [LIST_STYLE_TYPE.HEBREW, 1000000, true, '1000000. '],

    // chinese informal (CJK_IDEOGRAPHIC shares TRAD_CHINESE_INFORMAL)
    [LIST_STYLE_TYPE.CJK_IDEOGRAPHIC, 3, true, '三、'],
    [LIST_STYLE_TYPE.TRAD_CHINESE_INFORMAL, 11, true, '十一、'],
    [LIST_STYLE_TYPE.TRAD_CHINESE_INFORMAL, 100, false, '一百'],
    [LIST_STYLE_TYPE.TRAD_CHINESE_INFORMAL, 101, false, '一百零一'],
    [LIST_STYLE_TYPE.TRAD_CHINESE_INFORMAL, 110, true, '一百一十、'],

    // chinese formal (zero insertion between digits)
    [LIST_STYLE_TYPE.TRAD_CHINESE_FORMAL, 100, false, '壹佰'],
    [LIST_STYLE_TYPE.TRAD_CHINESE_FORMAL, 10, true, '壹拾、'],
    [LIST_STYLE_TYPE.TRAD_CHINESE_FORMAL, 101, true, '壹佰零壹、'],
    [LIST_STYLE_TYPE.SIMP_CHINESE_FORMAL, 101, true, '壹佰零壹、'],
    [LIST_STYLE_TYPE.SIMP_CHINESE_FORMAL, 1001, true, '壹仟零壹、'],
    [LIST_STYLE_TYPE.SIMP_CHINESE_FORMAL, 1001, false, '壹仟零壹'],

    // simp chinese informal
    [LIST_STYLE_TYPE.SIMP_CHINESE_INFORMAL, 0, true, '零、'],
    [LIST_STYLE_TYPE.SIMP_CHINESE_INFORMAL, 10, true, '十、'],
    [LIST_STYLE_TYPE.SIMP_CHINESE_INFORMAL, 100, true, '一百、'],
    [LIST_STYLE_TYPE.SIMP_CHINESE_INFORMAL, -5, true, '负五、'],
    [LIST_STYLE_TYPE.SIMP_CHINESE_INFORMAL, 10000, true, '一万、'],
    [LIST_STYLE_TYPE.SIMP_CHINESE_INFORMAL, 10010, true, '一万零十、'],
    [LIST_STYLE_TYPE.SIMP_CHINESE_INFORMAL, 11001, false, '一万一千零一'],
    [LIST_STYLE_TYPE.SIMP_CHINESE_INFORMAL, 100000, false, '十万'],
    [LIST_STYLE_TYPE.SIMP_CHINESE_INFORMAL, 10001000, false, '一千万零一千'],
    [LIST_STYLE_TYPE.SIMP_CHINESE_INFORMAL, 10101000, false, '一千零一十万一千'],
    [LIST_STYLE_TYPE.TRAD_CHINESE_INFORMAL, 100000001, false, '一億零一'],

    // japanese
    [LIST_STYLE_TYPE.JAPANESE_INFORMAL, 0, true, '〇、'],
    [LIST_STYLE_TYPE.JAPANESE_INFORMAL, 1, true, '一、'],
    [LIST_STYLE_TYPE.JAPANESE_INFORMAL, 10, true, '十、'],
    [LIST_STYLE_TYPE.JAPANESE_INFORMAL, 11, true, '十一、'],
    [LIST_STYLE_TYPE.JAPANESE_INFORMAL, 100, true, '百、'],
    [LIST_STYLE_TYPE.JAPANESE_INFORMAL, -3, true, 'マイナス三、'],
    [LIST_STYLE_TYPE.JAPANESE_INFORMAL, 10000, true, '一〇〇〇〇、'],
    [LIST_STYLE_TYPE.JAPANESE_INFORMAL, -10000, false, '-10000'],
    [LIST_STYLE_TYPE.JAPANESE_FORMAL, 0, true, '零、'],
    [LIST_STYLE_TYPE.JAPANESE_FORMAL, 1, true, '壱、'],
    [LIST_STYLE_TYPE.JAPANESE_FORMAL, 12, true, '壱拾弐、'],
    [LIST_STYLE_TYPE.JAPANESE_FORMAL, 100, false, '壱百'],
    [LIST_STYLE_TYPE.JAPANESE_FORMAL, 1000, true, '壱阡、'],

    // korean
    [LIST_STYLE_TYPE.KOREAN_HANGUL_FORMAL, 0, true, '영, '],
    [LIST_STYLE_TYPE.KOREAN_HANGUL_FORMAL, 1, true, '일, '],
    [LIST_STYLE_TYPE.KOREAN_HANGUL_FORMAL, 3, true, '삼, '],
    [LIST_STYLE_TYPE.KOREAN_HANGUL_FORMAL, 10, true, '일십, '],
    [LIST_STYLE_TYPE.KOREAN_HANGUL_FORMAL, -2, true, '마이너스 이, '],
    [LIST_STYLE_TYPE.KOREAN_HANGUL_FORMAL, 10001, false, '일만 일'],
    [LIST_STYLE_TYPE.KOREAN_HANJA_INFORMAL, 5, true, '五, '],
    [LIST_STYLE_TYPE.KOREAN_HANJA_INFORMAL, 10, true, '十, '],
    [LIST_STYLE_TYPE.KOREAN_HANJA_FORMAL, 3, true, '參, '],
    [LIST_STYLE_TYPE.KOREAN_HANJA_FORMAL, 10, true, '壹拾, '],
    [LIST_STYLE_TYPE.KOREAN_HANJA_FORMAL, 100, false, '壹百'],
    [LIST_STYLE_TYPE.KOREAN_HANJA_FORMAL, 1000, false, '壹仟'],
    [LIST_STYLE_TYPE.KOREAN_HANJA_INFORMAL, 10001, true, '萬 一, ']
];

describe('createCounterText', () => {
    it.each([
        ['fixed', '▾', '▸', '▸', '◂'],
        ['text', '▾', '▸', '◂', '◂ '],
        ['system', '▼', '▶', '◀', '◀ ']
    ] as const)('keeps WebKit %s counters distinct from RTL list suffixes', (mode, open, closed, rtl, marker) => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
        const feature = vi.spyOn(FEATURES, 'WEBKIT_DISCLOSURE', 'get').mockReturnValue({
            symbols: mode,
            outsideGap: mode !== 'system',
            clockwise: mode !== 'system',
            rtlInheritsFont: false
        });
        try {
            const a = LIST_STYLE_TYPE.DISCLOSURE_OPEN;
            const b = LIST_STYLE_TYPE.DISCLOSURE_CLOSED;
            expect(disclosureGlyph(a, false)).toBe(open);
            expect(disclosureGlyph(b, false)).toBe(closed);
            expect(disclosureGlyph(b, true)).toBe(rtl);
            expect(createCounterText(2, a, true, true)).toBe(open + ' ');
            expect(createCounterText(2, b, true, false)).toBe(closed + ' ');
            expect(createCounterText(2, b, true, true)).toBe(marker);
        } finally {
            feature.mockRestore();
            model.mockRestore();
        }
    });

    it.each(['blink', 'gecko'] as const)('skips WebKit marker measurements in %s', (engine) => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(engine);
        const probe = vi.spyOn(FEATURES, 'WEBKIT_DISCLOSURE', 'get');
        try {
            expect(createCounterText(1, LIST_STYLE_TYPE.DISCLOSURE_CLOSED, true, true)).toBe('◂ ');
            expect(probe).not.toHaveBeenCalled();
        } finally {
            probe.mockRestore();
            model.mockRestore();
        }
    });

    it.each([
        [LIST_STYLE_TYPE.DECIMAL, '0123456789'],
        [LIST_STYLE_TYPE.ARABIC_INDIC, '٠١٢٣٤٥٦٧٨٩'],
        [LIST_STYLE_TYPE.BENGALI, '০১২৩৪৫৬৭৮৯'],
        [LIST_STYLE_TYPE.CAMBODIAN, '០១២៣៤៥៦៧៨៩'],
        [LIST_STYLE_TYPE.KHMER, '០១២៣៤៥៦៧៨៩'],
        [LIST_STYLE_TYPE.DEVANAGARI, '०१२३४५६७८९'],
        [LIST_STYLE_TYPE.GUJARATI, '૦૧૨૩૪૫૬૭૮૯'],
        [LIST_STYLE_TYPE.GURMUKHI, '੦੧੨੩੪੫੬੭੮੯'],
        [LIST_STYLE_TYPE.KANNADA, '೦೧೨೩೪೫೬೭೮೯'],
        [LIST_STYLE_TYPE.LAO, '໐໑໒໓໔໕໖໗໘໙'],
        [LIST_STYLE_TYPE.MALAYALAM, '൦൧൨൩൪൫൬൭൮൯'],
        [LIST_STYLE_TYPE.MONGOLIAN, '᠐᠑᠒᠓᠔᠕᠖᠗᠘᠙'],
        [LIST_STYLE_TYPE.MYANMAR, '၀၁၂၃၄၅၆၇၈၉'],
        [LIST_STYLE_TYPE.ORIYA, '୦୧୨୩୪୫୬୭୮୯'],
        [LIST_STYLE_TYPE.PERSIAN, '۰۱۲۳۴۵۶۷۸۹'],
        [LIST_STYLE_TYPE.TAMIL, '௦௧௨௩௪௫௬௭௮௯'],
        [LIST_STYLE_TYPE.TELUGU, '౦౧౨౩౪౫౬౭౮౯'],
        [LIST_STYLE_TYPE.THAI, '๐๑๒๓๔๕๖๗๘๙'],
        [LIST_STYLE_TYPE.TIBETAN, '༠༡༢༣༤༥༦༧༨༩']
    ] as const)('formats every digit in numeric style %i', (style, digits) => {
        expect(createCounterText(0, style, false)).toBe(digits[0]);
        expect(createCounterText(-1023456789, style, true)).toBe('-' + digits[1] + digits[0] + digits.slice(2) + '. ');
    });

    counterCases.forEach(([type, value, appendSuffix, expected]) => {
        it(`formats ${value} with style ${type}${appendSuffix ? ' with' : ' without'} suffix as ${JSON.stringify(expected)}`, () => {
            expect(createCounterText(value, type, appendSuffix)).toBe(expected);
        });
    });
});
