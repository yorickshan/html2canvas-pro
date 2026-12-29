import { isBlink, paintModel } from '../../../core/paint-model';
import { LIST_STYLE_TYPE } from '../../property-descriptors/list-style-type';

// CSS Counter Styles 3 §§6.1, 6.4 and 7.1. Fixed and decimal styles
// never insert unit names. Negative cjk-decimal falls back to decimal.
const cjkDecimal = (value: number): string => {
    if (value < 0) return String(value);
    let result = '';
    do {
        const next = Math.floor(value / 10);
        result = '〇一二三四五六七八九'[value - next * 10] + result;
        value = next;
    } while (value);
    return result;
};

interface Numerals {
    language: 'zh' | 'ko' | 'ja';
    negative: string;
    digits: string;
    units: string;
    groups: string;
    informal?: boolean;
}

const traditional: Numerals = {
    language: 'zh',
    negative: '負',
    digits: '零一二三四五六七八九',
    units: '十百千',
    groups: '萬億',
    informal: true
};

/* @__NO_SIDE_EFFECTS__ */
const traditionalVariant = (overrides: Partial<Numerals>): Numerals => ({ ...traditional, ...overrides });

const styles: Partial<Record<LIST_STYLE_TYPE, Numerals>> = {
    [LIST_STYLE_TYPE.CJK_IDEOGRAPHIC]: traditional,
    [LIST_STYLE_TYPE.TRAD_CHINESE_INFORMAL]: traditional,
    [LIST_STYLE_TYPE.SIMP_CHINESE_INFORMAL]: traditionalVariant({ negative: '负', groups: '万亿' }),
    [LIST_STYLE_TYPE.TRAD_CHINESE_FORMAL]: {
        language: 'zh',
        negative: '負',
        digits: '零壹貳參肆伍陸柒捌玖',
        units: '拾佰仟',
        groups: '萬億'
    },
    [LIST_STYLE_TYPE.SIMP_CHINESE_FORMAL]: {
        language: 'zh',
        negative: '负',
        digits: '零壹贰叁肆伍陆柒捌玖',
        units: '拾佰仟',
        groups: '万亿'
    },
    [LIST_STYLE_TYPE.JAPANESE_INFORMAL]: {
        language: 'ja',
        negative: 'マイナス',
        digits: '〇一二三四五六七八九',
        units: '十百千',
        groups: '万億',
        informal: true
    },
    [LIST_STYLE_TYPE.JAPANESE_FORMAL]: {
        language: 'ja',
        negative: 'マイナス',
        digits: '零壱弐参四伍六七八九',
        units: '拾百阡',
        groups: '萬億'
    },
    [LIST_STYLE_TYPE.KOREAN_HANGUL_FORMAL]: {
        language: 'ko',
        negative: '마이너스 ',
        digits: '영일이삼사오육칠팔구',
        units: '십백천',
        groups: '만억'
    },
    [LIST_STYLE_TYPE.KOREAN_HANJA_INFORMAL]: traditionalVariant({ language: 'ko', negative: '마이너스 ' }),
    [LIST_STYLE_TYPE.KOREAN_HANJA_FORMAL]: {
        language: 'ko',
        negative: '마이너스 ',
        digits: '零壹貳參四五六七八九',
        units: '拾百仟',
        groups: '萬億'
    }
};

// In informal styles one may be implicit before a unit. Prefix counts
// earlier digits in the current four-digit group.
const implicitOne = (language: Numerals['language'], power: number, prefix: number, leading: boolean): boolean => {
    const model = paintModel();
    const position = power % 4;
    switch (language) {
        case 'zh':
            // Gecko retains the one in a final group such as 10010.
            return position === 1 && !prefix && (model !== 'gecko' || leading || power > 4);
        case 'ja':
            // Gecko retains 一千 outside the leading 1000–1999 range.
            return position !== 0 && (model !== 'gecko' || position !== 3 || (leading && power === 3));
        case 'ko':
            if (position) return true;
            if (model === 'blink') return power > 0;
            return power === 4 && (model === 'gecko' ? prefix % 100 === 0 : !prefix);
    }
};

const ideographic = (value: number, { language, negative, digits, units, groups, informal }: Numerals): string => {
    if (!value) return digits.charAt(0);
    const n = Math.abs(value);
    // Blink uses additive Japanese styles with an explicit range. Gecko
    // and WebKit support larger groups for Japanese as well.
    if ((language === 'ja' && n > 9999 && isBlink()) || n >= 1e12) return cjkDecimal(value);

    const decimal = String(n);
    let result = value < 0 ? negative : '';
    let gap = '';
    let prefix = 0;
    for (let i = 0; i < decimal.length; i++) {
        const digit = decimal.charCodeAt(i) - 48;
        const power = decimal.length - 1 - i;
        const position = power % 4;
        const group = Math.floor(power / 4);
        if (digit) {
            const omitOne = informal && digit === 1 && implicitOne(language, power, prefix, i === 0);
            result += gap;
            if (!omitOne) result += digits[digit];
            if (position) result += units[position - 1];
            gap = '';
        } else if (language === 'zh') {
            gap = '零';
        }
        // A pending zero or space only reaches the output when another
        // digit follows, independently of the marker suffix.
        prefix = prefix * 10 + digit;
        if (!position && group && prefix) {
            result += groups[group - 1];
            // At a group boundary Gecko carries any trailing zero,
            // Blink carries three trailing zeros, WebKit starts afresh.
            if (language === 'ko') gap = ' ';
            else if (gap) {
                const model = paintModel();
                if (model === 'webkit' || (model === 'blink' && prefix % 1000)) gap = '';
            }
            prefix = 0;
        }
    }
    return result;
};

export const ideographicCounter = (value: number, type: LIST_STYLE_TYPE, appendSuffix: boolean): string | undefined => {
    const suffix = appendSuffix ? '、' : '';
    switch (type) {
        case LIST_STYLE_TYPE.CJK_DECIMAL:
            return cjkDecimal(value) + suffix;
        case LIST_STYLE_TYPE.CJK_EARTHLY_BRANCH:
            return ('子丑寅卯辰巳午未申酉戌亥'[value - 1] ?? cjkDecimal(value)) + suffix;
        case LIST_STYLE_TYPE.CJK_HEAVENLY_STEM:
            return ('甲乙丙丁戊己庚辛壬癸'[value - 1] ?? cjkDecimal(value)) + suffix;
    }
    const style = styles[type];
    if (!style) return;
    return ideographic(value, style) + (appendSuffix && style.language === 'ko' ? ', ' : suffix);
};
