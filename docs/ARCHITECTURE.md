# html2canvas-pro Architecture

## Overview

html2canvas-pro is a pure TypeScript DOM-to-Canvas rendering engine. It takes a live DOM
element and produces an `<canvas>` that visually matches it — no external dependencies.

```
DOM clone → CSS and layout → Image preload → Stacking contexts → Canvas rendering
```

## Rendering Pipeline

### Phase 1: DOM Cloning (`src/dom/`)

`DocumentCloner` copies the source tree and the current CSS rules, including
changes made through the CSSOM. `iframe-mount.ts` adopts the result into a
hidden document so the browser can resolve styles and measure layout.
Canvas readback still depends on the origin and CORS status of the images.

`clone-resources.ts` watches stylesheets, imports, images, list markers and
embedded documents as soon as the clone is mounted. The iframe load event and
resource waits run in parallel. A ready document can proceed immediately.
Polling handles delayed readiness and the timeouts bound stalled resources.
Once fonts are ready, the mount restores scroll offsets and awaits `onclone`.
An abort or failed mount detaches listeners and removes the iframe.

**Slot / Shadow DOM** handling is delegated to `SlotCloner` (`slot-cloner.ts`), which
manages `<slot>` assignment, fallback content, and shadow-root cloning (including custom
elements' shadow roots and attributes). When the target element lives inside a shadow root,
the temporary iframe is created inside that shadow root so scoped styles apply.

`dom-normalizer.ts` temporarily disables animations and replaces active
transforms with identity values during measurement. It saves the original
inline declarations and their priorities only for elements it changes.
Cleanup restores them even when parsing fails or the caller retains the
iframe. Set `normalizeDom: false` to skip this step.

### Phase 2: CSS Parsing (`src/css/`)

#### Tokenizer

`Tokenizer` (`syntax/tokenizer.ts`) implements the [CSS Syntax Module Level 3](https://www.w3.org/TR/css-syntax-3/)
tokenization algorithm. It consumes raw CSS strings as Unicode code points and produces
`CSSToken[]` streams.

The tokenizer reads code points directly from the source string and handles
consecutive comments iteratively. The pool retains up to 40 tokenizer
instances. Releasing a tokenizer drops its input, including long data URLs.

#### Parser

`Parser` (`syntax/parser.ts`) consumes `CSSToken[]` and produces `CSSValue[]`
(component values). It handles nesting: blocks `{}` `[]` `()`, function tokens, and
comma-separated lists. A cursor advances through the input array, keeping long functions free of repeated array shifts.

#### Property Descriptors

Each CSS property is defined in `css/property-descriptors/<property-name>.ts`. A descriptor
conforms to one of five parsing types defined in `property-descriptor.ts`:

| Type | Use Case | Example |
|------|----------|---------|
| `VALUE` | Single component value | `opacity` |
| `LIST` | Comma/space-separated values | `background-image`, `display` |
| `IDENT_VALUE` | Computed keyword string | `contain`, `visibility` |
| `TYPE_VALUE` | Typed value (angle, color, image, length, time) | `background-color` |
| `TOKEN_VALUE` | Raw token passthrough | `margin-top` |

#### CSSParsedDeclaration

`STANDARD_PROPERTIES` in `css/parse.ts` associates each field with its
descriptor and computed property name. The `CSSParsedDeclaration` constructor
in `css/index.ts` populates the typed fields and handles special cases such
as overflow and text decoration.

**Grouped facades** (`css/grouped/`) provide structured access:
- `styles.border.topColor` — alternative to `styles.borderTopColor`
- `styles.background.color` — alternative to `styles.backgroundColor`
- `styles.font.family` — alternative to `styles.fontFamily`
- `styles.layout.display` — alternative to `styles.display`

The flat API remains fully supported for backward compatibility.

A `WeakMap` gives each descriptor an LRU cache of up to 200 computed strings.
Only pure results may be shared between contexts. Image descriptors bypass
the cache so each capture registers its own URLs and selects `image-set()`
candidates for its own device pixel ratio. The selected density belongs to
the CSS layer, so the same URL can appear at different natural sizes.

### Phase 3: Layout (`src/css/layout/`)

`Bounds` records dimensions and positions. `text.ts` uses `Intl.Segmenter`
indices as DOM offsets. It creates a single `Range` on demand per text node,
remeasuring wrapped words by grapheme. Undecorated whitespace needs no
measurement.

The parser converts visual rectangles back to layout coordinates under CSS `zoom`. Each child inherits the accumulated scale and origin. Paint-time transforms then apply each zoom once. A hidden ancestor may contain a visible child, so traversal only prunes subtrees excluded by display or opacity.

### Phase 4: Stacking Context (`src/render/stacking-context.ts`)

`parseStackingContexts(element)` traverses the parsed DOM tree and builds a
`StackingContext` tree that follows the [CSS Positioned Layout Module Level 3](https://www.w3.org/TR/css-position-3/#painting-order)
painting order:

1. Background & borders of the stacking context root
2. Negative z-index children
3. In-flow, non-positioned, block-level descendants
4. Non-positioned floating descendants
5. In-flow, inline-level, non-positioned descendants
6. z-index: auto/0, opacity<1, and transform descendants
7. Positive z-index children

Flex and grid children paint in CSS `order` with stable ties. A feature check detects how the browser handles overlapping items with equal stacking levels. The renderer collects negative and positive stacking levels during traversal and sorts each completed group once.

Each `ElementPaint` in the tree holds an array of `IElementEffect` objects:
- **TransformEffect** — matrix transforms with origin offset (incl. the individual `rotate` property)
- **ClipEffect** — overflow/border-radius clipping via paths
- **OpacityEffect** — global alpha multiplication
- **ClipPathEffect** — CSS `clip-path` shapes
- **BlendEffect** — `mix-blend-mode` composite operations
- **FilterEffect** — CSS `filter` functions

Masked elements (`mask-image`) are also rendered as real stacking contexts and
rasterised through the same surface path: `mask-renderer.ts` paints the mask
layers into an alpha surface which is applied to the element surface with
`destination-in` before compositing. `backdrop-filter` captures the region
already painted beneath the element's border box from the main canvas, runs it
through the filter surface pipeline, and composites it back. `background-clip:
text` uses `text-clip-renderer.ts`: the background is painted to a device-pixel
offscreen surface and clipped to a glyph mask built from the same text layout
the main renderer uses, then composited 1:1 onto the main canvas.

#### Filter & opacity surface compositing

Eligible stacking contexts (see the [support matrix](./filter-support.md)) are rasterized
into an intermediate surface by `filter-surface.ts` (`surface-bounds.ts` computes the
bounded outset), the parsed filter chain (the full standard function set) is applied to
the surface by the native canvas backend, and the layer's CSS `opacity` is composited
once afterwards. A runtime pixel probe picks the native fast path and falls back to an
SVG backend (blur + single drop-shadow subset) on the same surface. Unsupported chains or subtrees stay on the classic per-draw path.

### Phase 5: Canvas Rendering (`src/render/canvas/`)

`CanvasRenderer.render(element)` orchestrates the render pass:
1. Fills the background color (if `options.backgroundColor` is set)
2. Parses the stacking context tree
3. Recursively renders each stacking context

#### Backgrounds (`background-renderer.ts`)

Layers paint back to front. Shorter lists of positions, sizes, clips,
origins and blend modes cycle by layer index, including `none` slots. The
last layer determines the colour clip. Blended backgrounds use a separate
surface so the page behind the element cannot affect their colours.

`gradient-rasterizer.ts` paints linear, radial and conic gradients for
backgrounds, borders and masks. It resolves implied positions, clips
out-of-range stops at the interpolated colour and preserves the starting
offset of repeating gradients. Solid fills bypass gradient creation.

For [transition hints](https://www.w3.org/TR/css-images-3/#coloring-gradient-line)
and [interpolation spaces](https://www.w3.org/TR/css-images-4/#coloring-gradient-line),
the stop processor samples the curve before it reaches Canvas. It shares
the color conversion code with `color-mix()` and limits the number of extra
samples per gradient. OKLab and OKLCH stops retain their original components
for OKLab interpolation. The output canvas still uses sRGB.

`tile-pattern.ts` bounds temporary raster sizes and releases each canvas
after `createPattern` takes a snapshot. The renderer keeps up to 50 small
patterns. Keys include the full gradient or URL, dimensions and any URL
smoothing and repeat settings. Large patterns bypass the cache. Backgrounds
and masks draw non-repeated bitmaps directly. Repeated tiles retain source
detail up to the output scale.

#### Borders (`border-renderer.ts`)

Renders solid, dashed, dotted, and double borders per side.
For `border-image`, `border-image-renderer.ts` slices the source into nine
regions and scales each edge to the border thickness. It centres repeated
tiles and distributes gaps for `space`. If a region needs more than 1,024
draw calls, it fills with a bounded canvas pattern. Gradients use the same
slice coordinates even when the backing store is scaled down.

#### Box shadows (`box-shadow-*.ts`)

Box shadows are painted by `box-shadow-painter.ts` with geometry from
`box-shadow-geometry.ts` (blur/border-radius scaling, inset masking) and
`box-shadow-transform.ts` (composing shadows through effective canvas transforms).
Shadows participate in filter-surface rasterization when the layer is eligible.

#### Text (`text-renderer.ts`)

`text-renderer.ts` paints horizontal and vertical text, including strokes,
shadows and `paint-order`. Spaced graphemes keep their measured positions.
Joining scripts such as Arabic stay in runs so the browser can shape the
glyphs. When the canvas supports [letter spacing](https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/letterSpacing),
the renderer compares the spaced and unspaced advances with the DOM width.
Glyph masks use the same decision for `background-clip: text`.
`font-utils.ts` measures baselines. `text/text-decoration-renderer.ts`
draws underlines, overlines and line-throughs.

#### Content (`content-renderer.ts`)

Helper functions extracted from `CanvasRenderer`:
- `renderReplacedElements` — `<img>`, `<canvas>`, `<svg>`, `<iframe>`
- `renderFormElements` — checkboxes, radio buttons, text inputs
- `renderListMarker` — geometric markers for `disc` / `circle` / `square` plus
  `list-style-image` images (contained in the 1em marker box) and `list-style-type` markers

The clone retains `srcset` and `sizes` so the browser can lay out responsive
images at their natural CSS dimensions. `object-fit.ts` computes the
[concrete object size](https://www.w3.org/TR/css-images-3/#the-object-fit),
positions it in the content box and clips the result. The renderer converts
the source rectangle from CSS pixels to cached bitmap pixels before drawing.

#### Effects (`effects-renderer.ts`)

Manages `ctx.save()` / `ctx.restore()` pairs for effects nesting.
Applies effects via `ctx.save()` before rendering, pops afterward.

## Key Design Patterns

### Property Descriptor Pattern

Every CSS property is self-contained in a descriptor file. Adding a new property:
1. Create `src/css/property-descriptors/<name>.ts` with the descriptor
2. Import it in `src/css/index.ts`
3. Add a typed field to `CSSParsedDeclaration`
4. Add a `[field, descriptor, cssPropName]` tuple to `STANDARD_PROPERTIES`
5. If rendering is needed, add a handler

### Structural Typing for Grouped Facades

Facade classes (`BorderStyles`, etc.) accept any object structurally matching the
required field set — no circular imports with `CSSParsedDeclaration`. The constructor
`private readonly styles: CSSParsedDeclaration` uses `import type` which is erased
at compile time.

### LRU Cache Eviction

Both CSS values and background patterns use `LRUMap`. A hit on the most
recent key leaves the map untouched. Other hits move the entry to the end,
and overflow evicts the first key.

### Image cache lifetime

Each capture collects unique URLs in its own queue and runs up to ten
loads at a time. A worker takes another URL as soon as its last image
settles. A load includes the origin check, optional proxy transfer and
bitmap decode. Timeouts cancel outstanding requests and clear handlers.

A shared cache stores image promises and counts active renders. Eviction
pauses from parsing through painting. Each render reports a failed resource
once. A later capture can retry the URL. Cancellation stops scheduling and
waiting for that render while other captures can still use in-flight loads.
When the last consumer of a pending entry detaches, its load is cancelled.
When the last render finishes, the cache trims to `maxCacheSize`.

## Module guide

| Module | Responsibility |
| --- | --- |
| `core/render-element.ts` | Capture lifecycle, progress and cleanup |
| `core/cache-storage.ts` | Deferred image loading, timeouts and shared entries |
| `dom/document-cloner.ts`, `dom/slot-cloner.ts` | DOM, shadow roots, slots and pseudo-elements |
| `dom/iframe-mount.ts`, `dom/clone-resources.ts` | Temporary document and resource readiness |
| `dom/node-parser.ts`, `dom/dom-normalizer.ts` | Element containers, transforms and restoration |
| `css/parse.ts`, `css/index.ts` | Property registry, value caching and typed declarations |
| `render/stacking-context.ts`, `render/effects.ts` | Paint order and effects |
| `render/bound-curves.ts` | Border-radius curves per box edge |
| `canvas-renderer.ts`, `content-renderer.ts` | Canvas pass, replaced elements, form controls and list markers |
| `text-renderer.ts`, `text-clip-renderer.ts` | Text runs and glyph masks |
| `background-renderer.ts`, `gradient-rasterizer.ts`, `tile-pattern.ts` | Background layers, gradients and tiling |
| `border-renderer.ts`, `border-image-renderer.ts` | Borders and nine-slice images |
| `filter-surface.ts`, `mask-renderer.ts`, `box-shadow-painter.ts` | Surface effects, alpha masks and shadows |

Files without a directory prefix live under `src/render/canvas/`.
