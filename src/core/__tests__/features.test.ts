import { describe, it, expect, vi, afterEach } from 'vitest';
import { FEATURES, createForeignObjectSVG, loadSerializedSVG } from '../features';

describe('FEATURES', () => {
    it('has boolean SUPPORT_RANGE_BOUNDS', () => {
        expect(typeof FEATURES.SUPPORT_RANGE_BOUNDS).toBe('boolean');
    });

    it('has boolean SUPPORT_SVG_DRAWING', () => {
        expect(typeof FEATURES.SUPPORT_SVG_DRAWING).toBe('boolean');
    });

    it('has boolean SUPPORT_CORS_IMAGES', () => {
        expect(typeof FEATURES.SUPPORT_CORS_IMAGES).toBe('boolean');
    });
});

describe('createForeignObjectSVG', () => {
    it('creates the SVG in the source document', () => {
        const doc = document.implementation.createHTMLDocument('other');
        const element = doc.createElement('div');
        const svg = createForeignObjectSVG(10, 20, 0, 0, element);
        expect(svg.ownerDocument).toBe(doc);
        expect(element.ownerDocument).toBe(doc);
    });

    it('returns an SVG element with a foreignObject child', () => {
        const div = document.createElement('div');
        const result = createForeignObjectSVG(100, 50, 0, 0, div);
        expect(result).toBeDefined();
        expect(result.tagName).toBe('svg');
        expect(result.namespaceURI).toBe('http://www.w3.org/2000/svg');
        expect(result.childNodes.length).toBeGreaterThan(0);
        expect(result.childNodes[0]?.nodeName).toBe('foreignObject');
    });
});

describe('loadSerializedSVG', () => {
    it('returns a Promise', () => {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
        const result = loadSerializedSVG(svg);
        expect(result).toBeInstanceOf(Promise);
    });
});

// ─────────────────────────────────────────────────────────────────────────────
// Detection path coverage
//
// Each FEATURES getter memoizes itself with Object.defineProperty on first
// access, so the descriptors below are captured at module load (before any
// test runs) to allow re-running each detection under different mocks.
// ─────────────────────────────────────────────────────────────────────────────

const FEATURE_KEYS = [
    'SUPPORT_LAYER_ORDER',
    'SNAPS_SHADOW_OFFSETS',
    'SUPPORT_RANGE_BOUNDS',
    'SUPPORT_SVG_DRAWING',
    'SUPPORT_CORS_IMAGES'
] as const;

type FeatureKey = (typeof FEATURE_KEYS)[number];

const originalDescriptors = FEATURE_KEYS.reduce(
    (acc, key) => {
        acc[key] = Object.getOwnPropertyDescriptor(FEATURES, key) as PropertyDescriptor;
        return acc;
    },
    {} as Record<FeatureKey, PropertyDescriptor>
);

/** Re-install the original getter so the next access re-runs the detection. */
const restoreFeature = (key: FeatureKey): void => {
    Object.defineProperty(FEATURES, key, originalDescriptors[key]);
};

describe('FEATURES detection paths', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it.each([true, false])('detects layer order support (%s) and removes the probe', (supported) => {
        restoreFeature('SUPPORT_LAYER_ORDER');
        const initial = document.body.childElementCount;
        const original = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint');
        Object.defineProperty(document, 'elementsFromPoint', {
            configurable: true,
            value: () => {
                const children = Array.from(document.body.lastElementChild!.children);
                return supported ? children : children.reverse();
            }
        });
        try {
            expect(FEATURES.SUPPORT_LAYER_ORDER).toBe(supported);
            expect(document.body.childElementCount).toBe(initial);
        } finally {
            if (original) Object.defineProperty(document, 'elementsFromPoint', original);
            else Reflect.deleteProperty(document, 'elementsFromPoint');
            restoreFeature('SUPPORT_LAYER_ORDER');
        }
    });

    it.each([
        [0, 255, true],
        [255, 0, true],
        [127, 127, false],
        [0, 0, false]
    ])('checks fractional hard shadows with alpha samples %i and %i', (left, right, expected) => {
        restoreFeature('SNAPS_SHADOW_OFFSETS');
        const getImageData = vi.fn(() => ({ data: [0, 0, 0, left, 0, 0, 0, right] }));
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
            fillRect: vi.fn(),
            getImageData
        } as unknown as CanvasRenderingContext2D);
        expect(FEATURES.SNAPS_SHADOW_OFFSETS).toBe(expected);
        expect(FEATURES.SNAPS_SHADOW_OFFSETS).toBe(expected);
        expect(getImageData).toHaveBeenCalledTimes(1);
    });

    it('retains fractional offsets when shadow readback fails', () => {
        restoreFeature('SNAPS_SHADOW_OFFSETS');
        vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => {
            throw new Error('disabled');
        });
        expect(FEATURES.SNAPS_SHADOW_OFFSETS).toBe(false);
    });

    describe('SUPPORT_RANGE_BOUNDS', () => {
        const detect = (): boolean => {
            restoreFeature('SUPPORT_RANGE_BOUNDS');
            return FEATURES.SUPPORT_RANGE_BOUNDS;
        };

        it('returns false when document.createRange is unavailable', () => {
            const own = Object.getOwnPropertyDescriptor(document, 'createRange');
            const proto = Object.getOwnPropertyDescriptor(Document.prototype as any, 'createRange');
            Object.defineProperty(document, 'createRange', { value: undefined, configurable: true });
            try {
                expect(detect()).toBe(false);
            } finally {
                if (own) {
                    Object.defineProperty(document, 'createRange', own);
                } else {
                    delete (document as any).createRange;
                }
                expect(proto).not.toBeUndefined();
            }
        });

        it('returns false when the range lacks getBoundingClientRect', () => {
            const spy = vi.spyOn(document, 'createRange').mockReturnValue({} as Range);
            try {
                expect(detect()).toBe(false);
            } finally {
                spy.mockRestore();
            }
        });

        it('returns false when the measured range height differs from the test element', () => {
            const spy = vi.spyOn(document, 'createRange').mockReturnValue({
                selectNode: () => undefined,
                getBoundingClientRect: () => ({ height: 456 })
            } as unknown as Range);
            try {
                expect(detect()).toBe(false);
            } finally {
                spy.mockRestore();
            }
        });

        it('returns true when the measured range height matches', () => {
            const spy = vi.spyOn(document, 'createRange').mockReturnValue({
                selectNode: () => undefined,
                getBoundingClientRect: () => ({ height: 123 })
            } as unknown as Range);
            try {
                expect(detect()).toBe(true);
            } finally {
                spy.mockRestore();
            }
        });
    });

    describe('SUPPORT_SVG_DRAWING', () => {
        const detect = (): boolean => {
            restoreFeature('SUPPORT_SVG_DRAWING');
            return FEATURES.SUPPORT_SVG_DRAWING;
        };

        it('returns false when no 2D context is available (jsdom default)', () => {
            expect(detect()).toBe(false);
        });

        it('returns true when drawImage and toDataURL succeed', () => {
            const drawImage = vi.fn();
            const realCreateElement = document.createElement.bind(document);
            const spy = vi.spyOn(document, 'createElement').mockImplementation((name: string) => {
                if (name === 'canvas') {
                    return {
                        width: 0,
                        height: 0,
                        style: {},
                        getContext: () => ({ drawImage }),
                        toDataURL: () => 'data:image/png;base64,AAAA'
                    } as unknown as HTMLCanvasElement;
                }
                return realCreateElement(name);
            });
            try {
                expect(detect()).toBe(true);
                expect(drawImage).toHaveBeenCalled();
            } finally {
                spy.mockRestore();
            }
        });
    });

    describe('CORS detection', () => {
        it('SUPPORT_CORS_IMAGES is true for real Image elements exposing crossOrigin', () => {
            restoreFeature('SUPPORT_CORS_IMAGES');
            expect(FEATURES.SUPPORT_CORS_IMAGES).toBe(true);
        });

        it('SUPPORT_CORS_IMAGES is false when Image lacks crossOrigin', () => {
            class BareImage {}
            vi.stubGlobal('Image', BareImage);
            try {
                restoreFeature('SUPPORT_CORS_IMAGES');
                expect(FEATURES.SUPPORT_CORS_IMAGES).toBe(false);
            } finally {
                vi.unstubAllGlobals();
            }
        });
    });
});

describe('SUPPORT_SVG_DRAWING failure path', () => {
    it('returns false when drawImage throws (tainted canvas)', () => {
        const realCreateElement = document.createElement.bind(document);
        const spy = vi.spyOn(document, 'createElement').mockImplementation((name: string) => {
            if (name === 'canvas') {
                return {
                    width: 0,
                    height: 0,
                    style: {},
                    getContext: () => ({
                        drawImage: () => {
                            throw new DOMException('tainted', 'SecurityError');
                        }
                    }),
                    toDataURL: () => 'data:image/png;base64,AAAA'
                } as unknown as HTMLCanvasElement;
            }
            return realCreateElement(name);
        });
        try {
            restoreFeature('SUPPORT_SVG_DRAWING');
            expect(FEATURES.SUPPORT_SVG_DRAWING).toBe(false);
        } finally {
            spy.mockRestore();
        }
    });
});
