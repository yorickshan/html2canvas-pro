# Contributing to html2canvas-pro

## Quick Start

The project uses [pnpm](https://pnpm.io); the exact version is pinned in the
`packageManager` field, so [Corepack](https://nodejs.org/api/corepack.html) picks it up
automatically. Use **Node.js 24.15 or later in the 24.x line** for the jsdom 31 test suite.

```bash
corepack pnpm install --frozen-lockfile
corepack pnpm build       # TypeScript compile + Rolldown bundle
corepack pnpm unittest    # Vitest unit tests
corepack pnpm lint        # ESLint (src/, zero warnings allowed)
```

The `typescript7` alias supplies the native `tsc` used for builds and checks.
The `typescript` alias supplies the TypeScript 6 JavaScript API used by ESLint
and TypeDoc. Keep both paths working when changing the toolchain. After
building, verify the published entry points from the archive in a temporary
directory.

```bash
mkdir -p tmp
corepack pnpm pack --out tmp/html2canvas-pro.tgz
node scripts/check-package.mjs tmp/html2canvas-pro.tgz
```

The check measures the archive, unpacked files and each standalone entry
in bytes, including gzip at level 9. Compare like-for-like entries across
revisions. Removing source maps reduces install size without changing
the number of JavaScript bytes served to a browser.

The check loads ESM, CommonJS and both UMD bundles, exercises their public
APIs and compiles consumers with both compilers against the packaged
declarations. It also bundles a
browser client that imports only the configuration, validators and
performance monitor. That client should not pull in the CSS tokenizer,
image loader, canvas renderer, function argument parser or border
colour reader.

## Adding a New CSS Property

### Step 1: Create the property descriptor

Create `src/css/property-descriptors/<property-name>.ts`. Choose the parsing type:

```typescript
// For keyword-only properties (e.g., display: block | inline | none)
import { IPropertyIdentValueDescriptor, PropertyDescriptorParsingType } from '../property-descriptor';
import { Context } from '../../core/context';

export const enum MY_PROPERTY {
    VALUE_A = 0,
    VALUE_B = 1
}

export const myProperty: IPropertyIdentValueDescriptor<MY_PROPERTY> = {
    name: 'my-property',
    initialValue: 'value-a',
    prefix: false,   // true for -webkit- prefixed properties
    type: PropertyDescriptorParsingType.IDENT_VALUE,
    parse: (_context: Context, value: string) => {
        switch (value) {
            case 'value-b': return MY_PROPERTY.VALUE_B;
            case 'value-a':
            default: return MY_PROPERTY.VALUE_A;
        }
    }
};
```

For examples, see `opacity.ts` (single values), `background-image.ts` (lists),
`visibility.ts` (keywords), `background-color.ts` (typed values) and
`margin.ts` (raw tokens).

### Step 2: Register the property

1. Import the descriptor in `src/css/parse.ts` and bind a reader at module
   scope. Pass the capture context when reading the computed style in
   `parseStandardProperties`. The source can be null for hidden elements.
   Only gate a dependent property on an effect when it cannot influence
   any other paint step. For example, a background colour still needs
   `background-clip` when there is no background image.

   ```typescript
   const readMyProperty = reader(myProperty);

   // Inside parseStandardProperties
   target.myProperty = readMyProperty(context, source?.myProperty);
   ```

2. Import the descriptor in `src/css/index.ts` and declare the matching field
   on `CSSParsedDeclaration`.

   ```typescript
   myProperty!: ReturnType<typeof myProperty.parse>;
   ```

The cache shares values between captures. Treat cached results as immutable.
Use `skipCache: true` when parsing registers a resource or depends on the
current context. Add a test parsing the same value in two contexts.

### Step 3: Add rendering logic (if needed)

If the property affects visual rendering, add a handler in the appropriate renderer:
- **Background-related** → `src/render/canvas/background-renderer.ts`
- **Border-related** → `src/render/canvas/border-renderer.ts`
- **Content/layout-related** → `src/render/canvas/content-renderer.ts`
- **Transform/effect-related** → `src/render/stacking-context.ts` (add to `ElementPaint.effects`)

### Step 4: Add a unit test

Create or extend a test file in `src/css/property-descriptors/__tests__/`:

```typescript
import { deepStrictEqual } from 'assert';
import { myProperty } from '../my-property';
import { Context } from '../../../core/context';

vi.mock('../../../core/context');

it('parses "value-a"', () => {
    const context = {} as Context;
    deepStrictEqual(myProperty.parse(context, 'value-a'), 0);
});
```

### Step 5: Update docs

Update `docs/features.md` to list the newly supported property.

## Testing

### Running Tests

```bash
corepack pnpm unittest             # Vitest unit tests (single run)
corepack pnpm watch:unittest       # Vitest in watch mode
corepack pnpm unittest:coverage    # Vitest with V8 coverage
corepack pnpm typecheck            # Source and test TypeScript projects
corepack pnpm exec playwright install chromium firefox webkit
corepack pnpm test                 # Lint, types, unit tests, build and Chromium
corepack pnpm test:render          # Compare the current build to native browser pixels in all three engines
corepack pnpm reftests             # Rebuild and capture pages. Append -- --browser=firefox or -- --browser=webkit
corepack pnpm reftests-diff        # Screenshot reftest diffing (Vitest config)
corepack pnpm bench:render         # Timings with local fixtures and a pinned upstream package
corepack pnpm bench:css-parse      # CSS parse micro-benchmark
```

### Comparing two local builds

Build the starting revision and keep its UMD bundle outside `dist/`. The
next build clears that directory. Run both bundles in the same browser
on the same fixtures with the current benchmark script.

```bash
corepack pnpm build
BENCH_BASELINE=/path/to/previous/html2canvas-pro.js corepack pnpm bench:render
BENCH_LAYERS=1 BENCH_FORMS=1 BENCH_DOM=1 BENCH_BITMAP=1 BENCH_PIXELS=1 BENCH_BASELINE=/path/to/previous/html2canvas-pro.js corepack pnpm bench:render
BENCH_BROWSER=firefox BENCH_BITMAP=1 BENCH_BASELINE=/path/to/previous/html2canvas-pro.js corepack pnpm bench:render
BENCH_BROWSER=webkit BENCH_READBACK=1 BENCH_PIXELS=1 BENCH_BASELINE=/path/to/previous/html2canvas-pro.js corepack pnpm bench:render
BENCH_GRADIENTS=1 BENCH_PIXELS=1 BENCH_BASELINE=/path/to/previous/html2canvas-pro.js corepack pnpm bench:render
BENCH_BASELINE=/path/to/previous/html2canvas-pro.js node scripts/benchmarks/cancellation.bench.mjs
```

The benchmark interleaves runs and checks canvas dimensions. By default, each timed
run measures the call through promise resolution and releases its output
bitmap after recording the time and size. This keeps a large preceding
capture from depending on the timing of browser garbage collection.
Use the same benchmark script for both builds. `BENCH_LAYERS`
adds deeply nested opacity, filter, transform, mask and overflow cases.
`BENCH_DOM` adds 96 web components with distributed light DOM children,
a grid of 2,400 panels with 960 visible boxes and 300 generated labels.
`BENCH_FORMS` adds 200 controls with repeated line metrics, a long editor,
100 repeated and 100 distinct multilingual textareas, and 18 scrolled editors.
`BENCH_BITMAP` captures 120 repeated data-URL backgrounds, a 3840 × 2160
canvas, a panel next to it, 64 thumbnails and 400 small icons.
`BENCH_GRADIENTS` adds three 720 × 440 grids with 792 backgrounds each.
They exercise a shared 32-stop linear gradient, a repeating OKLCH radial
gradient with a transition hint and 792 individually colored gradients.
Use `BENCH_BROWSER` to select `chromium`
(the default), `firefox` or `webkit`. Compare timings within one engine
on the same machine. The output must say `local baseline` when comparing
two local builds.

`BENCH_READBACK=1` includes reading all pixels in 256-row strips in each
timed run. Use it to measure the cost of obtaining the bitmap on engines
that defer drawing until the next canvas operation. This timing includes
the pixel transfer. Compare the two builds with the same setting.

`BENCH_PIXELS`
requires a local baseline. It compares a separate pair of captures in
strips outside the timed runs and rejects blank output. Changed pixels
can reflect a rendering fix. Check them against a native screenshot.

The cancellation benchmark runs in Chromium with three warmups and 50
measured renders per case. A pending origin check exercises cancellation
and image timeout separately. Two other cases leave progress and error
callbacks pending. A fifth case cancels a capture while a simulated
`image.decode()` is pending. Each render's error callback holds a 256 KiB
buffer.
The script checks notification counts and iframe cleanup, then reports
the change in buffer storage after forced garbage collection. Process
memory and GPU usage are outside this measurement. A 60-second deadline
in Node also catches batches that never settle.

Keep the minimum versions in `package.json` (`browserslist`), the README and [browser compatibility](./about.md#browser-compatibility) in sync. Each query must specify a single lower bound such as `chrome >= 120`. The build uses these bounds for syntax lowering. Test browser APIs in the target version as well. For a local Chrome or Edge executable, rebuild first and run

```sh
CHROMIUM_EXECUTABLE_PATH=/path/to/browser corepack pnpm test:render chromium
```

`corepack pnpm test:render` compares native screenshots at 1× and 2×,
checks text layout, and exercises cancellation and failed draws on
caller-owned canvases. Search fields and double borders also run at 3×.
Selected search and transformed control cases run at 7×. Flat colours
are exact. Gradient cases
set a per-channel tolerance for interpolation and dithering. Alpha must
match in every case. Legacy gradient tests also sample a native 7×
reference at the corresponding pixel centres to separate geometry from
low-resolution colour banding. The runner reports direct 1× differences.
On WebKit, viewport tests also capture a transparent scrollbar track.
If the native captures differ, a coloured track must independently
identify every affected pixel and the original shade must match.
The one-pixel groove check uses the complete solid contour and records
the native join separately. Both comparisons cover the full bitmap.
The pending font cases serve Inter from the installed VitePress package
through a Playwright route so no external font server is required.
Add engine-specific pixel cases to `engineSamples` in
`scripts/render-regressions.mjs`. The shared runner includes the scale
and fixture name in its failure report and timeout message. A failed
pixel comparison saves both images under `tmp/snapshot-diffs/`, for
example `firefox-2x-gecko-shifted-cover-native.png` and
`firefox-2x-gecko-shifted-cover-actual.png`. A case can use the same
name at different scales. Use a unique name within each scale.

Keep text and language fixtures in `scripts/render-text-regressions.mjs`,
native widget tests in `scripts/render-control-regressions.mjs` and
custom checks on canvas, image and video elements in `scripts/render-bitmap-regressions.mjs`.
For a widget state shared by both rendering paths, use `captureControls`
to check output dimensions and sample colours from the same live fields.

### Reftest baselines

Visual baselines live in `tests/results/<test>!Chrome.png` and are asserted
in CI against captures from the **ubuntu-24.04 x86_64 runner**. Font
rasterisation differs per OS and distro, so a baseline captured on macOS (or
any non-runner environment) will fail CI even when the render is correct —
this has happened more than once.

**Always capture baselines with the container script**, which reproduces the
runner exactly (same distro, architecture, and Playwright-installed fonts):

```bash
bash scripts/recapture-baselines-linux.sh
# then copy what you need:
cp 'tmp/reftests/<test>!Chrome.png' tests/results/
```

The script builds with the locked Linux dependencies in Docker and copies
the captures back to `tmp/reftests/`. Your local `node_modules/`, `dist/`
and `build/` remain unchanged. Docker can reuse the dependency and browser
layers on subsequent runs.

Requires Docker (OrbStack on Apple Silicon is fine). If you cannot run it,
open the PR without the baseline and ask the maintainer to capture it — do
not commit a locally captured PNG.

### Test Structure

Tests are colocated with source in `__tests__/` directories:
- `src/css/property-descriptors/__tests__/` — CSS property parsing tests
- `src/css/types/__tests__/` — CSS type tests (color, image, etc.)
- `src/render/canvas/__tests__/` — Renderer tests
- `src/dom/__tests__/` — DOM cloning tests
- `src/core/__tests__/` — Core utility tests

## Code Style

- TypeScript strict mode (`noUncheckedIndexedAccess` enabled — use the `at()` helpers from `src/core/util` for indexing that the grammar already guarantees)
- No `any` in production code (use proper types or `unknown` with narrowing)
- Prefer `const enum` for enum values that appear at runtime
- Use `import type` for type-only imports to avoid circular dependencies
- Match surrounding code style — the codebase uses semicolons, single quotes, 4-space indentation

## Build System

```
tsc (tsconfig.build.json) → typed dist
Rolldown → CJS bundle (dist/html2canvas-pro.cjs)
        → ESM bundle (dist/html2canvas-pro.esm.js)
        → UMD bundle (dist/html2canvas-pro.js)
        → UMD minified bundle (dist/html2canvas-pro.min.js)
+ scripts/prepare-types.mjs (NodeNext-compatible declaration paths)
+ scripts/create-reftest-list.ts (build/reftests.js)
+ scripts/bundle-filter-surface.mjs (filter surface regression bundle)
```

- `corepack pnpm build` — full build (tsc + rolldown + reftest list)
- All four entries are standalone and minified. The standard UMD, ESM and
  CommonJS entries preserve public function and class names. All bundles
  retain licences. ESM and CommonJS also retain the annotations
  that let downstream bundlers remove unused initializers. Only mark an
  initializer as pure if dropping its result cannot change other code.
- `scripts/bundle-properties.ts` selects internal names across the full
  module graph. A property can occur on more than one type. Reserve names
  used by host APIs, options or dynamic keys across the entire bundle.
  When adding a browser extension, declare its keys in `src/global.d.ts`
  or explicitly exclude the spelling and test the packed bundle.
- `scripts/bundle-numerics.ts` shares frequently used, receiver-independent
  math operations. Keep each binding separate for tree shaking.
- Keep the UTF-8 byte order mark at the start of both UMD files. Without
  a charset in the response, classic scripts can inherit the page encoding
  and corrupt non-ASCII list markers or fail to parse.
- The declarations contain API documentation. Local builds write hidden
  source maps with embedded TypeScript to `dist/`. The release workflow
  attaches them to the matching GitHub release. Keep the maps out of npm
  and avoid dangling `sourceMappingURL` comments.
- Git hooks (Husky + lint-staged) run prettier + eslint on staged files

## Release Process

Run this command from a clean `main` checkout when you are ready to publish.

```bash
corepack pnpm release <version>  # e.g., corepack pnpm release patch
```

The script accepts `major`, `minor`, `patch`, `premajor`, `preminor`, `prepatch`, `prerelease` or an explicit semantic version. It updates the package version and changelog, commits both files and creates an annotated tag. It then pushes `main` and that tag to `origin` in one atomic operation. Other local tags stay local.

If the push fails, the commit and tag remain in your checkout. Check the remote and resolve the cause before retrying the push. Running `pnpm release patch` again would bump the version again.

The tag push triggers CI. You can also run **Create Release** on `main` in GitHub Actions. That workflow uses the same script and explicitly dispatches CI on the tag. CI checks the packed archive against ESM, CommonJS and TypeScript consumers. Publishing waits for unit, browser and filter jobs. npm receives that tested archive using trusted publishing. Prereleases go to `next`, stable versions to `latest`. The GitHub release is created after npm succeeds.

### API documentation

Run `corepack pnpm docs:api` and `corepack pnpm docs:build` to check both documentation builds. The TypeDoc 0.28.20 patch uses the public minimatch method for partial matches. Recheck the patch when upgrading TypeDoc and remove it when upstream supports the installed minimatch release.

## Architecture Reference

See [ARCHITECTURE.md](./ARCHITECTURE.md) for a detailed walkthrough of the rendering pipeline,
key design patterns, and file size reference.
