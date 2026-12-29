import { describe, it, expect, vi } from 'vitest';
import { SlotCloner, IGNORE_ATTRIBUTE } from '../slot-cloner';
import { createRealContext } from '../../core/__mocks__/render-context';

describe('SlotCloner', () => {
    const makeCloner = () => {
        const mockCloneNode = vi.fn((node: Node, _copyStyles: boolean) => node.cloneNode(false));
        return new SlotCloner(mockCloneNode, { copyStyles: true }, createRealContext());
    };

    describe('constructor', () => {
        it('creates an instance without throwing', () => {
            expect(() => makeCloner()).not.toThrow();
        });
    });

    describe('appendChildNode', () => {
        it('is callable with valid arguments', () => {
            const cloner = makeCloner();
            const parent = document.createElement('div');
            const child = document.createElement('span');
            // No-op in JSDOM but should not throw
            expect(() => cloner.appendChildNode(parent, child, true)).not.toThrow();
        });
    });

    describe('cloneChildNodes', () => {
        it('handles element without shadow DOM', () => {
            const cloner = makeCloner();
            const source = document.createElement('div');
            source.appendChild(document.createTextNode('hello'));
            const clone = document.createElement('div');

            expect(() => cloner.cloneChildNodes(source, clone, true)).not.toThrow();
        });

        it('handles element with child elements', () => {
            const cloner = makeCloner();
            const source = document.createElement('div');
            source.innerHTML = '<span>a</span><em>b</em>';
            const clone = document.createElement('div');

            expect(() => cloner.cloneChildNodes(source, clone, true)).not.toThrow();
            // clone should now contain cloned children
            expect(clone.children.length).toBe(2);
        });
    });

    describe('composed children', () => {
        function recursiveCloner() {
            const clone = (node: Node, inline: boolean): Node => {
                const copy = node.cloneNode(false);
                if (node instanceof HTMLElement && copy instanceof HTMLElement) {
                    if (node.shadowRoot) copy.attachShadow({ mode: 'open' });
                    cloner.cloneChildNodes(node, copy, inline);
                    if (copy instanceof HTMLSlotElement) {
                        copy.assign = vi.fn();
                        if (copy.hasAttribute('data-wrapper')) {
                            const wrapper = document.createElement('span');
                            wrapper.append(copy);
                            return wrapper;
                        }
                    }
                }
                return copy;
            };
            const cloner = new SlotCloner(clone, { copyStyles: false }, createRealContext());
            return cloner;
        }

        function manual(host: HTMLElement, markup: string) {
            const shadow = host.attachShadow({ mode: 'open' });
            Object.defineProperty(shadow, 'slotAssignment', { value: 'manual' });
            shadow.innerHTML = markup;
            return shadow;
        }

        it('replays only the assigned copies in manual order, skipping ignored nodes and slot subtrees', () => {
            const host = document.createElement('div');
            host.innerHTML = '<em>first</em><span data-html2canvas-ignore>skip</span>last';
            const shadow = manual(
                host,
                '<p><slot data-wrapper>fallback</slot></p><slot data-html2canvas-ignore></slot>'
            );
            vi.spyOn(shadow.querySelector('slot')!, 'assignedNodes').mockReturnValue([...host.childNodes].reverse());
            const copy = document.createElement('div');
            const target = copy.attachShadow({ mode: 'open' });
            recursiveCloner().cloneChildNodes(host, copy, false);
            expect(copy.textContent).toBe('firstlast');
            expect(target.querySelectorAll('slot')).toHaveLength(1);
            expect(target.querySelector<HTMLSlotElement>('span>slot')!.assign).toHaveBeenCalledWith(
                copy.lastChild,
                copy.firstChild
            );
            expect(copy.firstChild).not.toBe(host.firstChild);
        });

        it('restores the outer assignment map across nested hosts', () => {
            const host = document.createElement('div');
            host.innerHTML = '<section><b>one</b><i>two</i></section><em>three</em>';
            const outer = manual(host, '<slot></slot>');
            const child = host.querySelector('section')!;
            const inner = manual(child, '<div><slot></slot></div>');
            vi.spyOn(outer.querySelector('slot')!, 'assignedNodes').mockReturnValue([...host.children]);
            vi.spyOn(inner.querySelector('slot')!, 'assignedNodes').mockReturnValue([...child.children].reverse());
            const copy = document.createElement('div');
            const target = copy.attachShadow({ mode: 'open' });
            recursiveCloner().cloneChildNodes(host, copy, false);
            expect(target.querySelector('slot')!.assign).toHaveBeenCalledWith(...copy.children);
            const nested = copy.firstElementChild!;
            expect(nested.shadowRoot!.querySelector('slot')!.assign).toHaveBeenCalledWith(
                nested.lastChild,
                nested.firstChild
            );
        });

        it('flattens nested slots and fallback content when the clone cannot host a shadow root', () => {
            const host = document.createElement('div');
            host.innerHTML = '<span slot="title">assigned</span>body';
            const shadow = host.attachShadow({ mode: 'open' });
            shadow.innerHTML =
                '<article><slot name="title">unused</slot><slot></slot><slot name="empty">fallback</slot></article>';
            const copy = document.createElement('div');
            recursiveCloner().cloneChildNodes(host, copy, false);
            expect(copy.textContent).toBe('assignedbodyfallback');
            expect(copy.querySelectorAll('span')).toHaveLength(1);
        });
    });

    describe('additional smoke tests', () => {
        const cloneNodeFn = (node: Node, _copyStyles: boolean): Node => node.cloneNode(true);

        it('cloneChildNodes does not throw for simple element', () => {
            const cloner = new SlotCloner(cloneNodeFn, { copyStyles: true }, createRealContext());
            const original = document.createElement('div');
            const text = document.createTextNode('hello');
            original.appendChild(text);
            const clone = document.createElement('div');

            expect(() => {
                cloner.cloneChildNodes(original, clone, true);
            }).not.toThrow();

            expect(clone.childNodes.length).toBeGreaterThan(0);
        });

        it('appendChildNode handles element nodes', () => {
            const cloner = new SlotCloner(cloneNodeFn, { copyStyles: true }, createRealContext());
            const clone = document.createElement('div');
            const child = document.createElement('span');

            expect(() => {
                cloner.appendChildNode(clone, child, true);
            }).not.toThrow();

            expect(clone.childNodes.length).toBe(1);
        });

        it('appendChildNode handles text nodes', () => {
            const cloner = new SlotCloner(cloneNodeFn, { copyStyles: true }, createRealContext());
            const clone = document.createElement('div');
            const child = document.createTextNode('text');

            expect(() => {
                cloner.appendChildNode(clone, child, true);
            }).not.toThrow();

            expect(clone.textContent).toBe('text');
        });

        it('skips elements with ignore attribute', () => {
            const cloner = new SlotCloner(cloneNodeFn, { copyStyles: true }, createRealContext());
            const original = document.createElement('div');
            const ignored = document.createElement('span');
            ignored.setAttribute(IGNORE_ATTRIBUTE, 'true');
            original.appendChild(ignored);
            const normal = document.createTextNode('visible');
            original.appendChild(normal);

            const clone = document.createElement('div');
            cloner.cloneChildNodes(original, clone, true);

            const spans = clone.querySelectorAll(`[${IGNORE_ATTRIBUTE}]`);
            expect(spans.length).toBe(0);
            expect(clone.textContent).toContain('visible');
        });
    });

    describe('IGNORE_ATTRIBUTE', () => {
        it('is a non-empty string', () => {
            expect(typeof IGNORE_ATTRIBUTE).toBe('string');
            expect(IGNORE_ATTRIBUTE.length).toBeGreaterThan(0);
        });
    });
});
