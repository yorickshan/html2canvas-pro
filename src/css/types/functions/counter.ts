import { LIST_STYLE_TYPE } from '../../property-descriptors/list-style-type';
import { isSidewaysWritingMode, WRITING_MODE } from '../../property-descriptors/writing-mode';
import { FEATURES } from '../../../core/features';
import { at } from '../../../core/util';
import { isBlink, isWebKit, isGecko, paintModel } from '../../../core/paint-model';
import { ideographicCounter } from './ideographic-counter';
import type { CSSParsedCounterDeclaration } from '../../index';

// Descendants of a style container write to a fresh counter map.
// Keep the previous map for reads and restore it when the box closes.
interface CounterScope {
    readonly depth: number;
    readonly values: Map<string, number[]>;
    readonly parent?: CounterScope;
    readonly firstRead?: Map<string, boolean>;
}

// A counter introduced by a box remains in scope for its following siblings.
// Children and generated ::before / ::after boxes share the next depth.
// See CSS Lists 3 §4.4, creating and inheriting counters.
export class CounterState {
    private values = new Map<string, number[]>();
    private outer?: CounterScope;
    // Names introduced at each sibling level. Only WebKit needs the
    // value immediately before the first replacement at that level.
    private readonly scopes: Map<string, number | undefined>[] = [];
    private readonly local: string[][] = [];
    private listSteps?: number[];
    private depth = 0;
    private hiddenAt = -1;

    constructor(
        private readonly inheritsNested: (name: string) => boolean = () => true,
        private readonly blinkScopes?: () => { implicitSibling: boolean; contentsScope: boolean }
    ) {}

    // Use one decision for both ends of a boxless subtree, including
    // when the document temporarily has no body to host a layout probe.
    private contentsScope?: boolean;

    get scopesContents(): boolean {
        return (this.contentsScope ??= this.blinkScopes?.().contentsScope ?? false);
    }

    get hasCounters(): boolean {
        return this.hiddenAt < 0 && (this.values.size !== 0 || !!this.outer);
    }

    // Gecko's list direction belongs to the active CSS counter. A sibling
    // without a reset inherits the direction together with its value.
    get listStep(): number {
        const steps = this.listSteps;
        if (steps) {
            for (let i = steps.length - 1; i >= 0; i--) {
                if (steps[i]) return steps[i]!;
            }
        }
        return 1;
    }

    isolate(): void {
        this.outer = {
            depth: this.depth,
            values: this.values,
            parent: this.outer,
            firstRead: isGecko() ? new Map() : undefined
        };
        this.values = new Map();
    }

    getCounterValue(name: string): number {
        const values = this.getCounterValues(name);
        return at(values, values.length - 1);
    }

    getCounterValues(name: string): readonly number[] {
        let current = this.values.get(name);
        // Blink reads outer values as a prefix. WebKit starts at zero.
        // In Gecko a local write before the first read hides that name.
        if (this.outer && !isWebKit()) {
            const first = this.outer.firstRead;
            if (first && this.hiddenAt < 0 && !first.has(name)) first.set(name, true);
            for (let scope: CounterScope | undefined = this.outer; scope; scope = scope.parent) {
                if (scope.firstRead?.get(name) === false) break;
                const prefix = scope.values.get(name);
                if (prefix) current = current ? prefix.concat(current) : prefix;
            }
        }
        if (current) return current;
        if (this.hiddenAt >= 0) return [0];
        // A generated reference is read after entering its pseudo-element.
        // Some engines instantiate a missing name at that box's level,
        // so its later siblings can increment it. Others only display zero.
        const sibling = this.depth > 0 && (isGecko() || isWebKit() || this.blinkScopes?.().implicitSibling);
        return this.reset(name, 0, sibling ? this.depth - 1 : this.depth);
    }

    private reset(name: string, value: number, depth = this.depth): number[] {
        let values = this.values.get(name);
        if (!values) {
            const first = this.outer?.firstRead;
            if (first && !first.has(name)) first.set(name, false);
            this.values.set(name, (values = []));
        }
        const names = (this.scopes[depth] ??= new Map());
        if (names.has(name)) {
            if (isWebKit() && names.get(name) === undefined) names.set(name, values[values.length - 1]);
            values[values.length - 1] = value;
        } else {
            // Older implementations inherit an existing name from the
            // parent in preference to a new reset on a preceding sibling.
            if (values.length && !this.inheritsNested(name)) {
                (this.local[depth] ??= []).push(name);
            }
            names.set(name, undefined);
            values.push(value);
        }
        return values;
    }

    enter(style?: CSSParsedCounterDeclaration, display?: string): void {
        if (this.hiddenAt < 0) {
            if (display === 'none') this.hiddenAt = this.depth;
            else if (style && display !== 'contents') {
                for (const { counter, reset, reversed } of style.counterReset) {
                    this.reset(counter, reset);
                    if (counter === 'list-item' && isGecko()) (this.listSteps ??= [])[this.depth] = reversed ? -1 : 1;
                }
                if (style.counterIncrement) {
                    for (const { counter, increment } of style.counterIncrement) {
                        const values = this.values.get(counter) ?? this.reset(counter, 0);
                        values[values.length - 1] = at(values, values.length - 1) + increment;
                    }
                }
                for (const { counter, reset } of style.counterSet) {
                    const values = this.values.get(counter) ?? this.reset(counter, 0);
                    values[values.length - 1] = reset;
                }
            }
        }
        this.depth++;
    }

    // In a WebKit size query container, ::after sees the first counter
    // of each name, including changes made to it before a sibling reset.
    // It is the last child, so no subsequent box needs the replacement.
    restoreFirstCounters(): void {
        const names = this.scopes[this.depth];
        if (!names?.size || this.hiddenAt >= 0) return;
        for (const [name, value] of names) {
            if (value === undefined) continue;
            const values = this.values.get(name)!;
            values[values.length - 1] = value;
        }
    }

    leave(): void {
        if (this.listSteps && this.listSteps.length > this.depth) this.listSteps.length = this.depth;
        const children = this.scopes[this.depth];
        if (children?.size) {
            for (const name of children.keys()) {
                const values = this.values.get(name)!;
                values.pop();
                if (!values.length) this.values.delete(name);
            }
            children.clear();
        }
        if (this.outer?.depth === this.depth) {
            this.values = this.outer.values;
            this.outer = this.outer.parent;
        }
        this.depth--;
        if (this.depth === this.hiddenAt) this.hiddenAt = -1;
        const local = this.local[this.depth];
        if (local?.length) {
            for (const name of local) {
                if (name === 'list-item' && this.listSteps) this.listSteps.length = this.depth;
                this.values.get(name)!.pop();
                this.scopes[this.depth]!.delete(name);
            }
            local.length = 0;
        }
    }
}

interface CounterSymbols {
    integers: number[];
    values: string[];
}

const ROMAN_UPPER: CounterSymbols = {
    integers: [1000, 900, 500, 400, 100, 90, 50, 40, 10, 9, 5, 4, 1],
    values: ['M', 'CM', 'D', 'CD', 'C', 'XC', 'L', 'XL', 'X', 'IX', 'V', 'IV', 'I']
};

// Georgian uses the same additive weights with one extra symbol for 10,000.
const ADDITIVE_WEIGHTS = [
    9000, 8000, 7000, 6000, 5000, 4000, 3000, 2000, 1000, 900, 800, 700, 600, 500, 400, 300, 200, 100, 90, 80, 70, 60,
    50, 40, 30, 20, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1
];

const ARMENIAN: CounterSymbols = {
    integers: ADDITIVE_WEIGHTS,
    values: /* @__PURE__ */ Array.from('ՔՓՒՑՐՏՎՍՌՋՊՉՈՇՆՅՄՃՂՁՀԿԾԽԼԻԺԹԸԷԶԵԴԳԲԱ')
};

const HEBREW: CounterSymbols = {
    integers: [400, 300, 200, 100, 90, 80, 70, 60, 50, 40, 30, 20, 19, 18, 17, 16, 15, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1],
    // Values 15 through 19 need two characters per entry.
    values: /* @__PURE__ */ 'ת ש ר ק צ פ ע ס נ מ ל כ יט יח יז טז טו י ט ח ז ו ה ד ג ב א'.split(' ')
};

const GEORGIAN: CounterSymbols = {
    integers: /* @__PURE__ */ [10000].concat(ADDITIVE_WEIGHTS),
    values: /* @__PURE__ */ Array.from('ჵჰჯჴხჭწძცჩშყღქფჳტსრჟპოჲნმლკითჱზვედგბა')
};

const createAdditiveCounter = (value: number, max: number, symbols: CounterSymbols, suffix: string) => {
    if (value < 1 || value > max) return value + suffix;
    return (
        symbols.integers.reduce((string, integer, index) => {
            while (value >= integer) {
                value -= integer;
                string += symbols.values[index];
            }
            return string;
        }, '') + suffix
    );
};

// Gecko and Blink apply the same additive table to both Hebrew groups.
// WebKit stops at the range defined in CSS Counter Styles 3 §6.1.
const hebrew = (value: number, suffix: string): string => {
    if (value === 0 && isBlink()) return 'אפס' + suffix;
    if (value < 1000) return createAdditiveCounter(value, 999, HEBREW, suffix);
    if (value > (isWebKit() ? 10999 : 999999)) return value + suffix;
    const thousands = Math.floor(value / 1000);
    const high = createAdditiveCounter(thousands, 999, HEBREW, '׳');
    const low = value - thousands * 1000;
    return high + (low ? createAdditiveCounter(low, 999, HEBREW, suffix) : suffix);
};

const armenian = (value: number, suffix: string): string => {
    if (value >= 10000 && value <= 99999999 && isBlink()) {
        // Every letter in the ten-thousands group carries a circumflex.
        const group = Math.floor(value / 10000);
        const high = createAdditiveCounter(group, 9999, ARMENIAN, '').replace(/./g, '$&\u0302');
        const low = value - group * 10000;
        return high + (low ? createAdditiveCounter(low, 9999, ARMENIAN, suffix) : suffix);
    }
    return createAdditiveCounter(value, 9999, ARMENIAN, suffix);
};

// Each decimal alphabet has ten contiguous code points. Store just
// the zero and format all significant digits in one pass.
const DIGIT_ZERO: Partial<Record<LIST_STYLE_TYPE, number>> = {
    [LIST_STYLE_TYPE.ARABIC_INDIC]: 0x660,
    [LIST_STYLE_TYPE.BENGALI]: 0x9e6,
    [LIST_STYLE_TYPE.CAMBODIAN]: 0x17e0,
    [LIST_STYLE_TYPE.KHMER]: 0x17e0,
    [LIST_STYLE_TYPE.DEVANAGARI]: 0x966,
    [LIST_STYLE_TYPE.GUJARATI]: 0xae6,
    [LIST_STYLE_TYPE.GURMUKHI]: 0xa66,
    [LIST_STYLE_TYPE.KANNADA]: 0xce6,
    [LIST_STYLE_TYPE.LAO]: 0xed0,
    [LIST_STYLE_TYPE.MALAYALAM]: 0xd66,
    [LIST_STYLE_TYPE.MONGOLIAN]: 0x1810,
    [LIST_STYLE_TYPE.MYANMAR]: 0x1040,
    [LIST_STYLE_TYPE.ORIYA]: 0xb66,
    [LIST_STYLE_TYPE.PERSIAN]: 0x6f0,
    [LIST_STYLE_TYPE.TAMIL]: 0xbe6,
    [LIST_STYLE_TYPE.TELUGU]: 0xc66,
    [LIST_STYLE_TYPE.THAI]: 0xe50,
    [LIST_STYLE_TYPE.TIBETAN]: 0xf20
};

// Reuse each quotient to extract the current digit. Besides sharing the
// division, this avoids a reproducible stall in hot remainder loops on
// Chromium's x86-64 build under Rosetta. CSS counters are integers.
const decimalDigits = (value: number, zero: number): string => {
    let n = Math.abs(value);
    let result = '';
    do {
        const next = Math.floor(n / 10);
        result = String.fromCharCode(zero + (n - next * 10)) + result;
        n = next;
    } while (n > 0);
    return (value < 0 ? '-' : '') + result;
};

// CSS Counter Styles 3 §6.2. The first symbol represents 1. The built-in
// alphabets here each use one UTF-16 code unit per symbol.
const alphabetic = (n: number, symbols: string, suffix: string): string => {
    if (n < 1) return n + suffix;
    let result = '';
    do {
        n--;
        const next = Math.floor(n / symbols.length);
        result = symbols[n - next * symbols.length] + result;
        n = next;
    } while (n > 0);
    return result + suffix;
};

// Ethiopic groups digits in pairs. An implicit one precedes a hundred
// sign and also the leading ten-thousand sign.
const ethiopic = (n: number): string => {
    if (n < 1) return String(n);
    if (n === 1) return '፩';
    let result = '';
    for (let group = 0; n > 0; group++) {
        const next = Math.floor(n / 100);
        const pair = n - next * 100;
        n = next;
        const hundred = group % 2 === 1;
        if (hundred && pair) result = '፻' + result;
        if (!hundred && group) result = '፼' + result;
        if (pair === 1 && (!n || hundred)) continue;
        const tens = Math.floor(pair / 10);
        const ones = pair - tens * 10;
        if (ones) result = String.fromCharCode(0x1368 + ones) + result;
        if (tens) result = String.fromCharCode(0x1371 + tens) + result;
    }
    return result;
};

// Open follows block flow. Closed follows inline flow, with a different
// choice of rotated glyphs for sideways text in each engine.
export const disclosureGlyph = (type: LIST_STYLE_TYPE, rtl: boolean, mode = WRITING_MODE.HORIZONTAL_TB): string => {
    const model = paintModel();
    const webkit = model === 'webkit';
    const symbols = webkit ? FEATURES.WEBKIT_DISCLOSURE.symbols : undefined;
    if (symbols === 'fixed') return type === LIST_STYLE_TYPE.DISCLOSURE_OPEN ? '▾' : '▸';
    const large = symbols === 'system';
    if (type === LIST_STYLE_TYPE.DISCLOSURE_OPEN) {
        if (mode === WRITING_MODE.HORIZONTAL_TB) return large ? '▼' : '▾';
        rtl = mode === WRITING_MODE.VERTICAL_RL || mode === WRITING_MODE.SIDEWAYS_RL;
    } else if (mode !== WRITING_MODE.HORIZONTAL_TB && !(webkit && isSidewaysWritingMode(mode))) {
        const up = rtl !== (model === 'blink' && mode === WRITING_MODE.SIDEWAYS_LR);
        return large ? (up ? '▲' : '▼') : up ? '▴' : '▾';
    }
    return large ? (rtl ? '◀' : '▶') : rtl ? '◂' : '▸';
};

export const createCounterText = (value: number, type: LIST_STYLE_TYPE, appendSuffix: boolean, rtl = false): string => {
    if (!Number.isSafeInteger(value)) value = 0;
    const defaultSuffix = appendSuffix ? '. ' : '';
    const cjkSuffix = appendSuffix ? '、' : '';
    const spaceSuffix = appendSuffix ? ' ' : '';
    switch (type) {
        case LIST_STYLE_TYPE.DISC:
            return '•' + spaceSuffix;
        case LIST_STYLE_TYPE.CIRCLE:
            return '◦' + spaceSuffix;
        case LIST_STYLE_TYPE.SQUARE:
            return (isGecko() ? '▪' : '■') + spaceSuffix;
        case LIST_STYLE_TYPE.DISCLOSURE_OPEN:
        case LIST_STYLE_TYPE.DISCLOSURE_CLOSED:
            // In this layout only the marker mirrors. Its corresponding
            // counter remains right-facing in both directions.
            if (
                appendSuffix &&
                rtl &&
                type === LIST_STYLE_TYPE.DISCLOSURE_CLOSED &&
                isWebKit() &&
                FEATURES.WEBKIT_DISCLOSURE.symbols === 'fixed'
            )
                return '◂';
            return disclosureGlyph(type, rtl) + spaceSuffix;
        case LIST_STYLE_TYPE.DECIMAL_LEADING_ZERO:
            // Pad the number to two characters before the suffix is added
            const string = String(value);
            return (string.length < 2 ? `0${string}` : string) + defaultSuffix;
        case LIST_STYLE_TYPE.LOWER_ROMAN:
            return createAdditiveCounter(value, 3999, ROMAN_UPPER, defaultSuffix).toLowerCase();
        case LIST_STYLE_TYPE.UPPER_ROMAN:
            return createAdditiveCounter(value, 3999, ROMAN_UPPER, defaultSuffix);
        case LIST_STYLE_TYPE.LOWER_GREEK:
            return alphabetic(value, 'αβγδεζηθικλμνξοπρστυφχψω', defaultSuffix);
        case LIST_STYLE_TYPE.LOWER_ALPHA:
            return alphabetic(value, 'abcdefghijklmnopqrstuvwxyz', defaultSuffix);
        case LIST_STYLE_TYPE.UPPER_ALPHA:
            return alphabetic(value, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', defaultSuffix);
        case LIST_STYLE_TYPE.ETHIOPIC_NUMERIC:
            return ethiopic(value) + (appendSuffix ? (isGecko() ? ' ' : '/ ') : '');
        case LIST_STYLE_TYPE.ARMENIAN:
        case LIST_STYLE_TYPE.UPPER_ARMENIAN:
            return armenian(value, defaultSuffix);
        case LIST_STYLE_TYPE.LOWER_ARMENIAN:
            return armenian(value, defaultSuffix).toLowerCase();
        case LIST_STYLE_TYPE.GEORGIAN:
            return createAdditiveCounter(value, 19999, GEORGIAN, defaultSuffix);
        case LIST_STYLE_TYPE.HEBREW:
            return hebrew(value, defaultSuffix);
        case LIST_STYLE_TYPE.HIRAGANA:
            return alphabetic(
                value,
                'あいうえおかきくけこさしすせそたちつてとなにぬねのはひふへほまみむめもやゆよらりるれろわゐゑをん',
                cjkSuffix
            );
        case LIST_STYLE_TYPE.HIRAGANA_IROHA:
            return alphabetic(
                value,
                'いろはにほへとちりぬるをわかよたれそつねならむうゐのおくやまけふこえてあさきゆめみしゑひもせす',
                cjkSuffix
            );
        case LIST_STYLE_TYPE.KATAKANA:
            return alphabetic(
                value,
                'アイウエオカキクケコサシスセソタチツテトナニヌネノハヒフヘホマミムメモヤユヨラリルレロワヰヱヲン',
                cjkSuffix
            );
        case LIST_STYLE_TYPE.KATAKANA_IROHA:
            return alphabetic(
                value,
                'イロハニホヘトチリヌルヲワカヨタレソツネナラムウヰノオクヤマケフコエテアサキユメミシヱヒモセス',
                cjkSuffix
            );
        case LIST_STYLE_TYPE.DECIMAL:
            return value + defaultSuffix;
        default: {
            const zero = DIGIT_ZERO[type];
            if (zero) return decimalDigits(value, zero) + defaultSuffix;
            return ideographicCounter(value, type, appendSuffix) ?? value + defaultSuffix;
        }
    }
};
