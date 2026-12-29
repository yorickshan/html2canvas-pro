# About

Before you get started with the script, there are a few things that are good to know regarding the 
script and some of its limitations.

## Introduction
The script lets you capture "screenshots" of web pages or parts of them, directly in the user's browser.
The screenshot is DOM-based and therefore may not be 100% accurate — it renders a representation
from the information available on the page, not a true pixel-level screenshot.

## How it works
The script traverses the DOM of the page it is loaded on. It gathers information on every element,
which it then uses to build a visual representation. It does not actually capture the screen —
instead, it reconstructs the page based on the CSS properties it finds in the DOM.
            
            
As a result, it is only able to render correctly properties that it understands, meaning there are many 
CSS properties which do not work. For a full list of supported CSS properties, check out the 
[supported features](./features) page.

## Limitations

Images must be readable under the browser's same-origin and CORS rules. For other image sources, see [proxy configuration](./proxy). A tainted source canvas can prevent access to the rendered pixels. A cross-origin iframe cannot be inspected, so its contents may be missing.

## Browser compatibility

The minimum supported versions are Chrome 120, Edge 120, Firefox 125 and Safari 17.0. The build uses the `browserslist` field in `package.json` to target JavaScript syntax for these browsers. Text layout uses native `Intl.Segmenter`. The package bundles no polyfills. Older versions are outside the maintenance policy.

CI exercises Chromium, Firefox and WebKit through Playwright. The WebKit job runs on macOS. Those jobs cover the engines bundled with the pinned Playwright release. Verify your target browser and device separately, especially for mobile WebViews, native controls, SVG, fonts and canvas size limits.

A supported browser can still lay out the source page differently. Compare a capture with the page in the same browser, at the same viewport and zoom. These examples describe tested builds.

| Tested environment | Effect on captures |
| --- | --- |
| Chrome and Edge 120 | CSS `zoom` can change the units used for DOM rectangles. The renderer measures that behavior. The browser does not lay out `sideways-lr` and `sideways-rl` text as newer versions do. |
| Firefox 125.0.3 | This build ignores CSS `zoom`. It also lacks the Canvas `imageSmoothingQuality` setting. Passing `'high'` keeps the renderer's bitmap resizer available for eligible images. |
| Playwright WebKit 17.0 | The Canvas context lacks native filters. Eligible layers can use the SVG filter path. Check form controls at high scales and generated list markers in both text directions. |

The renderer uses native image decoding, DOM ranges, Canvas transforms and rounded rectangles directly. It still checks layout and drawing behavior where supported engines differ. See [image smoothing](./features#image-smoothing-control) and [form controls](./features#form-controls).

The Playwright WebKit results cover the test engine. Test Safari and iOS on the devices you ship to.

For development, use Node.js 24.15 or newer within the 24.x line, jsdom 31 and the pnpm version pinned in `package.json`. A browser consumer does not need this test toolchain.
