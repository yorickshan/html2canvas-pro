# Configuration Options

This document outlines all available configuration options for html2canvas-pro. These options allow you to customize the rendering behavior, image handling, and output of the canvas.

## Basic Configuration

| Option Name | Default | Description | Example |
| ----------- | :-----: | ----------- | ------- |
| allowTaint | `false` | Whether to allow cross-origin images to taint the canvas | `true` |
| backgroundColor | `#ffffff` | Canvas background color, if none is specified in DOM. Set `null` for transparent | `"rgba(0,0,0,0.5)"` |
| canvas | `null` | Existing `canvas` element to use as a base for drawing on | `document.createElement('canvas')` |
| logging | `true` | Enable logging for debug purposes | `false` |
| removeContainer | `true` | Whether to cleanup the cloned DOM elements html2canvas-pro creates temporarily | `false` |
| scale | `window.devicePixelRatio` | The scale to use for rendering. Controls the canvas internal resolution. Defaults to the browser's device pixel ratio (usually `1` or `2`). Higher values produce sharper images but larger file sizes | `2` or `1` |
| width | `Element` width | The **CSS display width** of the canvas. The actual canvas pixel width will be `width × scale`. See [Canvas Dimensions](#canvas-dimensions) below | `1200` |
| height | `Element` height | The **CSS display height** of the canvas. The actual canvas pixel height will be `height × scale`. See [Canvas Dimensions](#canvas-dimensions) below | `800` |

Both renderers parse `backgroundColor` directly. For instance,
`backgroundColor: 'color(srgb 20% 60% 40% / 50%)'` paints translucent
green behind the element. Use a self-contained value here. Variables
such as `var(--page)` need a CSS declaration on a DOM element to resolve.

### Canvas Dimensions

⚠️ **Important**: Understanding how `width`, `height`, and `scale` work together:

- **Canvas Display Size** = `width` × `height` (CSS pixels, how it appears on screen)
- **Canvas Internal Resolution** = `(width × scale)` × `(height × scale)` (actual pixels stored in canvas)

**Example:**
```javascript
// This configuration:
html2canvas(element, {
    width: 1920,
    height: 1080
});

// On a device with devicePixelRatio = 2 (e.g., Retina display):
// Will produce a canvas with:
// - Display size: 1920px × 1080px
// - Internal resolution: 3840px × 2160px (1920×2, 1080×2)
// - Canvas attributes: width="3840" height="2160"
// - Canvas style: width: 1920px; height: 1080px;
```

**To get exact pixel dimensions:**
```javascript
// If you want the canvas to be EXACTLY 1920×1080 pixels:
html2canvas(element, {
    width: 1920,
    height: 1080,
    scale: 1  // Set scale to 1 for exact dimensions
});

// This will produce:
// - Display size: 1920px × 1080px  
// - Internal resolution: 1920px × 1080px
// - Canvas attributes: width="1920" height="1080"
```

**Why does `scale` default to `devicePixelRatio`?**

This produces high-quality images on high-DPI screens (like Retina displays). If you don't need the extra quality or want to control the exact output dimensions, set `scale: 1`.

## Image Handling

Options that control how images are processed and loaded.

| Option Name | Default | Description | Example |
| ----------- | :-----: | ----------- | ------- |
| customIsSameOrigin | `null` | Custom function to determine if an image URL is same-origin. Accepts two parameters: `(src: string, oldFn: (src: string) => boolean) => boolean \| Promise<boolean>` where `src` is the image URL and `oldFn` is the default same-origin check function | See examples below |
| imageSmoothing | `true` | Whether to apply smoothing to images. Set to `false` for pixel-perfect rendering of pixel art, sprites, and low-res images. Also respects CSS `image-rendering` property | `false` |
| imageSmoothingQuality | browser default | Quality level for image smoothing when `imageSmoothing` is enabled: `'low'`, `'medium'`, or `'high'`. Higher quality may be slower for large images. See [browser support and fallbacks](./features#image-smoothing-control) | `'high'` |
| imageTimeout | `15000` | Image load deadline in milliseconds, including the origin check, proxy transfer and decoding. Set `0` to disable it | `30000` |
| maxCacheSize | `100` | Positive integer limiting idle image entries. Active captures also keep their queued and in-use images until painting finishes. Values above `10000` trigger a warning | `500` |
| proxy | `null` | Optional [proxy](./proxy) for cross-origin images. With the default `allowTaint: false`, the library tries CORS when no proxy is configured | `"https://proxy.example.com/"` |
| useCORS | `false` | Prefer CORS over a configured proxy when supported | `true` |

### Resource lifetime

The default renderer deduplicates image URLs within a capture. A successful
load is ready for drawing after decoding. An image timeout stops the pending
load, including a proxy request. Aborting a capture stops that capture's
queue and releases pending downloads. When two captures share an image,
its request continues until the last consumer cancels or the image settles.

The clone copies the current pixels of an in-scope canvas without requesting
a context from the original. Set `removeContainer: false` to retain the
temporary iframe and its cloned bitmaps for inspection. Remove the iframe
when finished. For a series of captures, keep the default cleanup and drop
references to output canvases once you no longer need them.

With `foreignObjectRendering: true`, the SVG can embed already loaded
same-origin bitmap images. This takes additional encoding time and
memory. The renderer reads the cloned image after `onclone`. If you
change an image there, await its `decode()` before returning. This step
uses the browser's existing pixels and does not request a proxy or
invoke the image loader's `customIsSameOrigin` hook. Use the default
renderer when your capture needs those loading options.

## Rendering Control

The default validator checks the output size after measuring the element and applying `scale` (the device pixel ratio by default). It rejects results above 32,767 pixels per side or 268,435,456 pixels in total. Crop and scroll offsets must be finite. Viewport dimensions must also be positive. Devices can impose lower limits. Reduce the scale or capture smaller regions if a bitmap is too large.

When supplying `canvas`, allocate its backing dimensions before capture. Both renderers restore the caller’s drawing state. They preserve pixels outside the area they paint.

| Option Name | Default | Description | Example |
| ----------- | :-----: | ----------- | ------- |
| foreignObjectRendering | `false` | **Experimental.** Use the SVG foreignObject pipeline instead of the default Canvas 2D renderer. The browser paints the serialized SVG. Cancellation stops the wait for the image. Use this mode for legacy Safari workarounds | `true` |
| ignoreElements | `(element) => false` | Predicate function which removes the matching elements from the render | `(el) => el.classList.contains('no-capture')` |
| iframeContainer | `null` | Custom parent node for the temporary iframe container. Useful for Shadow DOM scenarios. If not provided, will auto-detect Shadow Root or use `document.body` | `document.querySelector('#my-shadow-host').shadowRoot` |
| onclone | `null` | Modify the cloned document before measurement. The renderer waits for stylesheets, images and fonts first, subject to resource timeouts. It also awaits a promise returned by the callback | `(doc) => doc.querySelector('.date').textContent = new Date().toISOString()` |
| x | `Element` x-offset | Crop canvas x-coordinate | `10` |
| y | `Element` y-offset | Crop canvas y-coordinate | `20` |
| scrollX | `Element` scrollX | The x-scroll position to use when rendering element (for example if the Element uses `position: fixed`) | `0` |
| scrollY | `Element` scrollY | The y-scroll position to use when rendering element (for example if the Element uses `position: fixed`) | `100` |
| textOverflow | `'auto'` | How single-line text with `text-overflow: ellipsis` is drawn when it overflows: `'auto'` draws the ellipsis, `'clip'` cuts the text at the element's edge without one. Does not affect `-webkit-line-clamp` | `'clip'` |
| windowWidth | `Window.innerWidth` | Window width to use when rendering `Element`, which may affect things like Media queries | `1920` |
| windowHeight | `Window.innerHeight` | Window height to use when rendering `Element`, which may affect things like Media queries | `1080` |

## Element Exclusion

Exclude sensitive content before capture. A password mask or
`-webkit-text-security` changes the displayed glyphs. Values, attributes
and other text can still be present in the DOM, a retained clone or a
serialized SVG. The experimental `foreignObjectRendering` path reflects
current form values, selection and checked state on temporary copies
before serialization. Use `ignoreElements` or `data-html2canvas-ignore`
on sensitive descendants, including any duplicate labels and values.

If you wish to exclude certain `Element`s from getting rendered, you can add a `data-html2canvas-ignore` attribute to those elements and html2canvas-pro will exclude them from the rendering.

```html
<div>
  This will be rendered
  <div data-html2canvas-ignore>This will NOT be rendered</div>
</div>
```

## Advanced Options

| Option Name | Default | Description | Example |
| ----------- | :-----: | ----------- | ------- |
| cspNonce | `null` | Content-Security-Policy nonce for inline styles | `document.querySelector("script[nonce]").nonce` |
| normalizeDom | `true` | Normalize the cloned DOM before capture (disable animations, replace active transforms with identity values while measuring). Set to `false` to skip normalization in the clone | `false` |
| skipValidation | `false` | Skip the built-in input validation (not recommended) | `true` |
| enablePerformanceMonitoring | `false` | Enable performance metrics collection and log a timing summary. Defaults to the `logging` option value when not specified | `true` |
| signal | `null` | `AbortSignal` to cancel an in-progress render | `new AbortController().signal` |
| validator | `default` | Custom `Validator` instance for input validation | `createStrictValidator(['proxy.example.com'])` |

Use the nonce issued by your server for the current page. The validator expects at least 16 characters. Import `createStrictValidator` from `html2canvas-pro` to restrict proxy endpoints. The proxy server must separately validate each image destination.

### Error Handling & Cancellation

Use `onError` to observe failed resources and `signal` to cancel an in-progress render:

```javascript
const controller = new AbortController();

const capture = html2canvas(element, {
    useCORS: true,
    signal: controller.signal,
    onError: (error) => console.warn('Resource failed', error)
});

// Call controller.abort() from your cancel button.
try {
    document.body.appendChild(await capture);
} catch (error) {
    if (error.name !== 'AbortError') throw error;
}
```

Image and proxy loads report a failure once per resource in each capture. A later capture using a shared cache can retry failed URLs. Unreadable iframe content also triggers `onError`. Rendering continues after these notifications. Font loading is awaited separately and individual font failures do not trigger the callback. Aborting stops the wait for clone readiness, images, fonts or an asynchronous `onclone` callback. Pass the same signal to your own asynchronous work to stop it too.

The clone waits up to ten seconds in total for eager same-origin HTTP(S) iframes and `srcdoc` frames inside the target. This wait runs alongside image and stylesheet loading and ends early on cancellation. A stalled frame can delay the capture and may still be incomplete at the deadline. The deadline is independent of `imageTimeout`. Lazy frames, sandboxed frames with opaque origins and cross-origin frames keep the short grace period. Access to frame content follows the browser's same-origin policy.

If `onclone` applies a new font, the renderer waits for fonts requested by the updated layout.

For Canvas captures, normalization also lays out `content-visibility: auto`
sections before measuring the target. The renderer restores their inline
styles when it finishes, including when you keep the clone. With
`normalizeDom: false` the browser can use placeholder sizes for offscreen
sections. Set an inline style in `onclone` if you introduce a new auto
section there and its size affects the capture.
Await any stylesheet you load asynchronously in the callback. The default Canvas renderer
can draw a font registered only in the clone. A supplied `canvas` stays in its own document,
so make that font available there too. For `foreignObjectRendering`, the browser must be
able to resolve the font in the serialized SVG. Use an abort signal to limit the capture
time, including font loads. The `imageTimeout` option applies to images.

For a live preview, create a separate controller for each refresh and
ignore results that have been superseded. The
[preview example](https://github.com/yorickshan/html2canvas-pro/blob/main/examples/capture-preview.ts)
also cancels the current capture when the preview is removed.

When you supply a `canvas`, the renderer restores its drawing state even
if a draw fails. Pixels already painted can remain on that canvas.

### Progress Callback

Subscribe to pipeline milestones with `onProgress`:

```javascript
import html2canvas from 'html2canvas-pro';

html2canvas(element, {
    onProgress: (phase, progress) => {
        console.log(`${phase}: ${progress}%`);
        // clone 10 → clone 30 → parse 50 →
        // preload 50…60 (up to ten parallel loads) →
        // layout 60 → render 90 → render 100
    }
});
```

`phase` is one of `'clone'`, `'parse'`, `'preload'`, `'layout'` or `'render'`.
`progress` is a coarse 0–100 estimate. With images to preload, the default
renderer reports progress at the start, every ten settled URLs and the end
of the queue. Each freed slot can start another image immediately. A failed
callback is logged and the capture continues.

### CSP Nonce

Pass the CSP nonce via the `cspNonce` option:

```javascript
import html2canvas from 'html2canvas-pro';

html2canvas(element, {
    cspNonce: document.querySelector('meta[name="csp-nonce"]').content
});
```

> **Removed:** `html2canvas.setCspNonce(nonce)` has been removed since 2.1.0. Use the `cspNonce` option passed to `html2canvas` instead.

## Custom isSameOrigin Usage

The `customIsSameOrigin` option allows you to override the default same-origin detection logic, which is particularly useful in the following scenarios:

1. **Handling redirects**: When an image URL from your domain redirects to an external domain
2. **CDN configurations**: When your content is served from multiple domains or CDNs
3. **Force CORS mode**: When you want to force all images to use CORS regardless of origin

### Basic Usage

```typescript
html2canvas(element, {
    useCORS: true,
    customIsSameOrigin: (src, oldFn) => {
        // If old logic thinks it's not same origin, certainly it's not
        if (!oldFn(src)) {
            return false;
        }
        // Otherwise, we need to check if it's a redirect url
        const targetUrl = new URL(src);
        const pathname = targetUrl.pathname;
        // You can replace it with any logic you want. Including but not limited to: using regular expressions, using asynchronous validation logic
        // Here we simply suppose your biz url starts with /some-redirect-prefix and treat it as a redirect url just for example
        return !pathname.startsWith('/some-redirect-prefix');
    },
    // any other options...
});
```

### Async Validation

The function can also return a Promise for asynchronous validation:

```typescript
html2canvas(element, {
    useCORS: true,
    customIsSameOrigin: async (src, oldFn) => {
        // You could check against an API that knows which URLs will redirect
        const response = await fetch('/api/check-redirect?url=' + encodeURIComponent(src));
        const data = await response.json();
        return !data.willRedirect;
    },
    // any other options...
});
```

### Force All Images to Use CORS

To force all images to use CORS:

```typescript
html2canvas(element, {
    useCORS: true,
    customIsSameOrigin: (src, oldFn) => false, // Always report as not same origin
    // any other options...
});
```

## Shadow DOM Support

The renderer copies open shadow roots, including those attached to ordinary
HTML elements. A slot uses its assigned nodes in display order and shows
fallback content when it has no assignments. The clone keeps the slot's
styles and preserves named and manual assignment. Closed roots are inaccessible.

For the Canvas renderer, constructable stylesheets from `adoptedStyleSheets`
are copied into the relevant document or shadow root when computed styles
are not already inlined. With `foreignObjectRendering`, the renderer
materializes the composed content temporarily for SVG serialization.
An `onclone` callback can still query the open shadow root.

The `iframeContainer` option selects where the temporary capture iframe
is mounted. To capture a component including all its visible content,
pass the host element to `html2canvas`. You can also select a specific
element inside the shadow tree.

If no custom mount or shadow root is supplied and the body is missing or
has `display: none`, the frame is attached to the document element so the
browser can lay out the clone. With `removeContainer: false`, look for the
retained frame there as well.

### Automatic Detection

By default, html2canvas-pro will automatically detect if the target element is inside a Shadow Root and use it as the iframe container:

```javascript
// Element inside Shadow DOM
const shadowHost = document.querySelector('#my-web-component');
const shadowRoot = shadowHost.shadowRoot;
const elementInShadow = shadowRoot.querySelector('.content');

// Auto-detection: iframe will be created inside the Shadow Root
html2canvas(elementInShadow).then(canvas => {
    document.body.appendChild(canvas);
});
```

### Manual Configuration

You can also explicitly specify the iframe container:

```javascript
const shadowHost = document.querySelector('#my-web-component');
const shadowRoot = shadowHost.shadowRoot;
const elementInShadow = shadowRoot.querySelector('.content');

html2canvas(elementInShadow, {
    iframeContainer: shadowRoot  // Explicitly use Shadow Root
}).then(canvas => {
    document.body.appendChild(canvas);
});
```

### Use Cases

1. **Web Components with Shadow DOM**: When capturing custom elements that use Shadow DOM
2. **Scoped Styles**: When the element has styles defined in `<style>` tags within the Shadow Root
3. **Slot Content**: When rendering slotted content that depends on Shadow DOM styles

## Complete Example

Here's a complete example using multiple configuration options:

```typescript
html2canvas(document.getElementById('capture'), {
    scale: 2, // 2x scale for higher resolution
    useCORS: true,
    backgroundColor: '#f5f5f5',
    logging: false,
    imageTimeout: 30000,
    ignoreElements: (element) => {
        return element.classList.contains('do-not-capture');
    },
    onclone: (clonedDoc) => {
        // Modify the cloned document before rendering
        const timestamp = clonedDoc.getElementById('timestamp');
        if (timestamp) {
            timestamp.textContent = new Date().toLocaleString();
        }
    }
}).then(canvas => {
    // Use the resulting canvas
    document.body.appendChild(canvas);
    
    // Or convert to image
    const image = canvas.toDataURL('image/png');
    // Do something with the image...
});
```

## Backward Compatibility

html2canvas-pro keeps existing usage working where possible:

- **Element input**: In addition to real `HTMLElement` instances, any object with `ownerDocument` and `ownerDocument.defaultView` is accepted (e.g. element-like mocks or cross-realm references). Validation still requires the element to be attached to a document and window.
- **Numeric options**: Options that expect numbers (`scale`, `width`, `height`, `imageTimeout`, `maxCacheSize`, `x`, `y`, `windowWidth`, `windowHeight`, `scrollX`, `scrollY`) accept string numbers and are coerced before validation.
- **Minimal window**: If the element’s `defaultView` does not provide `innerWidth`, `innerHeight`, `pageXOffset`, or `pageYOffset`, sensible defaults (e.g. 800×600, scroll 0) are used.
- **Runtime config**: `html2canvas.setCspNonce(nonce)` and the global `setDefaultConfig` / `getDefaultConfig` functions were removed in v2.1.0. Pass `cspNonce` via the Options object and create a `Html2CanvasConfig` instance per call instead.
- **DOM normalization**: The default remains `normalizeDom: true` (disable animations / reset transforms during capture). Set `normalizeDom: false` only if you need to preserve the original DOM state.
