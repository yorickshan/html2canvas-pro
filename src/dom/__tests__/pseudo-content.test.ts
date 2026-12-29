import * as counterStyles from '../counter-styles';
import { describe, it, expect, vi } from 'vitest';
import { PseudoContentResolver, PseudoElementType, createPseudoHideStyles } from '../pseudo-content';
import { CounterState } from '../../css/types/functions/counter';
import { Context } from '../../core/context';
import { FEATURES } from '../../core/features';
import { Html2CanvasConfig } from '../../config';
import { Bounds } from '../../css/layout/bounds';

/**
 * Minimal CSSStyleDeclaration stand-in: resolvePseudoContent only reads
 * `content`, `display`, `quotes` and (via ComputedStyleSerializer) the item iteration
 * protocol.
 */
const makeStyle = (content: string, extra: Record<string, string> = {}): CSSStyleDeclaration =>
    ({
        content,
        display: 'block',
        ...extra,
        length: 0,
        item: () => '',
        getPropertyValue: () => '',
        getPropertyPriority: () => ''
    }) as unknown as CSSStyleDeclaration;

describe('PseudoContentResolver', () => {
    const createResolver = (copyStyles = false, counters = new CounterState()) => {
        const config = new Html2CanvasConfig({ window: window as unknown as Window });
        const context = new Context(
            { logging: false, imageTimeout: 15000, useCORS: false, allowTaint: false },
            new Bounds(0, 0, 800, 600),
            config
        );
        return new PseudoContentResolver(context, counters, undefined, copyStyles);
    };

    const resolve = (content: string, node?: Element) => {
        const resolver = createResolver();
        const clone = document.createElement('div');
        const target = node ?? document.createElement('div');
        const result = resolver.resolvePseudoContent(target, clone, makeStyle(content), PseudoElementType.BEFORE);
        return { result, clone };
    };

    it('resolves a string content into a text node', () => {
        const { result } = resolve('"prefix-"');
        expect(result).toBeTruthy();
        expect(result!.textContent).toBe('prefix-');
        expect(result!.tagName).toBe('HTML2CANVASPSEUDOELEMENT');
    });

    it('resolves attr() from the source element attributes', () => {
        const node = document.createElement('div');
        node.setAttribute('data-label', 'value');
        const { result } = resolve('attr(data-label)', node);
        expect(result!.textContent).toBe('value');
    });

    it('enumerates computed longhands once but resolves each side and generated value independently', () => {
        const resolver = createResolver();
        const names = ['color', '--label', 'content', 'width'];
        const item = vi.fn((index: number) => names[index]);
        const read = vi.fn();
        const priority = vi.fn(() => '');
        const generate = (label: string, side: PseudoElementType, color: string) => {
            const node = document.createElement('span');
            node.dataset.label = label;
            const style = Object.assign(makeStyle('attr(data-label)'), {
                length: names.length,
                item,
                getPropertyPriority: priority,
                getPropertyValue: (name: string) => {
                    read(name);
                    return name === 'color' ? color : '12px';
                }
            });
            return resolver.resolvePseudoContent(node, document.createElement('span'), style, side)!;
        };
        const a = generate('A', PseudoElementType.BEFORE, 'red');
        const b = generate('B', PseudoElementType.AFTER, 'blue');
        const c = generate('C', PseudoElementType.BEFORE, 'red');
        const d = generate('D', PseudoElementType.BEFORE, 'green');
        expect([a, b, c, d].map((node) => [node.textContent, node.style.color, node.style.width])).toEqual([
            ['A', 'red', '12px'],
            ['B', 'blue', '12px'],
            ['C', 'red', '12px'],
            ['D', 'green', '12px']
        ]);
        expect(c).not.toBe(a);
        expect(c.firstChild).not.toBe(a.firstChild);
        expect(read).not.toHaveBeenCalledWith('content');
        expect(read).not.toHaveBeenCalledWith('--label');
        expect(priority).not.toHaveBeenCalled();
        expect(read).toHaveBeenCalledTimes(8);
        expect(item).toHaveBeenCalledTimes(names.length);
    });

    it('resolves a url() content into an img surrogate', () => {
        const { result } = resolve('url(http://localhost/img.png)');
        const img = result!.querySelector('img');
        expect(img).toBeTruthy();
        expect(img!.getAttribute('src')).toBe('http://localhost/img.png');
    });

    it('shallow-clones only a matching box, leaving the first image and its parent in place', () => {
        const resolver = createResolver();
        const source = document.createElement('span');
        const clone = document.createElement('span');
        const style = makeStyle('url(http://localhost/a.png)');
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const copies = vi.spyOn(HTMLElement.prototype, 'cloneNode');
        try {
            const a = resolver.resolvePseudoContent(source, clone, style, PseudoElementType.AFTER)!;
            clone.append(a);
            expect(copies).not.toHaveBeenCalled();
            const b = resolver.resolvePseudoContent(source, clone, style, PseudoElementType.AFTER)!;
            expect(copies).toHaveBeenCalledExactlyOnceWith(false);
            expect(a.parentNode).toBe(clone);
            expect(b.children).toHaveLength(1);
            expect(b.firstChild).not.toBe(a.firstChild);
        } finally {
            copies.mockRestore();
            model.mockRestore();
        }
    });

    it.each([true, false])('respects measured sibling scope for an implicit counter (%s)', (implicitSibling) => {
        const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('blink');
        const rules = vi.fn(() => ({ implicitSibling, contentsScope: false }));
        try {
            const counters = new CounterState(undefined, rules);
            counters.enter();
            counters.enter(); // span::before
            expect(rules).not.toHaveBeenCalled();
            expect(counters.getCounterValue('n')).toBe(0);
            counters.leave();
            const child = () => {
                counters.enter();
                counters.enter({
                    counterReset: [],
                    counterSet: [],
                    counterIncrement: [{ counter: 'n', increment: 1 }]
                });
                const value = counters.getCounterValue('n');
                counters.leave();
                counters.leave();
                return value;
            };
            expect([child(), child()]).toEqual([1, implicitSibling ? 2 : 1]);
            counters.leave();
            expect(child()).toBe(1);
            expect(rules).toHaveBeenCalledTimes(1);
        } finally {
            model.mockRestore();
        }
    });

    it.each([true, false])('scopes descendant resets under display:contents (%s)', (contentsScope) => {
        const rules = vi.fn(() => ({ implicitSibling: false, contentsScope }));
        const counters = new CounterState(undefined, rules);
        const resolver = createResolver(false, counters);
        const style = makeStyle('none', { display: 'contents' });
        const reset = (value: number) => ({
            counterReset: [{ counter: 'n', reset: value }],
            counterSet: [],
            counterIncrement: null
        });
        const numbered = (first: boolean) => {
            counters.enter({
                counterReset: first ? [{ counter: 'n', reset: 4 }] : [],
                counterIncrement: [{ counter: 'n', increment: 1 }],
                counterSet: []
            });
            const value = counters.getCounterValue('n');
            counters.leave();
            return value;
        };
        counters.enter();
        expect(rules).not.toHaveBeenCalled();
        const quotes = resolver.enterElement(reset(2), 'contents', style);
        expect(counters.hasCounters).toBe(false);
        expect(numbered(true)).toBe(5);
        resolver.leaveElement(quotes, 'contents', style);
        expect(rules).toHaveBeenCalledTimes(1);
        expect([numbered(false), numbered(false)]).toEqual(contentsScope ? [1, 2] : [6, 7]);
        counters.leave();
        expect(counters.hasCounters).toBe(false);
    });

    it('reads the computed content only once for a generated box', () => {
        const read = vi.fn().mockReturnValueOnce('"first"').mockReturnValue('"second"');
        const style = Object.defineProperty(makeStyle(''), 'content', { get: read });
        const box = createResolver().resolvePseudoContent(
            document.createElement('div'),
            document.createElement('div'),
            style,
            PseudoElementType.BEFORE
        );
        expect(box?.textContent).toBe('first');
        expect(read).toHaveBeenCalledTimes(1);
    });

    describe('WebKit counter serialization', () => {
        const prepare = (css: string, stripsCounterStyle = true) => {
            const frame = document.body.appendChild(document.createElement('iframe'));
            const doc = frame.contentDocument!;
            const style = doc.head.appendChild(doc.createElement('style'));
            style.textContent = css;
            const node = doc.body.appendChild(doc.createElement('b'));
            node.className = 'target';
            const model = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('webkit');
            const rules = counterStyles.counterBehavior(doc);
            const probe = vi.spyOn(counterStyles, 'counterBehavior').mockReturnValue({ ...rules, stripsCounterStyle });
            const resolver = createResolver();
            const draw = (side = PseudoElementType.BEFORE, value = 'counter(n)', origin: Element = node) =>
                resolver.resolvePseudoContent(
                    origin,
                    doc.createElement('b'),
                    makeStyle(value, { counterReset: 'n 3' }),
                    side
                )?.textContent;
            return {
                doc,
                node,
                style,
                draw,
                probe,
                restore: () => {
                    probe.mockRestore();
                    model.mockRestore();
                    frame.remove();
                }
            };
        };

        it('restores an unambiguous non-ASCII counter name inside a rule group', () => {
            const fixture = prepare('@media all {b::before{content:counter(章节, disc)}}');
            try {
                expect(fixture.draw(PseudoElementType.BEFORE, 'counter(章节)')).toBe('•');
            } finally {
                fixture.restore();
            }
        });

        it('matches whole runs of counters and separators after WebKit drops their formats', () => {
            const fixture = prepare(
                'p::before{content:counter(step) "." counter(n)} b::before{content:counter(n, upper-alpha) "." counter(n)}'
            );
            try {
                expect(fixture.draw(PseudoElementType.BEFORE, 'counter(n) "." counter(n)')).toBe('C.3');
                expect(fixture.draw(PseudoElementType.BEFORE, 'counter(n) "/" counter(n)')).toBe('3/3');
                expect(fixture.draw()).toBe('3');
            } finally {
                fixture.restore();
            }
        });

        it.each([
            'b::before{content:counter(n)} .target b::before{content:counter(n, upper-roman)}',
            '.target b::before{content:counter(n, upper-roman)} b::before{content:counter(n)}'
        ])('uses an unconditional, more specific descendant rule in either order', (css) => {
            const fixture = prepare(css);
            try {
                fixture.doc.body.className = 'target';
                expect(fixture.draw()).toBe('III');
            } finally {
                fixture.restore();
            }
        });

        it.each([
            '@media print{.target b::before{content:counter(n, upper-roman)}}',
            '.target b::before{content:counter(n, upper-roman)} b::before{content:counter(n)!important}',
            '.target b::before{content:counter(n, upper-roman)} .target b::before{content:counter(n, upper-alpha)}',
            '.target b::before{content:counter(n, upper-roman) url(about:blank)}'
        ])('does not infer a winner across cascade conditions, conflicts or mixed URLs, case %#', (other) => {
            const fixture = prepare('b::before{content:counter(n)}' + other);
            try {
                fixture.doc.body.className = 'target';
                expect(fixture.draw()).toBe('3');
            } finally {
                fixture.restore();
            }
        });

        it('leaves a literal in place when multiple matching rules agree', () => {
            const fixture = prepare(
                'b::before{content:counter(n,lower-alpha)} .target::before{content:counter(n,lower-alpha)}'
            );
            try {
                expect(fixture.draw()).toBe('c');
            } finally {
                fixture.restore();
            }
        });

        it.each([
            'b::before {content:inherit}',
            'b::before {content:counter(n) "' + 'x'.repeat(2048) + '"}',
            '.' + 'x'.repeat(512) + '::before{content:counter(n)}',
            'body:has(b) b::before{content:counter(n,lower-alpha)}',
            '.never::before{content:counter(n,lower-alpha)}'.repeat(64)
        ])('uses the computed counter when lookup is ambiguous or expensive, case %#', (other) => {
            const fixture = prepare('b::before{content:counter(n,lower-alpha)}' + other);
            const match = vi.spyOn(fixture.node, 'matches');
            try {
                expect(fixture.draw()).toBe('3');
                expect(match).not.toHaveBeenCalled();
            } finally {
                match.mockRestore();
                fixture.restore();
            }
        });

        it('stops before iterating an excessive nested rule list', () => {
            const fixture = prepare('b::before{content:counter(n,lower-alpha)}');
            const read = vi.fn();
            const nested = { length: 4096, [Symbol.iterator]: read };
            const sheet = { cssRules: [{ type: CSSRule.MEDIA_RULE, cssRules: nested }] };
            Object.defineProperty(fixture.doc, 'styleSheets', { value: [sheet] });
            try {
                expect(fixture.draw()).toBe('3');
                expect(read).not.toHaveBeenCalled();
            } finally {
                fixture.restore();
            }
        });

        it('stops before copying an excessive number of style sheets', () => {
            const fixture = prepare('b::before{content:counter(n,lower-alpha)}');
            const read = vi.fn();
            const sheets = { length: 5000, [Symbol.iterator]: read };
            Object.defineProperty(fixture.doc, 'styleSheets', { value: sheets });
            try {
                expect(fixture.draw()).toBe('3');
                expect(read).not.toHaveBeenCalled();
            } finally {
                fixture.restore();
            }
        });

        it('keeps the computed value when a selector cannot be matched in its tree', () => {
            const fixture = prepare('b::before{content:counter(n,lower-alpha)}');
            const match = vi.spyOn(fixture.node, 'matches').mockImplementation(() => {
                throw new DOMException('unavailable', 'SyntaxError');
            });
            try {
                expect(fixture.draw()).toBe('3');
                expect(match).toHaveBeenCalledOnce();
            } finally {
                match.mockRestore();
                fixture.restore();
            }
        });

        it('recovers only the matched side, ignoring unrelated selectors and names', () => {
            const fixture = prepare(
                'b:before {content:counter(n, lower-alpha)}.target::after{content:counter(n, upper-roman)} p::before{content:counter(n, disc)} b::before{content:counter(other, square)}'
            );
            try {
                expect(fixture.draw()).toBe('c');
                expect(fixture.draw(PseudoElementType.AFTER)).toBe('III');
                expect(fixture.draw(PseudoElementType.AFTER, 'counter(n, lower-roman)')).toBe('iii');
            } finally {
                fixture.restore();
            }
        });

        it('uses the original CSS value without a stylesheet walk on a complete CSSOM', () => {
            const fixture = prepare('b::before{content:counter(n, upper-alpha)}', false);
            const sheets = vi.spyOn(fixture.doc, 'styleSheets', 'get');
            try {
                expect(fixture.draw()).toBe('3');
                expect(sheets).not.toHaveBeenCalled();
            } finally {
                sheets.mockRestore();
                fixture.restore();
            }
        });

        it.each([
            'b::before{content:counter(n)}',
            'b::before{content:counter(n, upper-alpha)}',
            'b::before{content:var(--format)}',
            'b::before, p::before {content:counter(n)}',
            'b::before{content:counters(n, ".")}'
        ])('preserves the computed value when the winning style is ambiguous (%s)', (css) => {
            const fixture = prepare('b::before{content:counter(n, lower-alpha)}' + css);
            try {
                expect(fixture.draw()).toBe('3');
            } finally {
                fixture.restore();
            }
        });

        it('reads rules once per scope, with independent adopted sheets in a shadow root', () => {
            const fixture = prepare('b::before{content:counter(n, upper-roman)}');
            const sheets = vi.spyOn(fixture.doc, 'styleSheets', 'get');
            try {
                expect(fixture.draw()).toBe('III');
                expect(fixture.draw()).toBe('III');
                const root = fixture.doc.createElement('div').attachShadow({ mode: 'open' });
                const inside = root.appendChild(fixture.doc.createElement('b'));
                const adopted = new CSSStyleSheet();
                adopted.insertRule('b::before{content:counter(n, lower-alpha)}');
                Object.defineProperties(root, { styleSheets: { value: [] }, adoptedStyleSheets: { value: [adopted] } });
                expect(fixture.draw(PseudoElementType.BEFORE, 'counter(n)', inside)).toBe('c');
                expect(sheets).toHaveBeenCalledTimes(1);
            } finally {
                sheets.mockRestore();
                fixture.restore();
            }
        });

        it('preserves the computed value when part of the cascade is inaccessible', () => {
            const fixture = prepare('b::before{content:counter(n, lower-alpha)}');
            try {
                const css = new CSSStyleSheet();
                Object.defineProperty(css, 'cssRules', {
                    get: () => {
                        throw new DOMException('no access', 'SecurityError');
                    }
                });
                Object.defineProperty(fixture.doc, 'adoptedStyleSheets', { value: [css] });
                expect(fixture.draw()).toBe('3');
            } finally {
                fixture.restore();
            }
        });
    });

    it('resolves counter() to a decimal text node (initial value 0)', () => {
        const { result } = resolve('counter(chapter)');
        expect(result!.textContent).toBe('0');
    });

    it.each([
        ['counter(n, none)', ''],
        ['counters(n, ".", none)', ''],
        ['counter(n, h2c-unknown)', '0'],
        ['counters(n, ".", h2c-unknown)', '0']
    ])('distinguishes explicit none from an unknown style for %s', (content, expected) => {
        expect(resolve(content).result!.textContent).toBe(expected);
    });

    it('resolves the closed disclosure arrow in the direction of the pseudo-element', () => {
        const result = createResolver().resolvePseudoContent(
            document.createElement('div'),
            document.createElement('div'),
            makeStyle('counter(n, disclosure-closed) counters(n, ".", disclosure-closed)', { direction: 'rtl' }),
            PseudoElementType.BEFORE
        );
        expect(result!.textContent).toBe('◂◂');
    });

    it.each([
        ['no-open-quote open-quote "X" close-quote no-close-quote', '(X)'],
        ['open-quote "X" no-close-quote open-quote "Y" close-quote', '[X[Y]'],
        ['no-close-quote open-quote "X" close-quote', '[X]'],
        ['no-open-quote no-open-quote open-quote close-quote', '()'],
        ['"no-open-quote" " / " "no-close-quote"', 'no-open-quote / no-close-quote'],
        ['open-quote "a/b" close-quote / "alternative"', '[a/b]'],
        ['attr(data-value) / attr(title)', 'a/b'],
        ['"visible" / counter(label)', 'visible'],
        ['"" / "alternative"', '']
    ])('uses only the visual part of generated content (%s)', (value, text) => {
        const el = document.createElement('div');
        el.dataset.value = 'a/b';
        el.title = 'alternative';
        const box = createResolver().resolvePseudoContent(
            el,
            document.createElement('div'),
            makeStyle(value, { quotes: '"[" "]" "(" ")"' }),
            PseudoElementType.BEFORE
        );
        expect(box).toBeTruthy();
        expect(box!.textContent).toBe(text);
    });

    it('tracks silent quote depth across siblings even when a pair is suppressed', () => {
        const resolver = createResolver(),
            el = document.createElement('span');
        const read = (content: string, quotes = '"[" "]" "(" ")"') =>
            resolver.resolvePseudoContent(
                el,
                document.createElement('span'),
                makeStyle(content, { quotes }),
                PseudoElementType.BEFORE
            )!.textContent;
        expect(read('no-open-quote', 'none')).toBe('');
        expect(read('open-quote "X" close-quote')).toBe('(X)');
        expect(read('no-close-quote')).toBe('');
        expect(read('open-quote "Y" close-quote')).toBe('[Y]');
        expect(read('no-close-quote')).toBe('');
        expect(read('open-quote "Z" close-quote')).toBe('[Z]');
    });

    it('does not materialize alternate text or treat a slash inside url() as a separator', () => {
        const { result } = resolve('url("images/a.png") "/B" / "alternate"');
        expect(result!.textContent).toBe('/B');
        expect(result!.querySelector('img')?.getAttribute('src')).toBe('images/a.png');
    });

    it.each([
        ['blink', '', '“A‘B’C”'],
        ['webkit', '', `"A'B'C"`],
        ['webkit', 'en-GB', '“A‘B’C”'],
        ['blink', 'de', '„A‚B‘C“'],
        ['gecko', 'de-AT', '„A‚B‘C“'],
        ['webkit', 'de-CH', '«A‹B›C»'],
        ['gecko', 'fr', '«A«B»C»'],
        ['blink', 'fr-CA', '«A”B“C»'],
        ['webkit', 'fr-CA', '«A‹B›C»'],
        ['blink', 'JA-jp', '「A『B』C」'],
        ['webkit', 'zh-Hant-HK', '「A『B』C」'],
        ['gecko', 'zh-TW', '“A‘B’C”'],
        ['blink', 'ar', '”A’B‘C“'],
        ['webkit', 'pl', '„A«B»C”'],
        ['gecko', 'ru', '«A„B“C»'],
        ['blink', 'pt-PT', '«A“B”C»'],
        ['webkit', 'constructor', `"A'B'C"`]
    ] as const)('resolves automatic quotes in %s for lang=%s', (model, lang, expected) => {
        const feature = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
        try {
            const host = document.createElement('div');
            host.lang = lang;
            const el = document.createElement('q');
            host.attachShadow({ mode: 'open' }).append(el);
            const result = createResolver().resolvePseudoContent(
                el,
                document.createElement('q'),
                makeStyle('open-quote "A" open-quote "B" close-quote "C" close-quote', { quotes: 'auto' }),
                PseudoElementType.BEFORE
            );
            expect(result!.textContent).toBe(expected);
        } finally {
            feature.mockRestore();
        }
    });

    it.each([
        ['blink', 'q', '„“'],
        ['blink', 'i', '「」'],
        ['gecko', 'q', '„“'],
        ['gecko', 'i', '„“'],
        ['webkit', 'q', '「」'],
        ['webkit', 'i', '「」']
    ] as const)('selects the quotation language for %s %s', (model, tag, expected) => {
        const feature = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue(model);
        try {
            const parent = document.createElement('p');
            parent.lang = 'de';
            const node = document.createElement(tag);
            node.lang = 'ja';
            parent.append(node);
            const resolver = createResolver();
            const marks = (quotes: string) =>
                resolver.resolvePseudoContent(
                    node,
                    document.createElement(tag),
                    makeStyle('open-quote close-quote', { quotes }),
                    PseudoElementType.BEFORE
                )!.textContent;
            expect(marks('auto')).toBe(expected);
            expect(marks('none')).toBe('');
            expect(marks('"LEFT" "RIGHT"')).toBe('LEFTRIGHT');
        } finally {
            feature.mockRestore();
        }
    });

    it.each([
        ['<q lang="fr"><q></q></q>', '„“'],
        ['<q lang="fr"><span lang="ja"><q></q></span></q>', '«»'],
        ['<q lang="fr"><span lang="ja" style="display:contents"><q></q></span></q>', '„“'],
        ['<q lang="fr"><q lang="ja"><q lang="en"></q></q></q>', '„“'],
        ['<i lang="fr"><q></q></i>', '«»']
    ])('uses the surrounding Gecko quote scope in %s', (markup, expected) => {
        const feature = vi.spyOn(FEATURES, 'CSS_PAINT_MODEL', 'get').mockReturnValue('gecko');
        const root = document.createElement('div');
        root.lang = 'de';
        root.innerHTML = markup;
        document.body.append(root);
        try {
            const node = root.querySelector('q:empty')!;
            const result = createResolver().resolvePseudoContent(
                node,
                document.createElement('q'),
                makeStyle('open-quote close-quote', { quotes: 'auto' }),
                PseudoElementType.BEFORE
            );
            expect(result!.textContent).toBe(expected);
        } finally {
            root.remove();
            feature.mockRestore();
        }
    });

    it.each([
        ['none', 'inline', PseudoElementType.BEFORE, 'before'],
        ['close-quote', 'none', PseudoElementType.AFTER, 'after']
    ] as const)('keeps suppressed q content out of a standalone subtree (%s, %s)', (value, display, side, name) => {
        const source = document.createElement('q');
        for (const copyStyles of [true, false]) {
            const clone = document.createElement('q');
            const result = createResolver(copyStyles).resolvePseudoContent(
                source,
                clone,
                makeStyle(value, { display }),
                side
            );
            expect(result).toBeUndefined();
            expect(clone.classList.contains(`___html2canvas___pseudoelement_${name}`)).toBe(copyStyles);
            expect(source.className).toBe('');
        }
    });

    it('resolves open-quote and close-quote with the quotes style', () => {
        const resolver = createResolver();
        const clone = document.createElement('div');
        const open = resolver.resolvePseudoContent(
            document.createElement('div'),
            clone,
            makeStyle('open-quote', { quotes: '"«" "»"' }),
            PseudoElementType.BEFORE
        );
        expect(open!.textContent).toBe('«');

        const close = resolver.resolvePseudoContent(
            document.createElement('div'),
            clone,
            makeStyle('close-quote', { quotes: '"«" "»"' }),
            PseudoElementType.AFTER
        );
        expect(close!.textContent).toBe('»');
    });

    it('returns undefined for content: none', () => {
        const { result } = resolve('none');
        expect(result).toBeUndefined();
    });

    it('returns undefined when the pseudo is display: none', () => {
        const resolver = createResolver();
        const clone = document.createElement('div');
        const result = resolver.resolvePseudoContent(
            document.createElement('div'),
            clone,
            makeStyle('"x"', { display: 'none' }),
            PseudoElementType.AFTER
        );
        expect(result).toBeUndefined();
    });

    it('appends the matching hide class to the clone', () => {
        const { clone } = resolve('"x"');
        expect(clone.className).toContain('___html2canvas___pseudoelement_before');

        const resolver = createResolver();
        const afterClone = document.createElement('div');
        resolver.resolvePseudoContent(
            document.createElement('div'),
            afterClone,
            makeStyle('"x"'),
            PseudoElementType.AFTER
        );
        expect(afterClone.className).toContain('___html2canvas___pseudoelement_after');
    });

    it('keeps quote depth across sequential open/close calls', () => {
        const config = new Html2CanvasConfig({ window: window as unknown as Window });
        const context = new Context(
            { logging: false, imageTimeout: 15000, useCORS: false, allowTaint: false },
            new Bounds(0, 0, 800, 600),
            config
        );
        const resolver = new PseudoContentResolver(context, new CounterState());
        const clone = document.createElement('div');
        // Two quote pairs: depth is clamped per level (a,b) then (c,d).
        const openStyle = () => makeStyle('open-quote', { quotes: '"a" "b" "c" "d"' });
        const closeStyle = () => makeStyle('close-quote', { quotes: '"a" "b" "c" "d"' });
        // Nesting: a … c … d … b
        expect(
            resolver.resolvePseudoContent(document.createElement('div'), clone, openStyle(), PseudoElementType.BEFORE)!
                .textContent
        ).toBe('a');
        expect(
            resolver.resolvePseudoContent(document.createElement('div'), clone, openStyle(), PseudoElementType.BEFORE)!
                .textContent
        ).toBe('c');
        expect(
            resolver.resolvePseudoContent(document.createElement('div'), clone, closeStyle(), PseudoElementType.AFTER)!
                .textContent
        ).toBe('d');
        expect(
            resolver.resolvePseudoContent(document.createElement('div'), clone, closeStyle(), PseudoElementType.AFTER)!
                .textContent
        ).toBe('b');
    });

    it('keeps the depth at zero for unbalanced close-quotes', () => {
        const resolver = createResolver();
        const clone = document.createElement('div');
        const openStyle = () => makeStyle('open-quote', { quotes: '"a" "b" "c" "d"' });
        const closeStyle = () => makeStyle('close-quote', { quotes: '"a" "b" "c" "d"' });
        // Per CSS, close-quote at depth 0 renders nothing …
        const strayClose = resolver.resolvePseudoContent(
            document.createElement('div'),
            clone,
            closeStyle(),
            PseudoElementType.AFTER
        );
        expect(strayClose!.textContent ?? '').toBe('');
        // … and must not shift the next open-quote level away from the first pair.
        const nextOpen = resolver.resolvePseudoContent(
            document.createElement('div'),
            clone,
            openStyle(),
            PseudoElementType.BEFORE
        );
        expect(nextOpen!.textContent).toBe('a');
    });
});

describe('createPseudoHideStyles', () => {
    it('injects a style element hiding both surrogate classes', () => {
        const body = document.createElement('body');
        createPseudoHideStyles(body, 'nonce-123');
        const style = body.querySelector('style');
        expect(style).toBeTruthy();
        expect(style!.textContent).toContain('___html2canvas___pseudoelement_before:before');
        expect(style!.textContent).toContain('___html2canvas___pseudoelement_after:after');
        expect(style!.getAttribute('nonce')).toBe('nonce-123');
    });
});
