import { opaqueFrame } from './clone-resources';
import { isIFrameElement } from './node-type-guards';

interface ScrollBox {
    index: number;
    tag: string;
    id: string;
    x: number;
    y: number;
    child?: FrameScroll;
}

export interface FrameScroll {
    x: number;
    y: number;
    count: number;
    boxes?: ScrollBox[];
}

// A freshly navigated frame gets independent DOM nodes. Take only
// coordinates and structural keys from an accessible, loaded document.
// In particular, keep no source document alive during the mount.
const loadedDocument = (frame: HTMLIFrameElement): Document | undefined => {
    if (!frame.getAttribute('srcdoc') || opaqueFrame(frame)) return;
    const doc = frame.contentDocument;
    if (doc?.URL === 'about:srcdoc' && doc.body && doc.defaultView?.frameElement === frame) return doc;
};

export const captureFrameScroll = (source: HTMLIFrameElement): FrameScroll | undefined => {
    const doc = loadedDocument(source);
    if (!doc) return;
    const viewport = doc.scrollingElement;
    const elements = doc.getElementsByTagName('*');
    const count = elements.length;
    let boxes: ScrollBox[] | undefined;
    for (let index = 0; index < count; index++) {
        const node = elements[index]!;
        if (node === viewport) continue;
        const x = node.scrollLeft;
        const y = node.scrollTop;
        const child = isIFrameElement(node) ? captureFrameScroll(node) : undefined;
        if (x || y || child) (boxes ??= []).push({ index, tag: node.tagName, id: node.id, x, y, child });
    }
    const { scrollX: x, scrollY: y } = doc.defaultView!;
    return x || y || boxes ? { x, y, count, boxes } : undefined;
};

export const replayFrameScroll = (
    frame: HTMLIFrameElement,
    saved: FrameScroll,
    apply: (view: Window, positions: [Element, number, number][], x: number, y: number) => void
): void => {
    const doc = loadedDocument(frame);
    if (!doc) return;
    const positions: [Element, number, number][] = [];
    if (saved.boxes) {
        const nodes = doc.getElementsByTagName('*');
        // Scripts may have generated different content at the same URL.
        if (nodes.length === saved.count) {
            for (const { index, tag, id, x, y, child } of saved.boxes) {
                const node = nodes[index];
                if (node?.tagName !== tag || node.id !== id) continue;
                if (child && isIFrameElement(node)) replayFrameScroll(node, child, apply);
                if (x || y) positions.push([node, x, y]);
            }
        }
    }
    if (positions.length || saved.x || saved.y) apply(doc.defaultView!, positions, saved.x, saved.y);
};
