/**
 * Shared numeric constants used across html2canvas-pro.
 * Centralising magic numbers for maintainability.
 */

/** Maximum entries in the CSS parse cache per descriptor (LRU). */
export const PARSE_CACHE_MAX_PER_DESCRIPTOR = 200;

/** Maximum cached background-image patterns per render session (LRU). */
export const PATTERN_CACHE_MAX = 50;

/** Backing store limits for compositing, repeating tiles and expanded SVG viewports. */
export const MAX_SURFACE_PIXELS = 16 * 1024 * 1024;
export const MAX_SURFACE_SIDE = 8192;

// A full cache should retain at most one surface budget of tile pixels.
export const MAX_CACHED_TILE_PIXELS = MAX_SURFACE_PIXELS / PATTERN_CACHE_MAX;

/** Larger WebKit Skia outputs benefit from retaining acceleration. */
export const WEBKIT_CPU_PIXELS = 256 * 256;

/** Maximum size of the image-resource cache (entries). */
export const DEFAULT_IMAGE_CACHE_SIZE = 100;

/** Maximum allowed image-resource cache size. */
export const MAX_IMAGE_CACHE_SIZE = 10_000;

/** Default image-load timeout in milliseconds. */
export const DEFAULT_IMAGE_TIMEOUT_MS = 15_000;

/** Z-axis mask offset used during box-shadow rendering. */
export const SHADOW_MASK_OFFSET = 10_000;

/** Polling interval (ms) when waiting for the cloned iframe to become ready. */
export const IFRAME_READY_POLL_MS = 50;

/** Polling interval (ms) when waiting for clone stylesheets to apply. */
export const STYLESHEET_READY_POLL_MS = 50;

/**
 * Total time (ms) to wait for the cloned iframe document to become ready
 * after its load event. A missed deadline resolves with a warning (the
 * capture continues with a possibly incomplete document).
 */
export const CLONE_READY_TIMEOUT_MS = 30_000;

/**
 * Total time (ms) to wait for the clone's external stylesheets (link and
 * @import chains) to apply. Shorter than the document readiness window: a
 * stylesheet that needs longer usually means a hung CDN, and rendering with
 * a 10s-old layout beats blocking the capture for 30s. A missed deadline
 * resolves with a warning (the capture continues with a possibly unstyled
 * clone).
 */
export const STYLESHEET_READY_TIMEOUT_MS = 10_000;

/**
 * Hard ceiling (ms) for the cloned iframe's load event itself. If the event
 * never fires, the mount is rejected instead of hanging forever.
 */
export const IFRAME_LOAD_WATCHDOG_MS = 60_000;

/** Maximum characters logged for image/resource keys. */
export const RESOURCE_KEY_LOG_LENGTH = 256;
