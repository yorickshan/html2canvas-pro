import { defineConfig } from 'rolldown';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import * as numerics from './scripts/bundle-numerics';
import { internalProperties } from './scripts/bundle-properties';

const pkg = JSON.parse(readFileSync('./package.json', 'utf-8'));

const banner = `/*!
* ${pkg.name} ${pkg.version} <${pkg.homepage}>
* Copyright (c) 2024-present yorickshan and html2canvas-pro contributors
* Released under ${pkg.license} License
*/`;

// Keep the named exports reachable after collapsing the default export onto
// window.html2canvas — the bare function is what <script> consumers expect,
// but named exports (Validator, createDefaultValidator, …) are part of the
// public API surface in every other bundle format.
const umdFooter =
    'if (typeof window !== "undefined" && window.html2canvas && window.html2canvas.default) { ' +
    'window.html2canvasExports = window.html2canvas; ' +
    'window.html2canvas = window.html2canvas.default; }';

const inject: Record<string, [string, string]> = {};
for (const key of Object.keys(numerics)) {
    const owner = Object.hasOwn(Math, key) ? 'Math' : 'Number';
    inject[`${owner}.${key}`] = [resolve('scripts/bundle-numerics.ts'), key];
}

// Public documentation ships in the declarations, and the source maps
// retain the original TypeScript. Keep licences and tree-shaking hints.
const comments = { legal: true, annotation: true, jsdoc: false };
// UMD runs as a complete script. Only the module entry points need
// optimization hints for downstream bundlers.
const scriptComments = { ...comments, annotation: false };

// Keep full, local TypeScript maps for release assets. Consumers of the
// npm package should never request a map that isn't installed.
const production = {
    exports: 'named' as const,
    comments,
    sourcemap: 'hidden' as const,
    postBanner: banner,
    minify: {
        mangleProps: { include: internalProperties() },
        // A single-use exported function can otherwise be inlined into
        // the exports object as an anonymous function in CJS and UMD.
        compress: { keepNames: { function: true, class: true } },
        mangle: {
            reserved: [
                'html2canvas',
                'Html2CanvasConfig',
                'PerformanceMonitor',
                'Validator',
                'createDefaultValidator',
                'createStrictValidator'
            ]
        },
        codegen: { legalComments: 'inline' as const }
    }
};

const umd = {
    ...production,
    format: 'umd' as const,
    name: 'html2canvas',
    // Classic scripts can inherit a legacy document encoding when the
    // server omits the charset. Preserve the UTF-8 CSS counter literals.
    postBanner: '\uFEFF' + banner,
    comments: scriptComments,
    footer: umdFooter
};

export default defineConfig({
    input: 'src/index.ts',
    // Module paths are available in the source maps.
    experimental: { attachDebugInfo: 'none' },
    resolve: {
        extensions: ['.ts', '.js', '.json']
    },
    platform: 'browser',
    // Rolldown takes minimum versions like "chrome120" for syntax lowering.
    transform: { target: pkg.browserslist.map((query: string) => query.replace(' >= ', '')), inject },
    external: [],
    output: [
        { ...production, file: pkg.main, format: 'cjs' },
        { ...production, file: pkg.module, format: 'esm' },
        { ...umd, file: 'dist/html2canvas-pro.js' },
        {
            ...umd,
            file: 'dist/html2canvas-pro.min.js',
            minify: { ...production.minify, compress: true, mangle: true }
        }
    ]
});
