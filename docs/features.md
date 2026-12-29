# Features

Below is a list of all the supported CSS properties and values.

> Eligible groups apply the standard filter functions to the assembled subtree in declaration order, then apply layer opacity once. See [CSS filters and layer opacity](./filter-support.md) for the native Canvas and SVG backends, raster limits and direct drawing fallback.

 - accent-color (checked radio buttons, checked or indeterminate checkboxes and range controls where the browser uses an accent)
 - appearance (custom checkbox and radio boxes with `none`)
 - background
   - background-attachment (`scroll`, `fixed` and `local` on element backgrounds)
   - background-clip (incl. `text`)
   - background-blend-mode
   - background-color
   - background-image
       - url()
       - linear-gradient()
       - repeating-linear-gradient()
       - radial-gradient()
       - repeating-radial-gradient()
       - conic-gradient()
       - repeating-conic-gradient()
   - background-origin
   - background-position
   - background-repeat (including `space`, `round` and mixed axes)
   - background-size
 - border
   - border-color
   - border-image
     - border-image-source
     - border-image-slice
     - border-image-width
     - border-image-outset
     - border-image-repeat
   - border-radius, including mixed percentages and lengths such as `calc(25% - 4px)`
   - border-style (solid, dashed, dotted, double, inset, outset, groove and ridge)
   - border-width
 - backdrop-filter (**Blurs the already-painted backdrop** — same filter chains as the filter surface path; see [Backdrop filters](#backdrop-filter-support))
 - bottom
 - box-decoration-break (**Parsed only** — no visual effect in single-element rendering)
 - box-shadow
 - box-sizing
 - clip (legacy `rect()` on absolutely or fixed positioned boxes)
 - clip-path
   - `inset()`
   - `rect()`
   - `xywh()`
   - `circle()`
   - `ellipse()`
   - `polygon()`
   - `path()`
 - content
 - content-visibility (Canvas keeps the box and skips hidden contents where the browser applies containment)
 - counter-increment
 - counter-reset
 - counter-set
 - color
 - direction
 - display (including inherited text styles and box suppression for `display: contents`)
 - filter ([surface-compositing scope and fallback behavior](./filter-support.md))
   - blur()
   - brightness()
   - contrast()
   - drop-shadow()
   - grayscale()
   - hue-rotate()
   - invert()
   - opacity()
   - saturate()
   - sepia()
 - flex
 - float
 - font
   - font-family
   - font-size
   - font-style
   - font-variant
   - font-variant-ligatures (**Parsed only** — Canvas renders via browser font engine)
   - font-weight
 - height
 - image-rendering (`auto`, `pixelated`, `crisp-edges`, `smooth`)
 - image-set() (backgrounds, masks and list markers, with density-aware sizing)
 - isolation (eligible groups isolate the backdrop used by blended descendants)
 - left
 - letter-spacing
 - line-break
 - line-height
 - list-style
    - list-style-image (intrinsic image sizes and gradients)
    - list-style-position (horizontal inside and outside markers in both directions)
    - list-style-type (including `lower-latin`, `upper-latin`, `lower-greek`,
      `ethiopic-numeric`, `malayalam`, `disclosure-open`, `disclosure-closed`,
      `cjk-decimal`, Chinese, Japanese and
      Korean styles for markers, `counter()` and `counters()`)
    - For `disclosure-open` and `disclosure-closed`, the renderer reads
      `::marker` color and literal strings, including the empty string, when
      the browser paints them. Centered and end-aligned inside markers
      follow the first line of a single horizontal text node, including
      bidirectional runs and nonbreaking spaces. Other custom marker
      content and fonts have limited support.
      Shapes and first-line alignment are approximations,
      especially for mixed fonts, vertical writing and nested inline elements.
 - margin
 - mask-image / mask-position / mask-repeat / mask-size / mask-mode / mask-composite / mask-clip / mask-origin (see [Mask support](#mask-support))
 - mix-blend-mode (including `plus-lighter` for additive compositing)
 - max-height
 - max-width
 - min-height
 - min-width
 - object-fit
 - object-position
 - opacity
 - overflow (including single-axis `clip visible` and `visible clip`)
 - overflow-wrap
 - outline / outline-offset / outline-color / outline-style / outline-width
 - padding
 - paint-order
 - position
 - quotes
 - right
 - rotate (**Limited support**)
 - text-align
 - text-decoration
   - text-decoration-color
   - text-decoration-line
   - text-decoration-style (`solid`, `double`, `dotted`, `dashed`, `wavy`)
   - text-decoration-thickness (lengths, percentages and `calc()` relative to the font size)
   - text-underline-offset (including negative lengths and percentages)
   - text-underline-position (`under` and `from-font`, plus `left` and `right` in vertical text)
   - Font-specific positions and `from-font` thickness are approximations. Canvas
     does not expose per-font underline and strikeout metrics. Ink skipping is unsupported.
 - text-emphasis / text-emphasis-style / text-emphasis-color / text-emphasis-position (**Horizontal text**; see [Text emphasis](#text-emphasis-support))
 - text-overflow
 - text-shadow
 - text-transform
 - top
 - transform (**Limited support**)
 - transform-origin
 - visibility
 - white-space
 - width
 - contain (`paint`, `strict` and `content` isolate stacking and clip descendants at the padding edge. `layout` isolates stacking without adding a clip.)
 - will-change (paint hints can create a stacking context. Hints such as
   `transform` and `filter` also establish a containing block for positioned
   descendants. An `opacity` hint alone leaves fixed children on the viewport.)
 - webkit-line-clamp
 - webkit-box-reflect (**Non-standard** — see [Box reflection](#-webkit-box-reflect-support))
 - webkit-text-fill-color (**Fill override** — falls back to `color` for `currentcolor`)
 - webkit-text-stroke
 - word-break
 - word-spacing
 - word-wrap
 - writing-mode
 - z-index
 - zoom

## Recent rendering changes

Generated text can use `counter(list-item)` and `counters(list-item, ".")`
with nested lists, `ol[start]`, `ol[reversed]` and `li[value]`. The renderer
resolves numbers in document order, including transparent items. A list
item with `display: none` does not advance the counter. Browsers can differ
when an author reset replaces a built-in one. In Blink, the first paint
can also differ from a later layout. Where the initial number cannot be
measured unambiguously, the renderer uses normal list numbering.

For example, the following CSS displays the nested numbering directly
in the generated text. It works without maintaining a second CSS counter.

```css
ol.outline, ol.outline ol { list-style: none }
ol.outline li::before { content: counters(list-item, ".") " " }
```

For closed `<details>`, Canvas rendering follows the visibility of the
content slot and the first direct `<summary>`. On early WebKit, the
default disclosure triangle can have slightly different edge pixels.
The renderer leaves the legacy marker out when it cannot rule out
author styles that hide it.

In Canvas mode, visible `object` and `embed` elements with successfully
loaded inline raster data URLs use the image painter. External object
documents, plug-ins and embedded SVG documents are outside this path.

The color parser accepts percentage channels in `color()`, `lab()`,
`lch()`, `oklab()` and `oklch()`. Relative `color()` supports named,
hex, RGB, HSL, Lab and LCH origins (including their OK variants).
For example, `color(from #33669980 srgb calc(r * 2) g b)` doubles the
red channel and keeps the original alpha. The output is sRGB.

Gradients support calculated stop positions, transition hints and the
interpolation spaces supported by `color-mix()`. The renderer approximates
nonlinear transitions with a bounded set of samples. Colors outside sRGB
and very short repeating patterns can differ from the browser.

A wide repeating ellipse in WebKit can end in a solid color before
reaching the corners. The renderer follows that behavior for gradients
centered inside the tile without transition hints. Gradients with hints
or with a center outside the tile can still differ.

Degenerate radial gradients depend on the browser. At zero radius,
Blink can paint a repeating gradient with the average color of one
cycle. Percentage stops retain their relative positions, but lengths
collapse to zero. A zero-length cycle uses the final color. In WebKit,
an ellipse with either radius at zero can be transparent, black or
filled with the last color. The result depends on the graphics backend,
tiling and mask mode. Avoid zero radii when the same output is required
across browsers.

Legacy `-webkit-gradient()` includes linear endpoints and two-circle
radial geometry. Use standard gradients for new content. Browsers can
serialize distinct prefixed angles identically, and some render visible
bands at low resolutions.

For `image-set()`, the renderer filters candidates by their `type()` hints
before selecting the smallest resolution at or above the device pixel ratio,
or the highest available resolution if all are lower. A 200-pixel bitmap
marked `2x` has a natural width of 100 CSS
pixels. The renderer follows Blink's intrinsic sizing for SVG candidates.
WebKit can use either density-adjusted or decoded sizes for list markers.
The renderer checks the browser's marker layout on first use. It identifies SVG via the
data URL media type or `.svg` path. Only the selected URL goes to the image
cache. Put fallback formats after preferred formats of the same density,
for example `image-set(url(photo.avif) type("image/avif"), url(photo.jpg))`.
A supported hint cannot guarantee that the file itself decodes.

For small static SVG backgrounds in data URLs, the Canvas renderer uses
the root `width`, `height` and `viewBox` to resolve automatic dimensions.
For example, a square viewBox without a fixed size covers 40 × 40 CSS
pixels in a 100 × 40 box with `background-size: auto` and no repetition.
Percentage dimensions can change the drawing's internal coordinates.
External URLs, SVGs with embedded stylesheets, animations or nested
images, and data URLs longer than 65,536 characters use the browser's
decoded image dimensions. These can include a default viewport.

Responsive `<img>` elements keep `srcset` and `sizes` in the
clone. The renderer accounts for the selected source density and the
browser's sizing rules for `none` and `scale-down`. It fits the full image
before clipping to the content box. WebKit can round small SVG tiles
and fractional image clips differently between releases. A small local
image probe helps match those rules. If the browser blocks data images
or pixel readback, responsive sizes and edge coverage can differ.
A failed image with an explicit size
and no alternative text can retain its frame. Native broken-image icons
and fallback alt text may be missing.

Chromium can prefer a denser cached candidate in the clone. Making
a lazy image eager can also change the meaning of `sizes="auto"`.
When the selection inputs and dimensions still match, both renderers
can use the loaded same-origin bitmap. To replace a responsive image
in `onclone`, update the active `srcset` or `picture` source along with
the fallback `src` and wait for the replacement to load.

The experimental `foreignObjectRendering` path can embed the selected
bitmap of a loaded, same-origin HTTP(S) `img` or `picture`. A cross-origin
source, a redirect that makes the canvas unreadable, an external SVG or
an image over the [surface budget](./ARCHITECTURE.md) may be missing.
External CSS backgrounds and fonts may need to be inlined. Using the
default Canvas renderer avoids the SVG image's external resource limits.

Inline SVGs preserve shape styles and local `<use href="#id">` references,
including symbols in a separate SVG sprite in the same document. The
renderer copies referenced graphics into the serialized SVG image.
Responsive SVG dimensions are measured after `onclone`.

The renderer copies available video frames when the browser allows
readback. It uses the poster before a frame is ready or when playback
appears not to have started. The browser's internal poster state, media
controls and protected content are unavailable to the renderer.

The renderer uses the laid-out iframe content box, preserves full-resolution bitmaps at high scale, and supports direct captures of open shadow hosts. Flex and grid items respect CSS `order` and stacking levels. Descendants can override inherited `visibility: hidden`. See [configuration](./configuration) for cancellation and error handling.

## What's new in v2.5

- **`will-change` / `contain` stacking** — paint-isolating values of both properties now create stacking contexts, so elements ordered only by `will-change: transform` or `contain: paint` capture in the browser's z-order
- **Full standard filter chains** (v2.5.2) — any order and count of `blur()`, `brightness()`, `contrast()`, `grayscale()`, `hue-rotate()`, `invert()`, `opacity()`, `saturate()`, `sepia()` and `drop-shadow()` composited on the filter surface; `backdrop-filter` follows the same chain support (see [CSS filters and layer opacity](./filter-support.md))
- **`background-clip: text`** — gradient (and colour) backgrounds clipped to the glyphs, rendered on a device-pixel surface with text-shadow and `-webkit-text-stroke` interaction (see [background-clip: text support](#background-clip-text-support))
- **[CSS masking](#mask-support)** combines alpha and luminance layers on a dedicated surface.
- **`backdrop-filter`** — frosted-glass captures via backdrop capture and the filter surface pipeline (see [Backdrop-filter support](#backdrop-filter-support))
- **`conic-gradient()`, `repeating-radial-gradient()` and `repeating-conic-gradient()`** — completing the gradient family
- **`clip-path: rect()` / `xywh()`** — the newer basic shape functions
- **`text-emphasis`** — CJK emphasis marks (`filled`/`open` dot, circle, double-circle, triangle, sesame, or a custom string) in any colour, above or below the text
- **`-webkit-box-reflect`** — mirrored copies below/above/left/right with offset and gradient mask
- **`image-set()`** — the DPR-appropriate candidate is selected from the computed value
- **`border-image-width` / `border-image-outset`** — the border-image geometry family is complete

## What's new in v2.4.x

- **`accent-color`, `outline`, `-webkit-text-fill-color`, `isolation`** — form control colours, explicit outlines, gradient-text fill overrides, blend scoping
- **box-shadow fidelity** — correct blur/border-radius scaling, inset shadow masking, and shadows preserved through transformed ancestors ([2.4.4](https://github.com/yorickshan/html2canvas-pro/blob/main/CHANGELOG.md), [2.4.5](https://github.com/yorickshan/html2canvas-pro/blob/main/CHANGELOG.md))
- **filter surface compositing** — eligible layers composite `blur()`/`drop-shadow()` on a dedicated surface before layer `opacity` is applied; native canvas fast path with verified SVG fallback ([scope & limits](./filter-support.md))
- **CJK text** — CJK glyphs keep the alphabetic baseline when `letter-spacing` is set
- **textarea text wrapping** — `white-space` aware wrapping inside textareas
- **Cross-origin images** — the resource cache can load cross-origin images with CORS enabled
- **Shadow DOM** — open roots on HTML hosts, named and manual slots, fallback content and generated boxes
- **Fieldsets** — the first in-flow legend spans the top border. The renderer keeps the original fieldset bounds for clipping the legend separately from the scrolling contents

## Supported CSS properties

The following details apply to the Canvas 2D renderer.

 - **background-blend-mode** — Blend background layers in their own group
 - **border-image** — 9-slice border images with `stretch`, `repeat`, `round` and `space`
 - **box-decoration-break** — Parsed (`slice` / `clone`); no visual difference in single-element rendering
 - **box-shadow** — Multiple shadows, inset shadows and transformed silhouettes
 - **filter** — CSS filter functions: `blur()`, `brightness()`, `contrast()`, `drop-shadow()`, `grayscale()`, `hue-rotate()`, `invert()`, `opacity()`, `saturate()`, `sepia()`. Eligible layers composite full ordered chains of these functions on a dedicated surface before layer `opacity` (see [filter support](./filter-support.md) for eligibility and fallback behavior).
 - **font-variant-ligatures** — Parsed; Canvas text rendering is handled by the browser font engine
 - **object-position** — Controls alignment of replaced elements (images, canvas, SVG) within their content box
 - **repeating-linear-gradient()** — Repeating linear gradient backgrounds
 - **zoom** — Nested layout zoom is applied once per element. Captures inside a zoomed ancestor use `currentCSSZoom` where available.
 - **translate / scale / rotate** — CSS Transforms Level 2 individual transform properties, composed with `transform` in spec order (translate → rotate → scale → transform) around the shared `transform-origin`. A mixed offset like `translate: calc(50% - 6px) 4px` uses the element width for the horizontal percentage.
 - **color-mix()** — Interpolation in `srgb`, `srgb-linear`, `lab`, `oklab`, `lch`, `oklch`, `hsl`, `xyz`, `xyz-d50`, `xyz-d65` with alpha premultiplication and named hue methods; unsupported forms degrade to transparent. Modern browsers hand html2canvas-pro the already-resolved `color()`/`lab()`/`oklab()` computed value, so captures work there even without this parser

## Known unsupported CSS features

Some properties are parsed (so they appear in the supported list) but have no
rendering effect, and others are not supported at all. This section keeps the
honest boundary visible:

- **Background attachment limits** — Fixed layers use the frame viewport
  and local layers use element scroll offsets. Root canvas propagation,
  mobile visual viewports, visible scrollbar gutters and compositor-specific
  layer promotion can differ. Large patterns with multiple visible tiles
  remain subject to the tile raster limits.
- **3D transforms** — Canvas uses the 2D components of `matrix3d()`.
  It accounts for the stacking and positioning effects of `perspective`
  and `transform-style: preserve-3d` on transformable boxes. Perspective
  projection, depth sorting and full 3D scenes remain unsupported.
- **SVG mask references** such as `mask-image: url(#my-mask)` require SVG
  mask geometry and `mask-type` resolution. Only CSS image and gradient
  masks are supported (see [Mask support](#mask-support)).
- **`line-break`** — The browser supplies line geometry. Fallback word and
  grapheme segmentation uses `Intl.Segmenter` defaults.
- **`text-decoration-skip-ink`** — Decoration strokes can cross descenders.
  Automatic offsets, wave shapes and positions in vertical text can vary
  by engine and font.
- **`box-decoration-break: clone`** — parsed; the clone/slice painting
  difference is not rendered.
- **`font-variant-ligatures`** and other OpenType feature selectors — parsed;
  the Canvas 2D font engine cannot select font features (only `small-caps`
  via `font-variant`).
- **`::first-line`, `::first-letter`, `::selection`** — pseudo-element styling
  beyond `::before` / `::after` is not captured.

## Additional Features

### Image Smoothing Control

Control image smoothing (anti-aliasing) for rendered images. Perfect for pixel art, retro games, and low-resolution image upscaling.

**Global Options:**
```javascript
// Disable smoothing for pixel art
html2canvas(element, {
    imageSmoothing: false,
    scale: 2  // Upscale 2x without blur
});

// High quality smoothing for photos
html2canvas(element, {
    imageSmoothing: true,
    imageSmoothingQuality: 'high'  // 'low' | 'medium' | 'high'
});
```

**CSS Property Support:**
```html
<img src="sprite.png" style="image-rendering: pixelated;" />
<img src="photo.jpg" style="image-rendering: smooth;" />
```

**Supported CSS values:**
- `auto` - Browser default behavior
- `pixelated` - Disable smoothing, preserve pixel art style (also `-webkit-optimize-contrast`)
- `crisp-edges` - Disable smoothing, preserve sharp edges (also `-webkit-crisp-edges`, `-moz-crisp-edges`)
- `smooth` - Enable high-quality smoothing

**Common Use Cases:**

1. **Pixel Art / Retro Games**
```javascript
// Capture pixel-perfect game screenshot without blur
const gameCanvas = document.getElementById('game');
const screenshot = await html2canvas(gameCanvas, {
    imageSmoothing: false,
    scale: 2,  // Upscale 2x without blur
    backgroundColor: '#000000'
});
document.body.appendChild(screenshot);
```

2. **UI Icons and Sprites**
```javascript
// Export crisp 16x16 icons at 4x scale for retina displays
const iconElement = document.querySelector('.icon-16');
const exportedIcon = await html2canvas(iconElement, {
    imageSmoothing: false,
    scale: 4,
    backgroundColor: null  // Transparent background
});
```

3. **Mixed Content (Pixel Art + Photos)**
```html
<!-- HTML: Each image controls its own rendering -->
<div id="gallery">
    <img src="pixel-sprite.png" style="image-rendering: pixelated;" />
    <img src="photo.jpg" style="image-rendering: smooth;" />
    <img src="icon.svg" style="image-rendering: crisp-edges;" />
</div>
```
```javascript
// JavaScript: CSS properties are automatically respected
const gallery = document.getElementById('gallery');
await html2canvas(gallery);  // Each image uses its CSS setting
```

4. **High-Quality Photo Export**
```javascript
// Professional photo capture with maximum quality
const photoElement = document.querySelector('.photo-frame');
const canvas = await html2canvas(photoElement, {
    imageSmoothing: true,
    imageSmoothingQuality: 'high',
    scale: 2,
    backgroundColor: '#ffffff'
});

// Download as high-quality PNG
const link = document.createElement('a');
link.download = 'photo-export.png';
link.href = canvas.toDataURL('image/png');
link.click();
```

5. **Tile Map Renderer**
```javascript
// Capture retro-style tile map without interpolation
const tileMap = document.getElementById('tile-map');
const mapImage = await html2canvas(tileMap, {
    imageSmoothing: false,
    scale: 3,  // 3x for better visibility
    logging: false
});
```

6. **Conditional Rendering Based on Content**
```javascript
// Automatically choose smoothing based on content type
async function smartCapture(element, contentType) {
    const options = {
        pixelArt: {
            imageSmoothing: false,
            scale: 2
        },
        photo: {
            imageSmoothing: true,
            imageSmoothingQuality: 'high',
            scale: 1
        },
        document: {
            imageSmoothing: true,
            imageSmoothingQuality: 'medium',
            scale: 2
        }
    };
    
    return await html2canvas(element, options[contentType]);
}

// Usage
await smartCapture(gameElement, 'pixelArt');
await smartCapture(photoGallery, 'photo');
```

**Browser Support:**
- `imageSmoothingEnabled`: All modern browsers
- [`imageSmoothingQuality`](https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/imageSmoothingQuality) is a hint. Check for support before assigning it. Firefox can store the value as an ordinary property without changing how Canvas samples images.
- Without native support, `'high'` still allows the renderer to use its high-quality bitmap resizer when shrinking both axes. `'low'` and `'medium'` keep the direct draw. A missing resizer or a full surface budget also falls back to the direct draw.

**References:**
- [Issue #119](https://github.com/yorickshan/html2canvas-pro/issues/119)
- [MDN: imageSmoothingEnabled](https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/imageSmoothingEnabled)
- [MDN: image-rendering](https://developer.mozilla.org/en-US/docs/Web/CSS/image-rendering)

---

### clip-path Support

The `clip-path` property clips the element and its descendants. On an
absolutely or fixed positioned box, a legacy `clip: rect(top, right,
bottom, left)` further restricts this region. The four offsets use the
top-left corner of the border box as their origin. An `auto` edge follows
the corresponding border edge.

Use `border-box`, `padding-box` or `content-box` alone or alongside a shape
such as `clip-path: inset(4px) content-box`. The default is the border box.
A box on its own follows its rounded edge in Chromium and WebKit. Firefox
currently clips it to a rectangle. With a shape, the box supplies only the
reference dimensions, so `inset(0) padding-box` has square corners.

The three rectangle functions accept `round` and one to four corner radii
in clockwise order. Separate the axes with `/` for elliptical corners,
as in `inset(4px round 16px 0 / 8px 0)`. Percentage radii use the reference
box dimensions. Overlapping corners scale down to fit the clipped rectangle.

**Supported shape functions**

| Function | Description |
|---|---|
| `inset(top [right [bottom [left]]] [round ...])` | Rectangular inset (1–4 values, same shorthand as `margin`). |
| `rect(top right bottom left [round ...])` | Edge coordinates measured from the top left of the reference box. For `auto`, the top and left default to zero and the right and bottom default to the full extent. |
| `xywh(x y width height [round ...])` | Rectangle at `(x, y)` from the top-left corner. |
| `circle([radius] [at cx cy])` | Circle. Radius accepts lengths, percentages, `closest-side`, `farthest-side` and, where supported by the browser, `closest-corner` or `farthest-corner`. The center defaults to `50% 50%` and may lie outside the box. |
| `ellipse([rx ry] [at cx cy])` | Ellipse with independent horizontal/vertical radii. Same radius keywords as `circle()`. |
| `polygon([fill-rule,] x y, x y, ...)` | Polygon with the `nonzero` (default) or `evenodd` fill rule. |
| `path([fill-rule,] 'svg-path-data')` | SVG path relative to the reference box. Supports both fill rules and requires `Path2D`. |

**Usage examples:**

```html
<!-- Circular avatar -->
<img src="avatar.jpg" style="clip-path: circle(50%);" />

<!-- Diamond shape -->
<div style="clip-path: polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%);">
  content
</div>

<!-- Inset frame -->
<div style="clip-path: inset(10%);">
  content
</div>

<!-- Ellipse crop -->
<div style="clip-path: ellipse(60% 40% at 50% 50%);">
  content
</div>

<!-- SVG path (triangle, local coordinates) -->
<div style="width: 200px; height: 200px; clip-path: path('M 100 0 L 200 200 L 0 200 Z');">
  content
</div>
```

**Limitations:**

- `url(#svgClipPath)` references to external SVG `<clipPath>` elements are not yet supported.
- `path()` coordinates require `Path2D` and `CanvasRenderingContext2D.getTransform()`, available in the [supported browsers](./about.md#browser-compatibility).

**References:**
- [Issue #107](https://github.com/yorickshan/html2canvas-pro/issues/107)
- [MDN: clip-path](https://developer.mozilla.org/en-US/docs/Web/CSS/clip-path)
- [CSS Masking Module Level 1](https://www.w3.org/TR/css-masking-1/#the-clip-path)

---

### Mask support

`mask-image` hides parts of an element (and its descendants) where the mask is
transparent — the standard way to fade images into backgrounds. Elements with a
mask are rendered to an intermediate surface and composited with
`destination-in`, so masks combine correctly with the element's own background,
border, and content.

```html
<!-- Fade an image into the page background (very common) -->
<img src="photo.jpg" style="mask-image: linear-gradient(black, transparent); -webkit-mask-image: linear-gradient(black, transparent);" />

<!-- Radial vignette -->
<div style="background: #08c; mask-image: radial-gradient(circle at 50% 50%, black 0%, transparent 70%);">
  content
</div>

<!-- Sized and positioned mask image -->
<div style="mask-image: url(alpha-stamp.png); mask-size: cover; mask-position: center; mask-repeat: no-repeat;">
  content
</div>

<!-- Keep the top right quarter of the content box -->
<div style="mask-image: linear-gradient(90deg, black 50%, white 50%), linear-gradient(black 50%, transparent 50%);
            mask-mode: luminance, alpha;
            mask-origin: content-box;
            mask-clip: content-box;
            mask-composite: intersect;">
  content
</div>
```

`mask-position`, `mask-size` and `mask-repeat` share the value grammar of their
`background-*` counterparts. `-webkit-mask-*` aliases work because the browser
resolves them to the standard properties in computed style. Both image and
gradient masks support positioning, sizing and repetition. For example,
`mask-repeat: space round` distributes columns across the width and resizes
rows to fit the height. Fractional gaps and the filtering of tile edges can
differ slightly between CSS and Canvas. A zero-sized layer paints no pixels.
A list of only `none` values leaves the element unmasked. A single
`image-set()` with no supported format hides the masked content.

A failed image by itself also hides the content. In a multi-layer mask,
Blink keeps the other layers. Gecko suppresses the whole group. WebKit
keeps the other layers for a failed download, but an unresolved URL can
hide the group. If WebKit cannot load an opaque-origin blob, the renderer
keeps the group hidden because it cannot tell whether the URL was revoked.

`mask-origin` chooses the box for tile size and position. `mask-clip` limits
where those tiles can paint. Both default to the border box. You can also
choose the padding or content box. With `mask-clip: no-clip`, the mask can
cover overflow and shadows where the browser supports it.

Layers combine from the bottom up. Each layer uses `add` (the default),
`subtract`, `intersect` or `exclude` against the result below it. Short lists
of values repeat. For images and gradients, `match-source` and `alpha` use
the image's opacity. With `luminance`, white keeps the source opacity, black
removes it and other colours contribute according to their brightness.

Use same-origin or CORS-enabled images for luminance masks. They require
pixel access. A failed read suppresses the masked group. Small colour
differences are possible at gradient stops or antialiased edges. SVG
`<mask>` fragment references are unsupported. The element and its mask
share the same transforms, including those on ancestors. If the temporary
surface budget runs out, the renderer warns and draws the subtree without
the mask. Exclude sensitive elements before capture.

---

### Backdrop-filter support

`backdrop-filter` samples pixels painted behind an element, applies the
filter sequence, and draws the result inside its transformed border before
painting the element. A blur mirrors edge pixels when the raster budget
allows. This keeps a solid backdrop opaque up to the glass edge.

If the same element sets `mix-blend-mode`, the foreground blends with
the filtered backdrop. A transparent foreground leaves that backdrop
visible. The group receives opacity and masking once.
In Chromium, a colour filter such as `brightness()` can affect each
layer separately, even with normal blending. This matters for translucent
colours and blending children. Spatial filters such as `blur()` on the
foreground still use the combined image.

```html
<div style="position: relative;">
  <img src="scenery.jpg" style="width: 100%;" />
  <div style="position: absolute; inset: 20% 30%; backdrop-filter: blur(6px); border: 1px solid rgba(255,255,255,0.4);">
    frosted glass
  </div>
</div>
```

**Scope and limitations**

- Standard functions use the [filter surface backends](./filter-support.md).
  An unsupported chain or failed allocation can omit the backdrop effect.
- Nested groups can sample pixels painted earlier in their own surface.
  In Chromium, an ancestor clip path or backdrop filter bounds that
  sampling. An intervening transform or z-index preserves the boundary.
  A `will-change` hint for a filter, opacity, clipping, masking or blending
  can also bound the sampled area in Chromium.
  Later siblings and pixels behind an isolated surface are unavailable.
- Native compositor blur kernels and edge sampling can differ, especially
  for a large blur radius on a very small element.
- Combining blending with a second filter, partial opacity or a soft mask
  can differ from native compositing. Some headless browsers accept
  `backdrop-filter` but omit it from screenshots.

---

### Text emphasis support

`text-emphasis` draws one mark above or below each eligible grapheme
cluster. Spaces, controls and most punctuation keep their advance without
receiving a mark. Symbols such as `#`, `％` and `@` still receive marks.

```html
<!-- CJK emphasis dots -->
<p style="text-emphasis: filled circle #cc0000;">这些文字会带红色圆点</p>

<!-- Open sesame marks below the text -->
<p style="text-emphasis: open sesame; text-emphasis-position: under left;">強調テキスト</p>

<!-- Custom string marks -->
<p style="text-emphasis: '★';">Starred text</p>
```

Supported shapes: `dot`, `circle`, `double-circle`, `triangle`, `sesame`, each
in `filled` (default) or `open` form, plus a custom `<string>` mark rendered at
half the font size, retaining the weight, style and family.
`text-emphasis-color` accepts any colour and falls back to
the text colour for `currentcolor`.

**Limitations (current scope):**

- Horizontal text only; in vertical writing modes the marks are skipped.

---

### -webkit-box-reflect support

`-webkit-box-reflect` paints a mirrored copy of the element (including its
subtree) below, above, left or right of it, with an optional offset and mask —
the classic WebKit reflection effect. The element is rasterised through the
composited surface path and mirrored, then the mask (defined in element
coordinates) is composited in the mirrored space.

```html
<!-- Gradient reflection below an image -->
<img src="screenshot.png" style="-webkit-box-reflect: below 4px linear-gradient(transparent, rgba(255, 255, 255, 0.6));" />

<!-- Masked reflection to the right -->
<div style="-webkit-box-reflect: right 0px linear-gradient(to left, black, transparent);">
  content
</div>
```

**Limitations (current scope):**

- The reflection mirrors the element's border box; combined with
  `filter`/`mask` outsets the mirror source is clipped to the element box.
- `box-reflect` makes the element a stacking context, consistent with WebKit.

---

### background-clip: text support

`background-clip: text` clips the element's background (colour and images) to
the glyphs of its text, with `color: transparent` leaving only the gradient
text. The background is painted to a device-pixel offscreen surface and clipped
to a glyph mask built from the same text layout the main renderer uses
and then composited at the output scale. Letter-spaced text keeps joining
scripts together so Arabic and Persian glyphs retain their contextual forms.

```html
<!-- Gradient text -->
<h1 style="background-image: linear-gradient(90deg, #4b55d8, #262b7e);
           -webkit-background-clip: text; background-clip: text; color: transparent;">
  Gradient heading
</h1>
```

**Coverage and paint order**

- The mask includes direct text, in-flow and floated descendants, decorations
  and emphasis marks. Absolute and fixed subtrees are excluded.
- The mask shares the horizontal and vertical text renderer, including
  grapheme placement, stroke, ellipsis and line clamping.
- The content pass paints shadows and any visible glyph fill or stroke
  above the clipped background. Transparent text can still cast a shadow.
- Mixed background layers retain their individual clip modes. Large masks
  are drawn in visible tiles at capture resolution.

### Text and lists

The default renderer uses the effective HTML `lang` for font selection
where the Canvas 2D implementation supports it. Set a language on the
document or individual passages when using generic font families. The
renderer keeps joining scripts together and checks measured advances
before combining words. Automatic line placement can still differ with
fallback fonts, bidirectional text and platform-specific shaping.

Decorations from a parent can continue through nested inline text and
cast shadows. An inline block or an out-of-flow child interrupts the
propagated decoration. Numeric and image list markers use the first
line's metrics. Ordered lists respect `start`, `reversed` and explicit
item values, including zero. Generated content also uses implicit
`list-item` counters.

### Form controls

The Canvas renderer preserves authored box dimensions, backgrounds, borders
and radii for checkboxes and radio buttons with `appearance: none`. Native
controls use an approximation of the browser's theme. This includes a
contrasting mark, a separate indeterminate state and disabled colours even
inside a disabled fieldset. Platform accents, dark mode, accessibility
themes and system widget sizes can differ from the operating system.
In `foreignObjectRendering`, an SVG background preserves the indeterminate
mark and approximates native checkboxes or radio buttons where the browser
loses their state when loading a serialized SVG.

Native range inputs use their live value, limits, writing mode and direction
to position the thumb. With `appearance: none`, Canvas paints the author's
box and omits the range theme. Colour inputs keep their inner swatch even
when the outer theme is removed. Custom thumb, track and swatch pseudo-elements,
tick marks and the open colour picker are outside this approximation.

Text fields use live values and scroll offsets. Empty controls can paint
styled placeholders. A long single-line value scrolls from the start of
its writing direction. Browser-provided button labels can differ or
be absent when no value is set. Horizontal input values and collapsed selects
follow `text-align-last`. On WebKit with snapped line boxes, short
single-line editors use the browser's natural line height for centering.
Mixed directions, emoji and values longer than 4,096 UTF-16 code units
can still differ. Search and number fields can reserve space
for built-in buttons. The icons themselves and custom button styles
are outside this approximation. With `normalizeDom: false` or blocked
measurement styles, text may extend into this space.

Justifying a single line is approximate and
depends on Canvas word spacing. Selects use the visible option label, and listboxes
include visible options, groups and multiple selections. The native
dropdown arrow and selection colours are approximations. Open menus,
carets and text selections are outside the captured DOM.

Complex horizontal textarea values up to 4,096 UTF-16 code units use
the cloned browser layout for line breaks, tabs, indentation and
paragraph alignment. Justified text and mixed writing directions can
still differ by platform, especially with fallback fonts. Long values
use a bounded fallback. It distinguishes hard and soft line breaks for
alignment but can wrap differently. For preserved tabs, the renderer
can measure complete paragraphs near the start or a verified scroll
position. It approximates tabs as spaces when the relevant paragraphs
do not fit or soft wraps prevent locating the visible rows.

The Canvas renderer masks passwords before positioning the text. It
does not use spaces in a password as justification opportunities. The
positions of the masking dots can therefore differ from native text.
Passwords and `-webkit-text-security` masks are visual effects. [Exclude sensitive
content](./configuration#element-exclusion) before capturing.

### Disclosure widgets

For a closed `<details>`, the Canvas renderer keeps the first direct
`<summary>` and omits the collapsed content. Use the `onclone` hook to
change the open state for a capture. Author styles that hide or reveal
`::details-content` also apply where the browser exposes that box.
Browser-generated fallback labels, native markers and the placement of
`::before` and `::after` on the host can differ from the live page.

### Outlines

Explicit solid, dashed, dotted and double outlines support negative
`outline-offset`. The renderer fits the inset on each axis using the
engine's behavior for narrow boxes. Rounded patterns, multiline inline
boxes and fractional positions may differ. Native `outline-style: auto`
focus rings are omitted.

### Border details

Uniform square solid borders use one filled ring, including a fieldset's
legend gap. Replaced content such as an image or inline SVG follows the
inner radius after both border and padding. The CSS box and group effects
of an inline SVG are painted once around its serialized content.
The renderer fits dashes and dots along straight borders. Corner phases
and rounded patterned borders can differ from native painting.

Browsers choose their own light and dark colours for `inset`, `outset`,
`groove` and `ridge`. The renderer approximates these palettes and odd
width splits using browser feature checks. Native form themes, diagonal
joins and fractional device scales can produce small differences.

In tables with separate borders, rows, columns and their groups do not
paint their own borders. In collapsed tables, uniform relief borders
straddle the measured cell edges when their layout insets agree.
Conflicting edge styles, unequal widths, spans and the background
visible between cells can still differ from the browser.
