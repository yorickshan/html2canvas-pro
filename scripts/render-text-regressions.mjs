// Font fallback and antialiasing vary by platform. Check the actual paint
// runs, line positions, and the occupied lines in same-engine native pixels.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PNG } from 'pngjs';

// A probe inserted into the caller's document can inherit zoom or hit
// author rules. Text layout must leave both the source and clone intact.
export async function checkRangeIsolation(page) {
    const snapshots = [];
    for (const hostile of [false, true]) {
        await page.setContent(
            '<!doctype html><style>body{margin:0}article{width:192px;height:64px;font:16px/20px Arial}' +
                (hostile ? 'boundtest{height:12px!important}html2canvaswrapper{display:none!important}' : '') +
                '</style><article>AV ffi 中日文 👩🏾‍🔬 <b dir="rtl">العربية</b><br>hello world</article>'
        );
        await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
        snapshots.push(
            await page.evaluate(async () => {
                const target = document.querySelector('article');
                const writes = [];
                const observer = new MutationObserver((records) => {
                    for (const record of records) {
                        for (const node of record.addedNodes) {
                            if (node.nodeName === 'BOUNDTEST' || node.nodeName === 'HTML2CANVASWRAPPER')
                                writes.push(node.nodeName);
                        }
                    }
                });
                const watch = (node) => observer.observe(node, { childList: true, subtree: true });
                watch(document.body);
                try {
                    const canvas = await html2canvas(target, {
                        scale: 2,
                        logging: false,
                        onclone: (_, clone) => watch(clone)
                    });
                    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
                    return { writes, ink: pixels.filter((v) => v < 200).length, png: canvas.toDataURL() };
                } finally {
                    observer.disconnect();
                }
            })
        );
    }
    const [plain, styled] = snapshots;
    assert.ok(plain.ink > 0);
    assert.equal(styled.ink, plain.ink, 'author CSS changed text coverage');
    assert.ok(styled.png === plain.png, 'author CSS changed text pixels');
    assert.deepEqual(plain.writes, []);
    assert.deepEqual(styled.writes, []);
}

// Hold one real font while two captures wait and a third is cancelled.
// The blue box sizes to the glyph advances, independent of text antialiasing.
export async function checkPendingFont(page) {
    const src = 'https://assets.invalid/inter.woff2';
    const font = await readFile('node_modules/vitepress/dist/client/theme-default/fonts/inter-roman-latin.woff2');
    let release;
    const gate = new Promise((resolve) => (release = resolve));
    await page.route(src, async (route) => {
        await gate;
        await route.fulfill({
            contentType: 'font/woff2',
            headers: { 'access-control-allow-origin': '*' },
            body: font
        });
    });
    try {
        const aborted = await page.evaluate(async (url) => {
            document.body.innerHTML = `<style>
                @font-face { font-family: Pending; src: url(${url}); font-display: swap }
                #target { width: 260px; height: 40px; font: 24px/40px Pending, monospace }
                #target span { display: inline-block; color: transparent; background: blue }
                </style><div id="target"><span>iiii WWW 67</span></div>`;
            const target = document.getElementById('target');
            const options = { logging: false };
            const controller = new AbortController();
            let status;
            const cancelled = html2canvas(target, { ...options, signal: controller.signal }).then(
                () => 'resolved',
                (error) => error.name
            );
            window.pendingFontCaptures = Promise.all([
                html2canvas(target, options),
                html2canvas(target, {
                    ...options,
                    onclone: (doc) => {
                        status = doc.fonts.status;
                    }
                })
            ]).then((canvases) => ({ status, pngs: canvases.map((canvas) => canvas.toDataURL().split(',')[1]) }));
            await new Promise(requestAnimationFrame);
            await new Promise(requestAnimationFrame);
            controller.abort();
            return cancelled;
        }, src);
        release();
        const { status, pngs, frames } = await page.evaluate(async () => {
            const result = await window.pendingFontCaptures;
            delete window.pendingFontCaptures;
            await document.fonts.ready;
            if (![...document.fonts].some((face) => face.family === 'Pending' && face.status === 'loaded'))
                throw new Error('Test font did not load');
            return { ...result, frames: document.querySelectorAll('iframe.html2canvas-container').length };
        });
        assert.deepEqual({ aborted, status, frames }, { aborted: 'AbortError', status: 'loaded', frames: 0 });
        const reference = PNG.sync.read(await page.screenshot({ clip: { x: 0, y: 0, width: 260, height: 40 } }));
        for (const png of pngs) {
            const canvas = PNG.sync.read(Buffer.from(png, 'base64'));
            assert.equal(canvas.width, reference.width);
            assert.equal(canvas.height, reference.height);
            assert.ok(canvas.data.equals(reference.data), 'pending webfont box width');
        }
    } finally {
        release();
        await page.unroute(src);
    }
}

// Compare a face added only by onclone to the same face registered in
// the source. Use identical runs in the main canvas and an opacity group.
export async function checkCloneFont(page) {
    const src = 'https://assets.invalid/clone.woff2';
    const font = await readFile('node_modules/vitepress/dist/client/theme-default/fonts/inter-roman-latin.woff2');
    await page.route(src, (route) =>
        route.fulfill({
            contentType: 'font/woff2',
            headers: { 'access-control-allow-origin': '*' },
            body: font
        })
    );
    try {
        const result = await page.evaluate(async (url) => {
            const row = '<span style="display:inline-block;background:#def">iiii WWW 67</span>';
            document.body.innerHTML =
                '<div style="width:260px;height:80px;font:24px/40px monospace;color:blue">' +
                row +
                '<div style="opacity:.75">' +
                row +
                '</div></div>';
            const target = document.body.firstElementChild;
            const install = (doc, el) => {
                const sheet = doc.createElement('style');
                sheet.textContent = `@font-face{font-family:CloneTest;src:url(${url});font-display:swap}`;
                doc.head.append(sheet);
                el.style.fontFamily = 'CloneTest, monospace';
                return sheet;
            };
            let clone, loaded;
            const canvas = await html2canvas(target, {
                logging: false,
                onclone(doc, el) {
                    clone = doc;
                    install(doc, el);
                },
                onProgress(phase) {
                    if (phase === 'parse')
                        loaded = [...clone.fonts].some(
                            (face) => face.family === 'CloneTest' && face.status === 'loaded'
                        );
                }
            });
            const own =
                canvas.ownerDocument === document &&
                canvas instanceof HTMLCanvasElement &&
                canvas.getContext('2d') instanceof CanvasRenderingContext2D;
            const clean = ![...document.fonts].some((face) => face.family === 'CloneTest');
            const actual = canvas.toDataURL();
            const sheet = install(document, target);
            try {
                await document.fonts.load('24px CloneTest');
                const control = await html2canvas(target, { logging: false });
                const supplied = document.createElement('canvas');
                supplied.width = canvas.width;
                supplied.height = canvas.height;
                document.body.append(supplied);
                const output = await html2canvas(target, { logging: false, canvas: supplied, onclone() {} });
                const external = output === supplied && supplied.parentNode === document.body;
                supplied.remove();
                return {
                    own,
                    clean,
                    external,
                    equal: actual === control.toDataURL(),
                    loaded,
                    frames: document.querySelectorAll('iframe.html2canvas-container').length
                };
            } finally {
                sheet.remove();
            }
        }, src);
        assert.deepEqual(result, { own: true, clean: true, external: true, equal: true, loaded: true, frames: 0 });
    } finally {
        await page.unroute(src);
    }
}

const lineHeight = 32;
async function captureTextSample(page, scale, width, height, markup) {
    if (markup !== undefined)
        await page.evaluate(async (markup) => {
            document.body.innerHTML = markup;
            await document.fonts.ready;
        }, markup);
    const native = await page.screenshot({ clip: { x: 0, y: 0, width, height } });
    const png = await page.evaluate(async (scale) => {
        const canvas = await html2canvas(document.body.firstElementChild, { logging: false, scale });
        return canvas.toDataURL().split(',')[1];
    }, scale);
    return [native, Buffer.from(png, 'base64')];
}

// An invalid shorthand assignment leaves the original body font active,
// which doubles the height of custom marks on bold and italic text.
async function checkEmphasis(page, scale) {
    const fonts = ['bold', 'italic bold'];
    const [native, actual] = await captureTextSample(
        page,
        scale,
        160,
        96,
        '<main style="display:flex;width:160px;background:white;color:white;text-align:center">' +
            fonts
                .map((font) => `<div style="width:80px;font:${font} 32px/96px Arial;text-emphasis:'H' lime">T</div>`)
                .join('') +
            '</main>'
    );
    const heights = (png, count = fonts.length) => {
        const { width, height, data } = PNG.sync.read(png);
        const step = width / count;
        return Array.from({ length: count }, (_, i) => {
            let rows = 0;
            for (let y = 0; y < height; y++) {
                for (let x = i * step; x < (i + 1) * step; x++) {
                    const at = 4 * (y * width + x);
                    // Isolate the lime ink so a colour emoji cannot
                    // supply a missing mark in its own cell.
                    if (data[at] < 128 && data[at + 1] === 255 && data[at + 2] < 128) {
                        rows++;
                        break;
                    }
                }
            }
            return rows;
        });
    };
    const expected = heights(native);
    assert.ok(
        expected.every((height) => height > 0),
        'missing native emphasis marks'
    );
    assert.deepEqual(heights(actual), expected, `custom emphasis size at ${scale}x`);

    const symbols = ['中', '，', '。', '！', '、', '％', '＃', '@', 'e\u0301', '👩‍🔬'];
    const [chars, drawn] = await captureTextSample(
        page,
        scale,
        528,
        96,
        `<main style="display:flex;width:528px;background:white;color:white;text-align:center;
                      font:24px/96px serif;text-emphasis:'H' lime">` +
            symbols.map((text) => `<div style="width:48px">${text}</div>`).join('') +
            '<div style="width:48px;text-emphasis:none">👩‍🔬</div></main>'
    );
    const marks = heights(chars, symbols.length + 1).map(Boolean);
    assert.deepEqual(marks, [true, false, false, false, false, true, true, true, true, true, false]);
    assert.deepEqual(heights(drawn, marks.length).map(Boolean), marks, `emphasis positions at ${scale}x`);

    if (page.context().browser().browserType().name() === 'firefox') {
        // Stroke approximations miss both the shape and the font's baseline.
        // A tab with a selector has the advance of a tab stop in Gecko.
        const styles = [
            'dot',
            'open dot',
            'circle',
            'open circle',
            'double-circle',
            'open double-circle',
            'triangle',
            'open triangle',
            'sesame',
            'open sesame',
            "'H'"
        ];
        const [reference, painted] = await captureTextSample(
            page,
            scale,
            styles.length * 48,
            96,
            `<main style="display:flex;width:${styles.length * 48}px;background:white;color:white;
                          font:32px/96px Arial;text-align:center;white-space:pre;tab-size:4">` +
                styles
                    .map(
                        (style, i) => `<div style="width:48px;text-emphasis:${style} lime;
                    text-emphasis-position:${i % 2 ? 'under' : 'over'}">${i === 10 ? '\t\ufe0f' : 'T'}</div>`
                    )
                    .join('') +
                '</main>'
        );
        assert.ok(heights(reference, styles.length).every(Boolean), 'missing native emphasis glyph');
        assert.ok(PNG.sync.read(reference).data.equals(PNG.sync.read(painted).data), `emphasis glyphs at ${scale}x`);

        // Gecko can discard the whole text item. A shadow or decoration
        // keeps it in the display list, even if that paint is transparent.
        const cases = [
            '',
            'text-shadow:0 0 transparent',
            'text-decoration:underline transparent',
            '-webkit-text-stroke-color:red',
            '-webkit-text-fill-color:white'
        ];
        const [transparent, visible] = await captureTextSample(
            page,
            scale,
            240,
            96,
            '<main style="display:flex;width:240px;background:white;color:transparent;text-align:center;' +
                'font:32px/96px Arial;text-emphasis:circle lime">' +
                cases.map((extra) => `<div style="width:48px;${extra}">T</div>`).join('') +
                '</main>'
        );
        const ink = heights(transparent, cases.length).map(Boolean);
        assert.deepEqual(ink, [false, true, true, true, true]);
        assert.deepEqual(heights(visible, cases.length).map(Boolean), ink, `transparent emphasis at ${scale}x`);

        const tags = [null, '', 'en', 'zh', 'ja', 'zh-Hant'];
        const [auto, resolved] = await captureTextSample(
            page,
            scale,
            288,
            96,
            '<main style="display:flex;width:288px;background:white;color:white;text-align:center;' +
                'font:32px/96px Arial;text-emphasis:circle lime">' +
                tags
                    .map(
                        (lang) =>
                            `<div${lang === null ? '' : ` lang="${lang}"`} style="width:48px;text-emphasis-position:auto">T</div>`
                    )
                    .join('') +
                '</main>'
        );
        assert.ok(heights(auto, tags.length).every(Boolean), 'missing native automatic mark');
        assert.ok(PNG.sync.read(auto).data.equals(PNG.sync.read(resolved).data), `automatic emphasis at ${scale}x`);

        const [fallback, aligned] = await captureTextSample(
            page,
            scale,
            192,
            96,
            '<main style="display:flex;width:192px;background:white;color:white;text-align:center;' +
                'font:23px/96px Arial;text-emphasis:circle lime">' +
                ['Arial', 'system-ui', 'serif', 'monospace']
                    .map((face) => `<div style="width:48px;font-family:${face}">가</div>`)
                    .join('') +
                '</main>'
        );
        assert.ok(heights(fallback, 4).every(Boolean), 'missing native mark above fallback text');
        assert.ok(PNG.sync.read(fallback).data.equals(PNG.sync.read(aligned).data), `fallback emphasis at ${scale}x`);

        const words = [
            ['To', 'Arial'],
            ['AV', 'Arial'],
            ['fi', 'serif'],
            ['fi', 'monospace'],
            ['office', 'serif'],
            ['مر', 'serif'],
            ['سلام', 'Arial'],
            ['中文', 'serif']
        ];
        const [shaped, marked] = await captureTextSample(
            page,
            scale,
            640,
            96,
            '<main lang="en" style="display:flex;width:640px;background:white;color:white;text-align:center;' +
                'font:23px/96px Arial;text-emphasis:circle lime;text-emphasis-position:over">' +
                words.map(([text, face]) => `<div style="width:80px;font-family:${face}">${text}</div>`).join('') +
                '</main>'
        );
        assert.ok(heights(shaped, words.length).every(Boolean), 'missing native emphasis in shaped words');
        assert.ok(PNG.sync.read(shaped).data.equals(PNG.sync.read(marked).data), `shaped emphasis at ${scale}x`);

        // DejaVu can join ff, ffi or ffl. Other faces kern a pair of
        // separate f's. Compare both with the same face's unjoined run.
        const pairs = ['serif', 'sans-serif', 'monospace'].flatMap((face) => [
            ...['ff', 'ffi', 'ffl'].map((text) => `<div style="width:48px;font-family:${face}">${text}</div>`),
            `<div style="width:48px;font-family:${face};font-variant-ligatures:none">ff</div>`
        ]);
        const pairWidth = 48 * pairs.length;
        const [joined, paintedPairs] = await captureTextSample(
            page,
            scale,
            pairWidth,
            96,
            `<main lang="en" style="display:flex;width:${pairWidth}px;background:white;color:white;text-align:center;` +
                'font:23px/96px Arial;text-emphasis:circle lime;text-emphasis-position:over">' +
                pairs.join('') +
                '</main>'
        );
        assert.ok(heights(joined, pairs.length).every(Boolean), 'missing native double-f emphasis');
        assert.ok(
            PNG.sync.read(joined).data.equals(PNG.sync.read(paintedPairs).data),
            `double-f emphasis at ${scale}x`
        );
    }
}

// The wide end of a filled triangle has more ink than the tip. Compare
// axes and signs separately from platform-specific sizes and bearings.
async function checkVerticalTriangles(page, scale) {
    for (const values of [
        ['▾', '▴', '▸', '◂'],
        ['▼', '▲', '▶', '◀']
    ]) {
        await checkTriangleSet(page, scale, values);
    }
}

async function checkTriangleSet(page, scale, values) {
    const [native, rendered] = await captureTextSample(
        page,
        scale,
        256,
        64,
        '<main style="display:flex;width:256px;height:64px;font:40px/64px Arial;color:black;background:white">' +
            values
                .map(
                    (value) =>
                        '<span style="writing-mode:vertical-rl;width:64px;text-align:center">' + value + '</span>'
                )
                .join('') +
            '</main>'
    );
    const directions = (source) => {
        const { width, height, data } = PNG.sync.read(source);
        assert.equal(width, 256 * scale);
        assert.equal(height, 64 * scale);
        return values.map((_, index) => {
            const rows = new Array(height).fill(0);
            const columns = new Array(height).fill(0);
            for (let y = 0; y < height; y++) {
                for (let x = 0; x < height; x++) {
                    const ink = 255 - data[(y * width + index * height + x) * 4];
                    rows[y] += ink;
                    columns[x] += ink;
                }
            }
            const balance = (a) => {
                const mid = (a.findIndex(Boolean) + a.findLastIndex(Boolean)) / 2;
                return a.reduce((total, n, i) => total + n * (mid - i), 0);
            };
            const dx = balance(columns);
            const dy = balance(rows);
            assert.ok(dx || dy, 'missing vertical triangle');
            const [down, up, right, left] = values;
            return Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? right : left) : dy > 0 ? down : up;
        });
    };
    assert.deepEqual(directions(native), values, 'native vertical triangle directions');
    assert.deepEqual(directions(rendered), values, 'canvas vertical triangle directions');
}

// Range does not expose the marker itself. Check the red ink against
// the physical column and the inline edge, including the RTL reversal.
async function checkVerticalDisclosure(page, scale) {
    const cases = [
        ['vertical-rl', 'ltr', 'outside'],
        ['vertical-rl', 'rtl', 'outside'],
        ['vertical-lr', 'ltr', 'inside'],
        ['vertical-lr', 'rtl', 'inside']
    ];
    const [native, actual] = await captureTextSample(
        page,
        scale,
        296,
        186,
        '<main style="display:flex;width:296px;height:186px;font:24px/74px system-ui;background:white;color:red">' +
            cases
                .map(
                    ([mode, dir, position]) =>
                        '<section style="overflow:hidden;width:74px;height:186px;writing-mode:' +
                        mode +
                        ';direction:' +
                        dir +
                        '">' +
                        '<div style="margin:52px 0;display:list-item;list-style:disclosure-open ' +
                        position +
                        '">' +
                        '<i style="display:inline-block;width:6px;height:6px;background:blue"></i></div></section>'
                )
                .join('') +
            '</main>'
    );
    // An inside glyph can overhang the line. Its ink edges give a
    // direct reference, independent of the platform's system font.
    const edges = (data) => {
        const image = PNG.sync.read(data);
        assert.equal(image.width, 296 * scale);
        assert.equal(image.height, 186 * scale);
        return cases.map((_, i) => {
            let left = Infinity,
                right = -1,
                top = Infinity,
                bottom = -1;
            for (let y = 0; y < image.height; y++) {
                for (let x = 0; x < 74 * scale; x++) {
                    const offset = 4 * (y * image.width + i * 74 * scale + x);
                    if (image.data[offset] - image.data[offset + 1] <= 128) continue;
                    left = Math.min(left, x);
                    right = Math.max(right, x);
                    top = Math.min(top, y);
                    bottom = Math.max(bottom, y);
                }
            }
            assert.ok(left <= right && top <= bottom, 'missing marker ' + cases[i].join(' '));
            return [left, top, right, bottom];
        });
    };
    const expected = edges(native);
    for (const [i, box] of edges(actual).entries()) {
        // Rasterization can move either edge by one CSS pixel.
        for (const [j, value] of box.entries()) {
            assert.ok(
                Math.abs(expected[i][j] - value) <= scale,
                'marker ' + cases[i].join(' ') + ' ' + box + ' vs native ' + expected[i]
            );
        }
    }
}

// Only the rule is visible. Detect the writing axis, side, thickness
// and continuity independently of each backend's font metrics.
export async function checkVerticalLayer(page, scale) {
    // A large offset enlarges the opacity layer along the physical x
    // axis. Use non-space text at the ends so the line has visible ink
    // even on engines that cull isolated transparent space runs.
    const [layerRef, layer] = await captureTextSample(
        page,
        scale,
        260,
        80,
        `<main style="width:260px;height:80px;background:black">
           <div style="position:absolute;top:8px;left:110px;opacity:.5;color:transparent;font:20px/40px Arial;
             writing-mode:vertical-rl;text-decoration:underline solid white 4px;text-underline-position:right;
             text-underline-offset:72px;white-space:pre">M      M</div></main>`
    );
    const stripe = (png) => {
        const { data, width } = PNG.sync.read(png);
        const ink = [];
        for (let x = 0; x < width; x++) {
            const color = data.readUInt32BE((width * 36 * scale + x) * 4);
            if (color !== 0xff) ink.push([x, color]);
        }
        // A 10-pixel rule starting at a half pixel has two
        // half-covered columns and nine fully covered columns.
        if (scale === 2.5) {
            assert.deepEqual(
                ink.map(([, color]) => color >>> 24),
                [64, 128, 128, 128, 128, 128, 128, 128, 128, 128, 64]
            );
        } else assert.equal(ink.length, 4 * scale);
        assert.ok(ink.every(([x]) => x >= 200 * scale));
        return ink.map(([, color]) => color);
    };
    assert.deepEqual(stripe(layer), stripe(layerRef), `vertical opacity layer at ${scale}x`);

    if (scale === 2.5) assert.deepEqual(PNG.sync.read(layer).data, PNG.sync.read(layerRef).data);
}

async function checkVerticalRules(page, scale) {
    const cases = [
        ['vertical-rl', 'en', 'auto'],
        ['vertical-lr', 'ja', 'auto'],
        ['vertical-rl', 'zh', 'right'],
        ['vertical-lr', 'ko', 'left'],
        ['sideways-rl', 'ja', 'auto'],
        ['sideways-lr', 'en', 'auto'],
        ['vertical-rl', 'en', 'auto', 'overline'],
        ['vertical-lr', 'ja', 'auto', 'line-through']
    ];
    const [native, canvas] = await captureTextSample(
        page,
        scale,
        560,
        100,
        '<main style="display:flex;width:560px;height:100px;background:white;color:transparent;font:24px/70px Arial">' +
            cases
                .map(
                    ([mode, lang, position, line = 'underline']) =>
                        `<div lang="${lang}" style="writing-mode:${mode};text-decoration:${line} solid black 2px;
               text-underline-position:${position};text-decoration-skip-ink:none">MMMM</div>`
                )
                .join('') +
            '</main>'
    );
    const rules = (png) => {
        const { data, width, height } = PNG.sync.read(png);
        return cases.map((sample, index) => {
            const columns = [];
            for (let x = 0; x < 70 * scale; x++) {
                let count = 0;
                for (let y = 0; y < height; y++) {
                    if (data[4 * (y * width + index * 70 * scale + x)] < 128) count++;
                }
                if (count > 70 * scale) columns.push(x);
            }
            assert.equal(columns.length, 2 * scale, `vertical rule ${sample} at ${scale}x`);
            const distance = (columns[0] + columns.at(-1) + 1) / (2 * scale) - 35;
            return Math.abs(distance) < 5 ? 0 : Math.sign(distance);
        });
    };
    assert.deepEqual(rules(canvas), rules(native), `rule sides at ${scale}x`);

    // The dot phase must survive several grapheme boundaries. Compare
    // every row before the final glyph, independently of the x offset.
    const [columnRef, column] = await captureTextSample(
        page,
        scale,
        100,
        140,
        `<main style="width:100px;height:140px;background:white">
            <div style="font:24px/80px Arial;color:transparent;writing-mode:vertical-rl;
             text-decoration:underline dotted black 1px;text-decoration-skip-ink:none">TTTTTTT</div></main>`
    );
    const rows = (png) => {
        const { data, width } = PNG.sync.read(png);
        const dots = [];
        for (let y = 0; y < 80 * scale; y++) {
            for (let x = 0; x < width; x++)
                if (data[(y * width + x) * 4] < 128) {
                    dots.push(y);
                    break;
                }
        }
        assert.ok(dots.length > 0);
        return dots;
    };
    assert.deepEqual(rows(column), rows(columnRef), `vertical dot phase at ${scale}x`);

    await checkVerticalLayer(page, scale);

    // Decoration and glyph shadows can use different axes. Isolate the
    // rule on a short run of spaces to separate both sources of ink.
    // Leave room for the full offset on both sides of every source.
    // Near the left edge Blink can intermittently cull the native
    // sideways-lr decoration shadow even though it lands to the right.
    const samples = ['vertical-rl', 'sideways-rl', 'sideways-lr'].flatMap((mode) =>
        [false, true].map((rule) => [mode, rule])
    );
    const [nativeShadow, shadows] = await captureTextSample(
        page,
        scale,
        120,
        360,
        '<main style="width:120px;background:black;color:white;font:20px/32px Arial">' +
            samples
                .map(
                    ([mode, rule]) => `<section style="position:relative;height:60px">
          <div style="position:absolute;top:6px;left:46px;writing-mode:${mode};white-space:pre;
              text-shadow:0 32px red;${rule ? 'text-decoration:underline solid white 3px' : ''}">${rule ? '   ' : 'T'}</div></section>`
                )
                .join('') +
            '</main>'
    );
    const offsets = (png) => {
        const { data, width, height } = PNG.sync.read(png);
        return samples.map((sample, i) => {
            const origin = [width, height],
                shadow = [width, height];
            for (let y = i * 60 * scale; y < (i + 1) * 60 * scale; y++)
                for (let x = 0; x < width; x++) {
                    const j = 4 * (y * width + x);
                    if (data[j] < 128) continue;
                    const edge = data[j + 1] >= 128 ? origin : shadow;
                    edge[0] = Math.min(edge[0], x);
                    edge[1] = Math.min(edge[1], y);
                }
            assert.ok(origin[0] < width && shadow[0] < width, `missing vertical shadow ${sample}`);
            return shadow.map((v, j) => Math.round((v - origin[j]) / (32 * scale)) || 0);
        });
    };
    assert.deepEqual(offsets(shadows), offsets(nativeShadow), `vertical shadow directions at ${scale}x`);
}

// A partial Range can move across a half-device-pixel boundary. Compare the
// first ink column well inside each rule, independently of its endpoints.
async function checkColumnOrigins(page, scale) {
    const cases = [
        ['vertical-rl', 'underline', 'auto', 24],
        ['vertical-rl', 'overline', 'auto', 24],
        ['vertical-rl', 'line-through', 'auto', 24],
        ['sideways-lr', 'underline', 'auto', 24],
        ['sideways-lr', 'line-through', 'auto', 24],
        ['vertical-lr', 'overline', 'auto', 40],
        ['vertical-lr', 'underline', 'right', 24],
        ['vertical-rl', 'overline', 'right', 24],
        ['vertical-rl', 'underline', 'auto', 30],
        ['sideways-rl', 'underline', 'under', 24]
    ];
    const [expected, actual] = await captureTextSample(
        page,
        scale,
        64 * cases.length,
        100,
        '<main style="display:flex;width:max-content;height:100px;background:white;color:transparent">' +
            cases
                .map(
                    ([mode, line, pos, size]) =>
                        `<div style="position:relative;top:5.375px;white-space:nowrap;writing-mode:${mode};font:${size}px/64px Arial;
              text-decoration:${line} solid black 3px;text-underline-position:${pos};
              text-decoration-skip-ink:none">TTTT</div>`
                )
                .join('') +
            '</main>'
    );
    const columns = (png) => {
        const { data, width } = PNG.sync.read(png);
        return cases.map((_, i) => {
            for (let x = 0; x < 64 * scale; x++) {
                if (data[4 * (50 * scale * width + i * 64 * scale + x)] < 128) return x;
            }
            return -1;
        });
    };
    const origins = columns(expected);
    assert.ok(!origins.includes(-1), 'missing native column');
    assert.deepEqual(columns(actual), origins, `fractional columns at ${scale}x`);
}

// A rounded join narrows the vertical bar's end. An excessive miter
// extends the W past its font box. Compare to this engine's own ink.
async function checkTextStroke(page, scale) {
    const [native, actual] = await captureTextSample(
        page,
        scale,
        480,
        100,
        '<main style="width:480px;color:black;background:white;display:flex;font:56px/100px Arial;text-align:center;-webkit-text-stroke:8px black">' +
            ['|', 'WW', 'W A'].map((text) => `<div style="width:160px">${text}</div>`).join('') +
            '</main>'
    );
    const ends = (png) => {
        const { width, height, data } = PNG.sync.read(png);
        const step = width / 3;
        return Array.from({ length: 3 }, (_, i) => {
            const rows = [];
            for (let y = 0; y < height; y++) {
                let ink = 0;
                for (let x = i * step; x < (i + 1) * step; x++) {
                    if (data[4 * (y * width + x)] < 128) ink++;
                }
                if (ink) rows.push(ink);
            }
            assert.ok(rows.length > 0, 'missing stroked text');
            return [rows[0], rows.at(-1), rows.length];
        });
    };
    assert.deepEqual(ends(actual), ends(native), `text stroke joins at ${scale}x`);
}

// A justified single line defaults to inline-start. An explicit last
// line alignment can override both physical and logical alignment.
// Form probes live outside the captured element. Body styles should not
// affect a control whose computed font and wrapping stay the same.
async function checkTextareaIsolation(page, scale) {
    const capture = async (bodyStyle) => {
        await page.evaluate((css) => {
            document.body.style.cssText = css;
        }, bodyStyle);
        return captureTextSample(
            page,
            scale,
            360,
            72,
            `<main style="all:initial;position:absolute;left:0;top:0;
            width:360px;height:72px;background:white;display:flex;direction:ltr">
            <style>textarea {display:block;resize:none;appearance:none;margin:0;padding:0;
                overflow:hidden;border:none;width:120px;height:72px;font:15px/24px serif;
                background:white;color:black;overflow-wrap:break-word}</style>
            <textarea lang="zh">第1章 CSS 颜色与渲染，测试自动换行。</textarea>
            <textarea lang="ja">カタカナ・ひらがな「禁則処理」</textarea>
            <textarea lang="ar" dir="rtl">مرحبا بالعالم هذه جملة عربية</textarea>
        </main>`
        );
    };
    const original = await page.evaluate(() => document.body.style.cssText);
    try {
        const plain = await capture('margin:0');
        const inherited = await capture(
            'margin:0;writing-mode:vertical-rl;direction:rtl;font:italic 28px serif;' +
                'text-transform:uppercase;letter-spacing:5px;word-spacing:11px;text-indent:32px;line-break:anywhere'
        );
        for (const [i, label] of ['native', 'canvas'].entries()) {
            const ref = PNG.sync.read(plain[i]);
            const actual = PNG.sync.read(inherited[i]);
            assert.deepEqual([ref.width, ref.height], [360 * scale, 72 * scale], label);
            assert.deepEqual([actual.width, actual.height], [ref.width, ref.height], label);
            const ink = [0, 0, 0];
            for (let p = 0; p < ref.width * ref.height; p++) {
                if (ref.data[p * 4] < 128) ink[Math.floor((p % ref.width) / (120 * scale))]++;
            }
            assert.ok(
                ink.every((n) => n > 0),
                label + ' missing control text'
            );
            assert.ok(ref.data.equals(actual.data), label + ' inherited page styles at ' + scale + 'x');
        }
    } finally {
        await page.evaluate((css) => {
            document.body.style.cssText = css;
        }, original);
    }
}

// The generic serif fallback and its advance widths depend on the
// language of the field, even on a page with a different default.
async function checkTextareaLanguages(page, scale) {
    const zh = '第一章 中文，自动换行与缩进。';
    const tabbed = '第 1 章 中文，自动换行与缩进。𠀀測試\t新行。';
    const ko = '한글 자모와 줄 바꿈\n다음 줄입니다.';
    const markup =
        '<main lang="ja" style="display:flex;width:480px;height:80px;background:white">' +
        '<style>textarea{margin:0;padding:2px 4px;box-sizing:border-box;border:1px solid #888;' +
        'width:160px;height:80px;appearance:none;resize:none;overflow:hidden;' +
        'white-space:pre-wrap;background:white;color:black;overflow-wrap:break-word;' +
        'font:14px/22px serif;tab-size:4;hyphens:manual}</style>' +
        '<textarea lang="zh">' +
        (zh + ' ').repeat(3) +
        '</textarea>' +
        '<textarea lang="ko">' +
        (ko + ' ').repeat(3) +
        '</textarea><textarea lang="zh">' +
        (tabbed + ' ').repeat(3) +
        '</textarea></main>';
    const [reference, png] = await captureTextSample(page, scale, 480, 80, markup);
    const native = PNG.sync.read(reference);
    const actual = PNG.sync.read(png);
    assert.deepEqual([native.width, native.height], [480 * scale, 80 * scale]);
    assert.deepEqual([actual.width, actual.height], [native.width, native.height]);
    assert.ok(native.data.equals(actual.data), 'generic font in language-specific textareas at ' + scale + 'x');
}

// A zoomed control uses the same generic font as its native editor.
// A second field has the same text and CSS width but a different zoom.
async function checkTextareaZoom(page, scale) {
    const value = '中文语言，一二三四五六七八九。';
    const markup = `<main lang="ja" style="width:480px;height:144px;background:white;display:flex">
        <style>textarea{resize:none;appearance:none;display:block;box-sizing:border-box;
            margin:0;border:0;padding:0;overflow:hidden;white-space:pre-wrap;
            width:120px;height:72px;font:14px/22px serif;color:black;background:white}</style>
        <textarea lang="zh" style="zoom:1.5">${value}</textarea>
        <textarea lang="zh" style="zoom:2">${value}</textarea>
    </main>`;
    const [reference, capture] = await captureTextSample(page, scale, 480, 144, markup);
    const native = PNG.sync.read(reference);
    const actual = PNG.sync.read(capture);
    assert.deepEqual([native.width, native.height], [480 * scale, 144 * scale]);
    assert.deepEqual([actual.width, actual.height], [native.width, native.height]);
    assert.ok(
        native.data.some((v, i) => !(i % 4) && v < 128),
        'empty zoomed controls'
    );
    assert.ok(native.data.equals(actual.data), 'zoomed multilingual textareas at ' + scale + 'x');
    if (page.context().browser().browserType().name() === 'firefox') {
        // 14px at 135% has different DOM and Canvas advances in Gecko.
        // Compare every occupied column, independently of edge smoothing.
        const [source, painted] = await captureTextSample(
            page,
            scale,
            405,
            54,
            `<main style="width:405px;height:54px;background:white">
                <textarea lang="zh" style="zoom:1.35;width:300px;height:40px;resize:none;appearance:none;
                display:block;box-sizing:border-box;margin:0;border:0;padding:0;overflow:hidden;
                white-space:pre-wrap;color:black;background:white;font:14px/20px Arial">左、中文简体字。</textarea>
            </main>`
        );
        const columns = (bytes) => {
            const { data, width, height } = PNG.sync.read(bytes);
            assert.deepEqual([width, height], [405 * scale, 54 * scale]);
            const ink = new Uint8Array(width);
            for (let i = 0; i < data.length; i += 4) if (data[i] < 128) ink[(i / 4) % width] = 1;
            return ink;
        };
        const expected = columns(source);
        assert.ok(expected.some(Boolean), 'empty native fractional textarea');
        assert.deepEqual(columns(painted), expected, 'fractional textarea advances at ' + scale + 'x');
    }
}

const fieldOrigins = (scale, columnWidth, fieldHeight, starts, lineHeight) => (bytes) => {
    const { width, height, data } = PNG.sync.read(bytes);
    assert.deepEqual([width, height], [2 * columnWidth * scale, fieldHeight * scale]);
    const lines = [];
    for (const col of [0, columnWidth])
        for (const top of starts) {
            let left = columnWidth * scale;
            for (let y = top * scale; y < (top + lineHeight) * scale; y++) {
                for (let x = 0; x < left; x++) {
                    const p = 4 * (y * width + col * scale + x);
                    if (Math.min(data[p], data[p + 1], data[p + 2]) < 128) left = x;
                }
            }
            lines.push(left);
        }
    return lines;
};

// A pixel tab stop is a local CSS length. Applying the zoomed readback
// a second time can move an entire word or force a different line break.
async function checkPixelTabs(page, scale) {
    const [reference, painted] = await captureTextSample(
        page,
        scale,
        480,
        120,
        '<main lang="en" style="display:flex;width:480px;height:120px;background:white">' +
            '<style>textarea{display:block;resize:none;appearance:none;zoom:1.5;margin:0;padding:2px 4px;' +
            'border:0;box-sizing:border-box;overflow:hidden;white-space:pre-wrap;width:160px;height:80px;' +
            'font:14px/22px system-ui;color:black;background:white;tab-size:35.3px;overflow-wrap:break-word}</style>' +
            '<textarea>\tTTTT\nX\tA</textarea><textarea>\t👨‍👩‍👧‍👦️ 🇨🇳 ✌🏽\té 😀\ta\tb\nc\td</textarea></main>'
    );
    const origins = fieldOrigins(scale, 240, 120, [4, 37, 70], 30);
    const expected = origins(reference);
    assert.ok(
        expected[0] > 40 * scale && expected[0] < 100 * scale && expected[3] > 40 * scale && expected[3] < 100 * scale
    );
    assert.deepEqual(origins(painted), expected, 'zoomed pixel tabs at ' + scale + 'x');
}

// With break-spaces each preserved space occupies a cell, even at a
// soft break. Compare the first visible glyph on either side of a break.
async function checkBreakSpaces(page, scale) {
    const [reference, painted] = await captureTextSample(
        page,
        scale,
        240,
        100,
        '<main style="display:flex;width:240px;height:100px;background:white">' +
            '<style>textarea{display:block;resize:none;appearance:none;margin:0;padding:0;' +
            'border:0;box-sizing:border-box;overflow:hidden;white-space:break-spaces;width:120px;height:100px;' +
            'font:16px/24px monospace;color:black;background:white;overflow-wrap:break-word}</style>' +
            '<textarea>TA               TA\n  TB</textarea><textarea>TT!              TT!\n   T!</textarea></main>'
    );
    const origins = fieldOrigins(scale, 120, 100, [0, 24, 48, 72], 24);
    const expected = origins(reference);
    assert.ok(
        expected[1] > scale * 5 && expected[1] < scale * 118 && expected[5] > scale * 5 && expected[5] < scale * 118
    );
    assert.deepEqual(origins(painted), expected, 'preserved spaces at ' + scale + 'x');
}

async function checkControlAlignment(page, scale) {
    await checkPixelTabs(page, scale);
    await checkBreakSpaces(page, scale);
    await checkTextareaIsolation(page, scale);
    await checkTextareaLanguages(page, scale);
    await checkTextareaZoom(page, scale);
    const rowHeight = 30;
    const rows = 12;
    const markup = `<main style="width:160px;background:white">
      <style>
        input, select, textarea {display:block;box-sizing:border-box;width:160px;height:${rowHeight}px;
          margin:0;padding:0;background:white;border:0;appearance:none;resize:none;
          font:16px/24px Arial;color:red;text-align:justify}
      </style>
      <input value="123">
      <input dir="rtl" value="123">
      <input value="123" style="text-align-last:center">
      <select style="text-align-last:end"><option>123</option></select>
      <input value="ab cd" style="text-align-last:justify">
      <select dir="rtl" style="text-align-last:justify"><option>ab cd</option></select>
      <input type="number" value="123" style="text-align:right">
      <input type="number" value="123" dir="rtl" style="text-align:left">
      <input type="number" value="123" class="plain" style="text-align:right">
      <input type="number" value="127" style="appearance:auto;width:32.5px;text-align:start;border-radius:0">
      <style>.plain::-webkit-inner-spin-button { display:none }</style>
      <input value="iiiii WWWWWWWWWWWWWWWWWWWWW" style="text-align:end">
      <input dir="rtl" value="iiiii WWWWWWWWWWWWWWWWWWWWW" style="text-align:center">
    </main>`;
    await checkRowEdges(page, scale, 160, rows, rowHeight, markup, 'last line of controls');

    // Justification affects the soft break, while text-align-last applies
    // at each paragraph ending, including an explicit newline.
    const areas = `<main style="width:168px;background:white">
      <style>
        textarea {display:block;box-sizing:border-box;width:168px;height:48px;
          margin:0;padding:0;background:white;border:0;appearance:none;resize:none;
          font:16px/24px Arial;color:red;overflow:hidden;text-align:left}
      </style>
      <textarea style="text-align-last:right">one two
more</textarea>
      <textarea style="text-align:justify;text-align-last:center">one two three four five six seven</textarea>
      <textarea style="text-align-last:justify">ab cd
ef gh</textarea>
      <textarea dir="rtl" style="text-align-last:start">123
456</textarea>
      <textarea dir="rtl">one two three four five six seven</textarea>
      <textarea style="text-align-last:right">${'one two three four five six seven\n'.repeat(140)}</textarea>
      <textarea style="height:72px;text-align-last:justify">${'one two three four five six seven\n'.repeat(140)}</textarea>
    </main>`;
    await checkRowEdges(page, scale, 168, 15, 24, areas, 'paragraphs in textareas');
    const tabbed = `<main style="width:168px;background:white">
        <textarea style="display:block;box-sizing:border-box;width:168px;height:96px;border:0;padding:0;margin:0;appearance:none;resize:none;background:white;overflow:hidden;font:16px/24px Arial;color:red;tab-size:8">${'ab\tdef\nqq\tjj\n'.repeat(390)}</textarea>
    </main>`;
    await checkRowEdges(page, scale, 168, 4, 24, tabbed, 'tabs in a long textarea');
    await page.evaluate(() => {
        document.querySelector('textarea').scrollTop = 730 * 24;
    });
    await checkRowEdges(page, scale, 168, 4, 24, undefined, 'tabs below the initial measurement window');
}

async function checkRowEdges(page, scale, cssWidth, rows, rowHeight, markup, label) {
    const [reference, capture] = await captureTextSample(page, scale, cssWidth, rows * rowHeight, markup);
    const ink = (png) => {
        const { width, height, data } = PNG.sync.read(png);
        assert.deepEqual([width, height], [cssWidth * scale, rows * rowHeight * scale]);
        const left = Array(rows).fill(width);
        const right = Array(rows).fill(-1);
        for (let y = 0; y < height; y++) {
            const row = Math.floor(y / (rowHeight * scale));
            for (let x = 0; x < width; x++) {
                const at = 4 * (y * width + x);
                if (data[at] > 160 && data[at + 1] < 128) {
                    left[row] = Math.min(left[row], x);
                    right[row] = x;
                }
            }
        }
        assert.ok(left.every((x) => x < width));
        return [left, right];
    };
    assert.deepEqual(ink(capture), ink(reference), `${label} at ${scale}x`);
}

// Caller-defined language properties are outside the native save stack.
// Capture a real text run and check the original state even after interruption.
async function checkCanvasOwnership(page) {
    const states = await page.evaluate(async () => {
        document.body.innerHTML = '<main lang="ja" style="width:240px;font:16px/32px serif">第一章 Test</main>';
        const target = document.querySelector('main');
        const results = [];
        for (const outcome of ['ok', 'error', 'abort']) {
            const canvas = document.createElement('canvas');
            if (outcome !== 'error') document.body.prepend(canvas);
            const parent = canvas.parentNode;
            canvas.lang = 'fr';
            const ctx = canvas.getContext('2d');
            Object.defineProperty(ctx, 'lang', { value: 'ko', writable: true, configurable: true });
            const controller = new AbortController();
            const fill = ctx.fillText;
            let selected,
                status = 'ok';
            ctx.fillText = function (...args) {
                selected = [this.lang, canvas.parentNode === parent, canvas.ownerDocument === document];
                if (outcome === 'error') throw new Error('text interrupted');
                if (outcome === 'abort') controller.abort();
                fill.apply(this, args);
            };
            try {
                await html2canvas(target, { logging: false, canvas, scale: 1, signal: controller.signal });
            } catch (error) {
                status = error.name === 'AbortError' ? error.name : error.message;
            }
            results.push([
                status,
                selected,
                canvas.lang,
                ctx.lang,
                canvas.parentNode === parent,
                document.querySelectorAll('iframe').length
            ]);
            canvas.remove();
        }
        return results;
    });
    assert.deepEqual(
        states,
        ['ok', 'text interrupted', 'AbortError'].map((status) => [status, ['ja', true, true], 'fr', 'ko', true, 0])
    );
}

export async function checkTextBaseline(page, scale) {
    await checkVerticalTriangles(page, scale);
    if (page.context().browser().browserType().name() === 'webkit') await checkVerticalDisclosure(page, scale);
    if (scale === 1) await checkCanvasOwnership(page);
    if (page.context().browser().browserType().name() === 'chromium') {
        // Rounding each word to its own Range origin moves the second
        // word's glyphs even when both complete lines fit exactly.
        const [reference, painted] = await captureTextSample(
            page,
            scale,
            220,
            56,
            '<div style="width:220px;height:56px;background:white;font:bold 20px/28px Arial,sans-serif">Glow outside the border box</div>'
        );
        assert.ok(
            PNG.sync.read(reference).data.equals(PNG.sync.read(painted).data),
            `fractional word origins at ${scale}x`
        );
        // In Blink on macOS, a detached canvas uses heavier glyphs than
        // the inherited antialiased style. Check both transitions as well.
        const [native, mixed] = await captureTextSample(
            page,
            scale,
            220,
            96,
            '<main style="width:220px;font:16px/32px Arial;color:black;background:white;-webkit-font-smoothing:antialiased">' +
                '<div>High Accuracy</div><div style="-webkit-font-smoothing:auto">High Accuracy</div>' +
                '<div>High Accuracy</div></main>'
        );
        assert.ok(
            PNG.sync.read(native).data.equals(PNG.sync.read(mixed).data),
            `inherited and reset font smoothing at ${scale}x`
        );
    }
    await checkControlAlignment(page, scale);
    await checkTextStroke(page, scale);
    await checkColumnOrigins(page, scale);
    await checkVerticalRules(page, scale);
    await checkEmphasis(page, scale);
    await page.evaluate(async () => {
        document.body.innerHTML =
            '<div style="font:24px/40px Arial;background:white;color:black;width:120px;height:40px">Test</div>';
        await document.fonts.ready;
    });
    const native = await page.screenshot({ clip: { x: 0, y: 0, width: 120, height: 40 } });
    const [png, cleared] = await page.evaluate(async (scale) => {
        const canvas = await html2canvas(document.body.firstElementChild, { logging: false, scale });
        const png = canvas.toDataURL().split(',')[1];
        const ctx = canvas.getContext('2d');
        ctx.clearRect(0, 0, 1, 1);
        return [png, ctx.getImageData(0, 0, 1, 1).data[3]];
    }, scale);
    assert.equal(cleared, 0, 'opaque snapshots must still return a canvas with an alpha channel');
    const hasColorEdges = (png) => {
        const { data } = PNG.sync.read(png);
        for (let i = 0; i < data.length; i += 4) {
            if (Math.abs(data[i] - data[i + 2]) > 30) return true;
        }
        return false;
    };
    assert.equal(hasColorEdges(Buffer.from(png, 'base64')), hasColorEdges(native), `text antialiasing at ${scale}x`);
    const rows = (png) => {
        const { data, width, height } = PNG.sync.read(png);
        const occupied = [];
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                if (data[4 * (y * width + x)] < 128) {
                    occupied.push(y);
                    break;
                }
            }
        }
        assert.ok(occupied.length > 0);
        return occupied;
    };
    assert.deepEqual(rows(Buffer.from(png, 'base64')), rows(native), `text baseline at ${scale}x`);

    // CSS zoom affects font selection and rounding before the glyphs
    // are rasterized. A transform of the unzoomed ascent can miss a row.
    for (const [text, size, zoom, family = 'Arial', line = 60] of [
        ['Agyp', 8, 3],
        ['第3节', 12, 1.5],
        ['اختبار', 15, 2],
        ['AgVMpq', 17, 1, 'serif', 56],
        ['第3节', 15, 1.25, 'Arial', 56],
        ['第3节', 13, 1.5, 'Arial', 56]
    ]) {
        const [ref, result] = await captureTextSample(
            page,
            scale,
            240,
            60,
            `<main style="width:240px;height:60px;background:white;color:black"><section
            style="white-space:nowrap;zoom:${zoom};font:${size}px/${line / zoom}px ${family}">${text}</section></main>`
        );
        assert.deepEqual(rows(result), rows(ref), `${text} zoom ${zoom} at ${scale}x`);
    }

    // Fallback fonts can expand just one range on a multilingual line.
    // Include an ASCII run inside that line as well as a following line.
    const [mixed, multilingual] = await captureTextSample(
        page,
        scale,
        160,
        160,
        '<main style="width:160px;font:16px/40px Arial;white-space:pre;color:black;background:white">第3节\nภาษาไทย\nA😊中j\nHello</main>'
    );
    assert.deepEqual(rows(multilingual), rows(mixed), `fallback baselines at ${scale}x`);

    // Detached canvases do not inherit the captured element's language.
    // Reuse the same generic family on either side of a language switch.
    const [languageRef, language] = await captureTextSample(
        page,
        scale,
        240,
        200,
        `<main lang="en" style="font:16px/40px serif;color:black;background:white;width:240px;height:200px">
            <div>0 0 0 0.5em;</div><div lang="zh">0 0 0 0.5em;</div>
            <div lang="ja">0 0 0 0.5em;</div><div>0 0 0 0.5em;</div>
            <div style="font-family:sans-serif">Generic sans</div>
        </main>`
    );
    assert.deepEqual(rows(language), rows(languageRef), `language-dependent fonts at ${scale}x`);

    // An integer ascent/descent pair can have exactly the same ratio
    // as the em metrics while still missing the fractional line height.
    const [roundingRef, rounding] = await captureTextSample(
        page,
        scale,
        240,
        132,
        `<main lang="hi" style="width:240px;color:black;background:white;font:14px/44px serif">
            <div>Ag jpWi</div><div>مرحبا بالعالم</div><div style="font-size:17px">भारत हिंदी</div>
        </main>`
    );
    assert.deepEqual(rows(rounding), rows(roundingRef), `fractional font boxes at ${scale}x`);

    const languageState = await page.evaluate(async () => {
        document.body.innerHTML =
            '<section lang="en"><div><span>first</span><b lang="ja">second</b>' +
            '<span lang="">third</span><span>fourth</span></div></section>';
        const canvas = document.createElement('canvas');
        canvas.width = 400;
        canvas.height = 80;
        canvas.lang = 'fr';
        const ctx = canvas.getContext('2d');
        ctx.lang = 'ko';
        const calls = {};
        const fill = ctx.fillText;
        ctx.fillText = function (text, x, y) {
            calls[text] = this.lang;
            fill.call(this, text, x, y);
        };
        await html2canvas(document.querySelector('section div'), { canvas, logging: false, scale: 1 });
        return [calls, ctx.lang, canvas.lang];
    });
    assert.deepEqual(languageState, [{ first: 'en', second: 'ja', third: '', fourth: 'en' }, 'ko', 'fr']);

    const shadowCapture = await page.evaluate(async () => {
        document.body.innerHTML = '<section lang="ja"><test-label></test-label></section>';
        const root = document.querySelector('test-label').attachShadow({ mode: 'open' });
        root.innerHTML = '<a href="https://example.org/"><span>sample</span></a>';
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d');
        let language;
        let mount;
        const fill = ctx.fillText;
        ctx.fillText = function (...args) {
            language = this.lang;
            fill.apply(this, args);
        };
        await html2canvas(root.querySelector('span'), {
            canvas,
            logging: false,
            scale: 1,
            onclone: () => {
                mount = root.querySelector('iframe')?.parentNode === root;
            }
        });
        return [mount, language, root.querySelector('iframe') === null];
    });
    assert.deepEqual(shadowCapture, [true, 'ja', true], 'shadow host language and iframe parent');

    // Transparent glyphs leave only the decoration. Compare both edges,
    // including the explicit zero offset, independently of font rasterization.
    const [lines, decorated] = await captureTextSample(
        page,
        scale,
        120,
        210,
        '<main style="width:120px;background:white">' +
            ['0px', '15%', '-5px']
                .map(
                    (offset) =>
                        `<div style="font:40px/70px Arial;color:transparent;white-space:nowrap;overflow:hidden;
                text-decoration:underline solid black;text-decoration-thickness:10%;
                text-underline-offset:${offset};text-decoration-skip-ink:none">MMMMMM</div>`
                )
                .join('') +
            '</main>'
    );
    assert.deepEqual(rows(decorated), rows(lines), `underline geometry at ${scale}x`);

    const [positionRef, positioned] = await captureTextSample(
        page,
        scale,
        120,
        256,
        '<main style="width:120px;background:white">' +
            ['under', 'from-font']
                .flatMap((position) =>
                    ['auto', '-4px'].map(
                        (offset) =>
                            `<div style="font:24px/64px Arial;color:transparent;text-decoration:underline solid black 2px;
                    text-underline-position:${position};text-underline-offset:${offset};text-decoration-skip-ink:none">MMMM</div>`
                    )
                )
                .join('') +
            '</main>'
    );
    assert.deepEqual(rows(positioned), rows(positionRef), `horizontal underline positions at ${scale}x`);

    // Gecko quantizes Canvas font sizes for caching. Some DOM ascents
    // then differ by a pixel even with an explicit line width and offset.
    const [fractionalRef, fractionalRule] = await captureTextSample(
        page,
        scale,
        180,
        320,
        '<main style="width:180px;background:white">' +
            ['19.625px system-ui', '37.75px Tahoma', '25.125px Courier New', '43.375px Arial']
                .map(
                    (font) =>
                        `<div style="font:${font};line-height:80px;color:transparent;white-space:nowrap;
                        text-decoration:underline solid black 2px;text-underline-offset:4px;text-decoration-skip-ink:none">MM</div>`
                )
                .join('') +
            '</main>'
    );
    assert.deepEqual(rows(fractionalRule), rows(fractionalRef), `fractional size baseline at ${scale}x`);

    // The automatic underline and overline share the font's stroke
    // width. Bold faces can have a different width from regular ones.
    const [autoRef, automatic] = await captureTextSample(
        page,
        scale,
        160,
        320,
        '<main style="width:160px;background:white">' +
            ['32px Arial', '40px Arial', 'bold 40px Arial', '40px Times New Roman']
                .map(
                    (font) =>
                        `<div style="font:${font};line-height:80px;color:transparent;white-space:nowrap;
                        text-decoration:underline overline solid black;text-decoration-skip-ink:none">MMM</div>`
                )
                .join('') +
            '</main>'
    );
    assert.deepEqual(rows(automatic), rows(autoRef), `automatic rule geometry at ${scale}x`);

    // Strikeout position and weight are separate OS/2 metrics. Verify
    // the primary face, a bold face and a variable system face.
    const [throughRef, through] = await captureTextSample(
        page,
        scale,
        180,
        320,
        '<main style="width:180px;background:white">' +
            ['32px Times New Roman', '40px Verdana', 'bold 40px Verdana', '500 40px system-ui']
                .map(
                    (font) =>
                        `<div style="font:${font};line-height:80px;color:transparent;white-space:nowrap;
                        text-decoration:line-through solid black">MMM</div>`
                )
                .join('') +
            '</main>'
    );
    assert.deepEqual(rows(through), rows(throughRef), `automatic strike geometry at ${scale}x`);

    const [groupRef, group] = await captureTextSample(
        page,
        scale,
        180,
        120,
        `<main style="width:180px;height:120px;background:white">
            <div style="font:16px/32px Arial;color:transparent;text-decoration:underline solid black;
                text-decoration-skip-ink:none;text-decoration-thickness:4px;text-underline-offset:68px;
                opacity:.75">MMMM</div></main>`
    );
    assert.deepEqual(rows(group), rows(groupRef), `offscreen underline at ${scale}x`);

    const [dotRef, dots] = await captureTextSample(
        page,
        scale,
        180,
        80,
        `<div style="width:180px;height:80px;background:white;
                color:transparent;font:24px/60px Arial;text-decoration:underline dotted black;
                text-decoration-thickness:1px;text-decoration-skip-ink:none">MMMM</div>`
    );
    const pattern = (png) => {
        const { data, width, height } = PNG.sync.read(png);
        const ink = Array(32 * scale).fill(false);
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < ink.length; x++) if (data[4 * (width * y + x)] < 128) ink[x] = true;
        }
        return ink;
    };
    assert.ok(pattern(dotRef).some(Boolean));
    assert.deepEqual(pattern(dots), pattern(dotRef), `dotted underline at ${scale}x`);

    // White space has no glyph ink, but the decoration still casts a shadow.
    // Sample away from the line ends so font advances do not affect this test.
    const [shadowRef, shadow] = await captureTextSample(
        page,
        scale,
        180,
        100,
        `<main style="width:180px;height:100px;background:white">
            <span style="white-space:pre;font:24px/60px Arial;color:transparent;text-decoration:underline red;
              text-decoration-thickness:3px;text-decoration-skip-ink:none;text-underline-offset:4px;
              text-shadow:8px 14px black">${' '.repeat(20)}</span>
        </main>`
    );
    const bands = (png, background = 0xffffffff) => {
        const { data, width, height } = PNG.sync.read(png);
        const colors = [];
        for (let y = 0; y < height; y++) {
            const color = data.readUInt32BE((width * y + 30 * scale) * 4);
            if (color !== background) colors.push([y, color]);
        }
        return colors;
    };
    const nativeBands = bands(shadowRef);
    assert.ok(
        nativeBands.some(([, color]) => color === 0x000000ff),
        'native decoration casts a shadow'
    );
    assert.deepEqual(bands(shadow), nativeBands, `decoration shadows at ${scale}x`);

    const [parentRef, parent] = await captureTextSample(
        page,
        scale,
        180,
        300,
        `<main style="width:180px;background:white;font:24px/60px Arial;color:transparent;
            text-decoration:underline solid red;text-underline-offset:5px;text-decoration-thickness:3px">
            <div><span style="text-decoration:none">MMMM</span></div>
            <div><span style="text-decoration:underline solid blue;text-decoration-thickness:2px;
                text-underline-offset:12px">MMMM</span></div>
            <div><span style="display:inline-block">MMMM</span></div>
            <div style="height:60px"><span style="float:left">MMMM</span></div>
            <div style="height:60px;position:relative"><span style="position:absolute">MMMM</span></div>
        </main>`
    );
    const expectedParent = bands(parentRef);
    assert.ok(expectedParent.some(([, color]) => color === 0xff0000ff));
    assert.ok(expectedParent.some(([, color]) => color === 0x0000ffff));
    assert.ok(expectedParent.every(([y]) => y < 120 * scale));
    assert.deepEqual(bands(parent), expectedParent, `nested decoration boundaries at ${scale}x`);

    // An ancestor decorates the ruby base, including nested text, but not its annotation.
    const [rubyRef, ruby] = await captureTextSample(
        page,
        scale,
        180,
        100,
        `<main style="width:180px;height:100px;background:white;color:transparent;font:32px/80px Arial">
            <u style="text-decoration-line:underline;text-decoration-color:red;text-decoration-thickness:2px;
                text-underline-offset:5px;text-decoration-skip-ink:none">
                <ruby><span>MMMM</span><rt><span>MMMM</span></rt></ruby>
            </u>
        </main>`
    );
    const rubyBands = bands(rubyRef);
    assert.ok(
        rubyBands.some(([, color]) => color === 0xff0000ff),
        'native ruby base underline'
    );
    assert.deepEqual(bands(ruby), rubyBands, `ruby annotation decoration boundary at ${scale}x`);

    const [strikeRef, strike] = await captureTextSample(
        page,
        scale,
        180,
        190,
        `<main style="width:180px;background:white;color:transparent">
            <div style="font:40px/110px Arial;text-decoration:line-through red">MMM</div>
            <div style="font:16px/80px Arial;text-decoration:line-through overline blue;
                text-decoration-thickness:4px;text-decoration-skip-ink:none"><span style="font-size:40px">MMM</span></div>
        </main>`
    );
    assert.ok(bands(strikeRef).length > 0);
    assert.deepEqual(bands(strike), bands(strikeRef), `decorating font and strike position at ${scale}x`);

    const [propagatedRef, propagated] = await captureTextSample(
        page,
        scale,
        180,
        160,
        `<main style="width:180px;height:160px;background:white;font:16px/32px Arial;color:transparent;
            text-decoration:underline solid black;text-underline-offset:72px;text-decoration-thickness:4px">
            <div><span style="white-space:pre">${' '.repeat(24)}</span></div>
        </main>`
    );
    assert.ok(bands(propagatedRef).length > 0);
    assert.deepEqual(bands(propagated), bands(propagatedRef), `propagated whitespace at ${scale}x`);

    // White over black isolates the opacity of the source. A black source
    // on white also tests rounding of the destination complement, which
    // differs by one level between Canvas and compositor layers.
    const [opacityRef, opacity] = await captureTextSample(
        page,
        scale,
        180,
        160,
        `<main style="width:180px;height:160px;background:black;font:16px/32px Arial;color:transparent;
            text-decoration:underline solid white;text-underline-offset:72px;text-decoration-thickness:4px">
            <span style="opacity:.5;white-space:pre">M${' '.repeat(18)}M</span>
        </main>`
    );
    const gray = bands(opacityRef, 0x000000ff);
    assert.equal(gray.length, 4 * scale);
    assert.ok(gray.every(([, color]) => color === 0x808080ff));
    assert.deepEqual(bands(opacity, 0x000000ff), gray, `propagated opacity at ${scale}x`);

    // WebKit clips the wave and its shadows to the decoration band.
    // Distinguish the near shadow from a second one outside that band.
    const [waveRef, wave] = await captureTextSample(
        page,
        scale,
        180,
        100,
        `<main style="width:180px;height:100px;background:white;overflow:hidden">
            <span style="white-space:pre;font:40px/60px Arial;color:transparent;text-decoration:underline wavy red;
              text-decoration-thickness:2px;text-decoration-skip-ink:none;
              text-shadow:0 3px blue,0 20px green">${' '.repeat(15)}</span>
        </main>`
    );
    const waveColors = (png) => {
        const { data } = PNG.sync.read(png);
        const counts = [0, 0, 0];
        for (let i = 0; i < data.length; i += 4) {
            for (let c = 0; c < 3; c++) {
                if (data[i + c] > Math.max(data[i + ((c + 1) % 3)], data[i + ((c + 2) % 3)]) + 60) counts[c]++;
            }
        }
        return counts.map((count) => count > 20 * scale);
    };
    const referenceColors = waveColors(waveRef);
    assert.ok(referenceColors[0] && referenceColors[2], 'native wave and near shadow');
    assert.deepEqual(waveColors(wave), referenceColors, `wavy shadows at ${scale}x`);

    // A text input can centre a line taller than the available content
    // box. Check the ink in the actual controls at both output densities.
    await page.evaluate(async () => {
        const fields = [
            ['input', 30, '600 14px/17.5px system-ui'],
            ['input', 25, '14px Arial'],
            ['input', 24, '16px Arial'],
            ['textarea', 32, '16px/27px Arial']
        ];
        document.body.innerHTML = '<main style="width:120px;height:160px"></main>';
        const root = document.querySelector('main');
        fields.forEach(([tag, height, font], index) => {
            const field = document.createElement(tag);
            field.style.cssText = `position:absolute;top:${40 * index}px;left:0;box-sizing:border-box;
                width:120px;height:${height}px;font:${font};margin:0;border:0;resize:none;overflow:hidden;
                color:black;background:white;padding:${tag === 'input' ? 9 : 0}px`;
            field.value = 'Test';
            root.appendChild(field);
        });
        await document.fonts.ready;
    });
    const [controls, captured] = await captureTextSample(page, scale, 120, 160);
    assert.deepEqual(rows(captured), rows(controls), `form baselines at ${scale}x`);

    // Measure only the label. A narrow clip excludes the native arrow.
    await page.evaluate(async () => {
        document.body.innerHTML = `<main style="width:160px;height:80px;background:white">
            <style>select{display:block;width:160px;box-sizing:border-box;margin:0;
                padding:0;border:none;font:16px Arial;color:black;background:white}</style>
            <select style="height:29px;appearance:none"><option label="Agjp">different</option></select>
            <select style="height:36px"><option>Agjp</option></select>
        </main>`;
        await document.fonts.ready;
    });
    const labels = await page.screenshot({ clip: { x: 0, y: 0, width: 72, height: 80 } });
    const painted = await page.evaluate(async (scale) => {
        const canvas = await html2canvas(document.querySelector('main'), { logging: false, width: 72, scale });
        return canvas.toDataURL().split(',')[1];
    }, scale);
    const labelBounds = (png) => {
        const { data, width } = PNG.sync.read(png);
        return [
            [0, 29],
            [29, 65]
        ].map(([start, end]) => {
            let first = end * scale,
                last = -1,
                left = width,
                right = -1;
            for (let y = start * scale; y < end * scale; y++) {
                for (let x = 0; x < width; x++) {
                    if (data[4 * (y * width + x)] >= 128) continue;
                    first = Math.min(first, y);
                    last = Math.max(last, y);
                    left = Math.min(left, x);
                    right = Math.max(right, x);
                }
            }
            assert.ok(right > left && last > first);
            return [left, first, right, last];
        });
    };
    assert.deepEqual(labelBounds(Buffer.from(painted, 'base64')), labelBounds(labels), `select ink at ${scale}x`);

    await page.evaluate(async () => {
        document.body.innerHTML = `<main style="width:160px;background:white">
        <style>
        input, textarea {display:block;box-sizing:border-box;width:160px;height:48px;padding:0;
            resize:none;border:0;margin:0;appearance:none;background:white;color:blue;font:20px/24px Arial}
        ::placeholder {color:red;opacity:.5;font-weight:bold;text-transform:uppercase}
        </style>
        <input placeholder="input"><textarea placeholder="first&#10;next"></textarea></main>`;
        await document.fonts.ready;
    });
    const placeholderInk = (png) => {
        const { data, width, height } = PNG.sync.read(png);
        const bands = [];
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const k = 4 * (y * width + x);
                if (data[k] === 255 && data[k + 1] < 220 && data[k + 2] < 220) {
                    const band = bands.at(-1);
                    if (!band || y > band.bottom + 1) bands.push({ top: y, bottom: y });
                    else band.bottom = y;
                }
            }
        }
        return bands;
    };
    const [hintRef, paintedHints] = await captureTextSample(page, scale, 160, 96);
    const hints = placeholderInk(hintRef);
    assert.equal(hints.length, 3);
    assert.deepEqual(placeholderInk(paintedHints), hints, `placeholder lines at ${scale}x`);

    const [wraps, softLines] = await captureTextSample(
        page,
        scale,
        160,
        360,
        `<main style="background:white;width:160px">
            <style>textarea{display:block;border:none;background:white;color:black;margin:0;padding:0;
                resize:none;overflow:hidden;width:10.5ch;height:120px;font:16px/24px monospace}</style>
            <textarea>A longerlongerword</textarea>
            <textarea style="text-indent:4ch;word-spacing:1ch">A text with many words</textarea>
            <textarea style="letter-spacing:2px">A time-sensitive note</textarea></main>`
    );
    assert.deepEqual(rows(softLines), rows(wraps), `soft breaks at ${scale}x`);

    // An editable line can grow with a fallback face. Whitespace splitting
    // also loses dictionary breaks and lets punctuation start a Chinese line.
    const [mixedFields, placed] = await captureTextSample(
        page,
        scale,
        140,
        360,
        `<main style="background:white;width:140px">
            <style>textarea{display:block;border:none;background:white;color:black;margin:0;padding:0;
                resize:none;overflow:hidden;width:140px;height:120px;font:14px Arial}</style>
            <textarea>第1章CSS颜色与渲染，ThisIsALongWord无缝切换中英。</textarea>
            <textarea>สวัสดีประเทศไทยภาษาไทยทดสอบในกระดาน</textarea>
            <textarea>1\tfoo\tbar\n2\tstuff\twith words and control.</textarea></main>`
    );
    assert.deepEqual(rows(placed), rows(mixedFields), `multilingual fields at ${scale}x`);

    await page.evaluate(async () => {
        document.body.innerHTML = `<textarea style="display:block;box-sizing:content-box;padding:12px;
            border:0;margin:0;color:black;background:white;overflow:hidden;resize:none;
            font:16px/24px Arial;width:100px;height:48px">First\nSecond\nThird\nFourth</textarea>`;
        document.querySelector('textarea').scrollTop = 12;
        await document.fonts.ready;
    });
    const [partial, scrolled] = await captureTextSample(page, scale, 124, 72);
    assert.deepEqual(rows(scrolled), rows(partial), `partially scrolled rows at ${scale}x`);

    // A partial WebKit Range rounds the start of a run to whole pixels.
    // Compare each painted tab stop to an independent inline box.
    const tabs = await page.evaluate(async (scale) => {
        document.body.innerHTML = `<style>
            div, textarea { width:180px; margin:0; padding:0; border:0; font:14px/24px Arial;
                display:block; white-space:pre-wrap; resize:none; overflow:hidden; tab-size:8 }
            </style><textarea>1\tfoo\tbar</textarea><div>1\t<span>foo</span>\t<span>bar</span></div>`;
        const field = document.querySelector('textarea');
        await document.fonts.ready;
        const native = Array.from(document.querySelectorAll('span'), (span) => span.getBoundingClientRect().left);
        const canvas = document.createElement('canvas');
        canvas.width = 180 * scale;
        canvas.height = 48 * scale;
        const ctx = canvas.getContext('2d');
        const original = ctx.fillText;
        const placed = [];
        ctx.fillText = function (word, x, y) {
            if (word === 'foo' || word === 'bar') placed.push(x);
            original.call(this, word, x, y);
        };
        await html2canvas(field, { canvas, scale, logging: false });
        return { native, placed };
    }, scale);
    assert.equal(tabs.placed.length, 2);
    for (const [index, x] of tabs.native.entries()) {
        assert.ok(Math.abs(tabs.placed[index] - x) <= 1 / 32, `tab ${index + 1} at ${scale}x`);
    }

    // A long multiline value still needs native line breaking. Keep
    // partially visible lines in the padding above and below the viewport.
    const editor = await page.evaluate(async (scale) => {
        document.body.innerHTML = `<textarea style="display:block;box-sizing:content-box;
            padding:6px 0;border:0;margin:0;overflow:hidden;resize:none;
            width:180px;height:60px;font:16px/24px Arial;color:black;background:white"></textarea>`;
        const field = document.querySelector('textarea');
        field.value = Array.from({ length: 100 }, (_, i) => '第' + i + '章').join('\n');
        field.scrollTop = 24 * 50 + 12;
        await document.fonts.ready;
        const canvas = document.createElement('canvas');
        canvas.width = 180 * scale;
        canvas.height = 72 * scale;
        const ctx = canvas.getContext('2d');
        const fill = ctx.fillText;
        const calls = [];
        ctx.fillText = function (text, ...args) {
            calls.push(text);
            fill.call(this, text, ...args);
        };
        await html2canvas(field, { logging: false, scale, canvas });
        return { calls, png: canvas.toDataURL().split(',')[1] };
    }, scale);
    const editorRef = await page.screenshot({ clip: { x: 0, y: 0, width: 180, height: 72 } });
    assert.deepEqual(rows(Buffer.from(editor.png, 'base64')), rows(editorRef), `scrolled editor at ${scale}x`);
    assert.ok(editor.calls.includes('第50章') && editor.calls.includes('第52章'));
    assert.ok(editor.calls.length < 12, 'measure and paint only lines near the editor viewport');

    await page.evaluate(async () => {
        document.body.innerHTML = `<textarea dir="rtl" style="display:block;padding:0;letter-spacing:5px;
            border:0;margin:0;color:black;background:white;overflow:hidden;resize:none;
            font:14px/24px Arial;width:140px;height:24px">שלום עולם</textarea>`;
        await document.fonts.ready;
    });
    const inkEdge = (png) => {
        const { data, width, height } = PNG.sync.read(png);
        for (let x = width - 1; x >= 0; x--) {
            for (let y = 0; y < height; y++) if (data[4 * (y * width + x)] < 128) return x;
        }
        assert.fail('missing right-to-left text');
    };
    const [rtlNative, rtlCanvas] = await captureTextSample(page, scale, 140, 24);
    assert.equal(inkEdge(rtlCanvas), inkEdge(rtlNative), `RTL letter spacing at ${scale}x`);

    const [numbered, numberPixels] = await captureTextSample(
        page,
        scale,
        120,
        80,
        '<main style="width:120px;background:white">' +
            ['outside', 'inside']
                .map(
                    (position) =>
                        `<ol style="margin:0;padding:0 40px;font:20px/40px Arial;list-style-position:${position}">
                  <li><span style="color:transparent">X</span></li></ol>`
                )
                .join('') +
            '</main>'
    );
    assert.deepEqual(rows(numberPixels), rows(numbered), `list marker baselines at ${scale}x`);
    const { width, data } = PNG.sync.read(numberPixels);
    for (let y = 0; y < 80 * scale; y++) {
        for (let x = 0; x < width; x++) {
            if (data[(y * width + x) * 4] < 128) {
                assert.equal(x < 40 * scale, y < 40 * scale, 'outside and inside markers straddle the content edge');
            }
        }
    }
}

const occupiedLines = (data) => {
    const { width, height, data: pixels } = PNG.sync.read(data);
    const lines = new Set();
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const index = (y * width + x) * 4;
            if (pixels[index] < 255 || pixels[index + 1] < 255 || pixels[index + 2] < 255) {
                lines.add(Math.floor(y / lineHeight));
                break;
            }
        }
    }
    return [...lines];
};

// Compare the numbers actually sent to fillText with the browser's list
// markers, independently of Canvas font metrics and antialiasing.
async function checkNumberedMarkers(page) {
    const { labels, clip } = await page.evaluate(async () => {
        document.body.innerHTML = `<style>
            ol{display:flex;margin:0;padding:0}
            li{font:20px/28px Arial;list-style:decimal inside;width:80px;white-space:nowrap}
            .skip li:nth-child(2){opacity:0}
            .inc li{counter-increment:list-item 2}
            .set li:nth-child(2){counter-set:list-item 8}
            .reset li:nth-child(2){counter-reset:list-item 4}
            .start{counter-reset:list-item 8}
            .lower li{list-style-type:lower-latin}
            .upper li{list-style-type:upper-latin}
        </style><main></main>`;
        const root = document.querySelector('main');
        const attributes = [
            'start="bad"',
            'class="skip"',
            'class="inc"',
            'class="set"',
            'class="reset"',
            'class="start"',
            'class="lower" start="28"',
            'class="upper" start="28"'
        ];
        root.innerHTML =
            '<ol reversed><li></li><li value="8"></li><li></li></ol>' +
            attributes.map((attr) => '<ol reversed ' + attr + '><li></li><li></li><li></li></ol>').join('');
        const labels = [];
        const original = CanvasRenderingContext2D.prototype.fillText;
        CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
            if (/^(?:-?\d+|[a-z]+)\.\s*$/i.test(text)) labels.push(text);
            return original.call(this, text, ...args);
        };
        try {
            await html2canvas(root, { scale: 1, logging: false });
        } finally {
            CanvasRenderingContext2D.prototype.fillText = original;
        }
        const { x, y, height } = root.getBoundingClientRect();
        return { labels, clip: { x, y, width: 240, height } };
    });
    const native = PNG.sync.read(await page.screenshot({ clip }));
    const count = await page.evaluate((labels) => {
        let i = 0;
        for (const item of document.querySelectorAll('li')) {
            if (getComputedStyle(item).opacity === '0') continue;
            item.style.listStyle = 'none';
            item.textContent = labels[i++];
        }
        return i;
    }, labels);
    assert.equal(labels.length, count);
    const literal = PNG.sync.read(await page.screenshot({ clip }));
    assert.ok(native.data.equals(literal.data), 'list markers disagree with native numbering ' + labels.join(' '));
}

// Verify generated content and the actual suffixes sent to Canvas against
// the native counter and marker separately. Missing glyphs can otherwise
// turn two different labels into identical fallback boxes.
async function checkCounterSystems(page, engine) {
    const ethiopic = engine === 'firefox' ? ' ' : '/ ';
    const samples = [
        ['cjk-decimal', 0, '〇', '、'],
        ['cjk-decimal', 5, '五', '、'],
        ['cjk-decimal', 12, '一二', '、'],
        ['cjk-decimal', -1, '-1', '、'],
        ['cjk-earthly-branch', 13, '一三', '、'],
        ['cjk-heavenly-stem', 11, '一一', '、'],
        ['lower-greek', 26, 'αβ', '. '],
        ['lower-alpha', 0, '0', '. '],
        ['upper-alpha', -1, '-1', '. '],
        ['hiragana', 2, 'い', '、'],
        ['hiragana-iroha', 1, 'い', '、'],
        ['katakana', 3, 'ウ', '、'],
        ['malayalam', 5, '൫', '. '],
        ['ethiopic-numeric', 5, '፭', ethiopic],
        ['ethiopic-numeric', 100, '፻', ethiopic],
        ['simp-chinese-informal', 10, '十', '、'],
        ['trad-chinese-informal', 11, '十一', '、'],
        ['simp-chinese-informal', 10000, '一万', '、'],
        ['simp-chinese-formal', 1001, '壹仟零壹', '、'],
        ['trad-chinese-formal', 10, '壹拾', '、'],
        ['japanese-formal', 1000, '壱阡', '、'],
        ['korean-hangul-formal', -2, '마이너스 이', ', '],
        ['korean-hangul-formal', 10, '일십', ', '],
        ['korean-hanja-formal', 10, '壹拾', ', '],
        ['korean-hanja-informal', 10001, '萬 一', ', '],
        ['japanese-informal', 10000, engine === 'chromium' ? '一〇〇〇〇' : '一万', '、'],
        ['simp-chinese-informal', 10010, engine === 'firefox' ? '一万零一十' : '一万零十', '、'],
        ['simp-chinese-informal', 100000, '十万', '、'],
        ['simp-chinese-informal', 10001000, engine === 'webkit' ? '一千万一千' : '一千万零一千', '、'],
        ['simp-chinese-informal', 10101000, engine === 'firefox' ? '一千零一十万零一千' : '一千零一十万一千', '、'],
        [
            'japanese-informal',
            11000,
            engine === 'chromium' ? '一一〇〇〇' : engine === 'firefox' ? '一万一千' : '一万千',
            '、'
        ],
        [
            'japanese-informal',
            10000000,
            engine === 'chromium' ? '一〇〇〇〇〇〇〇' : engine === 'firefox' ? '一千万' : '千万',
            '、'
        ],
        ['korean-hanja-informal', 110000, engine === 'chromium' ? '十萬' : '十一萬', ', '],
        ['korean-hanja-informal', 10010000, engine === 'webkit' ? '千一萬' : '千萬', ', '],
        ['korean-hanja-informal', 100000000, engine === 'chromium' ? '億' : '一億', ', '],
        ['korean-hanja-informal', 100010000, engine === 'chromium' ? '億 萬' : '一億 萬', ', '],
        ['armenian', 10000, engine === 'chromium' ? 'Ա̂' : '10000', '. '],
        ['lower-armenian', 11000, engine === 'chromium' ? 'ա̂ռ' : '11000', '. '],
        ['upper-armenian', 123456, engine === 'chromium' ? 'Ժ̂Բ̂ՎՆԾԶ' : '123456', '. '],
        ['hebrew', 0, engine === 'chromium' ? 'אפס' : '0', '. '],
        ['hebrew', 11000, engine === 'webkit' ? '11000' : 'יא׳', '. '],
        ['hebrew', 15000, engine === 'webkit' ? '15000' : 'טו׳', '. '],
        ['hebrew', 16000, engine === 'webkit' ? '16000' : 'טז׳', '. '],
        ['hebrew', 123456, engine === 'webkit' ? '123456' : 'קכג׳תנו', '. '],
        ['hebrew', 999999, engine === 'webkit' ? '999999' : 'תתקצט׳תתקצט', '. ']
    ];
    for (const markers of [false, true]) {
        const result = await page.evaluate(
            async ({ samples, markers }) => {
                const rules = samples.map(([name], i) => 'b.c' + i + '::before{content:counter(n,' + name + ')}');
                document.body.innerHTML =
                    '<style>main{display:grid;width:540px;grid-template-columns:repeat(3,180px)}' +
                    'li,b{height:32px;font:18px/32px Arial;white-space:pre;list-style-position:inside}' +
                    rules.join('') +
                    '</style><main></main>';
                const root = document.querySelector('main');
                root.innerHTML = samples
                    .map(([name, n], i) =>
                        markers
                            ? '<li value="' + n + '" style="list-style-type:' + name + '"></li>'
                            : '<b class="c' + i + '" style="counter-reset:n ' + n + '"></b>'
                    )
                    .join('');
                const fields = [];
                const original = CanvasRenderingContext2D.prototype.fillText;
                if (markers)
                    CanvasRenderingContext2D.prototype.fillText = function (text, ...args) {
                        fields.push(text);
                        return original.call(this, text, ...args);
                    };
                try {
                    await html2canvas(root, {
                        scale: 1,
                        logging: false,
                        onclone: (_, main) => {
                            if (!markers) for (const box of main.children) fields.push(box.textContent);
                        }
                    });
                } finally {
                    CanvasRenderingContext2D.prototype.fillText = original;
                }
                const { x, y, width, height } = root.getBoundingClientRect();
                return { fields, clip: { x, y, width, height } };
            },
            { samples, markers }
        );
        const expected = samples.map(([, , label, suffix]) => (markers ? label + suffix : label));
        assert.deepEqual(result.fields, expected, markers ? 'list markers' : 'counter text');
        const native = PNG.sync.read(await page.screenshot({ clip: result.clip }));
        await page.evaluate((fields) => {
            for (const [i, item] of document.querySelectorAll('main > *').entries()) {
                item.setAttribute('data-label', fields[i]);
            }
            document.body
                .querySelector('style')
                .append('li::marker,b[data-label]::before{content:attr(data-label)!important}');
        }, result.fields);
        const actual = PNG.sync.read(await page.screenshot({ clip: result.clip }));
        assert.ok(native.data.equals(actual.data), markers ? 'native ::marker strings' : 'native counter strings');
    }
}

async function checkDisclosureCounters(page) {
    const [native, cloned] = await page.evaluate(async () => {
        const modes = ['horizontal-tb', 'vertical-rl', 'vertical-lr', 'sideways-rl', 'sideways-lr'];
        document.body.innerHTML = `<style>
            main {counter-reset: n 7; font: 24px/40px Arial}
            section {counter-reset:n 2}
            b {display:inline-block; width:144px; height:144px}
            b::before {content:"A" counters(n, ".", disclosure-closed) counter(n, disclosure-open)}
            i {display:inline-block;width:4px;height:4px;background:blue}
        </style><main><section></section></main>`;
        document.querySelector('section').innerHTML = modes
            .flatMap((mode) =>
                ['ltr', 'rtl'].map((dir) => '<b dir="' + dir + '" style="writing-mode:' + mode + '"><i></i></b>')
            )
            .join('');
        await document.fonts.ready;
        const positions = (root) =>
            Array.from(root.querySelectorAll('i'), (node) => {
                const rect = node.getBoundingClientRect();
                const item = node.parentElement.getBoundingClientRect();
                return [rect.left - item.left, rect.top - item.top];
            });
        const root = document.querySelector('main');
        const expected = positions(root);
        let actual;
        await html2canvas(root, {
            scale: 1,
            logging: false,
            onclone: (_, main) => {
                actual = positions(main);
            }
        });
        return [expected, actual];
    });
    assert.deepEqual(cloned, native, 'advance of nested disclosure counters');
}

// Counter layout may change on the first forced style update. The first
// reference must be captured before the library has measured anything.
// Reuse the same document to exercise a subsequent dynamic list too.
export async function checkListNavigation(browser) {
    const combined =
        '<ol><li></li><li value="7"></li><li></li></ol>' +
        '<ol reversed><li></li><li></li><li></li></ol>' +
        '<ol reversed><li>X</li><li value="8">X</li><li>X</li></ol>' +
        '<ol start="8" style="counter-reset:section"><li>X</li><li>X</li><li>X</li></ol>';
    await checkListPage(browser, combined, 12);
    // No reversed list, text node or neighbouring counters to measure.
    await checkListPage(browser, '<ol><li></li><li value="71"></li><li></li></ol>', 3);
}

async function checkListPage(browser, rows, count) {
    const page = await browser.newPage({ viewport: { width: 320, height: 160 }, deviceScaleFactor: 1 });
    const native = async () => PNG.sync.read(await page.screenshot()).data;
    try {
        await page.setContent(
            '<!doctype html><style>body{margin:0}ol{display:flex;list-style:none;font:24px/40px Arial;margin:0;padding:0}' +
                'li{width:100px}li::before{content:counter(list-item)}.literal li::before{content:attr(data-n)}</style>' +
                '<main>' +
                rows +
                '</main>'
        );
        await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
        for (const phase of ['initial', 'dynamic']) {
            if (phase === 'dynamic') {
                await page.evaluate((rows) => {
                    const main = document.querySelector('main');
                    main.className = '';
                    main.innerHTML = rows;
                }, rows);
            }
            await page.evaluate(() => document.fonts.ready.then(() => {}));
            const before = await native();
            let values;
            for (let call = 1; call <= 2; call++) {
                const result = await page.evaluate(async () => {
                    const source = document.querySelector('main');
                    const markup = source.outerHTML;
                    const mutations = [];
                    const observer = new MutationObserver((records) => mutations.push(...records));
                    observer.observe(source, { subtree: true, childList: true, attributes: true, characterData: true });
                    let numbers;
                    const canvas = await html2canvas(source, {
                        scale: 1,
                        logging: false,
                        onclone: (_, main) => {
                            numbers = Array.from(
                                main.querySelectorAll('li'),
                                (li) => li.querySelector('html2canvaspseudoelement').textContent
                            );
                        }
                    });
                    canvas.width = 0;
                    mutations.push(...observer.takeRecords());
                    observer.disconnect();
                    const intact =
                        !mutations.length &&
                        markup === source.outerHTML &&
                        !source.getAnimations({ subtree: true }).length &&
                        !document.querySelector('iframe');
                    return { numbers, intact };
                });
                assert.ok(result.intact, phase + ' list DOM after capture ' + call);
                assert.ok(before.equals(await native()), phase + ' list changed after capture ' + call);
                assert.equal(result.numbers.length, count);
                if (values) assert.deepEqual(result.numbers, values, phase + ' repeated list capture');
                values = result.numbers;
            }
            await page.evaluate((numbers) => {
                document.querySelectorAll('li').forEach((li, i) => (li.dataset.n = numbers[i]));
                document.querySelector('main').className = 'literal';
            }, values);
            assert.ok(before.equals(await native()), phase + ' cloned numbers disagree with first paint');
        }
    } finally {
        await page.close();
    }
}

async function checkCounters(page, engine) {
    // Test the generated strings independently of the library's layout
    // probe. The native vs literal pixel check runs on every version.
    const blink = engine === 'chromium' ? Number.parseInt(page.context().browser().version(), 10) : 0;
    const siblings = '<b></b><b></b><b></b>';
    const nested = '<b></b><span><b></b></span><b></b>';
    const list = 'ol{display:flex;margin:0;padding:0}li{list-style:none}';
    const items = '<li><b></b></li><li><b></b></li><li><b></b></li>';
    for (const [rules, expected, content = 'counter(n)', markup = siblings] of [
        ['', '0 0 0'],
        // Gecko and WebKit reject the declaration. Blink preserves the
        // adjacent strings and gives the counter itself zero width.
        ['', engine === 'chromium' ? 'xy xy xy' : '  ', '"x" counter(n,none) "y"'],
        ['', engine === 'chromium' ? 'xy xy xy' : '  ', '"x" counters(n,".",none) "y"'],
        ['b{counter-increment:n}', '1 2 3', 'counter(n,h2c-unknown)'],
        ['', engine === 'firefox' ? '▪ ▪ ▪' : '■ ■ ■', 'counter(n,square)'],
        ['main{counter-reset:n 25}b{counter-increment:n}', 'z aa ab', 'counter(n,lower-latin)'],
        ['main{counter-reset:n 25}b{counter-increment:n}', 'Z AA AB', 'counters(n,".",upper-latin)'],
        ['b{counter-increment:n 2}', '2 4 6'],
        ['main{counter-reset:n 2}b{counter-reset:n 8;counter-increment:n 2}', '10 10 10'],
        ['b:first-child{counter-reset:n 3}b{counter-increment:n}', '4 5 6'],
        ['main{counter-reset:n 3}b:first-child::before{counter-reset:n 7}b{counter-increment:n}', '7 5 6'],
        ['main{counter-reset:constructor 7}b{counter-increment:constructor}', '8 9 10', 'counter(constructor)'],
        ['main{counter-reset:n 1}b{counter-increment:n 2}b:nth-child(2){counter-set:n 10}', '3 10 12'],
        [list, '1 2 3', 'counter(list-item)', '<ol>' + items + '</ol>'],
        [list, '3 2 1', 'counter(list-item)', '<ol reversed>' + items + '</ol>'],
        [list, '3 2 1', 'counter(list-item)', '<ol reversed start="bad">' + items + '</ol>'],
        [
            list,
            null,
            'counter(list-item)',
            '<ol reversed><li><b></b></li><li value="8"><b></b></li><li><b></b></li></ol>'
        ],
        ...[
            'li{counter-increment:list-item 2}',
            'li:nth-child(2){counter-set:list-item 8}',
            'li:nth-child(2){counter-reset:list-item 4}',
            'ol{counter-reset:list-item 8}',
            'ol{counter-reset:reversed(list-item) 8}'
        ].map((rule) => [list + rule, null, 'counter(list-item)', '<ol reversed>' + items + '</ol>']),
        [list + 'li{counter-increment:list-item 2}', '2 4 6', 'counter(list-item)', '<ol>' + items + '</ol>'],
        [list + 'ol{counter-reset:list-item 8}', null, 'counter(list-item)', '<ol>' + items + '</ol>'],
        [list + 'li:nth-child(2){counter-reset:list-item 8}', null, 'counter(list-item)', '<ol>' + items + '</ol>'],
        [
            'section{display:flex}div{display:list-item;list-style:none}',
            null,
            'counter(list-item)',
            '<section><div><b></b></div><div><b></b></div><div><b></b></div></section>'
        ],
        [
            list,
            null,
            'counter(list-item)',
            '<ol start="6"><li><b></b></li><li value="0"><b></b></li><li><b></b></li></ol>'
        ],
        [
            'main{counter-reset:n 1}b,i{counter-increment:n 2}span{display:none}',
            '3 5 7',
            'counter(n)',
            '<b></b><span><i></i></span><b></b><b></b>'
        ],
        [
            'span::before{content:counter(n);font-size:0}b::before{counter-increment:n}',
            blink >= 126 ? '1 1 1' : '1 2 1',
            'counter(n)',
            '<span><b></b><b></b></span><b></b>'
        ],
        ...[
            ['contain:style', '1 2 7'],
            ['contain:paint', '8 9 9'],
            ['contain:layout style', '1 2 7'],
            ['container-type:inline-size', '1 2 7'],
            ['content-visibility:auto', '1 2 7']
        ].map(([isolation, expected]) => [
            'main{counter-reset:n 7}span,b{vertical-align:top}span{display:inline-block;width:220px;' +
                isolation +
                '}span b{counter-increment:n}',
            expected,
            'counter(n)',
            '<span><b></b><b></b></span><b></b>'
        ]),
        [
            'main{counter-reset:n 7}span{contain:style}span b{counter-increment:n}',
            engine === 'chromium' ? '7.1 7.2 7' : '1 2 7',
            'counters(n,".")',
            '<span><b></b><b></b></span><b></b>'
        ],
        [
            'main{counter-reset:n 7 m 5}span{contain:style}span::before{content:counter(n);font-size:0}span b{counter-increment:n m}',
            engine === 'chromium' ? '7.1/5.1 7.2/5.2 7/5' : engine === 'firefox' ? '7.1/1 7.2/2 7/5' : '1/1 2/2 7/5',
            'counters(n,".") "/" counters(m,".")',
            '<span><b></b><b></b></span><b></b>'
        ],
        [
            'main{counter-reset:n 7}span{contain:style;counter-increment:n}span b{counter-set:n 3}i{contain:style;counter-increment:n}i b{counter-set:none;counter-increment:n}',
            '3 1 8',
            'counter(n)',
            '<span><b></b><i><b></b></i></span><b></b>'
        ],
        [
            'span{display:contents;counter-reset:n 2}span b{counter-reset:n 4}b{counter-increment:n}',
            blink && blink < 150 ? '5 1 2' : '5 6 7',
            'counter(n)',
            '<span><b></b></span><b></b><b></b>'
        ],
        [
            'span{contain:style}main{counter-reset:n 7}i{display:none}i::before{content:counter(n)}span b{counter-increment:n}',
            engine === 'chromium' ? '7.1 7.2 7' : '1 2 7',
            'counters(n,".")',
            '<span><i></i><b></b><b></b></span><b></b>'
        ],
        // The sibling after a nested reset can inherit different counter
        // scopes. Verify the generated string against the current engine.
        ['main{counter-reset:n 1}span{counter-reset:n 9}b{counter-increment:n 2}', null, 'counters(n,".")', nested]
    ]) {
        const generated = await page.evaluate(
            async ({ rules, content, markup }) => {
                document.body.innerHTML =
                    '<style>b{display:inline-block;width:110px;font:24px/40px Arial}b::before{content:' +
                    content +
                    '}' +
                    rules +
                    '</style><main>' +
                    markup +
                    '</main>';
                // Auto visibility is resolved during rendering. WebKit can
                // still skip the first two numbers on the insertion frame.
                if (rules.includes('content-visibility:auto')) {
                    await new Promise(requestAnimationFrame);
                    await new Promise(requestAnimationFrame);
                }
                const fields = [];
                await html2canvas(document.querySelector('main'), {
                    scale: 1,
                    logging: false,
                    onclone: (_, main) => {
                        // Keep token boundaries when replacing generated runs with
                        // literal text. Joining them changes kerning around slashes.
                        for (const b of main.querySelectorAll('b')) {
                            fields.push(Array.from(b.firstElementChild?.childNodes ?? [], (node) => node.textContent));
                        }
                    }
                });
                return fields;
            },
            { rules, content, markup }
        );
        if (expected) assert.equal(generated.map((runs) => runs.join('')).join(' '), expected);
        const clip = { x: 0, y: 0, width: 340, height: 40 };
        const native = PNG.sync.read(await page.screenshot({ clip }));
        await page.evaluate((generated) => {
            document.body.querySelector('style').sheet.deleteRule(1);
            document.querySelectorAll('b').forEach((b, index) => b.replaceChildren(...generated[index]));
        }, generated);
        const literal = PNG.sync.read(await page.screenshot({ clip }));
        assert.ok(native.data.equals(literal.data), 'counter text disagrees with native layout for ' + rules);
    }

    // Sibling resets replace one another. Compare the last generated
    // value to literal text without changing the preceding boxes.
    for (const containment of ['contain:style', 'container-type:inline-size', 'container-type:size']) {
        const value = await page.evaluate(async (containment) => {
            document.body.innerHTML =
                '<style>main{font:24px/40px Arial;width:240px;height:40px;' +
                containment +
                '}' +
                'main::before,main::after{content:counter(n)}main::after{counter-increment:n 2}</style>' +
                '<main><span style="counter-reset:n 4"></span><span style="counter-increment:n"></span></main>';
            let text;
            await html2canvas(document.querySelector('main'), {
                logging: false,
                scale: 1,
                onclone: (_, main) => {
                    text = main.lastElementChild.textContent;
                }
            });
            return text;
        }, containment);
        assert.equal(value, engine === 'webkit' && containment !== 'contain:style' ? '2' : '7');
        const clip = { x: 0, y: 0, width: 240, height: 40 };
        const actual = PNG.sync.read(await page.screenshot({ clip }));
        await page.evaluate(
            (v) => document.body.querySelector('style').sheet.insertRule('main::after{content:"' + v + '"}', 3),
            value
        );
        const literal = PNG.sync.read(await page.screenshot({ clip }));
        assert.ok(actual.data.equals(literal.data), 'counter after repeated resets in ' + containment);
    }
}

// A subtree serialized into an SVG must select the same fonts with
// its language inherited or specified directly. This includes lang="".
async function checkForeignLanguages(page) {
    await page.evaluate(async () => {
        document.body.innerHTML =
            '<article lang="ja"><section><main style="background:white;width:320px;height:80px">' +
            '<div style="font:20px/40px monospace"></div><div style="font:20px/40px serif"></div>' +
            '</main></section></article>';
        const parent = document.querySelector('section');
        const main = document.querySelector('main');
        for (const [language, text] of [
            ['en', '0QWj [M]1/2'],
            ['zh-Hans', '骨直海令门中文'],
            ['ja', '骨直海令門日本語'],
            ['ar', 'العربية بيت'],
            ['', 'A09 直門令']
        ]) {
            parent.lang = language;
            for (const row of main.children) row.textContent = text;
            const capture = async () => {
                const canvas = await html2canvas(main, { scale: 1, logging: false, foreignObjectRendering: true });
                const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
                canvas.width = canvas.height = 0;
                return pixels;
            };
            const inherited = await capture();
            if (main.hasAttribute('lang')) throw new Error('Changed source language');
            main.lang = language;
            const direct = await capture();
            main.removeAttribute('lang');
            if (
                inherited.length !== 320 * 80 * 4 ||
                !inherited.some((c) => c !== 255) ||
                direct.length !== inherited.length ||
                inherited.some((c, i) => c !== direct[i])
            ) {
                throw new Error('foreignObject language mismatch for ' + language);
            }
        }
    });
}

async function checkSerializedControls(page) {
    const result = await page.evaluate(async () => {
        document.body.innerHTML = `<style>
            main{width:200px;height:352px;background:white}
            main>*{display:block;box-sizing:border-box;width:180px;height:32px;
                margin:0;padding:0;font:16px/24px Arial}
            select,textarea,input:not([type=radio],[type=checkbox]){
                border:0;appearance:none;resize:none;background:white;color:black}
        </style><main></main>`;
        const root = document.querySelector('main');
        const inspect = (clone) =>
            Array.from(clone.children, (el) => [
                el.value,
                el.checked,
                el.selectedIndex,
                Array.from(el.selectedOptions ?? [], (o) => o.index)
            ]);
        const serialize = XMLSerializer.prototype.serializeToString;
        const failure = new Error('test serialization failure');
        let fail = false;
        let checked = false;
        let leaked = false;
        XMLSerializer.prototype.serializeToString = function (node) {
            const data = serialize.call(this, node);
            if (data.includes('foreignObject') && data.includes('main')) {
                checked =
                    data.includes('shadow-copy') && data.includes('assigned-value') && !data.includes('fallback-value');
                leaked ||= data.includes('s3cr3t') || data.includes('h1dd3n');
                if (fail) throw failure;
            }
            return data;
        };
        const render = async (dynamic) => {
            root.innerHTML = `<select><option value="x">wrong</option>
                <option value="x" label="Badge" ${dynamic ? '' : 'selected'}>right</option></select>
                <select><option>${dynamic ? 'bad' : ''}</option></select>
                <input value="${dynamic ? 'first' : 'value'}"><textarea>${dynamic ? 'first' : 'value'}</textarea>
                <input type="checkbox" ${dynamic ? '' : 'checked'}><input type="radio" ${dynamic ? '' : 'checked'}>
                <input type="password" value="${dynamic ? 's3cr3t' : '******'}">
                <input style="-webkit-text-security:disc" value="${dynamic ? 's3cr3t' : '******'}">
                <input type="range" value="${dynamic ? 97 : 45}">
                <input type="color" value="${dynamic ? '#0000ff' : '#ff00aa'}">
                <select multiple><option selected>a</option><option ${dynamic ? '' : 'selected'}>b</option></select>`;
            if (dynamic) {
                const fields = root.children;
                fields[0].selectedIndex = 1;
                fields[1].selectedIndex = -1;
                fields[3].value = 'value';
                fields[4].checked = fields[5].checked = true;
                fields[6].value = fields[7].value = 'h1dd3n';
                fields[8].value = '45';
                fields[9].value = '#ff00aa';
                fields[10].options[1].selected = true;
            }
            const host = root.appendChild(document.createElement('div'));
            host.style.display = 'none';
            host.innerHTML = '<span slot="label">assigned-value</span>';
            host.attachShadow({ mode: 'open' }).innerHTML = `<section id="shadow-copy">
                <slot name="label">fallback-value</slot><input type="password" value="${dynamic ? 'h1dd3n' : '******'}">
            </section>`;
            let clone, html, state, fields, slot, secret;
            try {
                const canvas = await html2canvas(root, {
                    scale: 1,
                    logging: false,
                    foreignObjectRendering: true,
                    removeContainer: false,
                    onclone(doc, target) {
                        clone = target;
                        fields = Array.from(clone.children);
                        const shadow = clone.lastElementChild.shadowRoot;
                        slot = shadow.querySelector('slot');
                        secret = shadow.querySelector('input');
                        if (dynamic) fields[2].value = 'value';
                        html = clone.outerHTML;
                        state = JSON.stringify(inspect(clone));
                    }
                }).catch((error) => {
                    if (!fail || error !== failure) throw error;
                    return null;
                });
                return {
                    data: canvas?.toDataURL(),
                    retained:
                        clone.isConnected &&
                        clone.outerHTML === html &&
                        slot.assignedNodes()[0] === clone.lastElementChild.firstChild &&
                        clone.lastElementChild.shadowRoot.querySelector('input') === secret &&
                        secret.value === (dynamic ? 'h1dd3n' : '******') &&
                        JSON.stringify(inspect(clone)) === state &&
                        fields.every((field, index) => field === clone.children[index])
                };
            } finally {
                clone?.ownerDocument.defaultView.frameElement.remove();
            }
        };
        try {
            const dynamic = await render(true);
            const initial = await render(false);
            fail = true;
            const interrupted = await render(true);
            return {
                checked,
                leaked,
                retained: dynamic.retained && initial.retained && interrupted.retained && !interrupted.data,
                same: dynamic.data === initial.data
            };
        } finally {
            XMLSerializer.prototype.serializeToString = serialize;
        }
    });
    assert.deepEqual(result, { checked: true, leaked: false, retained: true, same: true });
}

export async function checkTextLayout(page, engine) {
    // Gecko expands the DOM range for a fallback CJK face, but lays
    // the line out around the primary face in both sideways directions.
    if (engine === 'firefox') {
        const [native, rendered] = await captureTextSample(
            page,
            1,
            260,
            150,
            '<main style="display:flex;width:260px;height:150px;font:24px/64px Arial;color:black;background:white">' +
                ['sideways-rl', 'sideways-lr']
                    .map(
                        (mode) => `<section style="width:130px;display:flex;align-items:center;justify-content:center">
                <div style="writing-mode:${mode}">中</div></section>`
                    )
                    .join('') +
                '</main>'
        );
        const expected = PNG.sync.read(native).data;
        assert.ok(
            expected.some((value) => value !== 255),
            'native sideways ink'
        );
        assert.ok(PNG.sync.read(rendered).data.equals(expected), 'Gecko sideways fallback origin');
    }
    await checkNumberedMarkers(page);
    await checkCounters(page, engine);
    await checkCounterSystems(page, engine);
    await checkDisclosureCounters(page);
    await checkForeignLanguages(page);
    await checkSerializedControls(page);
    const selections = await page.evaluate(async () => {
        document.body.innerHTML = `<main>
            <select><option value="one">first</option><option value="one" label="Badge">last</option></select>
            <select><option value="">empty</option><option>other</option></select>
            <select multiple><option selected value="x">a</option><option value="x">b</option><option>c</option></select>
        </main>`;
        const target = document.querySelector('main');
        const [single, empty, multi] = target.querySelectorAll('select');
        single.selectedIndex = 1;
        empty.selectedIndex = -1;
        multi.selectedIndex = 1;
        multi.options[2].selected = true;
        const read = (root) =>
            Array.from(root.querySelectorAll('select'), (field) => Array.from(field.selectedOptions, (o) => o.index));
        const results = [read(target)];
        for (const foreignObjectRendering of [false, true]) {
            await html2canvas(target, {
                scale: 1,
                logging: false,
                foreignObjectRendering,
                onclone: (_, clone) => results.push(read(clone))
            });
        }
        return [...results, read(target)];
    });
    for (const state of selections) assert.deepEqual(state, [[1], [], [1, 2]]);
    assert.equal(selections.length, 4);
    const lists = await page.evaluate(async () => {
        document.body.innerHTML = `<select multiple style="width:180px;height:72px;font:16px Arial">
            <option>One</option><option selected label="Two">value</option>
            <optgroup label="Group"><option>Three</option><option>Four</option></optgroup>
            <option>Five</option><option>Six</option>
        </select>`;
        const field = document.querySelector('select');
        field.scrollTop = 24;
        const state = (list) => [
            list.scrollHeight,
            list.scrollTop,
            list.options[1].text,
            list.querySelector('optgroup').firstElementChild.tagName
        ];
        const states = [state(field)];
        await html2canvas(field, { logging: false, onclone: (_, clone) => states.push(state(clone)) });
        return states;
    });
    assert.ok(lists[0][1] > 0);
    assert.deepEqual(lists[1], lists[0], 'native list labels and scroll metrics survive cloning');
    const coverage = await page.evaluate(async () => {
        const render = async (css, html = 'Masked') => {
            document.body.innerHTML = '<div style="width:180px;height:48px"><section></section></div>';
            const target = document.body.firstElementChild;
            const section = target.firstElementChild;
            section.style.cssText = 'font:24px/40px Arial;color:transparent;' + css;
            section.innerHTML = html;
            const canvas = await html2canvas(target, { scale: 2, logging: false });
            const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
            canvas.width = canvas.height = 0;
            return pixels;
        };
        const clip = 'background:red;background-clip:text;';
        const direct = await render(clip);
        const nested = await render(clip, '<span>Masked</span>');
        const fractional = await render(clip + 'width:115.3px;height:46.3px');
        const shadow = await render('text-shadow:3px 4px 0 blue');
        const withShadow = await render(clip + 'text-shadow:3px 4px 0 blue');
        const isBlue = (data) => data.some((v, i) => i % 4 === 2 && v === 255 && data[i - 2] === 0);
        return {
            hasInk: direct.some((v, i) => i % 4 === 1 && v === 0),
            nested: direct.every((v, i) => v === nested[i]),
            fractional: direct.every((v, i) => v === fractional[i]),
            shadow: isBlue(shadow),
            shadowOnClip: isBlue(withShadow)
        };
    });
    assert.deepEqual(coverage, { hasInk: true, nested: true, fractional: true, shadow: true, shadowOnClip: true });

    for (const glyph of ['中', '👩‍🚀']) {
        const clip = await page.evaluate(
            async ({ glyph, lineHeight }) => {
                document.body.innerHTML = '<textarea></textarea>';
                const field = document.querySelector('textarea');
                const ctx = document.createElement('canvas').getContext('2d');
                ctx.font = '16px Arial';
                const width = Math.ceil(ctx.measureText(glyph.repeat(2)).width + 1);
                const height = 3 * lineHeight;
                field.style.cssText = `display:block;resize:none;overflow:hidden;border:none;padding:0;margin:0;
                font:16px/${lineHeight}px Arial;color:black;background:white;width:${width}px;height:${height}px`;
                field.value = glyph.repeat(6);
                await document.fonts.ready;
                return { x: 0, y: 0, width, height };
            },
            { glyph, lineHeight }
        );
        const native = occupiedLines(await page.screenshot({ clip }));
        const rendered = await page.evaluate(async () =>
            (await html2canvas(document.querySelector('textarea'), { scale: 1, logging: false })).toDataURL()
        );
        assert.deepEqual(native, [0, 1, 2], glyph + ' native lines');
        assert.deepEqual(
            occupiedLines(Buffer.from(rendered.split(',')[1], 'base64')),
            native,
            glyph + ' rendered lines'
        );
    }

    const runs = await page.evaluate(async (lineHeight) => {
        const inspect = async (markup) => {
            document.body.innerHTML = markup;
            const target = document.body.firstElementChild;
            target.style.cssText += `;display:block;margin:0;padding:0;border:none;font:16px/${lineHeight}px Arial`;
            if (target.tagName === 'TEXTAREA') target.scrollTop = lineHeight;
            if (target.tagName === 'SELECT' && target.size > 1) target.scrollTop = target.scrollHeight;
            const calls = [];
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 256;
            const ctx = canvas.getContext('2d');
            const fill = ctx.fillText;
            ctx.fillText = function (text, x, y) {
                calls.push({
                    text,
                    x,
                    y,
                    direction: this.direction,
                    rotation: this.getTransform().b,
                    kerning: this.fontKerning
                });
                fill.call(this, text, x, y);
            };
            await html2canvas(target, { canvas, scale: 1, logging: false });
            return calls;
        };
        return {
            list: await inspect(
                '<ol reversed start="10"><li></li><li value="20"></li><li></li><li value="0"></li><li value="invalid"></li></ol>'
            ),
            input: await inspect('<input style="width:72px;height:48px" value="one two three four five">'),
            select: await inspect('<select><option label="Badge">value</option></select>'),
            multiple: await inspect(`<select multiple style="width:180px;height:170px">
                <option selected label="Badge">value</option><optgroup label="Group">
                <option disabled>First</option><option selected>Last</option></optgroup></select>`),
            scrolledList: await inspect(`<select size="2" style="width:180px;height:48px">
                <option selected>Above</option><option>Next</option><option>Middle</option>
                <option>More</option><option>Bottom</option></select>`),
            maskedInput: await inspect('<input style="-webkit-text-security:disc" value="hidden">'),
            maskedArea: await inspect('<textarea style="-webkit-text-security:circle">hidden</textarea>'),
            maskedText: await inspect('<div style="-webkit-text-security:square"><span>hidden</span></div>'),
            passwordHint: await inspect('<input type="password" placeholder="hint">'),
            maskedWords: await inspect(
                '<input type="password" dir="rtl" style="text-align-last:justify" value="a b c">'
            ),
            maskedLetters: await inspect(
                '<input type="password" dir="rtl" style="text-align-last:justify" value="abcde">'
            ),
            number: await inspect('<div style="width:180px">-28.75%</div>'),
            fragments: await inspect(
                '<div><div style="width:226px;margin-left:8px;white-space:nowrap;font:21.4px/25px sans-serif">   a  b c  d  e  f  g </div></div>'
            ),
            leading: await inspect('<div style="width:200px"><b>!</b>  one two  </div>'),
            trailing: await inspect('<div style="width:200px">  one two  <b>!</b></div>'),
            shortLines: await inspect('<div style="width:85px;text-align:center">one two three</div>'),
            centered: await inspect('<div style="width:200px;text-align:center">The quick brown fox</div>'),
            alignedEnd: await inspect('<div style="width:200px;text-align:end">The quick brown fox</div>'),
            phrase: await inspect('<div style="width:200px">The quick brown fox</div>'),
            accented: await inspect('<div style="width:200px">Café de la Côte</div>'),
            override: await inspect(
                '<div dir="rtl" style="width:200px;unicode-bidi:bidi-override">Café de la Côte</div>'
            ),
            layered: await inspect(
                '<div style="width:130px;color:black;text-shadow:2px 1px red,0 0 4px blue">  quick  brown fox\n    quick brown\tfox  </div>'
            ),
            paragraph: await inspect('<div style="width:130px">quick brown fox quick brown fox</div>'),
            wrap: await inspect('<div style="width:50px">quick brown</div>'),
            spaces: await inspect('<div style="word-spacing:8px">quick brown</div>'),
            collapsed: await inspect('<div><span style="font:16px serif;word-spacing:4px">Item 1 </span></div>'),
            justified: await inspect('<div style="width:180px;text-align-last:justify">quick brown</div>'),
            kerning: await inspect(
                '<div><span style="font-kerning:none">AVA</span><span style="font-kerning:normal">AVA</span></div>'
            ),
            scroll: await inspect('<textarea style="height:64px;resize:none">one\ntwo\nthree\nfour</textarea>'),
            rtl: await inspect('<input dir="rtl" style="width:180px;height:36px" value="العربية">'),
            ellipsis: await inspect(
                '<div style="width:90px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">alpha beta gamma delta</div>'
            ),
            vertical: await inspect('<div style="writing-mode:vertical-rl">文A👩‍🚀</div>')
        };
    }, lineHeight);
    assert.deepEqual(
        runs.list.map((r) => r.text.trim()),
        ['10.', '20.', '19.', '0.', '-1.']
    );
    assert.deepEqual(
        runs.input.map((r) => r.text),
        ['one two three four five']
    );
    assert.equal(runs.select.map((r) => r.text).join(''), 'Badge');
    assert.deepEqual(
        runs.multiple.map((r) => r.text),
        ['Badge', 'Group', 'First', 'Last']
    );
    assert.ok(runs.multiple.every((r, i, all) => !i || all[i - 1].y < r.y));
    assert.ok(runs.multiple[2].x > runs.multiple[0].x, 'optgroup children are indented');
    assert.ok(!runs.scrolledList.some((r) => r.text === 'Above'));
    assert.equal(runs.scrolledList.at(-1)?.text, 'Bottom');
    assert.equal(runs.maskedInput.map((r) => r.text).join(''), '••••••');
    assert.equal(runs.maskedArea.map((r) => r.text).join(''), '◦◦◦◦◦◦');
    assert.equal(runs.maskedText.map((r) => r.text).join(''), '■■■■■■');
    assert.equal(runs.passwordHint.map((r) => r.text).join(''), 'hint');
    // Justification must not use spaces from the original password.
    assert.equal(runs.maskedWords.map((r) => r.text).join(''), '•••••');
    assert.deepEqual(runs.maskedWords, runs.maskedLetters);
    assert.deepEqual(
        runs.number.map((r) => r.text),
        ['-28.75%']
    );
    // A split at a collapsed space can reintroduce a leading gap
    // while preserving the apparent width of both fragments.
    const fragments = runs.fragments.map((r) => r.text).join('');
    assert.equal(fragments.replaceAll(' ', ''), 'abcdefg');
    assert.equal(fragments, fragments.trim());
    if (engine === 'webkit') {
        assert.deepEqual(
            runs.leading.map((r) => r.text),
            [' one two', '!']
        );
        assert.deepEqual(
            runs.trailing.map((r) => r.text),
            ['one two ', '!']
        );
        assert.deepEqual(
            runs.shortLines.map((r) => r.text),
            ['one two', 'three']
        );
        assert.ok(runs.shortLines[0].y < runs.shortLines[1].y);
        for (const run of [runs.centered, runs.alignedEnd]) {
            assert.deepEqual(
                run.map((r) => r.text),
                ['The quick brown fox']
            );
        }
        assert.ok(runs.centered[0].x > 0 && runs.alignedEnd[0].x > runs.centered[0].x);
    }
    assert.deepEqual(
        runs.phrase.map((r) => r.text),
        ['The quick brown fox']
    );
    assert.deepEqual(
        runs.accented.map((r) => r.text),
        ['Café de la Côte']
    );
    assert.deepEqual(
        runs.override.map((r) => r.text),
        ['Café', 'de', 'la', 'Côte']
    );
    assert.deepEqual(
        runs.layered.map((r) => [r.text, r.y - runs.layered[0].y]),
        [0, lineHeight].flatMap((y) => Array.from({ length: 3 }, () => ['quick brown fox', y]))
    );
    assert.deepEqual(
        runs.paragraph.map((r) => [r.text, r.y - runs.paragraph[0].y]),
        [
            ['quick brown fox', 0],
            ['quick brown fox', lineHeight]
        ]
    );
    assert.deepEqual(
        runs.wrap.map((r) => [r.text, r.y - runs.wrap[0].y]),
        [
            ['quick', 0],
            ['brown', lineHeight]
        ]
    );
    assert.deepEqual(
        runs.spaces.map((r) => r.text),
        ['quick', 'brown']
    );
    assert.ok(runs.spaces[1].x - runs.spaces[0].x >= 48);
    assert.deepEqual(
        runs.collapsed.map((r) => r.text),
        ['Item', '1']
    );
    assert.deepEqual(
        runs.justified.map((r) => r.text),
        ['quick', 'brown']
    );
    assert.ok(runs.justified[1].x > 120);
    assert.deepEqual(
        runs.kerning.map((r) => r.kerning),
        ['none', 'normal']
    );
    assert.deepEqual(
        runs.scroll.filter((r) => r.y > 0 && r.y < 64).map((r) => r.text),
        ['two', 'three']
    );
    assert.deepEqual(
        runs.rtl.map((r) => [r.text, r.direction, r.x > 90]),
        [['العربية', 'rtl', true]]
    );
    assert.equal(runs.ellipsis.length, 1);
    assert.match(runs.ellipsis[0].text, /^alpha .*…$/);
    assert.deepEqual(
        runs.vertical.map((r) => [r.text, r.rotation]),
        [
            ['文', 0],
            ['A', 1],
            ['👩‍🚀', 0]
        ]
    );
}
