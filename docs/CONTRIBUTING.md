# Contributing to html2canvas-pro

## Quick Start

The project uses [pnpm](https://pnpm.io); the exact version is pinned in the
`packageManager` field, so [Corepack](https://nodejs.org/api/corepack.html) picks it up
automatically. Use **Node.js 24.15 or later in the 24.x line** for the jsdom 31 test suite.

```bash
corepack pnpm install
corepack pnpm build       # TypeScript compile + Rolldown bundle
corepack pnpm unittest    # Vitest unit tests
corepack pnpm lint        # ESLint (src/, zero warnings allowed)
```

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

1. Import the descriptor in `src/css/parse.ts` and add a row to
   `STANDARD_PROPERTIES`. Its entries are the declaration field, descriptor
   and property name exposed by `CSSStyleDeclaration`.

   ```typescript
   ['myProperty', myProperty, 'myProperty'],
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
```

The benchmark interleaves runs and checks canvas dimensions. Use
`corepack pnpm test:render` for pixel comparisons. Flat colours are exact,
while gradient cases set a per-channel tolerance for interpolation and
dithering. Alpha must match in every case.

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
