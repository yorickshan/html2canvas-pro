import { CSSValue, Parser } from '../syntax/parser';
import { TokenType } from '../syntax/tokenizer';

/**
 * Evaluate one CSS sum directly from the parser's tokens. A signed number
 * is a single token. Keep the last product separate until the next + or -
 * so multiplication and division bind first, without allocating an RPN
 * stack or re-tokenizing values after unit and channel substitution.
 */
export const evaluateCalc = <T>(
    tokens: readonly CSSValue[],
    context: T,
    resolve: (context: T, token: CSSValue) => number
): number => {
    let sum = 0;
    let product = 0;
    let operator = '+';
    for (const token of tokens) {
        if (token.type === TokenType.WHITESPACE_TOKEN) continue;
        if (!operator) {
            if (token.type !== TokenType.DELIM_TOKEN || !'+-*/'.includes(token.value)) return NaN;
            operator = token.value;
            continue;
        }
        if (token.type === TokenType.DELIM_TOKEN) return NaN;
        const value =
            (token.type === TokenType.FUNCTION && token.name === 'calc') ||
            (token.type === TokenType.LEFT_PARENTHESIS_TOKEN && 'values' in token)
                ? evaluateCalc(token.values, context, resolve)
                : resolve(context, token);
        if (!Number.isFinite(value)) return NaN;
        if (operator === '*') {
            product *= value;
        } else if (operator === '/') {
            if (value === 0) return NaN;
            product /= value;
        } else {
            sum += product;
            product = operator === '-' ? -value : value;
        }
        operator = '';
    }
    const result = sum + product;
    return !operator && Number.isFinite(result) ? result : NaN;
};

// Standalone arithmetic also permits compact sums such as 7+2*3, and
// unlike CSS it must reject unmatched parentheses at end of input.
const safeEvalArithmetic = (expr: string): number => {
    if (/[^\d.eE\s+*/()-]/.test(expr)) return NaN;
    let depth = 0;
    for (const ch of expr) {
        if (ch === '(') depth++;
        if (ch === ')' && --depth < 0) return NaN;
    }
    if (depth) return NaN;
    const tokens = Parser.parseValues(expr.replace(/([\d)])\s*([+-])/g, '$1 $2 '));
    return evaluateCalc(tokens, null, (_, token) => (token.type === TokenType.NUMBER_TOKEN ? token.number : NaN));
};

export default safeEvalArithmetic;
