import type { Context } from '../core/context';
import { FEATURES } from '../core/features';
import { paintModel } from '../core/paint-model';
import { Bounds } from '../css/layout/bounds';
import { DIRECTION } from '../css/property-descriptors/direction';
import { DISPLAY } from '../css/property-descriptors/display';
import { OVERFLOW } from '../css/property-descriptors/overflow';
import { WRITING_MODE } from '../css/property-descriptors/writing-mode';
import type { ElementContainer } from './element-container';
import { layoutBounds } from './layout-zoom';
import { composedParent } from './node-type-guards';

const enum Scope {
    VIEWPORT,
    TRANSFORM,
    SHARED,
    NESTED
}

export interface AttachmentState {
    fixedScopes?: WeakMap<Element, Scope>;
    viewport?: Bounds;
}

const active = (value: string): boolean => !!value && value !== 'none';

// WebKit checks the enclosing layer's transformed ancestors. A plain
// in-flow child can paint in that layer without owning a layer itself.
const ownsLayer = (style: CSSStyleDeclaration): boolean =>
    style.position !== 'static' ||
    style.overflowX !== 'visible' ||
    style.overflowY !== 'visible' ||
    style.opacity !== '1' ||
    style.isolation === 'isolate' ||
    style.mixBlendMode !== 'normal' ||
    active(style.filter) ||
    active(style.backdropFilter) ||
    active(style.clipPath) ||
    active(style.maskImage) ||
    /paint|layout|strict|content/.test(style.contain) ||
    style.willChange !== 'auto';

// Only walk as far as the first previously visited ancestor. This also
// covers slots and transforms above the root of a partial capture.
const usesViewport = (
    element: Element,
    computed: CSSStyleDeclaration,
    view: Window,
    state: AttachmentState
): boolean => {
    const scopes = (state.fixedScopes ??= new WeakMap());
    const path: Element[] = [];
    let node: Element | undefined = element;
    while (node && !scopes.has(node)) {
        path.push(node);
        node = composedParent(node);
    }
    const model = paintModel();
    let scope = node ? scopes.get(node)! : Scope.VIEWPORT;
    while ((node = path.pop())) {
        if (scope !== Scope.NESTED) {
            const style = node === element ? computed : view.getComputedStyle(node);
            const box = style.display !== 'contents';
            const transformable =
                box &&
                (style.display !== 'inline' || /^(IMG|OBJECT|EMBED|CANVAS|VIDEO|IFRAME|INPUT|svg)$/.test(node.tagName));
            const transformed =
                transformable &&
                (active(style.transform) ||
                    active(style.translate) ||
                    active(style.rotate) ||
                    active(style.scale) ||
                    active(style.offsetPath) ||
                    (model === 'gecko' && style.transformStyle === 'preserve-3d') ||
                    (model !== 'webkit' &&
                        (/(?:^|,\s*)(?:transform|translate|rotate|scale|offset-path)(?:,|$)/.test(style.willChange) ||
                            (model === 'blink' && /(?:^|,\s*)perspective(?:,|$)/.test(style.willChange)))));
            if (scope !== Scope.VIEWPORT)
                scope = transformed || (box && ownsLayer(style)) ? Scope.NESTED : Scope.SHARED;
            else if (transformed) scope = model === 'webkit' ? Scope.TRANSFORM : Scope.NESTED;
        }
        scopes.set(node, scope);
    }
    return scope === Scope.VIEWPORT || scope === Scope.SHARED;
};

// CSSOM reports signed offsets. At zero the writing mode and flex axes
// distinguish a reversed start edge from a conventional top-left origin.
const reverseAxes = (container: ElementContainer, style: CSSStyleDeclaration): [boolean, boolean] => {
    const { writingMode, direction, display } = container.styles;
    let inline = (direction === DIRECTION.RTL) !== (writingMode === WRITING_MODE.SIDEWAYS_LR);
    let block = writingMode === WRITING_MODE.VERTICAL_RL || writingMode === WRITING_MODE.SIDEWAYS_RL;
    if (display & (DISPLAY.FLEX | DISPLAY.INLINE_FLEX)) {
        const column = style.flexDirection.startsWith('column');
        const main = style.flexDirection.endsWith('reverse');
        const cross = style.flexWrap === 'wrap-reverse';
        if (column ? main : cross) block = !block;
        if (column ? cross : main) inline = !inline;
    }
    return writingMode === WRITING_MODE.HORIZONTAL_TB ? [inline, block] : [block, inline];
};

// In Blink the scrolling layer already includes the reversed origin.
// Programmatic-only scrolling, mixed attachments, inset shadows and
// border images keep the local background in the border box instead.
const userScrollable = (overflow: OVERFLOW, range: number): boolean =>
    range > 0 && (overflow === OVERFLOW.AUTO || overflow === OVERFLOW.SCROLL);

const paintsInBorderBox = (styles: ElementContainer['styles'], dx: number, dy: number): boolean =>
    (!userScrollable(styles.overflowX, dx) && !userScrollable(styles.overflowY, dy)) ||
    !!styles.borderImageSource ||
    styles.boxShadow.some((shadow) => shadow.inset) ||
    !!styles.backgroundAttachment?.some((value, i) => i < styles.backgroundImage.length && value !== 'local');

const scrollBox = (element: Element, style: CSSStyleDeclaration, container: ElementContainer): Bounds | undefined => {
    const { overflowX, overflowY, display } = container.styles;
    const model = paintModel();
    const webkit = model === 'webkit';
    const scrolls = (axis: OVERFLOW) => axis !== OVERFLOW.VISIBLE && (webkit || axis !== OVERFLOW.CLIP);
    if ((!scrolls(overflowX) && !scrolls(overflowY)) || display === DISPLAY.INLINE) return;

    const dx = element.scrollWidth - element.clientWidth;
    const dy = element.scrollHeight - element.clientHeight;
    let x = element.scrollLeft;
    let y = element.scrollTop;
    // WebKit shifts the local painting box by the signed offset itself.
    if (
        !webkit &&
        !(model === 'blink' && FEATURES.SIGNED_LOCAL_SCROLL && paintsInBorderBox(container.styles, dx, dy))
    ) {
        const [right, bottom] = reverseAxes(container, style);
        if (x < 0 || (!x && right)) x += dx;
        if (y < 0 || (!y && bottom)) y += dy;
    }
    return container.bounds.add(-x, -y, dx, dy);
};

export const resolveBackgroundAttachment = (
    context: Context,
    element: Element,
    computed: CSSStyleDeclaration,
    container: ElementContainer,
    state: AttachmentState
): void => {
    const doc = element.ownerDocument;
    const view = doc.defaultView;
    const attachments = container.styles.backgroundAttachment;
    if (attachments?.includes('local') && element !== doc.scrollingElement) {
        container.backgroundScroll = scrollBox(element, computed, container);
    }
    if (
        attachments?.includes('fixed') &&
        container.styles.backgroundImage.length &&
        view &&
        usesViewport(element, computed, view, state)
    ) {
        // Client rects in a child frame use the shared page offset but its
        // positioning area is the frame's own viewport, not the capture crop.
        if (!state.viewport) {
            const { left, top } = context.windowBounds;
            const root = doc.scrollingElement ?? doc.documentElement;
            state.viewport = new Bounds(
                left,
                top,
                root.clientWidth || view.innerWidth,
                root.clientHeight || view.innerHeight
            );
        }
        container.backgroundViewport = container.layoutZoom
            ? layoutBounds(state.viewport, container.layoutZoom)
            : state.viewport;
    }
};
