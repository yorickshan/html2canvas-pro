// Some WebKit CSSOM values omit information. Only use author rules to
// recover it if the entire scope is readable within a fixed budget.
export const visitStyleRules = (
    root: Document | ShadowRoot,
    visit: (rule: CSSStyleRule, unconditional: boolean) => boolean
): boolean => {
    let budget = 4096;
    try {
        const { styleSheets, adoptedStyleSheets = [] } = root;
        if (styleSheets.length + adoptedStyleSheets.length > budget) return false;
        for (const sheet of [...styleSheets, ...adoptedStyleSheets]) {
            if (sheet.disabled) continue;
            const groups = [sheet.cssRules];
            for (const rules of groups) {
                budget -= rules.length;
                if (budget < 0) return false;
                const unconditional = rules === groups[0] && !sheet.media?.mediaText;
                for (const rule of rules) {
                    if (rule.type === CSSRule.IMPORT_RULE) return false;
                    if ('cssRules' in rule) {
                        const nested = (rule as CSSGroupingRule).cssRules;
                        if (nested.length) groups.push(nested);
                    }
                    if (rule.type === CSSRule.STYLE_RULE && !visit(rule as CSSStyleRule, unconditional)) return false;
                }
            }
        }
    } catch {
        return false;
    }
    return true;
};
