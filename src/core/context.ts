import { Logger } from './logger';
import { Cache, ResourceOptions } from './cache-storage';
import { Bounds } from '../css/layout/bounds';
import { OriginChecker } from './origin-checker';
import { Html2CanvasConfig } from '../config';

export type ContextOptions = {
    logging: boolean;
    cache?: Cache;
    /** Called when a resource fails to load. */
    onError?: (error: Error) => void;
} & ResourceOptions;

export class Context {
    // Declared before the instance fields that read it: ES2022 define
    // semantics flag use-before-initialization otherwise.
    private static instanceCount = 1;

    private readonly instanceName = `#${Context.instanceCount++}`;
    readonly logger: Logger;
    readonly cache: Cache;
    readonly originChecker: OriginChecker;
    readonly config: Html2CanvasConfig;
    readonly onError?: (error: Error) => void;

    private _windowBounds: Bounds;

    constructor(options: ContextOptions, windowBounds: Bounds, config: Html2CanvasConfig) {
        this.config = config;
        this.logger = new Logger({ id: this.instanceName, enabled: options.logging });
        this.originChecker = new OriginChecker(config.window);
        const shared = options.cache ?? config.cache;
        this.cache = shared?.forContext?.(this) ?? shared ?? new Cache(this, options);
        const { onError } = options;
        if (onError) {
            const logFailure = (error: unknown): void => this.logger.error(`onError callback failed: ${String(error)}`);
            this.onError = (error) => {
                try {
                    Promise.resolve(onError(error)).catch(logFailure);
                } catch (cause) {
                    logFailure(cause);
                }
            };
        }
        this._windowBounds = windowBounds;
    }

    /** Viewport bounds in page coordinates; added to client rects during bounds parsing. */
    get windowBounds(): Bounds {
        return this._windowBounds;
    }

    /**
     * Document used to allocate offscreen resources (offscreen canvases,
     * images, measurement elements). Prefers the configured window's document
     * so resources live in the captured realm; falls back to the global
     * document, which keeps mock environments without a window document
     * working.
     */
    get resourceDocument(): Document {
        const windowDocument = (this.config.window as { document?: Document }).document;
        if (windowDocument) {
            return windowDocument;
        }
        return typeof document !== 'undefined' ? document : (undefined as unknown as Document);
    }

    /**
     * Compensate window bounds for a page scroll that the browser performed
     * underneath us. Used by the document cloner: WebKit's scroll anchoring can
     * scroll the cloned iframe after `onclone`, and the offset must be applied
     * to subsequent bounds parsing (the only sanctioned mutation of this value).
     */
    adjustWindowBounds(left: number, top: number): void {
        this._windowBounds = this._windowBounds.add(left, top, 0, 0);
    }
}
