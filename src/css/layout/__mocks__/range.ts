import { afterAll, beforeAll } from 'vitest';

// jsdom has live DOM ranges but no layout engine. Keep its real range
// endpoints and return the same empty geometry as its elements. Suites
// that exercise actual positions supply their own rectangles on the range.
export const mockRangeLayout = (): void => {
    const methods: (keyof Range)[] = [];
    beforeAll(() => {
        const element = document.createElement('span');
        for (const key of ['getClientRects', 'getBoundingClientRect'] as const) {
            if (key in Range.prototype) continue;
            Object.defineProperty(Range.prototype, key, {
                configurable: true,
                writable: true,
                value: () => element[key]()
            });
            methods.push(key);
        }
    });
    afterAll(() => {
        for (const key of methods) Reflect.deleteProperty(Range.prototype, key);
    });
};
