import { visitStyleRules } from './stylesheet-rules';

// Some early WebKit builds serialize both counter(n, style) and
// counters(n, separator, style) as counter(n). Keep only literal
// counter declarations. Never synthesize content from strings or URLs.
interface CounterRule {
    selector: string;
    after: boolean;
    computed: string;
    content: string;
    specificity?: number;
}

// Match the complete serialized run, including its original separators.
// A literal containing "counter(...)" is text. A variable, URL or other
// expression makes the entire lookup unsafe.
const serializedCounters = (content: string): string | undefined => {
    if (content.length > 2048) return;
    const token = /(?:"[^"\\]*"|counters?\(([-\w\u0080-\uffff]+)(?:,\s*"[^"\\]*")?(?:,\s*[-\w]+)?\))(?= |$)/y;
    const parts = [];
    while (token.lastIndex < content.length) {
        const part = token.exec(content);
        if (!part) return;
        parts.push(part[1] ? 'counter(' + part[1] + ')' : part[0]);
        token.lastIndex++;
    }
    return parts.join(' ');
};

// Restrict comparisons to unconditional, unlayered rules such as
// li::before and .outline li::before. Equal weights remain ambiguous.
const specificity = (selector: string): number | undefined => {
    if (/^[\w-]+$/.test(selector)) return 1;
    if (/^\.[\w-]+ [\w-]+$/.test(selector)) return 2;
    return undefined;
};

// Consider every branch of a grouping rule a possible competitor.
// Refuse inaccessible sheets, imports and complex selectors instead of
// attempting to reproduce the cascade. Bound the scan and matches per box.
export const counterRules = (root: Document | ShadowRoot): CounterRule[] => {
    const found: CounterRule[] = [];
    const complete = visitStyleRules(root, (declaration, unconditional) => {
        const content = declaration.style.content;
        if (content === 'inherit') return false;
        if (!content || !/counters?\(|var\(/i.test(content)) return true;
        const selectorText = declaration.selectorText;
        if (selectorText.length > 512 || /:has\(/i.test(selectorText)) return false;
        const side = /::?(before|after)$/.exec(selectorText);
        if (!side || /[,&\\]/.test(selectorText) || found.length >= 64) return false;
        const computed = serializedCounters(content);
        if (!computed) return false;
        const selector = selectorText.slice(0, side.index) || '*';
        found.push({
            selector,
            after: side[1] === 'after',
            computed,
            specificity:
                unconditional && !declaration.style.getPropertyPriority('content') ? specificity(selector) : undefined,
            content
        });
        return true;
    });
    return complete ? found : [];
};

export const counterContent = (rules: CounterRule[], node: Element, after: boolean, value: string): string => {
    let result: CounterRule | undefined;
    try {
        for (const rule of rules) {
            if (rule.after !== after || rule.computed !== value || !node.matches(rule.selector)) continue;
            if (result) {
                if (!result.specificity || !rule.specificity) {
                    if (result.content !== rule.content) return value;
                    if (!result.specificity) continue;
                } else if (result.specificity > rule.specificity) continue;
                else if (result.specificity === rule.specificity && result.content !== rule.content) return value;
            }
            result = rule;
        }
    } catch {
        return value;
    }
    return result?.content ?? value;
};
