import { IPropertyListDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { at } from '../../core/util';
import { CSSValue, isStringToken } from '../syntax/parser';
import { TokenType } from '../syntax/tokenizer';
import type { paintModel } from '../../core/paint-model';
import { Context } from '../../core/context';

export interface QUOTE {
    open: string;
    close: string;
}

export type Quotes = QUOTE[] | null;

export const quotes: IPropertyListDescriptor<Quotes> = {
    name: 'quotes',
    initialValue: 'none',
    prefix: true,
    type: PropertyDescriptorParsingType.LIST,
    parse: (_context: Context, tokens: CSSValue[]) => {
        if (tokens.length === 0) {
            return null;
        }

        const first = tokens[0];

        if (first && first.type === TokenType.IDENT_TOKEN && first.value === 'none') {
            return null;
        }

        const quotes = [];
        const filtered = tokens.filter(isStringToken);

        if (filtered.length % 2 !== 0) {
            return null;
        }

        for (let i = 0; i < filtered.length; i += 2) {
            const open = at(filtered, i).value;
            const close = at(filtered, i + 1).value;
            quotes.push({ open, close });
        }

        return quotes;
    }
};

export const getQuote = (quotes: Quotes, depth: number, open: boolean): string => {
    if (!quotes) {
        return '';
    }

    const quote = quotes[Math.min(depth, quotes.length - 1)];
    if (!quote) {
        return '';
    }

    return open ? quote.open : quote.close;
};

// Only automatic quotes use this compact set of browser defaults. Each
// entry contains the outer pair followed by the pair for deeper levels.
// Explicit CSS strings can contain any number of characters or levels.
const automaticPairs: Record<string, string> = {
    am: '«»‹›',
    ar: '”“’‘',
    bg: '„“„“',
    ca: '«»“”',
    cs: '„“‚‘',
    de: '„“‚‘',
    el: '«»“”',
    et: '„“‚‘',
    fa: '«»‹›',
    fi: '””’’',
    fr: '«»«»',
    hr: '„“‚‘',
    hu: '„”»«',
    it: '«»“”',
    ja: '「」『』',
    lt: '„“„“',
    pl: '„”«»',
    ro: '„”«»',
    ru: '«»„“',
    sk: '„“‚‘',
    sl: '„“‚‘',
    sv: '””’’',
    uk: '«»„“',
    ur: '”“’‘'
};

const english = '“”‘’';
const automaticMarks = (language: string, model: ReturnType<typeof paintModel>): string => {
    const [lang = '', part, third] = language.toLowerCase().split('-', 3);
    const region = part?.length === 4 ? third : part;
    const webkit = model === 'webkit';
    if (lang === 'zh' && (part === 'hant' || (webkit && third === 'hant'))) return '「」『』';
    if (lang === 'fr' && region === 'ch') return '«»‹›';
    if (lang === 'fr' && region === 'ca') return webkit ? '«»‹›' : '«»”“';
    if (lang === 'pt' && (region === 'pt' || (model === 'blink' && region === 'mz'))) return '«»“”';
    if (webkit) {
        if ((lang === 'de' && region === 'ch') || lang === 'br') return '«»‹›';
        if (lang === 'es' && region === '419') return `""''`;
        if (lang === 'es' || lang === 'ca' || lang === 'eu') return '“”«»';
        if (lang === 'nn' || lang === 'nb') return '«»‘’';
        if (lang === 'bg' || lang === 'mk' || lang === 'sq' || lang === 'sr') return '„“‚‘';
        if (/^(?:af|bn|da|en|gu|hi|id|km|kn|ko|lo|lv|ml|mr|ms|my|nl|pt|si|so|sw|ta|te|th|tr|vi|zh|zu)$/.test(lang))
            return english;
    } else {
        if (lang === 'es' && region === 'us') return '«»“”';
        if (lang === 'nl') return '‘’‘’';
        if (lang === 'he') return '””’’';
        if (lang === 'sr') return '„”’’';
        if (lang === 'no' || (model === 'blink' && (lang === 'nn' || lang === 'nb'))) return '«»‘’';
        if (model === 'gecko') {
            if (lang === 'be' || lang === 'ky') return '«»„“';
            if (lang === 'is' || lang === 'mk') return '„“‚‘';
            if (lang === 'eu' || lang === 'br' || lang === 'kk') return '«»“”';
            if (lang === 'hy') return '«»«»';
            if (lang === 'ka') return '„“«»';
            if (lang === 'bs') return '„”‘’';
            if (lang === 'eo') return '“”«»';
            if (lang === 'uz') return '“”’‘';
            if (lang === 'yue') return '「」『』';
        }
    }
    const marks = automaticPairs[lang];
    return typeof marks === 'string' ? marks : webkit ? `""''` : english;
};

export const autoQuote = (
    language: string,
    model: ReturnType<typeof paintModel>,
    depth: number,
    open: boolean
): string => automaticMarks(language, model).charAt((depth ? 2 : 0) + (open ? 0 : 1));
