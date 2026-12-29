# CSS filters and layer opacity

These notes cover the default Canvas 2D renderer. The experimental `foreignObjectRendering` path relies on the browser's SVG renderer.

## Supported combinations

For an eligible stacking context, the renderer captures the complete subtree, applies its filter, and then composites its CSS `opacity` once. This avoids applying the parent's opacity separately to overlapping children.

The surface path supports **the full standard filter function set** — `blur()`, `brightness()`, `contrast()`, `grayscale()`, `hue-rotate()`, `invert()`, `opacity()`, `saturate()`, `sepia()` and `drop-shadow()` — in declaration order, on both the native Canvas and SVG backends.

| CSS on the layer | Surface path | Notes |
| --- | --- | --- |
| `opacity: 0.5; filter: none` | Supported | Opacity-only composition; no filter capability probe or SVG encoding. |
| `filter: brightness(1) contrast(100%)` | Supported | Neutral filters still isolate the group. An entirely neutral chain needs no SVG pixel readback. |
| `filter: blur(5px)` | Supported | An additional CSS `opacity` property is allowed. |
| `filter: drop-shadow(-12px 8px 6px rgba(0, 0, 0, 0.6))` | Supported | Signed offsets and a parsed color. |
| `filter: blur(5px) brightness(2); opacity: 0.5` | Supported | Unitless functions are scale-invariant; declaration order is preserved. |
| `filter: drop-shadow(0px 2px 4px black) blur(5px)` | Supported | The blur also affects the shadow. |
| `filter: blur(2px) blur(3px)` | Supported | Consecutive blurs compound; the surface outset sums their radii. |
| `filter: drop-shadow(0px 2px 4px black) drop-shadow(8px 0px 2px red)` | Supported | Multiple CSS drop shadows preserve their order. |
| `filter: opacity(0.5)` | Supported | Applied during filtering, before the separate layer-opacity pass. |
| `filter: url(#my-filter)` | Supported (SVG pass) | Same-document references to a `<filter>` element; see [SVG filter references](#svg-filter-references). |
| `filter: url(#my-filter) blur(1px) drop-shadow(4px 4px 4px black)` | Supported | The reference is one step of the chain; the standard functions around it use the available backend. |
| `filter: url(filters.svg#f)` | Previous renderer | External references are passed verbatim to `ctx.filter` on the legacy path. |

**Ordered SVG fallback** uses SVG filter primitives with sRGB interpolation. Each operation consumes the preceding result, so repeated shadows can cast shadows of their own. The fallback requires a readable canvas and permission to decode the serialized image. Small differences in blur kernels and colour rounding can remain.

The CSS descriptor preserves filter syntax, units, functional colors and `url()` references. The internal `parseFilterChain` helper recognizes the standard set from **computed CSS**, whose supported lengths are in pixels. It is not a public parser for arbitrary authored CSS. Browser-resolved values are what matter; an authored relative length is not the same as passing an unresolved `blur(2em)` string to that helper.

Nonzero `blur(5)` is invalid CSS and is not repaired by appending `px`. Valid `blur(0)`, `blur(0px)` and `blur()` are no-op cases after browser computation. Invalid CSS declarations are handled by the browser before capture and may leave a previous valid declaration in effect.

## SVG filter references

A same-document `url(#id)` reference to an SVG `<filter>` is rendered on the composited surface, so the filter sees the element's complete paint (background, borders, text and children together), as the browser applies it. Each reference is a separate SVG pass over the previous step's output; the standard functions between references keep the native canvas backend, and CSS `opacity` is still applied once, after the whole chain.

The referenced filter is resolved while the cloned document is available and copied into a self-contained form:

- The filter region is converted to user space around the element's border box (the `objectBoundingBox` default of `-10% -10% 120% 120%`, fractions, percentages, or absolute `userSpaceOnUse` lengths), and the surface grows by the part of the region outside the border box.
- The SVG pass uses a CSS-pixel `viewBox`, so the filter's user units (`stdDeviation`, `dx`, light positions, …) scale with the capture `scale` instead of staying device pixels.
- `flood-color`, `flood-opacity`, `lighting-color` and `color-interpolation-filters` are inlined from computed style, so stylesheet rules on primitives survive serialization.

These references stay on the previous renderer: external documents (`url(filters.svg#f)`), `primitiveUnits="objectBoundingBox"`, filters inheriting through `href`, `feImage` or other `href` inputs, percentage primitive subregions, `userSpaceOnUse` regions without absolute lengths, and empty regions. A serialization or decode failure also returns the subtree to direct drawing.

**WebKit.** WebKit's live rendering of some referenced filters on HTML boxes differs from Chromium and Firefox: an alpha-inverting inner shadow (`feComponentTransfer` on `SourceAlpha`) is not painted on an HTML box, while the same filter works on inline SVG and an outer glow works on both. The capture renders the referenced filter the same way in every engine, so it can differ from the live page in WebKit.

## A supported example

```html
<div id="example" style="position:relative;width:280px;height:220px">
  <div style="position:absolute;inset:0;opacity:0.5;
              filter:blur(4px) drop-shadow(-18px 8px 8px rgba(0,0,0,0.6))">
    <div style="position:absolute;left:80px;top:80px;
                width:80px;height:60px;background:#176b70"></div>
    <div style="position:absolute;left:120px;top:80px;
                width:80px;height:60px;background:#176b70"></div>
  </div>
</div>
```

```js
const canvas = await html2canvas(document.getElementById('example'), {
    scale: 1,
    backgroundColor: null
});
document.body.appendChild(canvas);
```

The two opaque children are assembled before the layer's 50% opacity is applied. The interior overlap remains approximately alpha 128/255; it does not become darker merely because multiple child draws overlap. The regression fixture checks actual pixels rather than only successful completion.

## Subtree restrictions

The renderer checks the candidate subtree and the ancestors up to the active surface. An unsupported filter or a visible list marker with unmeasured ink can require direct painting. A markerless list item (`list-style: none`) stays eligible. Sibling failures do not disqualify independent groups.

2D transforms, CSS `zoom`, shape clips and blending can participate in group composition. Overflow clips children before filtering. Shape clips constrain the assembled group. Opacity and mask surfaces can be sampled on the output grid. Spatial filters run in the element's coordinate space so offsets and blur radii follow its transform. Nested groups share the capture's raster budget.

Surface bounds include transformed descendants, their outlines and visible
ink outside the border box. The caller applies the surface root's own
transform once. For example, a translated child can contribute to the
captured area even if its original box lies outside it. A positioned child
can also escape an ancestor's overflow clip when its containing block
lies outside that ancestor. An opacity hint alone does not establish this
block. A transform hint does. These geometry rules do not implement 3D
projection.

## Two different fallback decisions

### Native Canvas to SVG: keep surface composition

For an eligible filtered layer, a cached runtime pixel probe checks that Canvas can actually render blur and a colored semitransparent shadow. Browser names and the existence of a `filter` property alone are not used as proof of support.

When the probe succeeds, the native path filters at alpha 1 and uses a separate opacity pass only below full opacity. A recoverable allocation, assignment or draw failure falls back to SVG on the same completed surface.

When the probe fails, a single full inversion such as `invert(100%)` can avoid the SVG round trip and its colour rounding. This applies only to surfaces up to 65,536 pixels at full layer opacity. It preserves each pixel's alpha and leaves the input untouched. Other operations, a failed pixel read or write, and chains containing `url()` keep the SVG path.

On WKWebView builds without Canvas filters, decoding the SVG can finish before its embedded PNG is drawable. For a complete, size-matched image of at most 65,536 pixels, the standard filter path attempts an immediate draw. A visible result or a confirmed transparent input can finish immediately. Other cases, including blocked readback and SVG references, keep the 4 ms wait. The renderer clears and reuses the output before trying again. If the delayed result is still transparent and the source has visible pixels, it retries after 8, 16 and 32 ms. Blocked readback preserves the delayed draw. A filter can intentionally remove every pixel, so the final result can still be transparent. The decode deadline and cancellation apply throughout.

**Both backends apply layer opacity once, after filtering.** A chain ending in an SVG reference uses the layer alpha when drawing the final decoded image. Earlier uses of the same reference stay at full opacity. The renderer selects the backend automatically.

### Surface composition to the previous renderer: limited guarantees

Unsupported filter chains or subtrees remain on the previous rendering path. An eligible surface also returns to that path for the affected subtree when its raster reservation cannot be obtained, or when the remaining SVG path cannot serialize/decode/draw the source. Examples include origin-tainted pixels that cannot be serialized, a CSP that blocks the required data image, and SVG decode failure or timeout.

The previous path **does not gain the surface-compositing guarantees**. Parent opacity may still compound across draws, and filters unavailable in that runtime may be absent. It is not advertised as visually equivalent to either surface backend. Separate CSS parser fixes still apply, so “previous renderer” does not mean byte-identical output to every 2.4.3 capture.

The native backend needs no PNG/SVG data image and can therefore keep surface composition under a CSP that would block the SVG backend. Neither backend clears canvas origin taint. Cancellation remains an `AbortError` instead of being converted into a successful fallback.

## Bounds, performance and known differences

Intermediate surfaces share a 64 MiB RGBA raster reservation, conservatively accounting for four rasters per active surface, with each side capped at 8192 raster pixels. This is not a 64 MiB total browser-memory guarantee and does not include the final output or all encoder/decoder overhead. Higher capture scales increase the raster area. For a magnified spatial filter, the renderer first tries extra density to match the transform. If that reservation fails it retries at the requested capture scale. When that also exceeds the budget the affected subtree takes the direct path. The output canvas keeps its requested dimensions.

The native fast path avoids the expensive PNG/SVG round trip on supported runtimes. SVG remains significantly more costly for some large, high-entropy inputs. See the [production native/SVG measurements](https://github.com/yorickshan/html2canvas-pro/blob/main/docs/filter-native-fastpath.md) (internal report, not part of this site) for the protocol, raw-evidence links and unresolved over-budget performance gap. Passing tests does not certify a universal latency target.

In the named nested outside-shadow case, the implementation retains the complete shadow while native WebKit may clip or suppress part of it. The maintainer [accepted documenting this difference](https://github.com/yorickshan/html2canvas-pro/pull/239#issuecomment-5694372459). The [design note](https://github.com/yorickshan/html2canvas-pro/blob/main/docs/filter-compositing-draft.md#native-webkit-discrepancy) records the separate regression policy.

Inline SVGs with `overflow: visible` can retain outlying shapes and strokes
through a parent filter. The overflow estimate can miss sharp miter joins,
markers, nested SVG filters and transforms inside a referenced symbol.
Missing geometry or an oversized expansion falls back to the original viewport.

## Verification and further reading

The [design note](https://github.com/yorickshan/html2canvas-pro/blob/main/docs/filter-compositing-draft.md) links the reproduction and independent DOM-reference regressions. The [native fast-path report](https://github.com/yorickshan/html2canvas-pro/blob/main/docs/filter-native-fastpath.md) covers runtime probing, native/SVG comparisons, cleanup, cancellation and performance. See also the [feature list](./features.md).

After installing dependencies and building the branch, run:

```sh
corepack pnpm exec playwright install --with-deps chromium firefox webkit
corepack pnpm test:render
node scripts/filter-descriptor-regressions.mjs
node scripts/filter-reference-regressions.mjs
node scripts/filter-native-regressions.mjs
node scripts/filter-surface-benchmark.mjs
```

On macOS with Xcode command line tools, run `node scripts/wkwebview-probe.mjs` for five native WKWebView comparisons at both 1× and 2×, including a detailed PNG with blur and opacity. These tests do not establish correctness on every device, for general filter chains, transformed/blended surfaces or arbitrary SVG overflow.
