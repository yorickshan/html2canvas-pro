import { ElementContainer, ElementContainerOptions } from '../element-container';
import { TRANSPARENT_COLOR, type Color } from '../../css/types/color';
import { documentBackground } from '../../core/background-parser';
import { Context } from '../../core/context';
import { errorDetails } from '../../core/util';

// Parser function type to break circular dependency
type ParseTreeFunction = (context: Context, node: HTMLElement, backgroundSource?: HTMLElement) => ElementContainer;

export class IFrameElementContainer extends ElementContainer {
    src: string;
    tree?: ElementContainer;
    backgroundColor: Color;

    constructor(
        context: Context,
        iframe: HTMLIFrameElement,
        parseTreeFn?: ParseTreeFunction,
        options: ElementContainerOptions = {}
    ) {
        super(context, iframe, options);
        this.src = iframe.src;
        // The parent already paints the iframe element behind its contents.
        this.backgroundColor = TRANSPARENT_COLOR;
        if (!this.styles.isVisible()) return;
        try {
            const contentWindow = iframe.contentWindow;
            const contentDocument = contentWindow?.document;
            if (contentWindow && contentDocument && contentDocument.documentElement && parseTreeFn) {
                const root = contentDocument.documentElement;
                const background = documentBackground(context, root, contentWindow);
                this.backgroundColor = background?.color ?? TRANSPARENT_COLOR;
                this.tree = parseTreeFn(context, root, background?.element);
                if (background?.layer) this.tree.documentLayer = background.layer;
                if (background?.element === root) this.tree.styles.backgroundColor = TRANSPARENT_COLOR;
            }
        } catch (e) {
            // Cross-origin frames (and same-origin access failures) cannot be
            // parsed; capture continues with the iframe's painted box only.
            // Report instead of failing silently — a blank region is otherwise
            // indistinguishable from a genuinely empty frame.
            const { error, message } = errorDetails(e);
            this.context.logger.warn(
                `Unable to render iframe content${this.src ? ` from ${this.src}` : ''}: ${message}`
            );
            this.context.onError?.(error);
        }
    }

    override restoreTree(): void {
        super.restoreTree();
        this.tree?.restoreTree();
    }
}
