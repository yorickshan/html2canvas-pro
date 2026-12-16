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

CI exercises Chromium, Firefox and WebKit through Playwright. The WebKit job runs on macOS. Check the actual browser and device you deploy to, especially for SVG, fonts and canvas size limits.

The browser bundle uses modern JavaScript syntax and `Intl.Segmenter` for text layout. Check `typeof Intl.Segmenter === 'function'` before capture if you support older browsers. Provide a polyfill when it is missing.

For development, use Node.js 24.15 or newer within the 24.x line, jsdom 31 and the pnpm version pinned in `package.json`. A browser consumer does not need this test toolchain.
