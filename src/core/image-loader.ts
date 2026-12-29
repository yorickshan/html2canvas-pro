import { DEFAULT_IMAGE_TIMEOUT_MS, RESOURCE_KEY_LOG_LENGTH } from './constants';
import { observeSettlement, throwIfAborted, waitForResult } from './abort-helper';
import type { Context } from './context';
import type { ResourceOptions } from './cache-storage';

export interface ImagePolicy {
    referrerPolicy: string;
    anonymous: boolean;
}

// The render that starts a request may finish before its other consumers.
// Retain only the realm, origin policy and diagnostics needed for the load.
export class ImageLoader {
    private readonly originChecker: Context['originChecker'];
    private readonly logger: Context['logger'];
    private readonly window: Window;

    constructor(
        { originChecker, logger, config }: Context,
        private readonly options: ResourceOptions
    ) {
        this.originChecker = originChecker;
        this.logger = logger;
        this.window = config.window;
    }

    load(src: string, request?: AbortController, policy?: ImagePolicy): Promise<HTMLImageElement | undefined> {
        const timeoutMs = this.options.imageTimeout ?? DEFAULT_IMAGE_TIMEOUT_MS;
        const controller = request ?? (timeoutMs > 0 ? new AbortController() : undefined);
        const result = this.loadImage(src, controller?.signal, policy);
        if (timeoutMs <= 0) return result;

        let timer: ReturnType<typeof setTimeout>;
        const timeout = new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
                reject(new Error(`Timed out (${timeoutMs}ms) loading image`));
                controller?.abort();
            }, timeoutMs);
        });
        return Promise.race([result, timeout]).finally(() => clearTimeout(timer));
    }

    private async loadImage(
        key: string,
        signal?: AbortSignal,
        policy?: ImagePolicy
    ): Promise<HTMLImageElement | undefined> {
        const inline = isInlineImage(key);
        const blob = isBlobImage(key);
        // Stop waiting at the external promise itself. Racing the entire
        // loader leaves this async frame (including the render's callbacks)
        // attached to a custom check that may never settle.
        const { originChecker } = this;
        const isSameOrigin =
            typeof this.options.customIsSameOrigin === 'function'
                ? await waitForResult(
                      this.options.customIsSameOrigin(key, (src) => originChecker.isSameOrigin(src)),
                      signal
                  )
                : !inline && originChecker.isSameOrigin(key);
        throwIfAborted(signal);

        // With allowTaint disabled (the default), a cross-origin image is safe to
        // draw only when the server sends CORS headers. Instead of skipping such
        // images outright, still ATTEMPT a CORS load: it succeeds for CORS-enabled
        // hosts (CDNs, avatar services, picsum, ...) and fails cleanly for hosts
        // without CORS headers, where the image is skipped exactly as before
        // (issue #229). An explicit proxy takes precedence so existing setups
        // that rely on proxying keep working.
        const remote = !isSameOrigin && !inline && !blob;
        const hasProxy = typeof this.options.proxy === 'string' && this.options.proxy.length > 0;
        const canAttemptCors = !this.options.allowTaint && !hasProxy;
        const useCORS = remote && (this.options.useCORS || canAttemptCors);
        const useProxy = remote && hasProxy && !useCORS;

        const src = useProxy ? await proxyImage(key, this.options, signal) : key;
        throwIfAborted(signal);
        this.logger.debug(`Added image ${key.substring(0, RESOURCE_KEY_LOG_LENGTH)}`);

        // Allocate the image in the configured window's realm when available
        // so multi-window captures do not depend on the global constructor.
        const imageConstructor = (this.window as Window & { Image?: typeof Image }).Image ?? Image;

        const img = new imageConstructor();
        // The configured window can supply its own Image constructor. Check
        // the actual request before assigning src, never a global test image.
        if (useCORS) {
            if (!('crossOrigin' in img)) return;
            img.crossOrigin = 'anonymous';
            if (img.crossOrigin !== 'anonymous') return;
        }
        let cancel: (() => void) | undefined;
        let stopDecoding: (() => void) | undefined;
        try {
            return await new Promise<HTMLImageElement>((resolve, reject) => {
                cancel = () => {
                    img.removeAttribute?.('src');
                    reject(new DOMException('The image load was aborted.', 'AbortError'));
                };
                signal?.addEventListener('abort', cancel, { once: true });
                let decoding = false;
                const ready = () => {
                    if (decoding) return;
                    // WebKit can fire load with non-zero dimensions before the
                    // bitmap is drawable. Both cached and fresh images must
                    // wait for decoding, even if load races the initial check.
                    decoding = true;
                    const finish = (ok: boolean) => {
                        if (ok) resolve(img);
                        else reject(new Error(`Failed to decode image ${src.substring(0, RESOURCE_KEY_LOG_LENGTH)}`));
                    };
                    Promise.resolve()
                        .then(() => {
                            if (!signal?.aborted) stopDecoding = observeSettlement(img.decode(), finish);
                        })
                        .catch(() => finish(false));
                };
                img.onload = ready;
                img.onerror = reject;
                // Apply attributes before src can start a request. A proxy
                // owns its fetch. Never request additional credentials or
                // change how remote images are routed.
                if (!useProxy && policy?.referrerPolicy) img.referrerPolicy = policy.referrerPolicy;
                if (isInlineBase64Image(src) || (!remote && policy?.anonymous)) {
                    img.crossOrigin = 'anonymous';
                }
                img.src = src;
                if (img.complete) ready();
            });
        } finally {
            stopDecoding?.();
            img.onload = img.onerror = null;
            if (cancel) signal?.removeEventListener('abort', cancel);
        }
    }
}

export const proxyImage = (
    src: string,
    options: Pick<ResourceOptions, 'imageTimeout' | 'proxy'>,
    signal?: AbortSignal
): Promise<string> => {
    const proxy = options.proxy?.replace(/#.*$/, '');
    if (!proxy) throw new Error('No proxy defined');
    const key = src.substring(0, RESOURCE_KEY_LOG_LENGTH);

    const response = new Promise<Blob>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        const abort = () => xhr.abort();
        xhr.onloadend = () => signal?.removeEventListener('abort', abort);
        xhr.onabort = () => reject(new DOMException('The proxy request was aborted.', 'AbortError'));
        xhr.onload = () => {
            if (xhr.status === 200) resolve(xhr.response as Blob);
            else reject(`Failed to proxy resource ${key} with status code ${xhr.status}`);
        };
        xhr.onerror = reject;
        const queryString = proxy.includes('?') ? '&' : '?';
        // The responseType query parameter is part of the proxy server
        // contract (tests/proxy.cjs and the upstream html2canvas proxy).
        xhr.open('GET', `${proxy}${queryString}url=${encodeURIComponent(src)}&responseType=blob`);
        xhr.responseType = 'blob';
        if (options.imageTimeout) {
            const timeout = options.imageTimeout;
            xhr.timeout = timeout;
            xhr.ontimeout = () => reject(`Timed out (${timeout}ms) proxying ${key}`);
        }
        xhr.send();
        signal?.addEventListener('abort', abort, { once: true });
    });

    // A missing or invalid blob can throw synchronously during reading.
    // Run that step in a promise so the cache observes the failure too.
    return response.then(
        (blob) =>
            new Promise<string>((resolve, reject) => {
                throwIfAborted(signal);
                const reader = new FileReader();
                const abort = () => reader.abort();
                reader.onloadend = () => signal?.removeEventListener('abort', abort);
                reader.onabort = () => reject(new DOMException('The proxy response was aborted.', 'AbortError'));
                reader.onload = () => resolve(reader.result as string);
                reader.onerror = () => reject(reader.error);
                reader.readAsDataURL(blob);
                signal?.addEventListener('abort', abort, { once: true });
            })
    );
};

const INLINE_SVG = /^data:image\/svg\+xml/i;
const INLINE_BASE64 = /^data:image\/[^,]*;base64,/i;
const INLINE_IMG = /^data:image\//i;

const isInlineImage = (src: string): boolean => INLINE_IMG.test(src);
const isInlineBase64Image = (src: string): boolean => INLINE_BASE64.test(src);
const isBlobImage = (src: string): boolean => /^blob:/i.test(src);

export const isSVG = (src: string): boolean =>
    INLINE_SVG.test(src) || (!isInlineImage(src) && /^[^?#]*\.svg(?:[?#]|$)/i.test(src));
