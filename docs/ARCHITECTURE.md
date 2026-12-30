# html2canvas-pro Architecture

## Overview

html2canvas-pro reconstructs the appearance of a live DOM element on a
`<canvas>`. The TypeScript library has no runtime package dependencies.

```
DOM clone → CSS and layout → Image preload → Stacking contexts → Canvas rendering
```

`core/render-element.ts` owns the capture lifetime. Both rendering paths
share the clone, callbacks, cancellation and size checks. The default path
follows the pipeline above. With `foreignObjectRendering`, the browser
paints a serialized SVG containing the cloned element instead. Neither path
can read a cross-origin document just because its iframe is visible.

The document and same-origin iframe paths share background propagation
in `core/background-parser.ts`. Only document captures need to read the
root colour. A transparent root with no background image can use the body
colour if the body generates a box and neither establishes containment.
A document without a root box cannot supply a background. If its
computed colour is unavailable, use the configured fallback.
The Canvas parser remembers which element supplied the viewport colour.
It omits that local fill, preserving the borders, images and independently
painted elements of the same colour. The SVG path
temporarily clears the propagated colour during serialization, restoring
the original style even on failure. The parent paints the iframe element.
The child document starts transparent when it has no colour to propagate.

The source window determines whether a document is embedded. The hidden
mount always lives in an iframe. For a translucent root, Blink composites
the propagated colour and the descendants as one group. Gecko keeps the
viewport fill outside that group. WebKit groups embedded documents but can
expose a separate body colour behind a top-level root. The paint tree keeps
only the colours and compositing flags for this decision. Canvas includes
the viewport in the existing group bounds. If the surface budget is spent,
it retains the viewport fill and falls back to per-draw opacity. The SVG
path applies group opacity once, including on a caller-provided canvas.

## Rendering Pipeline

### Phase 1: DOM Cloning (`src/dom/`)

`DocumentCloner` copies the source tree and the current CSS rules, including
changes made through the CSSOM. Disabled inline, linked and adopted style
sheets stay inactive. `iframe-mount.ts` adopts the result into a hidden
document so the browser can resolve styles and measure layout.

For a same-size viewport the mount reads the source root font size before
inserting the iframe. If the clone resolves a different size, it restores
the original `rem` basis before waiting for fonts and running `onclone`.
Changing `windowWidth` or `windowHeight` lets the clone resolve its own
responsive rules. The hook can still change the cloned root explicitly.

The mount cancels the CSS zoom of its composed parent, including an
assigned slot. The cloned page applies its own zoom once. For a capture
inside a zoomed frame, WebKit needs document-local zoom for client
rectangles. The ratio between the source DPR and the outermost
accessible viewport's DPR identifies inherited zoom. WebKit uses that
information to align plain rectangular borders inside zoomed frames.

Blink can snap edges to a different grid from the emulated DPR. A
transparent hairline outline on the mount exposes the width of one
layout pixel without changing the box. Store its reciprocal on the capture
context. An element's `blinkLayoutGrid` also includes its accumulated CSS
zoom when recovering used border widths. Coordinates passed to `snapBox`
with a zoom origin already include that factor in the mapping. Passing
the unscaled grid there avoids applying it twice. Changing the requested
canvas `scale` only changes the resolution of the output.

When the temporary document has a different base URL, the mount sets the
source base before adopting the tree. Images and inline backgrounds can
resolve relative paths during adoption, before the replacement root and
its own base element are connected. This keeps relative attributes and
responsive image candidates intact when capturing a same-origin child.
Canvas readback still depends on the origin and CORS status of the images.

When the foreign object renderer detaches a subtree, it puts the effective
language on the temporary SVG wrapper. This preserves language-specific
font selection, including across shadow hosts and explicit empty `lang`
attributes, without adding attributes to a retained clone.

The clone disables transitions in its generated stylesheet. This preserves
attribute selectors such as `[style]` on ordinary elements. Generated
`::before` and `::after` boxes share their siblings' CSS counter scope.
The cloner resets, increments and sets counters in that order. It skips
counter changes in `display: none` subtrees. A generated `counter()` or
`counters()` reference to a missing name creates a zero for following
siblings in Gecko, WebKit and Blink before
[Chromium 126](https://github.com/chromium/chromium/blob/126.0.6478.182/third_party/blink/renderer/core/css/style_engine.cc#L767-L801).
Newer Blink versions render zero for that reference alone. A boxless
`display: contents` element never contributes counter declarations.
Before [Chromium 150](https://github.com/chromium/chromium/blob/150.0.7871.124/third_party/blink/renderer/core/css/counters_attachment_context.cc#L542-L552),
Blink still ended descendant counter resets at that DOM boundary.
Other engines and newer Blink versions continue the sibling scope.

The cloner measures the two behaviours independently in
`dom/counter-styles.ts`. The hidden shadow root also holds the nested
counter and implicit list checks. Blink can renumber existing lists when
that root participates in the original layout, so the probe uses a
temporary same-origin frame in Blink. Cleanup runs even on failure.
Only the resulting flags and digit widths are cached per document.

`dom/list-item-counter.ts` keeps the list direction local to each
traversal. An automatic reversed list looks ahead to resolve its first
value before generating pseudo-element text. Some Blink versions expose
identical CSSOM values for different first-paint and updated ordinals.
When the two candidate widths are distinct, a paused effect can measure
the advance of an existing simple `::before` through its overflow. The
effect never plays and is cancelled immediately. An existing text run
can also expose the advance via its caret. The renderer inserts no text
into the source list and retains no ordinal decisions across captures.
If the evidence is ambiguous or blocked, normal HTML numbering applies.

Some early WebKit builds reduce both `counter(n, style)` and
`counters(n, separator, style)` to `counter(n)` in computed content.
The same isolated counter probe detects this loss. For literal counter
runs, `dom/counter-content.ts` consults author rules once per tree scope
and capture. The entire computed run, including any literal separators,
must match. Simple selectors with a clear priority can disambiguate
formats. Conflicting ties, inaccessible sheets, imports and scans that
exceed the rule budget retain the computed value. The original
stylesheets remain unchanged.

Generated content tracks quotation depth in document order across both
pseudo-elements and descendants. A `display: none` subtree keeps its
generated nodes for `onclone`. Leaving the subtree restores the outer
quotation depth. Transparent boxes and `visibility: hidden` still
participate in numbering and quotation.
[Style containment](https://www.w3.org/TR/css-contain-2/#containment-style)
inherits the starting quote level and keeps further changes inside the
subtree. Size query containers and `content-visibility: auto` or `hidden`
also establish style containment. A size constraint by itself does not.
Counter declarations on the container still affect its siblings. Its
children and generated boxes update local counters. Blink can read
outer values as a prefix of `counters()`. Gecko keeps the prefix when
that name was read before the first local write. WebKit starts with an
empty scope. In a WebKit size query container, `::after` still refers
to the first counter at that level when a sibling replaces it.
The silent keywords `no-open-quote` and
`no-close-quote` change that depth without drawing. The part after a
top-level slash in `content` is alternative text for assistive technology.
It does not contribute text, counters or images to a screenshot.

For automatic quotation marks the resolver uses the inherited language
only when painting a quote. Browser defaults can differ for the same
language tag, and the surrounding language can differ from that of a
`q` element. The built-in pairs cover common languages tested against
the browser. They are not a full locale database. For deterministic
punctuation across locales and browser versions, set `quotes` explicitly.
A serialized subtree containing `q` elements carries the suppression rule
for replaced pseudo-elements. Its SVG does not inherit the clone's head
stylesheet and would otherwise draw an extra pair of marks.
`quotes: none` suppresses the marks without resetting the nesting level.

When inlining computed styles, the cloner enumerates the document's
[supported longhands](https://drafts.csswg.org/cssom/#dom-window-getcomputedstyle)
once. It reads the resolved values again for each element. A computed
declaration already reflects the cascade, so the cloner skips individual
priority queries. The standalone style copy still reads `!important` on
specified declarations such as `element.style`. Each side
can shallow-clone its previous pseudo-element when all copied declarations
match. WebKit reparses rounded
corners differently on shallow clones, so it always applies the declarations
directly. Text, images and counters are generated separately for each instance.

`clone-resources.ts` watches stylesheets, imports, images, list markers and
embedded documents as soon as the clone is mounted. The iframe load event and
resource waits run in parallel. A ready document can proceed immediately.
Each group uses `resource-wait.ts` to subscribe, check late readiness
when necessary, and release its listeners and timers. `responsive-images.ts`
owns candidate selection and the request inputs used to recognize a retry.
The Canvas and foreign-object renderers consult the same selection without
depending on iframe, stylesheet or embed readiness.
An adopted child frame may initially expose a complete `about:blank`.
For eager same-origin HTTP(S) and `srcdoc` frames inside the capture,
wait for their own load or error events. They share a ten-second deadline
and an abort listener. The containment check follows slots and shadow
hosts. Lazy, opaque, unrelated and non-network embeds retain the short
grace period. The browser checks access to the resulting document,
including after redirects.

In foreign-object captures a live iframe must remain attached throughout
serialization. Moving it into a detached SVG would destroy its browsing
context and reloading it could send another request. While it is still
mounted, make an inert copy of the target subtree. For accessible child
documents, serialize a nested SVG using the current viewport, computed
styles, masked controls and already decoded images. Never move the child
document or copy its iframe URL or `srcdoc` into the image. Inaccessible
frames and those beyond the cumulative image budget keep the styled box.

The iframe bitmap and nested SVG already clip to the child viewport.
An overflow value propagated from the root, or from the body when the
root permits it, cannot also clip at the moving box. Doing so can erase
the entire contents at one viewport of horizontal scroll. Retain
independent inner scrollports, clip paths and paint containment. The
WebKit document root keeps the containing block and scope but omits the
extra paint clip. Its body can supply overflow when the root's horizontal
axis is visible and its vertical axis clips. The parser and the SVG path
use the same rules in the overflow descriptor.

For a scrolled child, the nested SVG stays at the viewport origin. A
positioned formatting context moves the document, preserving root zoom,
margins, writing direction and fixed descendants. The viewport supplies
the clip. Inert inner scrollers have no layout, so the serializer maps
only scrollports and out-of-flow boxes back to the mounted child for
offset parents, offsets and zoom. Those references are local to the
snapshot. A sticky box can overlap later static siblings. Keep those
siblings in flow to preserve paint order.

Root colour filters act on the viewport. On Core Graphics a standalone
brightness filter uses a signed coefficient with eight fractional bits
and truncates the resulting channel values. The same sRGB transfer and
capture-sized raster as the opacity path reproduce that behaviour.
Spatial and URL filters stay on their original box.

An iframe without a source (or with an explicit `about:blank`) can hold
a document written by its parent. For an accessible initial document
inside the target, the cloner snapshots the tree, base URL, doctype and
scroll position synchronously. Script elements, inline event handlers
and refresh directives are omitted. The new child uses its own viewport
and shares the capture's cancellation and cleanup. Populate it before the
outer `onclone` hook. The detached SVG pass does not repeat the user's
element filter on that copy. Independently navigated frames and `srcdoc`
still use their loaded documents. For a populated, accessible `srcdoc`
the cloner records viewport coordinates and the indices, names, IDs and
offsets of scrolled elements. This costs one additional read of the
child's element tree. Nested frames use the same check. No source nodes
are retained for replay. Restore after layout and before the parent hook
so its edits win. Skip stale destinations after navigation, an element
count change or a different tag or ID. Other dynamic changes made only
in the original window may not be present in the clone.

Foreign-object captures parse and serialize every computed style.
Each child SVG is encoded again inside its parent. On disposable clones
`FrameStyles` shares complete computed declarations for common HTML
boxes. It keeps up to 64 keys of 512 to 32,768 code units per document,
emits only repeated rules from the browser's CSS serialization, and
clears the lookup table before mounting. One detached declaration per
group supplies layout reads for scrolled documents. Position overrides
stay per element.

The generated rules share the existing style element and its CSP nonce.
If the browser rejects that sheet, restore inline styles before waiting
for resources and replaying scroll offsets. A subtree capture includes
only the rules it uses. Linked and embedded SVG stylesheets, shadow
trees and conflicting attributes keep the original inline path, as do
automatic content visibility boxes and unsupported elements. The
mounted document stays fully inline for `onclone` and
`removeContainer: false`. The detached copy of a child frame can still
share styles after the hook has returned.

Gecko may return the first outer image before nested SVG images paint.
This also affects a single frame with many distinct computed styles.
Decode each distinct child SVG once per capture before starting the
outer load. A failed decode falls back to the normal load without
cutting short the other decoders. Cancellation detaches the temporary
images. In WebKit, when a
translucent root has a solid backdrop on both sides, a per-channel SVG
transfer reproduces direct compositing. A filter needs a capture-sized
input to avoid blurring the edges at higher output scales. The original
viewport still controls CSS layout and media queries.

For `object` and `embed` with inline raster data, a visible source box
starts an extended wait. For unresolved images with no source box, check
the clone once after the initial 50 ms. A newly visible box keeps its
load listener until the same deadline. Suppressed fallback children with
no box in either document stop waiting at that first check.
A successful load on the clone and an unchanged URL select the existing
image painter.
The parser keeps fallback children on failure. Gecko can omit the error
event, so unresolved inline sources share a decode check per URL for the
duration of this wait. This check cannot authorize a successful paint.

On WebKit, the mount reads the empty iframe's bounds before adopting
the clone. Otherwise a media query in `picture` can select an image for
a zero-width viewport. Its load event can release the resource wait
while the replacement image for the real viewport is still pending.
A WebKit clone with registered fonts lays out its adopted root before
reading `document.fonts.ready`. The frame's initial document can otherwise
return an already resolved promise while the clone still uses a fallback.
Once fonts are ready, the mount restores the nested offsets and the
requested viewport position before `onclone`. It requests instant scrolling
so a page with smooth scrolling cannot expose an intermediate frame.
In WebKit, a scaled-down scroller can truncate an offset a second time
when it is written back. The mount checks the restored positions together,
then retries only the axes that fell short. Hook changes to nested scroll
positions survive the final window adjustment. After the hook, read back
both axes of the cloned window. Any engine can clamp a requested scroll
position when content shrinks or round a fractional offset. Convert client
rectangles using the settled position so the crop follows the target.

If cancellation wins before the callback starts, skip it and
remove the unfinished mount. An already started hook owns its side effects.
After the hook, layout can start loading a previously unused face. The
mount waits for that load before measuring the final box.

A hook can add an image, replace it or change the selected candidate.
The mount checks pending images in the target and its open shadow trees
after the hook resolves. The group shares one timeout and one abort
listener. Recheck cancellation after subscribing to the elements because
a hook may have replaced a listener method. A failed subscription, poll
or timeout callback rejects the wait and tears down the group.
An unchanged request that already timed out and a lazy load
deferred by the hook do not block the group. A replacement on the same
node can still load. Only timed-out images need a record of the base URL,
image attributes and preceding picture sources for this check. Gecko may
dispatch an earlier request's event while the replacement is still
pending. The mount retains the listeners until the current request
settles, times out or is cancelled.

Cancellable waits share a subscription to the original promise, including
an `onclone` or origin check result from another window. Adopting the
result before looking it up would create a new wrapper for each wait.
Cancelling one wait detaches that subscriber. The subscription still
handles a later rejection and delivers it to any remaining callers.
An abort or failed mount detaches listeners and removes the iframe.

The Canvas parser checks `content-visibility` after `onclone`, so a hook
can reveal hidden content or hide visible content. When the browser skips
a box's contents, its background, border and dimensions still participate
in painting. The parser omits the marker, replaced bitmap or form value,
legend measurement and descendant traversal. An omitted list marker still
advances the list. Non-atomic inline boxes, boxless wrappers and internal
table boxes follow the engine's containment behavior.

A closed `<details>` can give its descendants non-empty client rectangles.
After the hook, the parser checks the intervening `::details-content`
box in the clone's own window. Where the pseudo-element is unavailable,
it uses the element's `open` state. If the content is skipped, only the
first direct `<summary>` and generated boxes on the host participate in
parsing. A hidden first summary still occupies the heading slot.
Ordinary surrogate children cannot reproduce the slot's order.
`dom/details.ts` temporarily groups the generated boxes with the heading
after `onclone`. Both rendering paths restore the same nodes and inline
declarations even when the caller retains the frame. The foreign object
path reuses the heading styles copied during cloning unless a hook could
have changed the heading or its cascade. Early WebKit
uses a separate marker. The renderer checks readable author rules for
overrides before supplying a default triangle.

An offscreen clone can also skip an `auto` box. Its placeholder
size can then affect the target, its ancestors and following siblings.
For Canvas measurement, the cloner records potential auto boxes during
its existing style pass. After the hook, the renderer also checks inline
declarations added by the hook. It reads all surviving candidates before
writing any styles. Revealing the contents keeps layout, style and paint
containment, as well as any explicit size constraints. This happens
before responsive images and document dimensions are measured. Cleanup
restores the post-hook inline attributes, including on cancellation.
The shared `restoreInlineStyle` helper preserves the difference between
a missing attribute and an empty one. In Blink and some WebKit versions
a pending CSSOM write can otherwise leave `style=""` on a retained
node, changing which elements match `[style]`.
Nested documents and auto rules first encountered during parsing are
handled as each box is measured. Ancestor dimensions already read at
that point can still reflect a placeholder. Disabling normalization
preserves the browser's decision to skip content.

On the default private clone path, descendants under such a lock retain
their DOM structure, slot distribution and ignore filters. Reading their
scroll offsets or computed styles can cause the source browser to expose
a legend gap or advance a counter outside the lock. The cloner avoids
these reads and unnecessary bitmap copies. Referenced SVG content still
needs its paint styles. A clone hook, a retained container, different
viewport dimensions or a target inside the subtree requires the full
clone path because its contents can become visible. These cases may
still trigger the browser's forced layout behavior.

When the hook registers fonts in the clone, text measurement, groups and
the opaque text pass use that document's font set. Create the output canvas
and its 2D context in the configured window first. Temporarily adopting
that canvas into the clone for painting keeps the JavaScript objects in
their original realm. Adopt it back before releasing the iframe. A canvas
created directly in the iframe can keep the whole frame alive. Never adopt
a caller's canvas or change the source document's fonts.

**Open shadow roots** are rebuilt by `SlotCloner` on ordinary HTML hosts
and on inert substitutes for custom elements. Creating an empty host avoids
running a component constructor or importing an unfiltered clonable tree.
The cloner visits each light child once. The browser assigns named slots,
and a short-lived map replays explicit assignments in their original order.
The parser keeps the slot's own style, then reads its assigned nodes or its
fallback children. Generated boxes on a host surround its shadow content.
Inside a shadow root the cloner scopes the pseudo-element suppression rule
to that root.

For `foreignObjectRendering`, XML serialization would omit the shadow
trees. Temporary copies materialize their composed children and live form
values after `onclone`. Where SVG decoding loses a native widget, a
temporary input uses CSS gradients for Gecko sliders or a content-box
fill for WebKit colour wells. A `finally` block restores the cloned nodes even
when serialization fails. Closed shadow roots cannot be read.

Blink 120 exposes `contain` and `content-visibility` through direct
property reads but can omit them when iterating computed styles. The
cloner includes both names once in the property list for the document.

Gecko and WebKit may skip visible descendants with `content-visibility: auto`
when decoding the SVG as an image. The serializer temporarily makes
their contents visible and keeps layout, style and paint containment.
Any explicit size or inline-size containment also stays in effect.
Restoring the full style attribute preserves priorities and order.

DOM scroll offsets are properties, so XML cannot carry them. When the
capture includes scrolled elements or a clone hook could have changed the offsets, the
foreign-object renderer collects them before detaching the target. The
snapshot shifts the content, keeping each scrollport in place. Out-of-flow
boxes follow their offset parent. Temporary numeric rules in the SVG
avoid reparsing every inline property. A marker collision, an important
inline declaration or an incomplete style falls back to editing and
restoring the original attribute. The original styles, text nodes and
scroll positions are restored after serialization, including on error.
Native form controls keep their own scrolling behavior. Subpixel
offsets can still differ at fractional zoom. WebKit can expose the
same integer scroll position for two different physical offsets.

An SVG decoded as an image cannot fetch external HTML images. After
`onclone`, the foreign-object renderer can read an already decoded,
same-origin HTTP(S) bitmap. It writes a PNG to a temporary image with
the original presentation attributes. For a `picture`, the copy omits
the other sources so the browser cannot override that selection.
The snapshot reuses one canvas per context mode within a capture. It
retains at most one backing store between copies and clears it before
drawing a same-size bitmap. A failed canvas is discarded. Encoded images
still count cumulatively against the surface budget. Cleanup releases
all scratch pixels before awaiting the SVG.

Responsive images use an integer density at or above the capture scale
to retain their intrinsic CSS dimensions. A fresh image avoids the
extra requests that cloning a live `srcset` can start.

The temporary canvas is released after encoding. The encoded data
remains in the SVG, so all successful encodings count toward a single
surface budget. Each sampled pixel costs four budget units. The limit
is 4,194,304 sampled pixels in total and 8,192 per side. The browser's
encoder, URL strings and final output can use additional memory. On
WebKit the temporary SVG requests synchronous decoding of embedded
images. Even a successful `decode()` on the outer SVG can precede the
first paint of a large embedded bitmap.

Text in the decoded SVG image can land on a different pixel row from
the same markup in a live document. To isolate that error, compare an
inline SVG with a second copy decoded as an image at the requested
scale. The difference also affects native text without any clone code.

If the target lives inside a shadow root, the temporary iframe is mounted
there by default. The lookup uses the element's tree root. A link's
`host` property contains a domain name and cannot identify a shadow boundary.

`bitmap-clone.ts` copies a canvas or video frame with `drawImage`. It never
chooses a rendering context for the source canvas. With tainting disabled,
a one-pixel read on the copy tests origin cleanliness. A failed read
discards the copy. The capture can omit bitmap data outside its subtree
when it owns the clone and both nodes belong to the light DOM. An `onclone`
hook can move those elements and a retained iframe can expose them later,
so both cases keep the full copy. The cleanup path clears only private
temporary backing stores.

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
consecutive comments iteratively. It scans ASCII number tokens in place
and converts the complete numeric substring once, including any exponent.
The pool retains up to 40 tokenizer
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

Use `keyword()` for exact matches against a fixed set of computed strings.
It builds a map once per descriptor. The initial CSS string handles missing
values, and the fallback handles unknown identifiers. Aliases such as
`lower-latin` and `lower-alpha` point to the same enum member. Properties
that interpret components or prefixes keep their own parser.

#### CSSParsedDeclaration

`parseStandardProperties` in `css/parse.ts` reads each needed property once
and writes directly to typed fields. Each access uses a
fixed property name, so the browser can optimise repeated CSSOM reads
and TypeScript can check the result against its destination. The
`CSSParsedDeclaration` constructor in `css/index.ts` handles shorthands
and dependent values such as overflow and text decoration.

The declaration is a snapshot of paint inputs. Image sources always run
their resource registration on visible elements. When a layer is absent,
the renderer uses descriptor defaults for its geometry without asking
the browser to serialise unused values. Four explicit zero border widths
allow it to skip border colour and style reads. Border radii, background
clipping and border images still affect the output independently.

**Grouped facades** (`css/grouped/`) provide structured access:
- `styles.border.topColor` — alternative to `styles.borderTopColor`
- `styles.background.color` — alternative to `styles.backgroundColor`
- `styles.font.family` — alternative to `styles.fontFamily`
- `styles.layout.display` — alternative to `styles.display`

The flat API remains fully supported for backward compatibility.

A `WeakMap` gives each pure descriptor an LRU cache of up to 200 computed strings.
Each standard property reader binds its cache once. Inactive property
groups use their initial values. For example, a box without a background
image needs no background positions or sizes. Rounded corners can still
clip content when all four border widths are zero.

The parser reads computed display and opacity before constructing a child.
A hidden subtree needs no bitmap serialization, cache entries or nested
frame parsing. The same style object goes to the container, including
form controls. A hidden capture root still supplies bounds for the canvas.
Only pure results may be shared between contexts. Image descriptors bypass
the cache so each capture registers its own URLs and selects `image-set()`
candidates for its own device pixel ratio. The selected density belongs to
the CSS layer, so the same URL can appear at different natural sizes.

Within one capture, the background reader keeps up to 16 single gradients
by their exact computed value. Each element receives its own layer list.
Both the outer function and the parsed layer must be a gradient. This
excludes a gradient selected by `image-set()` and any list containing a
second layer, including a URL that must be registered on each visit.

For an [image set](https://drafts.csswg.org/css-images-4/#image-set-notation)
with optional formats, parsing keeps the layer's place in its property list.
Before preload, the renderer checks each distinct optional type once in the
clone. A hidden `<picture>` exposes the selected
[`<source>` width](https://html.spec.whatwg.org/multipage/embedded-content.html#the-source-element)
without requesting a candidate URL. CSS rejects parameters and, in Blink
and WebKit, the SVG hint. Only the winning image is parsed and registered.
Untyped sets and the baseline PNG, JPEG and GIF hints resolve immediately.

#### Calculations and colors

`css/types/safe-eval.ts` evaluates sums and products on the existing CSS
tokens. Nested groups and signed values survive parsing. Lengths resolve
against two percentage bases to defer the container size until paint.
Relative colors resolve channel names against the converted origin and
[inherit its alpha](https://drafts.csswg.org/css-color-5/#relative-colors)
when the alpha component is omitted.

Engines differ on the [Rec. 2020 transfer curve](https://drafts.csswg.org/css-color-4/#predefined-rec2020).
The first such conversion paints a mid-gray pixel to distinguish gamma 2.4
from the older curve. Both conversion directions share the result. When
canvas readback is blocked, the parser keeps the older curve.

Three Blink paint decisions are invisible to CSSOM. `core/features.ts`
checks the Chromium major version lazily for the sampling origin of
a single bitmap, the natural size used for SVG fitting, and the origin
of local backgrounds. Only the relevant Blink paints use these checks.
An unrecognised user agent selects the current behaviour. A browser
reporting a different version can therefore select the wrong geometry.
For reproducible tests, use the actual browser executable and vary the
display scale separately from the requested capture scale.

### Phase 3: Layout (`src/css/layout/`)

`Bounds` records dimensions and positions. `text.ts` uses `Intl.Segmenter`
indices as DOM offsets. It creates a single `Range` on demand per text node,
remeasuring wrapped words by grapheme. Whitespace can skip measurement
unless decoration or truncation needs the intervening advances.

An unspaced ASCII label that occupies one rectangle keeps its punctuation,
signs and digits together. For longer phrases the parser can use one
zero-area measurement canvas per tree. It checks that a shaped line has the
same advance as the DOM within 1/64 CSS pixel. For wrapped ASCII words it
searches the original word boundaries for each browser line break.
Adjacent fragments with equal top and height can disagree at their shared
edge by less than 1/64 CSS pixel. A larger gap or overlap on the same row
preserves the individual word origins. Even a two-word line can lose a
fractional glyph position if each word starts at a rounded range edge.
WebKit also rounds single-word origins. Other engines skip the search
when every line needs its own word and keep separate positions on short
decorated lines (fewer than three words per line on average) to preserve
the ends of the rules. A failed check falls back to individual positions.
Multilingual phrases need a single rectangle. WebKit snaps partial ranges to whole pixels, so a
stroked, centered or end-aligned phrase can also use the checked advance.
Letter spacing, vertical writing, truncation and direction overrides have
separate positioning requirements.

In Blink on macOS, the font hinting for `-webkit-font-smoothing: antialiased`
matches Canvas `textRendering = "geometricPrecision"`. The measurement and
painting contexts use that mode for the affected text and reset it for
normal siblings. Other platforms retain their native Canvas settings.

Only collapsed ASCII spaces can disappear at line edges. Non-breaking
and typographic spaces retain their advances. If the width accounts for
just one of two edge spaces in WebKit, a range over the leading space
identifies its side. The chosen text must still match the measured width.

Cloning and painting share `dom/layout-zoom.ts` with the parser. It reads
the effective CSS `zoom` and maps visual rectangles back to layout
coordinates. Each child inherits the accumulated scale and origin.
The capture root also needs the scale contributed by its ancestors. If
`currentCSSZoom` is unavailable, read computed zoom through the assigned
slot and shadow host before measuring or serializing the subtree.
Paint-time transforms apply each zoom once. Text retains page coordinates
so font selection and baseline rounding use the displayed size.
A descendant can override inherited `visibility: hidden`. The parser
prunes only `display: none` and boxes with zero opacity. An element with
`display: contents` still supplies inherited values for direct text and
participates in zoom calculations. It has no background, filter, clip or
opacity group. Children that share the parent's zoom can enter its flex
or grid paint order directly.

`dom/line-measurement.ts` measures control and list marker baselines in
the clone. A closed shadow root isolates batches of up to 128 probes.
Controls with matching geometry, language and font usually share a fixed
sample. On WebKit with snapped line boxes, a single-line editor can paint
half a CSS pixel below its external baseline. Measure its natural line
once per language and font, center that line in each content box and
round the final baseline to the output grid. For fallback glyphs the key
also includes the displayed text, measured as an inert text node. This
path covers horizontal text, email, number, search, URL and telephone
inputs up to 4,096 UTF-16 code units. Password controls always use the
fixed sample.
Gecko can expand a text range around fallback glyphs, so a second probe
compares the affected line's range with its enclosing inline box.
`dom/textarea-layout.ts` uses inert text nodes to measure complex horizontal
values up to 4,096 UTF-16 code units. Matching text, width, language and
layout styles share a probe within the batch. Each control keeps its own
position, scroll offsets and clip. Line searches cover the visible windows
with extra room for glyphs. Decorations, strokes and shadows keep the full
range. For left-to-right `pre-wrap` text without bidi runs, the length of a
previous line of the same measured width guides the first search step.
The browser's Range rectangles still determine every break. The hints
expire with the batch. In WebKit a partial range can omit the fractional
part of a tab stop. For preserved tabs, the probe measures a space in
the same font. It restores a fractional position only when one tab
stop fits inside the pixel returned by the range. With non-ASCII
text, numeric stops use the scripts listed in `textarea-layout.ts`.
For mixed text with a zoomed pixel length, a left-aligned line can
recover a stop after a tab without measuring the space glyph. Keep
the measured range for right-to-left fields and when the correction
would round to the same CSS pixel.

`white-space: break-spaces` retains consecutive spaces in both text
ranges and the textarea probe. In the streaming layout for simple or
large values, each space consumes width and permits a soft break.
Unlike `pre-wrap`, trailing spaces contribute to the line's alignment.

All multiline probes in a batch share a style reset in a closed shadow
root. Each row sets its own font, direction, wrapping and language.
Language selects the generic font face at every zoom. Probes share
results only at the same effective scale. Each editor translates its
own scroll window into page coordinates, including the origin of a
nested zoom. On WebKit, the inset follows the window's device pixel
grid, as it does when the browser lays out the editor.

Some supported browsers, including Blink before the
[Chrome 128 zoom change](https://developer.chrome.com/release-notes/128)
and WebKit 17.0, report client rectangles in unzoomed units. The existing
rectangle probe determines whether conversion is needed. Line boxes, word
ranges, numeric tabs and justification use the same viewport coordinates.
Only the range search converts the line boundary back to the browser's
units. On these Blink versions the baseline probe uses the editor's zoom
to retain fractional ascent even when the Canvas metric is rounded.

An editor with a pixel tab length can also expose an already scaled
computed value. For rows containing tabs, compare the declared and
computed lengths in the mounted probe batch before reading line boxes.
Undo the extra factor only on rows whose values differ. Space counts
do not require a computed style read.

Canvas clips to the local padding box before undoing the layout zoom
for measured runs. Font metrics, letter and word spacing use the displayed
size. If Blink kept the original optical size, the widest measured
run can identify the better advance. That path maps the runs back to
local coordinates and preserves their shared baseline.
When Blink exposes unscaled rectangles, a bitmap emoji can be the
widest run in a magnified editor. Its strike need not match the optical
size of a Latin face. Check the widest separate Latin run only when
other scripts do not complicate the match. Ignore differences below
half a pixel or 1/64 of the advance. Require a match within 1/64 px at
the original size. Each measured run then keeps its own coordinates
and paint order, with no extra segmentation or splitting of clusters.
Gecko can quantize a fractional Canvas font size while preserving the
integer baseline. For zoomed runs without letter spacing, compare both
advances against the measured range. Fit the glyphs around their origin
only when this reduces the error. The measured widths are local to the
field, so a fallback font in one control cannot affect the next.

The probe and its cache key include the paragraph and last-line
alignments. A forced break ends a paragraph. Justified words and
ideographs use individual ranges, keeping joining scripts and grapheme
clusters together. Gecko puts part of the justification gap inside the
ideograph's range. An unexpanded line gives the natural advance. In
WebKit, a second pass uses whole text nodes for visible justified runs
only, in batches of at most 4,096 runs. A refined origin must stay
inside the original pixel and on the same line. No extra text nodes are
needed for paragraphs outside the measured window.

Longer values and simple left-aligned lines use the streaming layout.
Store paragraph boundaries only for emitted rows when the last line
has a different alignment. Reset added word spacing before another
row. A nonwrapping value scrolls from inline-start.

Long editors can use a bounded sample of complete paragraphs to
position preserved tabs. At a deep scroll position, use an offset only
for an explicit integral line height, no indent, and a scroll height
matching the number of hard lines after padding. Count hard breaks
without allocating a line array. The key includes the sampled text,
relative scroll position, height and whether more content follows.
Use the measured rows only if they cover the window and glyph margins
or reach the end of the editor. Keep the original value and scroll
offset for the streaming fallback.

All probes are removed after measurement, including on failure. Canvas font
metrics provide a fallback.

`dom/list-item-counter.ts` resolves marker numbers in document order before
flex and grid paint sorting. Items with zero opacity still advance the
counter, while `display: none` suppresses it. Generated text and markers
share the initial value calculation but observe separate engine rules for
author resets and `li[value]`. See [CSS Lists 3, creating counters](https://drafts.csswg.org/css-lists-3/#creating-counters).

`css/types/functions/counter.ts` formats the number for both paths. Only
list markers receive punctuation. Numeric styles start at zero, alphabetic
styles at one. Fixed branches and stems use the
[CJK decimal fallback](https://www.w3.org/TR/css-counter-styles-3/#cjk-decimal)
outside their range. `ideographic-counter.ts` handles the four-digit groups
used by Chinese, Japanese and Korean styles. It defers separators until
the next nonzero digit. The paint model selects the native treatment of
implicit ones, group boundaries and the Japanese range. The browser suite
checks the exact strings in the clone and at `fillText`, then compares
their native layout with both `counter()` and `::marker`.

Disclosure counters follow the writing mode and direction of their
pseudo-element. Blink uses a triangle in a square inline box. The clone
clips a solid fill to that triangle and retains the transparent character
for `onclone`. Gecko and WebKit use text for these counters.

### Phase 4: Stacking Context (`src/render/stacking-context.ts`)

`parseStackingContexts(element)` traverses the parsed DOM tree and builds a
`StackingContext` tree that follows the [CSS Positioned Layout Module Level 3](https://www.w3.org/TR/css-position-3/#painting-order)
painting order:

1. Background & borders of the stacking context root
2. Negative z-index children
3. In-flow, non-positioned, block-level descendants
4. Non-positioned floating descendants
5. In-flow, inline-level, non-positioned descendants
6. Outlines for visible boxes in this stacking context
7. z-index: auto/0, opacity<1, and transform descendants
8. Positive z-index children

Contexts collect outlines lazily. Painting them here prevents normal-flow
content from covering an inset outline. The outline keeps ancestor clips
and the element's transforms without clipping to its own overflow box.
Solid rings use an even-odd fill. Patterned outlines reuse border geometry
after resolving each radius against the original box.

Flex and grid children paint in CSS `order` with stable ties. A feature check detects how the browser handles overlapping items with equal stacking levels. The renderer collects negative and positive stacking levels during traversal and sorts each completed group once.

Only positioned boxes and flex or grid items use their specified `z-index`.
A static box can still form a group through opacity, a filter or a transform.
Fixed and sticky boxes create stacking contexts even at `z-index: auto`.

Stacking and positioning have separate tests. For example,
`will-change: opacity` isolates paint while `will-change: transform` also
establishes a containing block. The latter can bring a fixed descendant
under the ancestor's overflow clip. The engine measures the positioning
effect of size containment on query containers and of filters where it
varies across browser versions. These tests do not introduce a paint
transform or a new clipping path.

Each `ElementPaint` in the tree holds an array of `IElementEffect` objects:
- **TransformEffect** — matrix transforms with origin offset (incl. the individual `rotate` property)
- **ClipEffect** — overflow/border-radius clipping via paths
- **OpacityEffect** — global alpha multiplication
- **ClipPathEffect** — CSS `clip-path` shapes and positioned `clip: rect()`.
  A bare geometry box shares the edge curves with border painting on
  engines that round its corners. A shape uses the box as its coordinate
  system. Native checkbox and radio themes can replace CSS border widths
  and radii. When a clip references a box, keep the original CSS geometry
  for clipping and reserve the theme bounds for the control itself.
- **BlendEffect** — `mix-blend-mode` composite operations. The renderer
  applies [`plus-lighter`](https://drafts.csswg.org/compositing-2/#plus-lighter)
  to the finished group with Canvas `lighter`. Background layers use only
  the shared blend modes.
- **FilterEffect** — CSS `filter` functions

Each paint holds paths for its own background, content and descendants.
Paths share their inherited prefix. The current surface boundary is part
of the lookup, so falling back to direct drawing recomputes the path.
Only overflow clips can be skipped between a positioned descendant and
its containing block. Transforms, opacity and shape clips stay in order.
An ordinary inline box can have a shorter line box than its children.
Its computed overflow does not clip those children, including inline
fallbacks for an `object`. Gecko still honours explicit `overflow: clip`.
Inline blocks, inline flex and inline grid containers retain their clips.

With `overflow: clip visible` or `visible clip`, only the constrained
axis stops at the padding edge. The other axis covers the inverse
projection of the current bitmap into user space. Resolve it again for
a text mask or a different group surface. A singular matrix falls back
to the padding path. Both clips remain finite, including under very
large translations. A descendant can inherit a single-axis clip while
the parent's background continues to use its own box.

Paint containment normally closes the other axis. WebKit can leave it
open, except on rounded or empty boxes. A WebKit group with opacity or
a filter limits that axis to the border box. When WebKit has actually
skipped the contents of an auto section, compare the source child's
visibility with and without the auto check before cloning. The initial
offscreen clone can report every such section as skipped. A changed
overflow declaration in `onclone` takes precedence.

Blink, Gecko and Skia-based WebKit composite single-axis groups by applying
the alpha during the final draw. This avoids an extra bitmap and a
second rounding of colour channels. WebKit on Core Graphics instead
rounds the intermediate alpha before the final draw. Filtered, masked, reflected or
blended groups and backdrop readers keep the separate pass.

Masked elements form real stacking contexts. `mask-renderer.ts` paints
layers back to front, resolving tile geometry against `mask-origin` and
clipping the result to `mask-clip`. Each layer combines with the alpha
surface below. The finished mask applies once with `destination-in`.
`mask-luminance.ts` converts colour to alpha before compositing a layer.
Solid fills and white fades avoid readback. Other luminance layers read
strips of at most 256 KiB in device coordinates. The bottom layer converts
in place. An upper layer temporarily reuses the group's raster budget
after filter decoding, and releases the scratch canvas on every exit.
`backdrop-filter.ts` samples the already painted portion of the current
surface, clips the result to the transformed border and releases its
temporary bitmaps. Isolated blend groups keep their own backdrop.

In Blink, a nested backdrop filter reads the foreground inside the
nearest backdrop root. An ancestor backdrop filter always creates a
root. A clip path can create one depending on the engine version. Paint-tree construction
tracks this boundary through transforms, position and z-index. An
intervening filter, opacity group, mask or blend already has an isolated
surface. Only request an extra surface if a descendant samples the
boundary. The same size limits and allocation fallback apply.

The computed `will-change` list can also establish this boundary in Blink.
Record a separate flag only for matching hints. A transform hint or a
custom property named `--opacity` must not cut off the backdrop. The
existing stacking classification still controls ordinary paint order.

The CSSOM reports the same declarations across changes to Blink's
compositor. Only consult the Blink version for an affected clip or hint.
A browser without a recognizable version uses current behaviour. The
regression tests put an inverting backdrop filter inside a green parent
above red. If an intervening clip isolates the inner filter, the clipped
area stays green. Otherwise it turns magenta.

- [Chromium 138](https://github.com/chromium/chromium/blob/138.0.7204.183/third_party/blink/renderer/platform/graphics/compositing_reasons.h#L151-L155)
  added isolation for `will-change: clip-path` and `will-change: mix-blend-mode`.
  Hints for opacity and filters already isolated the background.
- [Chromium 142](https://github.com/chromium/chromium/blob/142.0.7444.175/third_party/blink/renderer/core/paint/paint_property_tree_builder.cc#L1683-L1696)
  isolates the actual clip path when a descendant reads the backdrop.
- [Chromium 146](https://github.com/chromium/chromium/blob/146.0.7680.165/third_party/blink/renderer/platform/graphics/compositing_reasons.h#L165-L170)
  added hints for `mask` and `mask-image`.
- [Chromium 148](https://github.com/chromium/chromium/blob/148.0.7778.178/third_party/blink/renderer/core/paint/compositing/compositing_reason_finder.cc#L73-L99)
  uses resolved longhands, including the prefixed mask and clip-path hints.

When a single element specifies both `backdrop-filter` and
`mix-blend-mode`, draw the foreground as an isolated group. Blend that
group with the filtered backing so that transparent foreground pixels
leave it unchanged. A plain blend can use the destination directly.
In Blink, a colour-only foreground filter affects each layer separately,
including when the element has normal blending. Append the colour steps
to the backdrop pass and apply the same filter once to the foreground.
This leaves both cached chains unchanged. Blending descendants also see
the isolated foreground. With normal blending, paint the backing behind
the foreground using `destination-over` on its existing canvas. This
keeps a single antialiased clip on the parent. Complete the foreground
before painting either layer onto the parent.
If a filter, opacity, mask or reflection needs the combined image, use
the group's reserved output slot and release the foreground before the
next pass. A missing backdrop preserves the foreground's blend mode.

#### Layer coordinates

Layer placement and text rendering share one test for whole
half-turns. A half-turn reverses both axes, while other rotations
can mix them. The test reduces angles outside the safe integer range
before division to preserve the sign.

The paint tree records each transformed layer's shift separately from
layout. An ordinary descendant shares the accumulated offset. Only a
layer with its own transform applies a translation. The same local shift
is used for ink bounds, text masks and paint. This prevents double
rounding and keeps DOM text ranges in their original coordinates.

[Blink](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/core/paint/paint_property_tree_builder.cc#L696-L770)
keeps fractional positions through translation and along the unchanged
axis of a scale. For a turn or skew the layer starts on the CSS grid.
[Gecko](https://github.com/mozilla-firefox/firefox/blob/main/layout/painting/nsDisplayList.cpp#L6048-L6118)
applies the frame position separately from the transform origin. In the
tested Firefox builds, the layer starts on the CSS grid even for an
explicit identity transform. Keep a zoomed branch's existing layout
mapping and handle WebKit separately.

In the tested Firefox builds, a standard CSS filter can start its own
device grid. At 1.25× a panel at 14 CSS pixels starts at 17.5 device
pixels. A child 3 CSS pixels inside that panel starts at 21.5 device
pixels (17.5 plus 4). Round the panel's position on the CSS grid, then
round the child relative to that position. Keep the layout coordinates
for the filter's ink bounds. Move the completed surface back only once.

Only establish an offset if the rounded origin has a fractional device
coordinate or the panel needs to replace an inherited filter offset.
An opacity or mask group inside the panel shares that grid, including
after a CSS zoom. Transforms and SVG filter references retain their own
coordinate handling. The crop still covers pixels outside the viewport
that can contribute through a blur or shadow, within the surface budget.

For a solid, borderless Gecko background, align both rectangle edges in
device space if the transformed axes are still horizontal and vertical.
Keep the existing fractional path for oblique edges, a collapsed device
span, masks, filters, shadows, explicit clips, native control bounds and
rounded corners. The fill restores the previous context even on failure.

On WebKit the [layer translation](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/rendering/RenderLayer.cpp#L3944-L3980)
aligns to the output grid before the CSS transform. The local
`transform-origin` can still be fractional. Use the same layer grid for
text masks, ink bounds and paint. Include the snapped edge in the ink
before magnification to avoid cutting off the edge of a translucent group.

A [basic shape](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/rendering/paint/PaintClipPathScope.cpp#L59-L93)
uses a separate reference box. Snap its position and size independently.
Adjacent backgrounds still share rounded edges. Inside a transformed layer
a [canvas](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/rendering/RenderHTMLCanvas.cpp#L116-L149)
aligns its content to CSS pixels relative to that layer. A decoded video
has a separate content origin.

Gecko can align the two axes of a solid rectangular background
independently inside a magnified filter. A client rectangle supplies
the leading edges directly. The trailing edges depend on the measured
size as well. Keep texture sampling, curves, shadows and nested filters
on their respective grids.

#### Filter & opacity surface compositing

`surface-budget.ts` tracks pixel reservations and the single reusable sample
for each capture. A new reservation evicts that sample first. This lets
borders, tiles and controls share the same limit without importing the text
and geometry code that measures the extent of a composite group.

`surface-bounds.ts` computes the union of visible ink in local coordinates.
A per-capture weak map shares both bounds and rejections across nested
renderers. The viewport crop and the allocation decision remain specific
to each draw. `element-transform.ts` supplies the same transform order for
measuring and painting. Opacity and masks can rasterise on the output grid.
Blur, offsets and SVG regions use local coordinates, with extra sampling
density under magnification when the shared raster budget permits.
The group retains its isolation when a mask is fully opaque.
A single solid alpha gradient that exactly covers an untransformed
rectangular surface leaves every pixel unchanged under
`destination-in`. With the default mask geometry and a supported tile
size, the renderer can omit the mask canvas and final draw. Rounded
clips, backdrop filters, blending and other mask geometries keep
the full pass.

A transparent opacity or isolation wrapper around masked or blending
children can use just the union of their transformed ink. A wrapper with
paint of its own or directly rasterised children keeps the full box so
that the surface edge does not change interpolation.

`filter-surface.ts` applies standard functions in order to the assembled
subtree, then applies layer opacity once. When the chain ends in a referenced
SVG filter, drawing the decoded image at the group alpha saves a full-size
copy. A runtime pixel probe selects the
native Canvas backend. SVG can also express the ordered chain. Unsupported
subtrees or failed reservations take the direct path. A group refused
before painting still lets smaller descendants reserve surfaces. A failure
after painting starts uses the subtree fallback to avoid retrying nested
work at every ancestor. See the
[support matrix](./filter-support.md) for the remaining differences.

A neutral filter still isolates its group. Some Gecko builds round
translucent colours even at `brightness(1)`. Before skipping a neutral
colour pass, the renderer compares two low-alpha pixels painted with
and without the filter. It caches only that decision. A matching change
in both colour channels at unchanged alpha keeps the native pass.
Zero blur and full opacity alone bypass this check. If the probe cannot
read the pixels, the group keeps its usual identity shortcut.

Without a working Canvas filter, a standalone full `invert()` on a
layer at full opacity can complement RGB directly in unpremultiplied
sRGB bytes. It keeps alpha intact and uses at most one 65,536-pixel
readback strip. A separate destination leaves the source available
for the SVG fallback if pixel access fails. Chains with SVG references
keep the same colour pipeline across all their steps.

WebKit hosts without Canvas filters can finish decoding an SVG before
its embedded PNG is drawable. For a standard chain, the source is the
only possible origin of nonzero alpha. If the decoded image matches the
surface dimensions and fits in one readback strip (65,536 pixels), the
renderer can accept an immediate draw with visible ink or a confirmed
empty input. The delayed path clears and reuses that output on a miss.
Larger images and SVG references retain the initial delay. A referenced
filter can supply its own pixels even when its input is missing.

### Phase 5: Canvas Rendering (`src/render/canvas/`)

`render-target.ts` handles 2D context creation for both renderers. It
leaves caller-provided canvases at their original size and releases any
owned canvas if initialization fails. Group surfaces recover reserved
pixel dimensions by rounding. The returned image uses floored dimensions.

`CanvasRenderer.render(element)` parses the stacking context tree and
chooses the drawing surface. It then fills the configured background and
renders each stacking context in paint order. The capture target starts
a paint tree even when its CSS does not establish a stacking context.
In that case a blending descendant can see the canvas backdrop. An
isolated group uses its own background, including an opaque colour
that matches the canvas fill. Keep the source colour for filters and
background blending too. A translucent fill is still applied only once.

#### Backgrounds (`background-renderer.ts`)

Layers paint back to front. Shorter lists of positions, sizes, clips,
origins and blend modes cycle by layer index, including `none` slots. The
last layer determines the colour clip. Blended backgrounds use a separate
surface so the page behind the element cannot affect their colours.

An SVG can have an intrinsic ratio without either natural dimension.
In that case [automatic background sizing](https://www.w3.org/TR/css-backgrounds-3/#the-background-size)
fits the ratio inside the positioning area. A detached image may already
report a default viewport. For a supported static data URL,
`svg-image.ts` reads the opening tag after the original load succeeds.
The layout receives natural dimensions in CSS pixels. WebKit applies an
`image-set()` density to missing automatic dimensions as well.

Firefox 125 can report zero on either unspecified axis of a decoded
SVG, even when the image is drawable. For a completed, supported source,
the painter derives the missing axis from the viewBox and the other
length, or uses the CSS constraints when both lengths are absent. The
image element retains the density of its selected candidate. An explicit
zero length never becomes a fallback viewport.

When drawing requires a different SVG viewport, the painter decodes a
private data URL with adjusted root dimensions. Without a viewBox, fixed
axes and percentage lengths can still govern internal coordinates.
WebKit can instead assign the whole CSS tile to the root. For backgrounds
and masks, keep the selected density and a lone declared axis separate
from the detached decoder's fallback size. A length shorter than a device
pixel can also disappear before paint. Apply the measured tile rule
without changing the viewport used for an image element. The loader
uses the per-image timeout and the capture's cancellation signal. The derived URL
stays outside the resource cache and its user callbacks. A decode failure
falls back to the original image. This path neither parses a document nor
attaches SVG nodes to the page.

For an SVG in an `img`, [object-fit](https://www.w3.org/TR/css-images-3/#the-object-fit)
sets the viewport before the SVG applies its own `preserveAspectRatio`.
The default fill mode can still leave empty space inside that viewport.
A ratio alone does not impose a natural size limit for `none` or
`scale-down`. Blink uses the selected candidate's density for
`scale-down` when the SVG lacks a fixed axis. A fully specified size
follows the existing bitmap rule. Through [Chromium 133](https://github.com/chromium/chromium/blob/133.0.6943.141/third_party/blink/renderer/core/layout/layout_replaced.cc#L263-L311)
the decoded viewport supplied both size and ratio. Recover a common
candidate density before rounding each dimension to a layout unit.
The rounded `naturalWidth` and `naturalHeight` alone can change the ratio
of a small image selected at 3x.

[Chromium 134](https://github.com/chromium/chromium/blob/134.0.6998.165/third_party/blink/renderer/core/layout/layout_image.cc#L346-L355)
introduced natural SVG sizing. Its [scale-down calculation](https://github.com/chromium/chromium/blob/134.0.6998.165/third_party/blink/renderer/core/layout/layout_replaced.cc#L282-L309)
applied the candidate density a second time to a fixed size. For that
release, use an integral density estimate for two fixed dimensions.
With only a width, compare the contained width against a lower bound
on the scaled width. A fixed height alone uses the natural size even
at 1x. The width check avoids treating a 5px source reported as 1px
as a known 5x candidate. Very small images and fractional densities can
still differ. The rule applies only to fitted SVG images. Backgrounds,
masks and ordinary bitmaps retain their own sizing rules.

WebKit has used the laid-out size, the density-adjusted size and the
decoded size for the same responsive image. When the distinction affects
a fitted image, SVG tile or fractional clip, `core/features.ts` tests a
private 8 × 4 SVG at 2x. The detached dimensions can identify the layout
model directly. When needed, an 8 × 8 canvas distinguishes the other
models and checks percentage or subpixel tile sizing. The probe reads
only its own data. It releases the surface and applies a 250 ms timeout.
Concurrent captures share its result and can stop waiting independently.
Blocked decoding or readback preserves any known dimensions and leaves
other decisions on their default paths.

On the layout and density models a native-size bitmap with
`object-fit: none` can have an antialiased fractional content clip.
Keep the sampling rectangle aligned and trace the clip separately.
Splitting a straight edge avoids a hard rectangle clip in Core Graphics.
Curves, transforms, zoom and fractional device insets keep their own rules.

Mask layers resolve the positioning area and the clipping box separately.
An omitted mask size follows the same sizing rules as an explicit `auto`.
The renderer waits for an SVG viewport before changing the clip or the
compositing operation. When the viewBox alone sets the ratio,
a mask may already have fitted the SVG before the browser reports
rounded image dimensions. Gecko masks and cropped single-axis Blink
patterns avoid fitting it a second time. An explicit
`preserveAspectRatio` takes precedence. The viewport cache distinguishes
this case from a background with the same URL and dimensions.

Repeating SVG masks use the output resolution within the existing tile
limits. At a fractional boundary in Blink, a pattern that covers the
entire non-repeating axis may need a neighbouring pixel from each edge
for interpolation. The extra pixels stay inside the scratch bitmap. The
CSS period, clipping box and repeat direction stay unchanged.

Backgrounds, masks and replaced images share up to eight static SVG
sources per painter in LRU order.
Each entry checks the requested URL and density against the decoded image.
It can reuse its last two small viewport decodes, each limited to 65,536
CSS pixels of area. Larger variants bypass storage. The per-painter limit
of 1,048,576 viewport pixels bounds reuse independently of the shared
image cache. It does not measure the browser's internal SVG allocations.

`gradient-rasterizer.ts` paints linear, radial and conic gradients for
backgrounds, borders and masks. It resolves implied positions, clips
out-of-range stops at the interpolated colour and preserves the starting
offset of repeating gradients. Solid fills bypass gradient creation.
When drawing directly, each background renderer keeps the last set of
resolved stops. It can reuse the numeric values for the same gradient
and line length. A change in length can move stops specified in pixels.
The renderer still creates a Canvas gradient at each destination and
calculates the visible cycles and transforms there.

WebKit measures the [distance to the corner](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/style/values/images/StyleGradient.cpp#L208-L217)
before scaling a repeating ellipse. In a wide ellipse this can leave a
solid outer band. The [last generated stop](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/style/values/images/StyleGradient.cpp#L473-L577)
comes from the CSS list. Interior samples used for colour interpolation
cannot end a cycle. The renderer keeps the original cycle when it already
covers that distance. Transition hints and centres outside the tile keep
the geometric extent because their native stop placement can differ.

For [transition hints](https://www.w3.org/TR/css-images-3/#coloring-gradient-line)
and [interpolation spaces](https://www.w3.org/TR/css-images-4/#coloring-gradient-line),
the stop processor samples the curve before it reaches Canvas. It shares
the color conversion code with `color-mix()` and limits the number of extra
samples per gradient. Gradients with modern stops and no explicit space
normally use OKLab. Firefox 125 and 126 reject the interpolation clause
and use sRGB even for modern stops. Check the clause once, on demand.
A positive syntax check does not guarantee identical rasterization.
In particular, headless Firefox 127 can paint sRGB even with an explicit
OKLab clause. Keep explicit interpolation choices intact.

OKLab and OKLCH stops retain their original components for OKLab
interpolation. Lab, LCH and `color()` stops use their unrounded XYZ D65
coordinates. Packing to sRGB before mixing loses out-of-gamut channels
even when the final blend fits in sRGB. Packed endpoints are still
available to Canvas and to sRGB ramps.
On WebKit, a two-pixel repeating pattern distinguishes
the Skia sampler, which maps the stops into sRGB before interpolation. The
output canvas still uses sRGB. A blocked probe preserves the extended stops.

`calculateTileLayout` in `background.ts` resolves both background and mask
layers. The `round` keyword fits a whole number of tiles to an axis and may
resize the automatic dimension on the other axis. With `space`, two or more
tiles pin to the outer edges. A single tile keeps the specified position.
The pattern includes the transparent gap, so even tiny tiles use one fill.
The two renderers also share `tileOrigin`. Blink aligns the box to its
layout grid and retains fractional background positions. Gecko aligns the
positioned tile to device pixels. WebKit resolves percentages in the
aligned area and measures the tile and the distance to its predecessor
from the same edge. These choices matter for centred and repeating
patterns on elements laid out between device pixels.

In Blink, moving a pattern by a fraction of a pixel on one axis can
also soften a hard colour boundary on the other. With one spaced axis
and two integral device-pixel periods, the renderer can align the
gapless axis of an orthogonal linear gradient made of flat, opaque or
transparent bands. Continuous ramps, partial alpha and fractional periods
keep their original phase to preserve filtering and dithering.

Some Core Graphics canvases turn opaque gradient pixels into alpha 254.
A lazy probe checks the interior of a hard stop. On affected backends,
compositing several masks with a linear gradient uses a software mask
surface. The output canvas keeps its original settings.

For a small, axis-aligned two-colour hard stop, WebKit can dither a
repeated CSS tile differently from a Canvas gradient. Spaced backgrounds
and repeated alpha masks can use one native CSS tile at integer scales.
The private SVG contains only resolved numbers and fixed keywords. The
renderer checks an opaque point on its scratch canvas before copying any
pixels to the destination. Blocked images, blank tiles and inaccessible
pixels fall back to Canvas. Cancellation still stops the capture.
Masked groups can share up to four finished patterns per capture, each
at most 65,536 device pixels. The cache keys include both the output
scale and the repeat axes. Completion, cancellation and errors clear it.

At automatic size, a non-repeating WebKit axis can land wholly between
device pixel centres. For ordinary repeats and single images, WebKit
resolves definite lengths on the layout grid before applying an aspect
ratio or positioning the tile. A zero length stays empty. After a
negative offset, check the visible end before wrapping a rounded phase.
This follows the [background geometry calculations](https://chromium.googlesource.com/external/github.com/WebKit/webkit/%2B/012b8d2be44b8278f140438b1a09088c6dfc5c83/Source/WebCore/rendering/BackgroundPainter.cpp)
and the native comparisons in `render-regressions.mjs`.

A WebKit SVG viewport that rounds to zero on either CSS axis can stay
empty even at high device scales. Check the loaded data URL before
applying that rule. A substitute from a custom cache retains its own
content. A nonempty viewBox can use a one CSS pixel viewport without
changing the final device-pixel destination.

For a single Gecko bitmap background, keep the CSS position and size in
the local box until the transform is known. The [device grid](https://github.com/mozilla-firefox/firefox/blob/main/layout/base/nsLayoutUtils.cpp#L5758-L5799)
determines the decode size. A clipped axis can still span a fractional
number of pixels. Align the [sampling anchor](https://github.com/mozilla-firefox/firefox/blob/main/layout/base/nsLayoutUtils.cpp#L5820-L5871)
to the actual decoded image, including a fallback to the original bitmap.
When both axes shrink, Gecko can interpolate even with smoothing
disabled. Single backgrounds reuse the nearest-neighbour pattern and
edge clamping of replaced images. If the transform changes the scale or
the pattern cannot be created or positioned, use the original draw.
For a shrinking Gecko repeat with smoothing disabled, an intermediate
`drawImage` can still blur the texture. Use the cached original pattern
on integral, untransformed device grids with a length or edge anchor.
A nearest sample is ambiguous when its centre falls between two
texels. This can occur if the reduced source-to-target ratio has an
even numerator. A comparison of the lowest set bits detects such
ties without scanning the tile. Keep the canvas path for ambiguous
ties, one-device-pixel solid tiles, independently sized cache entries,
and image patterns that cannot accept a transform.
For interior percentages, resolve the Gecko sampling anchor before
creating the pattern. A fractional anchor can move the selected texel
even when the repeat period is an integer. Only use it on an aligned
box when both axes shrink. Allow two device pixels of rounding when
deciding whether five periods can fit.

[Dense repeats](https://github.com/mozilla-firefox/firefox/blob/main/gfx/thebes/gfxUtils.cpp#L308-L394)
can use an intermediate scaled tile. Check whether both dimensions
remain integral after the [float matrix calculation](https://github.com/mozilla-firefox/firefox/blob/main/gfx/2d/Matrix.h#L427-L448).
The vertical factor depends on the rounded determinant. A square tile
can therefore fail the exact size test on just one axis.
Keep the existing path if the [source bounds](https://github.com/mozilla-firefox/firefox/blob/main/layout/base/nsLayoutUtils.cpp#L5806-L5815)
could leave a partial row or column. For eligible tiles, consult the
active rectangular clips and the shared CSS edge probe. Only snap the
anchor to a whole device pixel when the full tile area is visible and
the probe confirms clamping. A blocked, blank or timed-out probe keeps
the ordinary tile path.
When the backend first scales a tile, resolve uniform ties independently
on each axis. Require a power-of-two period on each tied axis. A tie then
implies an even integer reduction, so every sample on that axis hits a
boundary. With other periods the native phase can vary along a long strip.
Normally both device periods must be even. For a single row or column,
require uniform ties in both directions and avoid half-pixel anchors.
Rounding at the seam can otherwise duplicate a row or column. A single
device pixel still uses the solid tile.
After snapping the anchor, move the origin by half a source texel on each
tied axis. This places the preceding texel at the centre of the sample.
The repeat period stays the same. Draws with different anchors can share
a pattern. Partial ties and unconfirmed grids keep the canvas path.
A rotated or reflected background preserves its fractional offset.
For a single borderless rectangular bitmap with a transparent backdrop,
the clip and the upright image can share one device grid. Effects and
rounded edges need the original path.
For `contain`, Gecko computes [the fitted length](https://github.com/mozilla-firefox/firefox/blob/main/layout/painting/nsImageRenderer.cpp#L420-L443)
in layout units and absorbs a gap smaller than one CSS pixel. Resolve
percentage positions against the resulting free space. When this fills
the entire visible area, even the default repeat needs only one draw.
When one magnified tile and part of its neighbour are visible on a
repeating axis, sample the source directly with a transformed pattern.
Keep the fractional period on that axis. Snap the axis spanning the box
and derive the sampling origin independently for each placement. Cache
the scaled pattern by image identity and period, without the placement.
A missing pattern or unsupported transform falls back to the tile canvas.
Dense patterns can select a [different reference tile](https://github.com/mozilla-firefox/firefox/blob/main/layout/base/nsLayoutUtils.cpp#L5715-L5748)
as the dirty region changes. Keep the regular tile path for those, for
shrinking images and for single-axis repeats. Masks, zoom and fixed or
local attachments retain their own positioning areas.

For a smooth `cover` or full-width percentage bitmap that matches both
edges on both axes, a neighbouring tile cannot be visible. Reuse the
single-image path for this exact fit when neither axis is reduced.
Keep the original layout extent of a full percentage. Converting a
rounded client rectangle back to layout units a second time can shift
the sampling anchor by one texel. Leave cropped covers, offset tiles,
non-unit image densities and custom smoothing quality on their normal
paths.

For a smooth bitmap filling a rectangular tile, the sampling anchor
may leave part of the first or last pixel uncovered. Copy just the edge
texels there and clip the original draw to the interior to preserve its
interpolation weights. Keep the ordinary draw for masks, background
blending and fractional clips. A shifted, shrinking axis can also use
the border slice when the shift spans at most one source pixel and
the outermost output pixel samples the centre of the edge texel.
Otherwise keep the full filter footprint.

For a single, non-repeated Blink bitmap, `positionSingleBitmap` resolves
the [position and destination](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/core/paint/background_image_geometry.cc#L567-L603)
on the display grid. [Chromium 120 and 121](https://github.com/chromium/chromium/blob/121.0.6167.85/third_party/blink/renderer/core/paint/background_image_geometry.cc#L764-L768)
also resolve the source position against that aligned area.
[Chromium 122](https://github.com/chromium/chromium/blob/122.0.6261.69/third_party/blink/renderer/core/paint/background_image_geometry.cc#L555-L563)
separates the two offsets. A negative offset selects a
fractional [source rectangle](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/core/paint/box_painter_base.cc#L647-L775).
This keeps a neighbouring sprite from shifting into the crop. A solid
opaque border can hide the leading edge, but translucent and patterned
borders still need the pixels underneath. A rotated or scaled draw uses
the full texture when the filter needs neighbouring texels. The two
axes must each cover at least 1.5 source pixels per device pixel for a
tight crop under those transforms. This is a sampling approximation.
SVG, zoom, text clips, fixed and local attachments use the general path.

For [fixed backgrounds](https://www.w3.org/TR/css-backgrounds-3/#the-background-attachment),
`dom/background-attachment.ts` resolves the viewport of the owning frame,
including its offset in the capture coordinate system. The element still
supplies the painting clip. Each tree shares one viewport and memoizes
the [transform boundaries](https://www.w3.org/TR/css-transforms-1/#transform-rendering)
of the composed ancestors it visits. WebKit also checks the ancestors of
the [enclosing layer](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/rendering/paint/BackgroundPainter.cpp#L665).
An in-flow child that shares this layer can behave differently from a
positioned child. A single tile covering the box draws at output resolution
without allocating a viewport-sized bitmap.

For local backgrounds the parser snapshots the signed offsets and
scrollable extent in layout units. The positioning area moves with
the content. Its clip intersects the stationary scrollport, including
for the colour beneath the last image. Blink and WebKit keep a rounded
content clip on the element. Gecko moves the content clip and
[ignores the bottom padding](https://github.com/mozilla-firefox/firefox/blob/main/layout/painting/nsCSSRendering.cpp#L2106-L2111)
at the end of the scrollable area. The renderer resolves each attachment
independently, including mixed lists and transparent layers.
Before [Chromium 147](https://chromium.googlesource.com/chromium/src/third_party/+/c62982e47193f1dcbd3cabb4e22e09abe01c08d2),
a background painted in the border box used the signed scroll offset.
A scrolling layer already accounted for the reversed origin. The
distinction matters for RTL, vertical writing and reverse flex axes.

In Gecko, a one-texel period has no distinct neighbour along that
axis. When both pattern ratios are exact, the original anchor can
select the correct texel on the other axis without drifting over
distant repetitions.

`tile-pattern.ts` bounds temporary raster sizes. Each call to
`createPattern` takes a snapshot. The renderer keeps up to 50 small
patterns. Keys include the gradient or decoded image identity, dimensions,
period, sampling scale, smoothing and repeat settings. The image identifiers
live in a renderer-local weak map. The last gradient retains its serialized
key so that identical tiles avoid serializing every stop on each draw.
Separately parsed gradients can still share a pattern when their values
match. Large patterns bypass the cache. Backgrounds
and masks draw non-repeated bitmaps directly. Repeated tiles retain source
detail up to the output scale.

On WebKit with Core Graphics a single linear gradient that covers its
box at device pixel boundaries can use a software tile. So can an opaque
wide repeating ellipse that starts at zero. There the last generated
stop determines the sampling radius. Both paths keep the direct fill
as a fallback when pattern creation fails. The software sampler matches
CSS more closely and avoids a GPU readback for each new pattern.
The cache key distinguishes this path from tiled, transformed or
composited fills. The hint applies only to temporary gradient canvases.
Gradient canvases are private to a renderer and sampling mode. They
never draw external images. They normally release their backing stores
after each snapshot. When the pattern cache fills, software gradients
may reuse a single bitmap of the same size. Reset the transform and clear
the previous pixels before each use, including for transparent stops.

This bitmap shares the per-capture reservation with decoded samples. It
cannot evict an existing image. A new surface reservation, a change of
size or background sampling mode, a failed draw or the end of the
capture releases the bitmap.
When the budget is full, retain no scratch pixels after the snapshot.

At capacity, a new, aligned rectangular ramp on the Core Graphics path
can bypass the pattern snapshot. The renderer reserves the tile, draws
it once on an `OffscreenCanvas` and transfers the bitmap to the output.
It drops the scratch backing store and closes the bitmap after the draw,
including on error. A marker in the same 50-entry cache admits a pattern
when that gradient occurs again. A cache hit on this marker or a
failed transfer disables further attempts in this renderer. Curved
clips and repeated or resampled tiles keep the pattern path.

WebKit can use different filters for CSS images and accelerated Canvas
draws. The renderer resamples at device scale on a CPU canvas. For a
bitmap reduction, Core Graphics needs the high-quality setting and Skia
matches CSS with the context's default. An explicit smoothing quality
continues to override both paths.

When drawing an oblique WebKit bitmap, nearest-neighbour sampling uses
the original pixels to avoid choosing a neighbour twice. WebKit Skia
also filters the original for smooth oblique draws and for fractional
device-pixel shifts. Core Graphics still needs the CPU pass for smooth
images. Keep the pre-sampled nearest path for aligned quarter turns,
including fractional translations along either axis. The tests compare
rotated stripes against CSS and check that the one-pass path reserves
no scratch bitmap.

Gecko can sample a reduced image differently in CSS and Canvas. For a
single image or background, size the high-quality resize from the length
of each transformed axis, including the output scale. A repeated tile has
its own raster grid. Never reduce an image in advance when either axis
would then need enlarging. A failed resize or a full surface budget
still leaves the direct draw available.

Pass an explicit smoothing quality to a context with a native setter.
Without it, assigning a quality creates an ordinary property that survives
`restore()`. Leave the caller's properties intact. Keep the direct draw
for low or medium quality and keep the bounded resizer available for high
quality. Resolve this before creating the image and background painters
so they make the same decision. Nearest-neighbour rendering still takes
precedence when smoothing is disabled.

The renderer keeps at most one decoded sample in the per-capture surface
budget, keyed by source, dimensions and smoothing. A different reservation
can evict it immediately. The capture releases it on every exit, and a
cancelled in-flight resize closes any late bitmap. Gecko aligns upright
replaced images on the projected grid. For a [translated fitted
image](https://github.com/mozilla-firefox/firefox/blob/main/layout/base/nsLayoutUtils.cpp#L5797-L5868),
use the same device offset for the clip, both destination edges and the
sampling anchor. Snap before converting back to CSS coordinates.
With nearest sampling at a fractional capture scale, an aligned source
with whole device-pixel dimensions can be mapped in one transform. This
keeps texel boundaries from moving when Canvas combines two scales.
A shifted sample or a fractional span still needs the original slices.
A direct draw with an explicit quality hint retains its original sampling
grid. An oblique transform preserves layout precision. Reflected and
quarter-turned objects retain the local grid for placement.

For WebKit Skia the Canvas renderer requests CPU rasterization on its
own small outputs (up to 65,536 device pixels). This matches CSS ellipse
coverage. Browsers can ignore the hint. Large pages with shadows benefit
from acceleration. Larger outputs, intermediate groups, caller-provided
canvases and foreign objects keep their normal context settings.
On larger canvases, a solid oval aligned to device pixels can use a
single CPU-rendered tile. It shares the background pattern cache and the
temporary surface budget. Non-aligned or oversized shapes, rotation and
unavailable surfaces keep the vector path.

For enlarged, dense or single-axis bitmap repeats, Gecko may interpolate
across tile boundaries or clamp each tile. A lazy two-pixel test compares
the first sample of a CSS repeat inside an SVG. It runs once and only uses
generated pixels. A blocked read, decode error or timeout retains the
per-tile sampling path. Each capture can stop waiting independently.

For enlarged WebKit Skia tiles with an integer device-pixel period, the
visible part of the next tile determines whether to sample across each
edge. A temporary one-pixel border copies the opposite edge on repeating
axes and extends the last pixel on clamped axes. The renderer releases
the scratch surface immediately and keeps the two modes separate in
the pattern cache. A failed reservation falls back to ordinary tiling.

A solid background with rounded corners and no border fills its path once.
The overflow clip still applies to descendants. The [supported browsers](./about.md#browser-compatibility)
provide Canvas `roundRect()` for rounded rectangles. Very large canvases can
lose antialiasing on clipped edges. A single gradient over a transparent
background fills the same path if its tiles cover the entire box. WebKit
retains its usual clip when both backing dimensions are below 16,384 pixels.
A smaller, non-repeating tile keeps its own boundary.

#### Borders (`border-renderer.ts`)

Solid borders of one colour use a single ring on square boxes to avoid
antialiased corner seams. The padding path accounts for different widths
on each side. The special paths for intrinsic sizes and legend gaps still
need equal widths.
Blink can also fill the outer and inner rounded rectangles together with
the even-odd rule. This requires a uniform solid border at least 2 CSS pixels
wide, non-touching corners, space for the inner box and an aligned transform.
Fieldsets with a legend and masked elements retain their individual paths.
For a uniform double border, `border-double.ts` divides the used width
into stripes on Blink's layout grid or in CSS pixels on Gecko.
Rounded Gecko edges retain fractional
positions at high density. WebKit aligns each stripe to its device grid
after layout-unit conversion and keeps separate antialiased joins for
opaque, high-density rectangles. Unequal sides and legend cutouts still
use the individual corner paths.

For straight patterned edges, `border-pattern.ts` fits dots and dashes to
the available length. On WebKit Skia, isolated edges and scaled strokes
retain their fractional phase. At unit scale, joined sides snap the phase
to whole pixels and keep the dash width constant. Rounded edges keep the
curved path.
For `inset`, `outset`, `groove` and `ridge`, `border-relief.ts` computes
the two shades. A single-pixel groove or ridge has room for one band.
For very dark borders, Safari 17.0 and 17.1 use the base colour and
one highlight. [WebKit 268265](https://commits.webkit.org/268265@main)
introduced two highlights in Safari 17.2. Only the dark WebKit path
checks the version. Unknown versions use the current shades.

`dom/table-borders.ts` resolves the table's border model across rows,
row groups and `display: contents` ancestors. Anonymous tables inherit
the model from the enclosing box. A weak map local to the tree walk
shares the model and largest competing border width between siblings.
In the separated model, row and column borders do not paint. In the
collapsed model, uniform relief borders can straddle the cell's client
rectangle. Compare layout insets against the declared width before
expanding the box, and keep the original geometry on ambiguous edges.
The rules for `inset` and `outset` follow
[CSS 2.2 §17.6](https://www.w3.org/TR/CSS22/tables.html#borders).

In Blink, `currentColor` can resolve to a different relief palette from
an explicit matching RGB colour. Where the table uses its text colour,
the parser avoids a probe. For ambiguous HTML cells the control border
probe checks the live colours in a single stylesheet after measurement.
The rule affects only colour on cells and is removed in `finally`.
If the host blocks or disables the sheet, the parser restores each inline
style after an individual check. A sheet can be readable while disabled.

At fractional scales a straight opaque border can share the same
snapped corners across all four sides. `BoundCurves` normalises the
outer radii once and constructs each
inset path on first use. Replaced content uses the content-edge radius.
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

Where Blink supports LCD text, the renderer can use a temporary opaque
canvas for a solid background. Gecko keeps its transparent backing
store because an opaque canvas can produce subpixel colour fringes
even when the page uses grayscale text. A filter, mask or text background clip
in a shared layer can affect the coverage of scaled runs. The stacking
pass tracks scale-only ancestors and those layer effects. A temporary
`opacity(1)` filter requests grayscale coverage for eligible horizontal
runs and is restored on failure. Caller-supplied canvases, text shadows
and strokes keep their usual path. Layer assignment remains an estimate.

WebKit with Skia can round an ordinary glyph baseline before transforming
the layer. The stacking pass marks a single transformed layer and its
descendants at 1× and 2× when both device extents are integral and
layout zoom is absent. Snap just the baseline in the local grid. The
font measurements are shared with untransformed text and stay unchanged.

`text-renderer.ts` paints horizontal and vertical text, including strokes,
shadows and `paint-order`. Stroke corners are round in Gecko. Blink
and WebKit use miter joins with a limit of four, including in documents
without user agent hints. A failed stroke restores the previous line
settings. Spaced graphemes keep their measured positions.
Joining scripts such as Arabic stay in runs so the browser can shape the
glyphs. When the canvas supports [letter spacing](https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/letterSpacing),
the renderer compares the spaced and unspaced advances with the DOM width.
Glyph masks use the same decision for `background-clip: text`.
`text-clip-renderer.ts` clips the visible background to tiles at capture
resolution. It uses the text renderer for glyphs, in-flow descendants,
decorations and emphasis. Text shadows are painted once in the content pass.

Generic families can resolve to different fonts by language. The parser
resolves `lang` at the capture root, including across shadow hosts. Children
inherit it until a new declaration or an explicit reset. Where supported,
the renderer sets [the Canvas language](https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/lang)
before the font on both measurement and drawing contexts. On Blink and WebKit
without this property, a private canvas resolves its font in a closed shadow tree
inside the clone. The parser detaches it before continuing DOM traversal.
It can reuse up to four zero-area probes per document for alternating faces
and languages. Painting keeps at most one canvas attached at a time. Switching
layers or leaving the paint pass releases it, including on failure or abort.
Caller-supplied canvases never move. Their previous language is preserved
even when it is a custom property outside the native save stack. Without
native language selection their generic fonts can still differ from the DOM.
Each text renderer caches up to 64 font and language combinations. `font-utils.ts`
keeps fractional ascent information for device-pixel rounding. It checks the
values returned by `measureText()`, including when a canvas adapter supplies
only part of a `TextMetrics` object. The baseline can use the font ascent alone.
Height requires both ascent and descent from the same box. If either value is
missing or `NaN`, the renderer tries the ink bounds of the sample, then the
caller's estimate. Zero is valid. These checks do not depend on a browser
version.

Gecko [quantizes Canvas font sizes](https://github.com/mozilla-firefox/firefox/blob/main/dom/canvas/CanvasRenderingContext2D.cpp#L3991-L4048).
At fractional sizes this sometimes shifts the baseline relative to a DOM
range. When a horizontal range differs in height by up to two pixels,
the renderer measures a space at 1024px to recover the proportions of
the font. It rounds the ascent and descent separately at the CSS size
and uses the result only if the sum matches the range. Each size retains
its own rounded result. A renderer can reuse up to eight reference faces
across sizes, keyed by the 1024px font and language. This probe creates
no DOM nodes and paints no extra text.
For a changed baseline and zero letter spacing, the renderer also scales
the original glyph run about that baseline by the ratio of CSS size to
Canvas size. It keeps stroke widths and decoration coordinates in CSS
pixels. Ranges with expanded fallback metrics keep their own origins.

Decorations propagate through in-flow descendants. The parser links each
run to the declaring styles, stopping at atomic inline and out-of-flow
boundaries. Ruby base text keeps its ancestor's decorations. The
annotation starts a separate chain, so a line declared on `rt` can
still reach its own descendants. Chrome 120 and WebKit 17 can report
a direct `rt` as a block. The parser recognizes this case while keeping
ordinary flex and grid items in the normal flow.
`text/text-decoration-renderer.ts` uses the declaring font for
offsets and thickness. It paints underlines and overlines behind glyphs,
then strikes over them. The surface planner includes decoration outsets
and shadows. Canvas omits the font's underline and strikeout tables.
For same-face runs on Core Graphics, the DOM ascent scales with the
decorating size. On WebKit Skia, font metrics round at each size. The
renderer measures the declaring size and reuses it for the entire run.
On Gecko, the renderer reuses an underscore measurement for the active
font and language. It helps distinguish hinted substitutes from the
declared face and estimate whether automatic strike widths snap to pixels.
Horizontal underlines and overlines share a stroke width. For automatic
placement the renderer limits the offset to the
[available descent](https://github.com/mozilla-firefox/firefox/blob/main/gfx/thebes/gfxFont.cpp#L4449)
and applies Gecko's [minimum gap](https://github.com/mozilla-firefox/firefox/blob/main/layout/generic/nsTextFrame.cpp#L5541)
of 1/16 em. It checks both edges of the font box before using a deep
CJK descent. A half-em underscore can also occur in Latin fonts.
Explicit widths and offsets take precedence. Fonts with different strike
metrics can still differ from native rendering.

An automatic horizontal strike has its own
[OS/2 thickness and position](https://learn.microsoft.com/en-us/typography/opentype/spec/os2#ystrikeoutsize).
Gecko [centres it on the font's original stroke](https://github.com/mozilla-firefox/firefox/blob/main/layout/painting/nsCSSRendering.cpp#L4438-L4447).
The renderer distinguishes the rounded default width from the floored
paint width. For a matching system face it uses the weight-dependent
offsets and thicknesses from the [MVAR table](https://learn.microsoft.com/en-us/typography/opentype/spec/mvar).
An unknown face keeps the em-based estimate. Strikes and underlines reuse
the same glyph measurement even when they occur on separate runs.

WebKit computes the [strike centre and stroke origin](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/rendering/paint/TextBoxPainter.cpp#L846-L850)
in single precision. A horizontal line then [snaps to the device grid](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/platform/graphics/GraphicsContext.cpp#L536-L558).
Rounding only the final coordinate can shift a 3x strike by a device pixel.
Waves keep their fractional origins.

Vertical rules use line-relative coordinates, including patterned strokes
and clips. In upright text the
[underline position](https://www.w3.org/TR/css-text-decor-4/#text-underline-position-property)
can swap the sides of the underline and overline. In sideways text the
alphabetic baseline rotates with the glyphs. The same physical side
determines how far an offscreen layer must extend. For vertical text in
Gecko, measured [font metrics](https://learn.microsoft.com/en-us/typography/opentype/spec/post)
approximate the underline of Arial, Times New Roman and their Liberation
substitutes. Generic families keep the em-based estimate.
In sideways text, Gecko rounds the physical baseline before applying the
rule offset. On FreeType the [font's strike position](https://github.com/mozilla-firefox/firefox/blob/main/gfx/thebes/gfxFT2FontBase.cpp#L391)
already includes an adjustment for snapping the stroke to a pixel.
For `text-underline-position: under`, Gecko uses the edge of the font
box. Blink uses the [normalized typographic descent](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/platform/fonts/simple_font_data.cc#L375-L414)
and leaves a pixel below the em. `text/underline-metrics.ts` keeps the
font estimates for those rules separate from the stroke and wave paths.

WebKit snaps the text box before rotating it. The original inline start
still affects the physical position of a rule. For decorated columns on
Core Graphics, a single whole-node Range read restores fractions lost in
partial ranges. The renderer uses it only when the column endpoints match
the contiguous run. Individual glyphs keep their own measured bounds.
Waves keep their fractional path origins. The control points follow
[WebKit's font-relative spacing](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/style/InlineTextBoxStyle.cpp#L152-L159).
Horizontal and sideways runs share the same `under` and `from-font`
positioning rules. For explicit positions, Blink and Gecko can reuse the
underscore measurement to distinguish a hinted substitute from the
declared family. The match uses both its advance and the font box. Each
renderer keeps the first 32 font and language combinations it probes,
plus the latest overflow entry. This preserves hits on alternating styles
even in a cycle larger than the cache. The overflow entry avoids repeated
measurements within a later run. Caches are allocated on first use and
never shared between captures.

When the face is unknown, the offset is estimated from the
measured descent or em size. Custom fonts, variable axes and substitutions
with similar metrics can still move the line.

Text emphasis walks grapheme clusters. The
[character exclusions](https://www.w3.org/TR/css-text-decor-3/#text-emphasis-style-property)
affect only the mark. The next cluster still starts at its normal advance.
Gecko can mark a [combining character](https://github.com/mozilla-firefox/firefox/blob/main/layout/generic/nsTextFrame.cpp#L2863-L2906)
attached to punctuation. Blink includes private-use glyphs. WebKit can
omit the mark if an icon is missing. As an estimate, the renderer checks
the base glyph against the advance and ink edges of a typically unmapped
private code point. A font with identical metrics for both can still
omit a mark. For a custom mark the renderer replaces just the pixel size
in the Canvas font string.

In Gecko, `text/emphasis.ts` paints the standard Unicode marks at half
size. Gecko [trims half the internal leading](https://github.com/mozilla-firefox/firefox/blob/main/gfx/src/nsFontMetrics.cpp#L276-L284)
on each edge of the two fonts. This places the centres of their em
squares three quarters of a body em apart. A single cluster already
has a measured advance, including any tab stop. The renderer measures
the mark once and keeps the fractional origin through the final draw.
Contexts without font box metrics still use the original shape paths.
Gecko [discards the text item](https://github.com/mozilla-firefox/firefox/blob/main/layout/generic/nsTextFrame.cpp#L5027-L5035),
including its marks, if both fill and stroke are transparent and there
are no shadows or decoration lines.

When Gecko reports [automatic placement](https://github.com/mozilla-firefox/firefox/blob/main/layout/style/nsStyleStruct.cpp#L3025-L3049),
the document language can differ from the browser UI language. The
existing line measurement batch adds a short marked line per language.
The side with extra leading reveals where the mark belongs. A missing
language and an explicit empty language stay distinct. If a fallback
glyph only increases the descent, marked runs still use the primary
font box when centring the mark.

Marked words keep a single text run. For unspaced horizontal Gecko
text, the layout pass reads the grapheme positions with its existing
Range. The renderer only retains the cluster strings, widths and
centres. A row of Han characters with a matching full-em advance
needs no additional range reads. Gecko [positions the mark by glyph advance](https://github.com/mozilla-firefox/firefox/blob/main/gfx/thebes/gfxFont.cpp#L2304-L2338),
which can differ from the caret stops of a ligature. Equal subdivisions
help identify lam–alef and common fi, fl, ff, ffi and ffl ligatures.
For an ff pair the renderer measures the pair once without kerning to
distinguish a joined glyph from two tightly spaced letters. This remains
an estimate for custom shaping and discretionary ligatures.

In Blink the shadow of a sideways glyph rotates with the glyph. The
shadow of an upright glyph in the same run keeps its physical offset.
`text/vertical.ts` shares this decision with the surface planner. The
paint bounds include both offsets when the upright glyph has a rule.
The two disclosure symbol sets ▴ ▸ ▾ ◂ and ▲ ▶ ▼ ◀ have an upright
[vertical orientation](https://www.unicode.org/Public/UCD/latest/ucd/VerticalOrientation.txt).
The vertical range gives the advance along the column, excluding trailing
letter spacing. Small glyphs use the ideographic baseline. The large
symbols use ink bounds in Blink and a central baseline in Gecko.
With Core Graphics, WebKit uses the line height of the system face for
larger triangles. Fallback faces can use distinct baselines for horizontal
and vertical pairs. With Skia, WebKit [exchanges the axes of the advance](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/platform/graphics/skia/FontSkia.cpp#L259-L271)
and [rotates around the text origin](https://github.com/WebKit/WebKit/blob/main/Source/WebCore/platform/graphics/skia/GraphicsContextSkia.cpp#L1313-L1321).
The renderer centres the font box and uses the descent as the horizontal
inset. Sideways text still rotates the glyph with the line.

The renderer groups contiguous grapheme ranges with the same horizontal
extent into a column. It draws the rule and its shadow once for the
column, then uses each range's original origin for the glyphs. This
keeps dots and waves continuous in both reading directions. A wrap or
gap starts a new rule.

Gecko can report the ink box of a fallback font for sideways glyphs.
If an explicit line height fills the content width, the renderer centres
the primary face there. It retains the DOM origins along the column and
leaves other line widths and automatic line heights alone.

#### Content (`content-renderer.ts`)

`renderReplacedElements` paints images, canvases, SVGs and iframes.
An empty or broken image with no alternative text can have a native frame.
On WebKit Skia, that frame is the outline of an integer region. Its inset
uses the document's device density, independently of the capture scale.
The browser's broken-image icon remains platform-specific. A cache failure
alone does not create a frame.

At non-integral scales above 1×, Gecko's missing-image frame
can have different widths on opposing sides. With an upright image,
whole CSS insets and an integer device translation, the renderer
rounds the inner and outer edges independently in device pixels.
Small boxes, zoom and fractional insets keep the CSS-space frame.

For inline SVG with visible overflow, the parser maps SVG geometry and stroke
extents to the content box. Some Gecko builds read the options passed to
`getBBox()` but return only the fill bounds. For the first nonempty SVG in
a cloned document, the parser requests a box without fill or stroke. If
it still has a size, the parser accounts for the stroke separately, as
in Blink and WebKit. An outer SVG encloses the exposed pixels while
the inner viewport keeps the original percentage and `viewBox` coordinates.
Drawing and compositing use the same expanded bounds. The ordinary viewport
remains the fallback for missing geometry and excessive bitmap sizes.

`renderFormElements` handles form controls. `input-widget.ts` paints a
colour swatch or a range thumb and track inside the content box. The
slider uses the browser's step-adjusted `valueAsNumber`, with a single
fraction calculation shared by Canvas and the SVG fallback. Neither
path paints the numeric or hexadecimal value as text.
The serialized SVG and Canvas paths share basic geometry and colours for
checkboxes and radios. The Canvas path aligns WebKit control edges before
centring the mark. On desktop WebKit a single isolated search field
distinguishes the fixed-height cell theme from the scalable vector
theme. The probe runs lazily and falls back to cells if layout is blocked.
For cells, `webkit-toggle.ts` models the four native sizes separately
from the CSS transform box. The selected face
uses a gradient, an approximate tint and a size-specific mark. Translucent
accents use the control's colour scheme. Narrow rounded bands reproduce
the rim without a blur or a temporary canvas for each field. Mini controls
omit the rim except for dark radios. These are measured approximations
and can vary with OS themes. Unstyled mobile controls, disabled controls,
and `appearance: none` do not use this desktop tint.

Vector controls fit a square at the leading edge of the CSS box. Its
vertical centre is calculated before snapping each edge to device pixels.
An explicit accent is adjusted in linear light and a disabled face
retains its tint. Canvas and SVG share the mark and range geometry.
The range thumb is a capsule that follows the step-adjusted value in
both writing directions. System colours and edge antialiasing can vary.

Gecko snaps in viewport coordinates, including ancestor
transforms, and truncates the square side after mapping the edges back.
The full paint tree resolves this geometry once. A standalone text clip
keeps it intact. The SVG fallback only has the control's local box.
For controls that lose a mark or cannot serialize `indeterminate`,
the temporary snapshot contains inline SVG paths and rectangles. Nested
background images could finish decoding after the first capture on
WebKit and Gecko. Colour swatches and Gecko sliders still use a temporary
button with a CSS background.
The base, rim and mark of a disabled control can have different alpha
values. They composite over the actual page background. On Adwaita the
slider track spans the border box and the thumb moves within the content
box. Disabled checkboxes and radios fade as a unit. A disabled mark uses
a budgeted, device-pixel-aligned surface to keep antialiased edges together.
Above 2x, small active marks can also use this surface on large canvases
to match the theme's edge coverage without changing the page backing store.
Fractional, rotated or over-budget boxes draw the mark and face directly
in separate regions without adding a CSS stacking context.
`control-frame.ts` owns these temporary surfaces. Above 2x, a light
desktop WebKit search field with the cell theme samples its two-pixel-density artwork at the
output resolution. Both surfaces count against the capture budget.
Rotated or fractional boxes retain a direct vector path.
The Adwaita frame keeps its own one-pixel rim and rounded corners without
changing CSS border widths used for layout. A text field's base colour
starts one device pixel inside that rim on dense displays. Disabled search
fields and list selections composite over the actual backdrop.
`select.ts` draws closed labels and visible listbox rows. A listbox reads
the current selection and the scrolled rectangles of options and groups.
Offscreen rows need no parsed style. WebKit with Skia and no Apple control
palette uses Adwaita selection colours and a fixed arrow at the inline end.
The label respects padding and the arrow is relative to the outer border.
`dom/text-control.ts` handles placeholders, transforms and masking
before measurement. A single line also ends a paragraph. Use the
computed `text-align-last` where available. With `auto`, a justified
label starts at its logical inline edge. WebKit list rows instead
follow the option's ordinary alignment. Canvas word spacing can expand
simple words separated by single spaces within one row. When an input
value is wider than its editor, anchor it at inline-start before applying
the live scroll offset. Buttons never paint placeholder text as a label.

Native buttons can occupy part of an input even when invisible. After
the tree walk, `measureInputInsets` reads the available width in a batch.
Gecko exposes a number editor's width through `clientWidth`. Blink and
WebKit expose the difference in scroll widths when the button is hidden.
A temporary indent forces overflow without replacing values. Each phase
reads every width before the next CSS change. WebKit search decorations
can also occupy the opposite edge. The style uses the capture nonce
and is removed in `finally`. Disabled DOM normalization skips this probe.
If the host blocks the measurement the CSS content box remains usable.
In Blink, snap the horizontal editor clip next to a button to CSS pixels
even at higher output scales. Use the original width for text placement.

For a centered or end-aligned inside disclosure marker, use the visual
inline-start edge of the first line's fragments. A single horizontal
text node can include several bidi runs or spaces with no ink. A single
taller inline can also serve as the anchor if it has one text child,
one fragment, static positioning and no horizontal margins. More complex
markup and unavailable geometry keep the content-box origin.

An unbreakable word or even a nonbreaking space can start on the second
line. Align the isolated marker using its own advance and the first
line's alignment. `text-align-last` then applies only to the text.
On an otherwise empty RTL line Blink can give the marker zero width.
With normal white space it can paint an overflowing symbol at a
fractional pixel origin and omit it at an integral origin. The offset
is truncated to a layout unit after centering. Restore half-unit
precision first when CSSOM has divided the coordinates by zoom.

An inside marker can leave too little room for a larger first inline,
even if the inline only contains a nonbreaking space. The line probe
uses the stored first fragment and its half-leading to estimate where
the inline's line starts. If that start falls below the midpoint of the
parent's first line, the marker keeps the parent's baseline. Otherwise
the inline's font and line height contribute to the shared probe.
This avoids an extra DOM measurement per list item. The same markup
can wrap differently across fonts, engines and operating systems.

The batched probe measures the marker advance, including the gap, once
per font, line geometry, marker type, direction and effective zoom.
A nonbreaking space supplies the taller inline's metrics without
joining adjacent Latin runs in an RTL probe. Read the result back in
local units. Shape system glyphs at their displayed size and snap the
baseline on the output grid in page coordinates. Blink places its
geometric symbol relative to the line's baseline on the layout grid.
For zoomed triangles on an axis-aligned canvas, project the vertices
to device pixels before passing them to Canvas. This avoids rounding
each local vertex to a float before applying the transform. Rotation
and skew retain the full Canvas transform.

The legacy WebKit control needs a real summary inside details.
Its local line and square are rounded separately under zoom, so the
content box can retain a fractional page origin.

`list-marker.ts` measures numbered, geometric and image markers before
layer allocation. It uses the first text run's baseline when available.
For disclosure markers it follows the engine's choice of
[triangle](https://github.com/chromium/chromium/blob/main/third_party/blink/renderer/core/layout/list/list_marker.cc)
or glyph. Gecko uses its bullet font for disclosure markers and ordinary
bullets. Some WebKit builds use the system font. Others paint smaller
triangles in the item's font. A hidden, isolated RTL item compares its
advance with three literal markers. The same layout includes an outside
marker in a vertical column. Its computed end margin reveals whether
WebKit reserves an extra gap. An inline marker reports an automatic width
and rotates with the line. A separate marker box can rotate clockwise even
in sideways-lr. Some builds use the item's font for RTL markers only.
Only WebKit disclosure markers or counters need these checks. Ambiguous
or blocked measurements keep the system font. In the earliest model a closed RTL marker points
left without a trailing space, while the generated counter points right.
The text model uses the [primary font ascent for the outside margin](https://github.com/WebKit/WebKit/blob/1ccc795fc157a43314a63e6e6d4c3706fd0a49f2/Source/WebCore/rendering/RenderListMarker.cpp#L385-L402).
Round the horizontal origin in the [inline direction](https://github.com/WebKit/WebKit/blob/1ccc795fc157a43314a63e6e6d4c3706fd0a49f2/Source/WebCore/platform/LayoutUnit.h#L775-L789).
Keep the full glyph width for painting. In vertical text, the suffix
affects placement while only the triangle occupies the painted cell.
Some versions expose only a decimal counter in computed content, or draw
a private details marker that cannot be distinguished from a hidden one.
The renderer cannot recover those symbols reliably.
WebKit also has two image marker layouts. A hidden list item checks
whether a generated inside marker shares a line with a single letter.
The font-sized layout applies the selected image density. The full-line
layout uses decoded dimensions. This measurement runs once, on demand
for an inside gradient or a marker with a non-unit density.
The renderer and surface planner share the same marker ink bounds within
one capture, including outside markers and their stroke. Without measured
ink the group uses the direct rendering fallback.

The clone retains `srcset` and `sizes` so the browser can lay out responsive
images at their natural CSS dimensions. `object-fit.ts` computes the
[concrete object size](https://www.w3.org/TR/css-images-3/#the-object-fit),
positions it in the content box and clips the result. The renderer converts
the source rectangle from CSS pixels to cached bitmap pixels before drawing.

Blink may select a higher-density cached image when the same element
loads in the clone. For completed responsive images, `responsive-images.ts`
can record the selected URL and source element in a weak map keyed by
capture context and clone. `displayedImage` checks the source, viewport, pixel ratio,
selection attributes and natural dimensions again before painting.
Both URLs must be same-origin HTTP(S) resources without an SVG
extension. Canvas still applies its cache and request policy. The
foreign-object renderer can copy a decoded bitmap under its existing
readback and surface limits. Cleanup drops the map on every exit.

Repeated thumbnails can reuse the last pair of same-origin raster
URLs verified by this capture. Both URLs must match exactly. The pair
is stored only for URLs of at most 2,048 characters each. Failures,
image data and application callbacks are never cached by this check.

After the clone hook, only images in the composed capture subtree need
automatic size measurements. This includes images moved into the target
by the hook and content assigned to a captured slot.

Eager loading in the clone can disable `sizes="auto"` on a lazy image
or its preceding `picture` sources. Even with the same URL, the natural
size can then change. After `onclone`, `resolveAutoSizes` compares both sets of
non-empty bounding boxes in a single read pass. When the sizes match
and selection inputs are unchanged, both renderers can use the source
bitmap and its intrinsic size. In WebKit, a zero reported width requires
a successful pattern probe of the clone before this substitution.

If the callback changes the displayed size, an eager fallback may no
longer represent the requested width. For simple same-origin width
candidates, a detached image asks the browser to select at the new
content width. The clone's attributes, CSS selectors and retained DOM
stay intact. There is no extra request if the displayed size still
matches or the eager candidate already has that width. This check can
fetch a new local bitmap. It uses one deadline for the group and drops
outstanding selections on timeout or cancellation. No probe runs if
the caller supplied a cache or custom origin check. Mixed origins,
density descriptors and picture sources with media conditions keep
the clone's own selection. Blink keeps its eager candidate when it
already covers the new width. This avoids replacing a previously
promoted candidate on a height-only resize, but can still select a
larger variant than a freshly resized lazy image.

A second direct image request for Canvas painting preserves an
`img` element's `no-referrer`, `same-origin`, `strict-origin` or `origin`
policy. If several elements share a URL and disagree, the deferred
request omits the referrer. Same-origin anonymous requests retain
anonymous mode. This does not enable credentialed remote loads or
change proxy routing. A caller-provided loader or proxy controls its
own request. Only a new fetch uses these settings. A cache hit or an
already started request for the same URL continues to use the existing
entry. Policy hints are scoped to one capture and contain no elements.

#### Effects (`effects-renderer.ts`)

The renderer keeps a saved transform or clip active when descending one
level in the effect path. A branch change restores the batch before
applying the next path. Failed draws unwind saved state before rejecting
the capture. The caller retains ownership of a supplied canvas.

## Key Design Patterns

### Property Descriptor Pattern

Every CSS property is self-contained in a descriptor file. Adding a new property:
1. Create `src/css/property-descriptors/<name>.ts` with the descriptor
2. Import it in `src/css/index.ts`
3. Add a typed field to `CSSParsedDeclaration`
4. Bind a reader in `src/css/parse.ts` and call it in `parseStandardProperties`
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

### Callback lifetime

The renderer does not await `onProgress` or `onError`. Their synchronous
exceptions and asynchronous rejections are logged independently of the
render result. A pending rejection handler retains the logger and hook
name, without access to the application callback or resource cache.
When logging is disabled and notifications return the same native promise
from this realm, one rejection handler suffices across captures. A weak
set tracks those promises. Logging still reports each failed notification
individually when enabled. Custom thenables and promises from other realms
are adopted on every call. Primitive return values require no async work.

Cancellation suppresses subsequent progress notifications. A signal can
fire as the painter returns, or in the 90% notification before cleanup.
Both renderers still follow the requested iframe cleanup policy. Discard
an internally allocated result, leave a supplied canvas with its owner and
reject with `AbortError`. Pixels already painted on a caller's canvas are
not rolled back. The 100% notification reports a completed capture.

### Image cache lifetime

Each capture collects unique URLs in its own queue and runs up to ten
loads at a time. A worker takes another URL as soon as its last image
settles. A load includes the origin check, optional proxy transfer and
bitmap decode. Timeouts cancel outstanding requests and clear handlers.
The loader uses the initiating window's image constructor and origin policy.
It can outlive that render, so each worker observes the load on behalf of
its own render. Cancelling a wait releases its callbacks even if another
render keeps the image alive or the custom origin check never settles.
A load can also finish before the browser settles `image.decode()`.
Completion, timeout and cancellation all detach its decode listener.

A worker can be waiting for another image when a shared request's
first consumer cancels. Each batch with a backlog exposes only its
unclaimed URLs to the shared cache. A cancelled worker drops its own
subscription immediately. The request stays available while another
queue needs it, even if that queue has no free slot yet. If the last
queue exits early, the cache cancels requests with no other readers.
Clearing the cache also releases requests kept only for queued readers.
A render that already observed a failure keeps that result for painting
and does not take ownership of a later retry.

A shared cache stores image promises in LRU order. Each render protects
its URLs from registration through painting, including images waiting
for a preload slot. A standalone preload protects its batch until it
settles. The first user needs only a set of URLs. When work overlaps,
the cache counts users per URL so one slow load cannot keep unrelated
images from completed captures alive. On release, at most `maxCacheSize`
idle entries remain alongside the images still in use. If the cache is
over its limit during an overlap, trimming scans the entries in LRU order
and skips protected URLs. Decoded memory usage depends on image dimensions.

Each render reports a failed resource once.
A throwing message getter or a value without a string conversion
uses a fallback diagnostic. Paint sites still receive the original
rejection. A later capture can retry the URL while an earlier capture still sees
its own failed result. Cancellation stops scheduling and
waiting for that render while other captures can still use in-flight loads.
When the last consumer of a pending entry detaches, its load is cancelled.
When the last render finishes, the cache trims to `maxCacheSize`.

Each parsed tree can reuse encoded URLs for up to 32 small inline SVGs
with identical serialized markup. The key includes dimensions and styles,
and markup longer than 8,192 characters bypasses this memo. The map is
discarded when parsing finishes. Image registration still uses the
capture's resource cache.

## Module guide

| Module | Responsibility |
| --- | --- |
| `core/render-element.ts` | Capture lifecycle, progress and cleanup |
| `core/callback.ts` | Isolate progress and error notifications from the capture |
| `core/cache-storage.ts` | Deferred image loading, shared entries, per-render errors and eviction |
| `core/image-loader.ts` | Origin checks, CORS, proxy transfers, timeouts and decoding |
| `dom/document-cloner.ts`, `dom/slot-cloner.ts` | DOM, shadow roots, slots and pseudo-elements |
| `dom/iframe-mount.ts`, `dom/clone-resources.ts` | Temporary document and resource readiness |
| `dom/resource-wait.ts`, `dom/responsive-images.ts` | Load subscriptions and responsive image selection |
| `dom/node-parser.ts`, `dom/dom-normalizer.ts` | Element containers, transforms and restoration |
| `dom/bitmap-clone.ts`, `dom/counter-styles.ts` | Bitmap ownership and implicit counters |
| `dom/line-measurement.ts`, `dom/textarea-layout.ts` | Batched control, marker and fallback glyph measurements |
| `css/parse.ts`, `css/index.ts` | Property readers, value caching and typed declarations |
| `render/stacking-context.ts`, `render/effects.ts` | Paint order and effects |
| `render/element-transform.ts`, `render/matrix.ts` | Transform order and coordinate spaces |
| `render/bound-curves.ts` | Border-radius curves per box edge |
| `canvas-renderer.ts`, `content-renderer.ts`, `replaced-image.ts` | Canvas pass, content dispatch and replaced elements |
| `select.ts`, `list-marker.ts` | Select controls and list markers |
| `text-renderer.ts`, `text-clip-renderer.ts`, `text/zoom.ts` | Text runs, glyph masks and zoomed fonts |
| `background-renderer.ts`, `gradient-rasterizer.ts`, `webkit-gradient.ts`, `tile-pattern.ts` | Background layers, gradients and tiling |
| `border-renderer.ts`, `border-image-renderer.ts` | Borders and nine-slice images |
| `filter-surface.ts`, `mask-renderer.ts`, `mask-luminance.ts`, `box-shadow-painter.ts` | Surface effects, mask composition and shadows |
| `surface-budget.ts` | Per-capture pixel budget, reusable samples and canvas release |
| `surface-bounds.ts`, `backdrop-filter.ts` | Visible ink, viewport cropping and backdrop sampling |

Files without a directory prefix live under `src/render/canvas/`.
