# Why html2canvas-pro

html2canvas-pro has several advantages over the original html2canvas, including:

## Color Functions
- support color function `color()` (including relative colors)
- support color function `lab()`
- support color function `lch()`
- support color function `oklab()`
- support color function `oklch()`

## Layout & Rendering
- **`clip-path` support** — `inset()`, `rect()`, `xywh()`, `circle()`, `ellipse()`, `polygon()`, `path()`
- **[CSS masking](./features.md#mask-support)** supports alpha and luminance layers, independent clipping and the four standard composition operations.
- **`backdrop-filter`** — frosted-glass captures with the same filter-chain support as the filter surface path (see [Backdrop-filter support](./features#backdrop-filter-support))
- **`background-clip: text`** — gradient text rendered on a device-pixel surface, sharp at any `devicePixelRatio`
- **Complete gradient family** — `linear-gradient()`, `radial-gradient()`, `conic-gradient()` and all `repeating-*` variants
- **`object-fit` support** for `<img/>`
- **`writing-mode` support** — horizontal-tb, vertical-rl, vertical-lr
- **Image smoothing control** — CSS `image-rendering` property + `imageSmoothing`/`imageSmoothingQuality` options
- **Faithful box-shadows** — inset shadows, blur/border-radius scaling, and shadows that follow transformed ancestors ([v2.4.5](https://github.com/yorickshan/html2canvas-pro/blob/main/CHANGELOG.md))
- **Filter compositing** — eligible layers render full standard filter chains on a dedicated surface with correct layer `opacity`; see [filter support notes](./filter-support)
- **Counters & quotes** — `counter-increment` / `counter-reset` and the `quotes` property for `content`

## DOM Coverage
- **Shadow DOM & Web Components** — open shadow roots, named and manual slots, fallback content and automatic iframe placement
- **Custom elements** — clones preserve attributes and composed children without re-running the component constructor
- **Fieldset & legend** — legend bounds are centered like the browser does
- **CJK text** — correct alphabetic baseline with `letter-spacing`, and `white-space` aware textarea wrapping

## Developer Experience
- **Input validation** — Check capture options, output dimensions and proxy URLs. Use trusted DOM input and validate image destinations on the proxy server.
- **Performance monitoring** — Built-in `PerformanceMonitor` API for metrics collection
- **Error, progress & cancellation hooks** — `onError` callback, `onProgress` pipeline milestones and `AbortSignal` cancellation
- **TypeScript** — First-class type definitions included
- **Vitest** — Modern test runner for faster testing

## Performance
- Per-property LRU caches for computed CSS values
- Parallel image preloading with up to ten concurrent loads
- Native canvas filter fast path with a verified SVG fallback

## Bug Fixes
Fixed some [issues](https://github.com/yorickshan/html2canvas-pro/blob/main/CHANGELOG.md) from the original project.
