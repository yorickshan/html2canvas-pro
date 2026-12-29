import { IPropertyListDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { CSSValue, isIdentToken, isNumberToken, nonWhiteSpace } from '../syntax/parser';
import { TokenType } from '../syntax/tokenizer';
import { Context } from '../../core/context';

export interface COUNTER_INCREMENT {
    counter: string;
    increment: number;
}

export type CounterIncrement = COUNTER_INCREMENT[] | null;

type CounterValue = [string, number, ('auto' | 'explicit')?];

/** Shared counter-ID parsing: returns next number or a fallback default. */
export const parseCounterValue = (tokens: CSSValue[], defaultNumber: number): CounterValue[] => {
    const entries: CounterValue[] = [];
    const filtered = tokens.filter(nonWhiteSpace);

    for (let i = 0; i < filtered.length; i++) {
        const counter = filtered[i];
        const next = filtered[i + 1];
        const value = next && isNumberToken(next) ? next.number : undefined;
        if (counter && isIdentToken(counter)) {
            entries.push([counter.value, value ?? defaultNumber]);
        } else if (counter?.type === TokenType.FUNCTION && counter.name === 'reversed' && defaultNumber === 0) {
            const name = counter.values.find(isIdentToken);
            if (name) entries.push([name.value, value ?? 0, value === undefined ? 'auto' : 'explicit']);
        }
    }

    return entries;
};

export const counterIncrement: IPropertyListDescriptor<CounterIncrement> = {
    name: 'counter-increment',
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

        return parseCounterValue(tokens, 1).map(([counter, increment]) => ({ counter, increment }));
    }
};
