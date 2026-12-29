/**
 * End-to-end render benchmark: html2canvas-pro vs upstream html2canvas 1.4.1.
 *
 * Renders real fixtures in Playwright (Chromium by default), timing the full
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
 *   BENCH_LAYERS=1 BENCH_FORMS=1 BENCH_DOM=1 BENCH_BITMAP=1 BENCH_PIXELS=1 BENCH_BASELINE=/path/to/before.js corepack pnpm bench:render
 *   BENCH_BROWSER=firefox BENCH_BITMAP=1 BENCH_BASELINE=/path/to/before.js corepack pnpm bench:render
 *   BENCH_BROWSER=webkit BENCH_READBACK=1 BENCH_PIXELS=1 BENCH_BASELINE=/path/to/before.js corepack pnpm bench:render
 *   BENCH_GRADIENTS=1 BENCH_PIXELS=1 BENCH_BASELINE=/path/to/before.js corepack pnpm bench:render
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, firefox, webkit } from 'playwright';
import { PNG } from 'pngjs';
import { evaluateWithTimeout } from './evaluate.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PRO_UMD = path.join(ROOT, 'dist', 'html2canvas-pro.js');
const BASELINE = process.env.BENCH_BASELINE;
const COMPARISON_UMD = BASELINE
    ? path.resolve(BASELINE)
    : path.join(ROOT, 'node_modules/html2canvas/dist/html2canvas.min.js');
const comparison = BASELINE ? 'local baseline' : 'html2canvas 1.4.1';
const engines = { chromium, firefox, webkit };
const engine = process.env.BENCH_BROWSER ?? 'chromium';
if (!Object.hasOwn(engines, engine)) throw new Error(`Unknown benchmark browser: ${engine}`);
const checkPixels = process.env.BENCH_PIXELS === '1';
const timeReadback = process.env.BENCH_READBACK === '1';
if (checkPixels && !BASELINE) throw new Error('BENCH_PIXELS requires a local BENCH_BASELINE');
const RUNS = 10;
const WARMUP = 2;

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

// Hold tile count and output size constant. The distinct case exercises
// cache misses using one different computed value per tile.
const gradientGrid = (image) => {
    const cells =
        typeof image === 'string'
            ? '<i></i>'.repeat(792)
            : Array.from({ length: 792 }, (_, i) => `<i style="background-image:${image(i)}"></i>`).join('');
    return `<!doctype html><style>
        body{margin:0}main{display:grid;grid-template-columns:repeat(36,20px);width:720px}
        i{height:20px;background-image:${typeof image === 'string' ? image : 'none'}}
    </style><main>${cells}</main>`;
};

// Exercise both the composited and direct paths without a large output
// bitmap dominating layout and ancestor traversal. Each group has siblings.
const nestedLayers = (kind, depth) => {
    const effects = [
        'opacity:.997',
        'filter:brightness(1)',
        'transform:translate(0,0)',
        'mask:linear-gradient(black,black)'
    ];
    const leaf = kind === 'list' ? 'display:list-item;list-style:none' : kind === 'clip' ? 'clip-path:inset(1px)' : '';
    let tree = `<div style="background:#123;width:32px;height:20px;${leaf}"></div>`;
    for (let i = 0; i < depth; i++) {
        const style = kind === 'flat' ? '' : effects[i % effects.length];
        tree = `<div style="${style}">${tree}${'<span></span>'.repeat(4)}</div>`;
    }
    return `<!doctype html><style>*{margin:0}main{width:48px;height:36px}div{width:40px;height:32px}</style><main>${tree}</main>`;
};

const nestedClips = (depth) => `<!doctype html><style>
    *{margin:0}main{width:100px;height:60px}div{width:80px;height:48px;overflow:hidden;background:rgba(120,0,0,.05)}
</style><main>${'<div>'.repeat(depth - 1)}<div style="background:red"></div>${'</div>'.repeat(depth - 1)}</main>`;

// Fields share a few line boxes. Constrain the single-line controls enough
// that guessing the baseline from the content height can clip their ink.
const slottedCards = `<!doctype html><style>
    body {margin:0}
    main {display:grid;grid-template-columns:repeat(8,120px);width:960px;font:16px/24px Arial}
    x-item {display:block;padding:4px;border-bottom:1px solid navy}
    b {display:block;background:#235;color:white}
</style><main>${Array.from({ length: 96 }, (_, i) => `<x-item><b>Team ${i}</b><span>Project <em>${i + 1}</em></span></x-item>`).join('')}</main>
<script>
    for(const item of document.querySelectorAll('x-item')){
        item.attachShadow({mode:'open'}).innerHTML='<slot></slot>';
    }
</script>`;

const hiddenPanels = `<!doctype html><style>
    body{margin:0}
    main{display:grid;grid-template-columns:repeat(10,90px);width:900px}
    div{height:6px;background:#1549ad}
    div:nth-child(2n){display:none}
    div:nth-child(5n+1){opacity:0}
</style><main>${'<div></div>'.repeat(2400)}</main>`;

const generatedLabels = `<!doctype html><style>
    *{margin:0}main{display:grid;width:800px;grid-template-columns:repeat(10,80px)}
    div{font:14px/20px Arial,sans-serif;color:#234}
    div::before{content:attr(data-label);display:inline-block;padding:2px 4px;background:#cde}
</style><main>${Array.from({ length: 300 }, (_, i) => `<div data-label="Item ${i}"></div>`).join('')}</main>`;

const formFields = (rows) => `<!doctype html><style>
    *{margin:0}main{display:grid;grid-template-columns:repeat(4,180px);width:720px}
    input,textarea{box-sizing:border-box;width:180px;padding:8px;border:1px solid #aaa;
        font:16px/20px Arial,sans-serif;color:black;background:white;resize:none}
    textarea{height:60px}
</style><main>${Array.from(
    { length: rows },
    (_, i) =>
        [25, 28, 31].map((height) => `<input style="height:${height}px" value="Field ${i}">`).join('') +
        `<textarea>Row ${i}\nSecond line</textarea>`
).join('')}</main>`;

// Wrapping a long value used to measure and draw the entire editor, even
// when the viewport could only display five lines.
const longEditor = `<!doctype html><style>
    *{margin:0}textarea{display:block;resize:none;overflow:hidden;border:0;padding:0;
        width:140px;height:120px;font:14px/24px Arial;letter-spacing:5px;background:white;color:black}
</style><textarea>${'AVAVAVAVAV TeTeTeTeTeT YaYaYaYaYa\n'.repeat(350)}</textarea>`;

// Track shared and distinct layout costs separately, including scroll
// windows in editors whose contents extend well below the last visible row.
const fieldGrid = (fields) => `<!doctype html><style>
    *{margin:0}main{display:grid;width:560px;grid-template-columns:repeat(4,140px)}
    textarea{display:block;resize:none;overflow:hidden;border:0;padding:0;
        width:140px;height:96px;font:14px/24px Arial;background:white;color:black}
    .editor{grid-column:span 2;width:280px}
</style><main>${fields.join('')}</main>`;
const mixedText = '第1章CSS颜色与渲染，ThisIsALongWord无缝切换中英。';
const languageGrid = (unique) =>
    fieldGrid(
        Array.from({ length: 25 }, (_, row) => {
            const suffix = unique ? ` ${row}` : '';
            return (
                `<textarea>${mixedText}${suffix}</textarea>` +
                `<textarea>สวัสดีประเทศไทยภาษาไทยทดสอบในกระดาน${suffix}</textarea>` +
                `<textarea dir="rtl" style="letter-spacing:1px">السَّلَامُ عَلَيْكُمْ 12345 abc مثال عربي آخر${suffix}</textarea>` +
                `<textarea>1\tfoo\tbar\n2\tstuff\twith words and control.${suffix}</textarea>`
            );
        })
    );
const multilingualFields = languageGrid(false);
const editors =
    fieldGrid(Array.from({ length: 18 }, (_, i) => `<textarea class="editor">${mixedText.repeat(12)}${i}</textarea>`)) +
    `<script>document.querySelectorAll('textarea').forEach((field,i) => field.scrollTop = i * 24)</script>`;

// A large backing store behind a smaller CSS box exercises bitmap copying
// separately from the cost of allocating a full-resolution output.
const bitmap = `<!doctype html><style>
    *{margin:0}canvas{display:block;width:800px;height:450px}
</style><canvas width="3840" height="2160"></canvas>
<main style="width:300px;height:180px;background:#369"></main><script>
    const ctx = document.querySelector('canvas').getContext('2d');
    ctx.fillStyle = 'rgba(25,85,135,.45)';
    ctx.fillRect(0, 0, 3840, 2160);
    for (let i = 0; i < 150; i++) {
        ctx.fillStyle = 'rgba(' + (i * 12 % 256) + ',90,140,' + (i % 17 / 17) + ')';
        ctx.fillRect((i % 15) * 256, Math.floor(i / 15) * 216, 255, 215);
    }
</script>`;

// Repeated photos and icons exercise reuse at the same painted size.
// All inputs are generated before timing and require no network access.
const thumbnails = (w, h, width, height, columns, rows) => `<!doctype html><style>
    *{margin:0}main{display:flex;flex-wrap:wrap;width:${width * columns}px}
</style><main></main><script>
    const c = document.createElement('canvas');
    c.width = ${w};
    c.height = ${h};
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#369';
    for (let x = 0; x < c.width; x += 3) ctx.fillRect(x, 0, 2, c.height);
    const src = c.toDataURL();
    c.width = 0;
    const main = document.querySelector('main');
    for (let i = 0; i < ${columns * rows}; i++) {
        const img = new Image(${width}, ${height});
        img.src = src;
        main.appendChild(img);
    }
</script>`;

// Use the same non-compressible sprite and CSS in all three engines.
// Generate the image outside the timed capture, including warmup runs.
const inlineTiles = () => {
    const tile = new PNG({ width: 192, height: 192 });
    let state = 138927;
    for (let i = 0; i < tile.data.length; i++) {
        state = (Math.imul(state, 1664525) + 1013904223) | 0;
        tile.data[i] = i % 4 === 3 ? 255 : state >>> 24;
    }
    const url = PNG.sync.write(tile).toString('base64');
    return `<!doctype html><style>
        *{margin:0}main{width:1200px;display:grid;grid-template-columns:repeat(30,40px)}
        i{width:40px;height:30px;background:url("data:image/png;base64,${url}") 0 0/20px 15px repeat}
    </style><main>${'<i></i>'.repeat(120)}</main>`;
};

// Both bundles expose the global `html2canvas`, so the pro build is loaded first
// and aliased before the upstream build overwrites the global.
const installBench = (readback) => {
    window.html2canvasPro = window.html2canvas;
    window.__run = async (globalName, selector) => {
        const start = performance.now();
        let canvas;
        try {
            canvas = await window[globalName](document.querySelector(selector), { logging: false, scale: 1 });
            const { width, height } = canvas;
            if (readback) {
                // A deferred draw can otherwise be charged to the next library.
                // Read all pixels without allocating a second full-page bitmap.
                const ctx = canvas.getContext('2d');
                for (let y = 0; y < height; y += 256) ctx.getImageData(0, y, width, Math.min(256, height - y));
            }
            return { ms: performance.now() - start, width, height };
        } catch (err) {
            return { error: String(err && err.message ? err.message : err) };
        } finally {
            // Release the bitmap after timing, including on readback errors.
            if (canvas) canvas.width = canvas.height = 0;
        }
    };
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

// Keep the pixel comparison outside the timed runs. Compare in strips so a
// long page needs no additional full-size pair of RGBA arrays.
const comparePixels = async (selector) => {
    const element = document.querySelector(selector);
    const options = { logging: false, scale: 1 };
    const a = await window.html2canvas(element, options);
    let b;
    try {
        b = await window.html2canvasPro(element, options);
        const { width, height } = a;
        if (width !== b.width || height !== b.height) throw new Error('Cannot compare different canvas sizes');
        let changed = 0,
            beforeInk = 0,
            afterInk = 0;
        for (let y = 0; y < height; y += 256) {
            const strip = (canvas) =>
                new Uint32Array(
                    canvas.getContext('2d').getImageData(0, y, width, Math.min(256, height - y)).data.buffer
                );
            const before = strip(a);
            const after = strip(b);
            for (let i = 0; i < before.length; i++) {
                if (before[i] !== after[i]) changed++;
                if (before[i] && before[i] !== 0xffffffff) beforeInk++;
                if (after[i] && after[i] !== 0xffffffff) afterInk++;
            }
        }
        if (!beforeInk || !afterInk) throw new Error('Blank benchmark output');
        return { changed, beforeInk, afterInk };
    } finally {
        a.width = a.height = 0;
        if (b) b.width = b.height = 0;
    }
};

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
    await page.evaluate(installBench, timeReadback);
    await page.addScriptTag({ path: COMPARISON_UMD });
    const run = (name) =>
        evaluateWithTimeout(page, name, ([name, selector]) => window.__run(name, selector), [name, selector]);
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
    if (checkPixels) {
        const { changed, beforeInk, afterInk } = await evaluateWithTimeout(
            page,
            `${label} pixels`,
            comparePixels,
            selector
        );
        console.log(`  untimed pixels: ${changed} changed, non-white pixels ${beforeInk} → ${afterInk}`);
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
if (timeReadback) console.log('Timed runs include full canvas pixel readback in 256-row strips.');
console.log('Playwright (headless), scale: 1 pinned for both, runs interleaved\n');

const browser = await engines[engine].launch();
try {
    const page = await browser.newPage();
    console.log(`${engine} ${browser.version()}`);
    await benchFixture(page, 'simple document (40 cards and banner)', SIMPLE_FIXTURE, '.card', 40);
    await benchFixture(page, 'large document (300 cards)', LARGE_FIXTURE, '.card', 300);
    await benchFixture(page, 'one card in a 300-card document', LARGE_FIXTURE, '.card', 300, '.card');
    await benchFixture(page, 'icon-heavy document (700 SVG icons)', ICONS_FIXTURE, 'svg', 700);
    await benchFixture(page, 'modern CSS (24 cards, OKLCH and conic gradients)', MODERN_FIXTURE, 'article', 24);
    if (process.env.BENCH_GRADIENTS === '1') {
        const stops = Array.from({ length: 32 }, (_, i) => `hsl(${i * 11} 75% 51% / .9)`).join(',');
        const hinted = 'repeating-radial-gradient(circle 15px in oklch, #f40, 55%, #752)';
        const distinct = (i) => `linear-gradient(140deg,rgb(${i % 256},${Math.floor(i / 256)},88),white)`;
        await benchFixture(
            page,
            '792 linear gradients (32 stops)',
            gradientGrid(`linear-gradient(65deg,${stops})`),
            'i',
            792,
            'main'
        );
        await benchFixture(page, '792 radial gradients (OKLCH hint)', gradientGrid(hinted), 'i', 792, 'main');
        await benchFixture(page, '792 distinct gradients', gradientGrid(distinct), 'i', 792, 'main');
    }
    if (process.env.BENCH_LAYERS === '1') {
        for (const kind of ['mixed', 'clip', 'list', 'flat']) {
            await benchFixture(page, `120 nested groups (${kind})`, nestedLayers(kind, 120), 'div', 121, 'main');
        }
        await benchFixture(page, '400 painted overflow clips', nestedClips(400), 'div', 400, 'main');
    }
    if (process.env.BENCH_DOM === '1') {
        await benchFixture(page, '96 open shadow hosts (one slot each)', slottedCards, 'x-item', 96, 'main');
        await benchFixture(page, '2400 panels (960 visible)', hiddenPanels, 'div', 2400, 'main');
        await benchFixture(page, '300 generated labels with shared styles', generatedLabels, 'div', 300, 'main');
    }
    if (process.env.BENCH_FORMS === '1') {
        await benchFixture(
            page,
            '200 form fields (150 inputs, 50 textareas)',
            formFields(50),
            'input,textarea',
            200,
            'main'
        );
        await benchFixture(page, 'long editor (350 paragraphs)', longEditor, 'textarea', 1, 'textarea');
        await benchFixture(page, '100 multilingual textareas', multilingualFields, 'textarea', 100, 'main');
        await benchFixture(page, '100 distinct multilingual textareas', languageGrid(true), 'textarea', 100, 'main');
        await benchFixture(page, '18 scrolled multilingual editors', editors, 'textarea', 18, 'main');
    }
    if (process.env.BENCH_BITMAP === '1') {
        await benchFixture(page, '120 inline sprite backgrounds (192x192 source)', inlineTiles(), 'i', 120, 'main');
        await benchFixture(page, '4K canvas (3840x2160 backing store)', bitmap, 'canvas', 1, 'canvas');
        await benchFixture(page, 'panel next to a 4K canvas', bitmap, 'canvas', 1, 'main');
        await benchFixture(
            page,
            '64 thumbnails (1920x1080 source)',
            thumbnails(1920, 1080, 96, 54, 8, 8),
            'img',
            64,
            'main'
        );
        await benchFixture(
            page,
            '400 small icons (17x15 source)',
            thumbnails(17, 15, 41, 30, 20, 20),
            'img',
            400,
            'main'
        );
    }
} finally {
    await browser.close();
}
