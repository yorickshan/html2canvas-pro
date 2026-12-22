/**
 * End-to-end render benchmark: html2canvas-pro vs upstream html2canvas 1.4.1.
 *
 * Renders real fixtures in headless Chromium via Playwright, timing the full
 * clone → parse → rasterise pipeline of both libraries inside the same page,
 * with runs interleaved to cancel ordering / thermal bias.
 *
 * Prerequisites:
 *   corepack pnpm build                 # dist/ must match the current sources
 *   corepack pnpm exec playwright install chromium
 *
 * Run with:
 *   corepack pnpm bench:render
 *   BENCH_BASELINE=/path/to/previous/html2canvas-pro.js corepack pnpm bench:render
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PRO_UMD = path.join(ROOT, 'dist', 'html2canvas-pro.js');
const BASELINE = process.env.BENCH_BASELINE;
const COMPARISON_UMD = BASELINE
    ? path.resolve(BASELINE)
    : path.join(ROOT, 'node_modules/html2canvas/dist/html2canvas.min.js');
const comparison = BASELINE ? 'local baseline' : 'html2canvas 1.4.1';
const RUNS = 10;
const WARMUP = 2;
const RUN_TIMEOUT_MS = 60000;

const SIMPLE_FIXTURE = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    body { font-family: Arial, sans-serif; margin: 24px; color: #333; }
    .card { background: #fff; border: 1px solid #ddd; border-radius: 8px;
            box-shadow: 0 1px 3px rgba(0,0,0,.12); padding: 12px 16px; margin-bottom: 12px; }
    .card h3 { margin: 0 0 6px; font-size: 15px; }
    .card p { margin: 0; font-size: 13px; line-height: 1.5; }
    .banner { background: linear-gradient(90deg, #2980b9, #8e44ad); color: #fff;
              padding: 16px; border-radius: 8px; margin-bottom: 16px; }
</style></head><body>
    <div class="banner"><h1>Quarterly report</h1><p>Plain document benchmark fixture</p></div>
    ${Array.from(
        { length: 40 },
        (_, i) =>
            `<div class="card"><h3>Section ${i + 1}</h3><p>Lorem ipsum dolor sit amet, ` +
            'consectetur adipiscing elit, sed do eiusmod tempor incididunt ut labore et dolore ' +
            'magna aliqua. Ut enim ad minim veniam, quis nostrud exercitation ullamco laboris.</p></div>'
    ).join('\n    ')}
</body></html>`;

// Legacy CSS syntax only (hex/rgb colours, linear/radial gradients) so that the
// upstream library can complete it too — isolates pipeline speed from feature coverage.
const LARGE_FIXTURE = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    body { font-family: Arial, sans-serif; margin: 20px; color: #333; }
    .card { display: flex; gap: 12px; align-items: center;
            background: linear-gradient(135deg, rgb(255,255,255), rgb(240,244,250));
            border: 1px solid #d0d7de; border-radius: 10px;
            box-shadow: 0 2px 6px rgba(0,0,0,0.15); padding: 14px 16px; margin-bottom: 10px; }
    .avatar { flex: none; width: 44px; height: 44px; border-radius: 50%;
              background: radial-gradient(circle at 30% 30%, rgb(120,190,255), rgb(30,90,180)); }
    .card h3 { margin: 0 0 4px; font-size: 14px; }
    .card p { margin: 0; font-size: 12px; line-height: 1.5; color: #555; }
    .tag { display: inline-block; margin-left: 8px; padding: 1px 8px; border-radius: 999px;
           background: rgb(232,240,254); color: rgb(30,90,180); font-size: 11px; }
</style></head><body>
    ${Array.from({ length: 300 }, (_, i) => {
        const t = i * 37;
        const pastel = `rgb(${140 + (t % 100)}, ${190 + (t % 60)}, 255)`;
        return (
            `<div class="card"><div class="avatar" style="background: radial-gradient(circle at 30% 30%, ${pastel}, rgb(30,90,180))"></div>` +
            `<div><h3>Item ${i + 1} <span class="tag">active</span></h3>` +
            '<p>Lorem ipsum dolor sit amet, consectetur adipiscing elit, sed do eiusmod tempor ' +
            'incididunt ut labore et dolore magna aliqua ut enim ad minim veniam.</p></div></div>'
        );
    }).join('\n    ')}
</body></html>`;

// Icon-library style inline SVGs (stroke: currentColor, 1-4 children each),
// the shape of a typical app UI built with Lucide / Heroicons / Feather.
const ICON_SHAPES = [
    '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
    '<circle cx="12" cy="12" r="10"/><path d="M12 8v4"/><path d="M12 16h.01"/>',
    '<rect width="18" height="18" x="3" y="4" rx="2"/><path d="M16 2v4"/><path d="M8 2v4"/><path d="M3 10h18"/>',
    '<path d="M20 6 9 17l-5-5"/>',
    '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>'
];

const ICONS_FIXTURE = `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
    body { font-family: Arial, sans-serif; margin: 16px; color: #1f2937; }
    .row { display: flex; align-items: center; gap: 8px; padding: 6px 8px;
           border-bottom: 1px solid #e5e7eb; font-size: 13px; }
    .row:nth-child(odd) { color: #2563eb; }
    .icon { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2;
            stroke-linecap: round; stroke-linejoin: round; flex: none; }
</style></head><body>
    ${Array.from(
        { length: 100 },
        (_, i) =>
            `<div class="row"><span>Row ${i + 1}</span>` +
            Array.from(
                { length: 7 },
                (_, j) =>
                    '<svg class="icon" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">' +
                    `${ICON_SHAPES[(i + j) % ICON_SHAPES.length]}</svg>`
            ).join('') +
            '</div>'
    ).join('\n    ')}
</body></html>`;

// Keep every fixture in version control. This case measures feature coverage
// as well as timing, since upstream does not support all modern color syntax.
const MODERN_FIXTURE = `<!DOCTYPE html><style>
    body { margin: 16px; font: 16px Arial, sans-serif; display: grid; grid-template-columns: repeat(4,1fr); gap: 8px }
    article { border-radius: 12px; padding: 12px; color: oklch(35% 0.09 265);
              background: linear-gradient(120deg, oklch(96% 0.02 245), oklch(88% 0.08 195)); }
    span { display: block; width: 54px; height: 54px; border-radius: 50%;
           background: conic-gradient(oklch(65% 0.18 250) 70%, oklch(98% 0 0) 70%); }
</style><body>${Array.from({ length: 24 }, (_, i) => `<article><span></span>Region ${i + 1}</article>`).join('')}</body>`;

// Both bundles expose the global `html2canvas`, so the pro build is loaded first
// and aliased before the upstream build overwrites the global.
const installBench = () => {
    window.html2canvasPro = window.html2canvas;
    window.__run = async (globalName, selector) => {
        const start = performance.now();
        try {
            const canvas = await window[globalName](document.querySelector(selector), { logging: false, scale: 1 });
            return { ms: performance.now() - start, width: canvas.width, height: canvas.height };
        } catch (err) {
            return { error: String(err && err.message ? err.message : err) };
        }
    };
};

const timedRun = async (page, globalName, selector) => {
    let timer;
    try {
        return await Promise.race([
            page.evaluate(([name, selector]) => window.__run(name, selector), [globalName, selector]),
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error(`${globalName} timed out`)), RUN_TIMEOUT_MS);
            })
        ]);
    } finally {
        clearTimeout(timer);
    }
};

const stats = (values) => {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    const mean = values.reduce((sum, v) => sum + v, 0) / values.length;
    return {
        median: (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2,
        mean,
        min: sorted[0],
        max: sorted[sorted.length - 1]
    };
};

const fmt = (ms) => (ms == null ? '   n/a    ' : `${ms.toFixed(1)} ms`.padStart(9));

const benchFixture = async (page, label, fixture, check, count, selector = 'body') => {
    const pageErrors = [];
    const recordError = (err) => pageErrors.push(String(err));
    page.on('pageerror', recordError);
    await page.goto('about:blank');
    await page.setContent(fixture, { waitUntil: 'load' });
    if ((await page.locator(check).count()) !== count || !(await page.locator(selector).first().isVisible())) {
        throw new Error(`Unexpected benchmark content in ${label}`);
    }
    await page.addScriptTag({ path: PRO_UMD });
    await page.evaluate(installBench);
    await page.addScriptTag({ path: COMPARISON_UMD });
    const run = (name) => timedRun(page, name, selector);
    for (let i = 0; i < WARMUP; i++) {
        await run('html2canvasPro');
        await run('html2canvas');
    }
    const proTimes = [];
    let firstProError;
    const upstreamTimes = [];
    let upstreamFailures = 0;
    let firstUpstreamError = null;
    let firstSizes;
    for (let i = 0; i < RUNS; i++) {
        // Sequential runs; alternate which library goes first to cancel ordering bias.
        const proFirst = i % 2 === 0;
        const first = await run(proFirst ? 'html2canvasPro' : 'html2canvas');
        const second = await run(proFirst ? 'html2canvas' : 'html2canvasPro');
        const pro = proFirst ? first : second;
        const upstream = proFirst ? second : first;
        if (pro?.ms != null) proTimes.push(pro.ms);
        else firstProError ??= pro?.error;
        if (upstream?.ms != null) upstreamTimes.push(upstream.ms);
        else {
            upstreamFailures++;
            firstUpstreamError ??= upstream?.error ?? 'timeout';
        }
        if (pro?.ms != null && upstream?.ms != null) {
            const sizes = `pro ${pro.width}x${pro.height}, ${comparison} ${upstream.width}x${upstream.height}`;
            if (BASELINE && (pro.width !== upstream.width || pro.height !== upstream.height)) {
                throw new Error(`Canvas size mismatch for ${label}: ${sizes}`);
            }
            firstSizes ??= sizes;
        }
    }

    const pro = stats(proTimes);
    const up = stats(upstreamTimes);
    const speedup = proTimes.length === RUNS && upstreamTimes.length === RUNS ? up.median / pro.median : null;
    console.log(`\n[${label}]  (n=${RUNS} measured runs each, after ${WARMUP} warmups)`);
    if (firstSizes) console.log(`  canvas sizes: ${firstSizes}`);
    console.log(
        `  html2canvas-pro       median ${fmt(pro?.median)}  mean ${fmt(pro?.mean)}  min ${fmt(pro?.min)}  max ${fmt(pro?.max)}`
    );
    console.log(
        `  ${comparison.padEnd(22)}median ${fmt(up?.median)}  mean ${fmt(up?.mean)}  min ${fmt(up?.min)}  max ${fmt(up?.max)}`
    );
    console.log(`  speedup (median):     ${speedup ? `${speedup.toFixed(2)}x` : 'n/a'}`);
    if (proTimes.length < RUNS) {
        console.error(`  html2canvas-pro failed on ${RUNS - proTimes.length}/${RUNS} measured runs: ${firstProError}`);
        process.exitCode = 1;
    }
    if (upstreamFailures > 0) {
        console.log(`  ⚠ ${comparison} failed on ${upstreamFailures}/${RUNS} measured runs: ${firstUpstreamError}`);
        if (BASELINE) process.exitCode = 1;
    }
    if (pageErrors.length > 0) {
        console.log(`  ⚠ page errors: ${pageErrors.slice(0, 3).join(' | ')}`);
        if (BASELINE) process.exitCode = 1;
    }
    page.off('pageerror', recordError);
};

const pkg = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'));

console.log(`\nRender benchmark — html2canvas-pro ${pkg.version} vs ${comparison}`);
if (BASELINE) console.log(`Baseline: ${COMPARISON_UMD}`);
console.log('Chromium (Playwright, headless), scale: 1 pinned for both, runs interleaved\n');

const browser = await chromium.launch();
try {
    const page = await browser.newPage();
    console.log(`Chromium ${browser.version()}`);
    await benchFixture(page, 'simple document (40 cards and banner)', SIMPLE_FIXTURE, '.card', 40);
    await benchFixture(page, 'large document (300 cards)', LARGE_FIXTURE, '.card', 300);
    await benchFixture(page, 'one card in a 300-card document', LARGE_FIXTURE, '.card', 300, '.card');
    await benchFixture(page, 'icon-heavy document (700 SVG icons)', ICONS_FIXTURE, 'svg', 700);
    await benchFixture(page, 'modern CSS (24 cards, OKLCH and conic gradients)', MODERN_FIXTURE, 'article', 24);
} finally {
    await browser.close();
}
