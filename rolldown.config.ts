import { defineConfig } from 'rolldown';
import { readFileSync } from 'fs';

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

const baseInput = {
    input: 'src/index.ts',
    // Source maps already identify every original module. Avoid repeating
    // the paths as line comments in each of the three readable bundles.
    experimental: { attachDebugInfo: 'none' as const },
    resolve: {
        extensions: ['.ts', '.js', '.json']
    },
    platform: 'browser' as const,
    // Rolldown takes minimum versions like "chrome120" for syntax lowering.
    transform: { target: pkg.browserslist.map((query: string) => query.replace(' >= ', '')) },
    external: []
};

// Public documentation ships in the declarations, and the source maps
// retain the original TypeScript. Keep licences and tree-shaking hints.
const comments = { legal: true, annotation: true, jsdoc: false };
// UMD runs as a complete script. Only the module entry points need
// optimization hints for downstream bundlers.
const scriptComments = { ...comments, annotation: false };

export default defineConfig([
    // CJS bundle (for Node.js require())
    {
        ...baseInput,
        output: {
            file: 'dist/html2canvas-pro.cjs',
            format: 'cjs',
            exports: 'named',
            comments,
            banner,
            sourcemap: true
        }
    },
    // ESM bundle
    {
        ...baseInput,
        output: {
            file: pkg.module,
            format: 'esm',
            exports: 'named',
            comments,
            banner,
            sourcemap: true
        }
    },
    // UMD bundle (for browser <script> tag)
    {
        ...baseInput,
        output: {
            file: 'dist/html2canvas-pro.js',
            format: 'umd',
            name: 'html2canvas',
            exports: 'named',
            comments: scriptComments,
            banner,
            footer: umdFooter,
            sourcemap: true
        }
    },
    // Minified UMD bundle
    {
        ...baseInput,
        output: {
            file: 'dist/html2canvas-pro.min.js',
            format: 'umd',
            name: 'html2canvas',
            exports: 'named',
            comments: scriptComments,
            banner,
            footer: umdFooter,
            minify: {
                compress: true,
                mangle: true,
                codegen: {
                    legalComments: 'inline'
                }
            }
        }
    }
]);
