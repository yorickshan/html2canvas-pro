import assert from 'node:assert/strict';
import { PNG } from 'pngjs';

// A previously decoded high-density candidate can replace the fallback
// in a cloned document, even with the same viewport, size and pixel ratio.
export async function checkResponsiveImages(page, compare) {
    const origin = 'https://candidates.invalid/';
    const bitmap = (scale, color) => {
        const data = new PNG({ width: 32 * scale, height: 24 * scale });
        for (let i = 0; i < data.data.length; i += 4) data.data.writeUInt32BE(color, i);
        return PNG.sync.write(data);
    };
    const images = {
        'narrow.png': bitmap(1, 0x0000ffff),
        'new.png': bitmap(1, 0x00ff00ff),
        'one.png': bitmap(1, 0xff0000ff),
        'two.png': bitmap(2, 0x0000ffff),
        'three.png': bitmap(3, 0x00ff00ff)
    };
    images['small.png'] = images['one.png'];
    images['medium.png'] = images['two.png'];
    const policyRequests = [];
    images['private.png'] = images['one.png'];
    let narrowRequests = 0;
    let mediumRequests = 0;
    await page.route(origin + '**', async (route) => {
        const file = route.request().url().slice(origin.length);
        if (file === 'private.png') {
            const headers = await route.request().allHeaders();
            policyRequests.push([headers.referer, headers['sec-fetch-mode']]);
        }
        if (file === 'narrow.png') narrowRequests++;
        if (file === 'medium.png') mediumRequests++;
        if (file === 'new.png') await new Promise((resolve) => setTimeout(resolve, 60));
        return file
            ? route.fulfill({ contentType: 'image/png', body: images[file], headers: { 'Cache-Control': 'no-store' } })
            : route.fulfill({
                  contentType: 'text/html',
                  body: `<!doctype html><style>body{margin:0}main{display:flex;width:160px}img{display:block}</style>
                    <main><img src="one.png"><img src="one.png" srcset="two.png 2x"><img srcset="two.png 2x">
                    <picture><source srcset="one.png 1x, two.png 2x"><img src="one.png"></picture>
                    <img srcset="one.png 32w, two.png 64w" sizes="32px"></main>`
              });
    });
    await page.goto(origin);
    await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
    await page.evaluate(() => Promise.all(Array.from(document.images, (img) => img.decode())));
    const clip = { x: 0, y: 0, width: 160, height: 24 };
    const native = await page.screenshot({ clip });
    for (const foreignObjectRendering of [false, true]) {
        for (const override of [false, true]) {
            const png = await page.evaluate(
                async ({ foreignObjectRendering, override }) => {
                    const target = document.querySelector('main');
                    const markup = target.outerHTML;
                    const canvas = await html2canvas(target, {
                        logging: false,
                        scale: 1,
                        foreignObjectRendering,
                        onclone: async (doc, element) => {
                            if (element.outerHTML !== markup && !foreignObjectRendering)
                                throw Error('changed image attributes');
                            if (!override) return;
                            const img = doc.images[1];
                            // A plain src would still supply a 1x candidate.
                            await new Promise((resolve, reject) => {
                                img.onload = resolve;
                                img.onerror = () => reject(new Error('image override failed'));
                                img.removeAttribute('src');
                                img.srcset = 'three.png 3x';
                            });
                            await img.decode();
                            if (!img.currentSrc.endsWith('/three.png')) throw Error('image override not selected');
                        }
                    });
                    if (markup !== target.outerHTML || document.querySelector('iframe'))
                        throw Error('image clone residue');
                    const value = canvas.toDataURL().split(',')[1];
                    canvas.width = canvas.height = 0;
                    return value;
                },
                { foreignObjectRendering, override }
            );
            const ref = PNG.sync.read(native);
            if (override) {
                for (let y = 0; y < 24; y++)
                    for (let x = 32; x < 64; x++) ref.data.writeUInt32BE(0x00ff00ff, (y * 160 + x) * 4);
            }
            assert.equal(
                compare(PNG.sync.write(ref), Buffer.from(png, 'base64'), 1),
                0,
                `responsive image (foreignObject=${foreignObjectRendering}, override=${override})`
            );
        }
    }
    assert.equal(compare(native, await page.screenshot({ clip }), 1), 0, 'original image selection');

    // Creating a fresh Image for painting must not undo the
    // referrer or anonymous mode of a same-origin request.
    await page.evaluate(async () => {
        const main = document.querySelector('main');
        main.style.width = '32px';
        main.innerHTML = '<img referrerpolicy="no-referrer" crossorigin="anonymous" src="private.png">';
        await document.images[0].decode();
        for (const foreignObjectRendering of [false, true]) {
            const result = await html2canvas(main, { scale: 1, logging: false, foreignObjectRendering });
            try {
                const data = result.getContext('2d').getImageData(0, 0, 32, 24).data;
                for (let i = 0; i < data.length; i += 4) {
                    if (data[i] !== 255 || data[i + 1] || data[i + 2] || data[i + 3] !== 255)
                        throw Error('missing private image');
                }
            } finally {
                result.width = result.height = 0;
            }
        }
    });
    assert.ok(policyRequests.length > 0);
    for (const [referer, mode] of policyRequests) {
        assert.equal(referer, undefined, 'image referrer policy');
        if (mode) assert.equal(mode, 'cors', 'image request mode');
    }

    // Two frames settle the box, but a lazy candidate can still be
    // loading. WebKit can abort a pending decode when the source changes.
    // Wait only on the original fixture and still require successful
    // decoding. The hook and the renderer exercise their own loading paths.
    const decodeAutomatic = async (count = 1) => {
        const loaded = await page.waitForFunction(
            (expected) =>
                document.images.length === expected &&
                Array.from(document.images).every(
                    (image) => image.currentSrc && image.complete && image.naturalWidth > 0
                ),
            count,
            { timeout: 5000 }
        );
        await loaded.dispose();
        await page.evaluate(() => Promise.all(Array.from(document.images, (img) => img.decode())));
    };

    // Changing lazy to eager disables automatic sizing. Give the clone a
    // visibly different fallback and keep the original tests above independent.
    await page.evaluate(async () => {
        const candidates = 'one.png 32w, two.png 64w, three.png 96w';
        const main = document.querySelector('main');
        main.style.width = '96px';
        main.innerHTML =
            '<img loading="lazy" width="32" height="24" sizes="auto, 96px" srcset="' +
            candidates +
            '">' +
            '<img loading="lazy" style="width:32px;height:24px" sizes="auto, 96px" srcset="' +
            candidates +
            '">' +
            '<picture><source sizes="auto, 96px" srcset="' +
            candidates +
            '">' +
            '<img loading="lazy" width="32" height="24" sizes="auto, 96px" src="one.png"></picture>';
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    });
    await decodeAutomatic(3);
    const area = { ...clip, width: 96 };
    const original = await page.screenshot({ clip: area });
    for (const foreignObjectRendering of [false, true]) {
        for (const override of [false, true]) {
            const data = await page.evaluate(
                async ({ foreignObjectRendering, override }) => {
                    const node = document.querySelector('main');
                    const markup = node.outerHTML;
                    const canvas = await html2canvas(node, {
                        scale: 1,
                        logging: false,
                        foreignObjectRendering,
                        onclone: async (doc, element) => {
                            const img = element.querySelector('img');
                            if (img.sizes !== 'auto, 96px' || img.loading !== 'eager')
                                throw Error('unexpected automatic sizing attributes');
                            if (!override) return;
                            img.sizes = '96px';
                            await img.decode();
                            if (!img.currentSrc.endsWith('/three.png')) throw Error('sizes override not selected');
                        }
                    });
                    if (markup !== node.outerHTML || document.querySelector('iframe'))
                        throw Error('auto image residue');
                    const png = canvas.toDataURL().split(',')[1];
                    canvas.width = canvas.height = 0;
                    return png;
                },
                { foreignObjectRendering, override }
            );
            const expected = PNG.sync.read(original);
            if (override) {
                for (let y = 0; y < area.height; y++)
                    for (let x = 0; x < 32; x++) expected.data.writeUInt32BE(0x00ff00ff, (y * area.width + x) * 4);
            }
            assert.equal(
                compare(PNG.sync.write(expected), Buffer.from(data, 'base64'), 1),
                0,
                'automatic image sizes (foreignObject=' + foreignObjectRendering + ', override=' + override + ')'
            );
        }
    }
    assert.equal(compare(original, await page.screenshot({ clip: area }), 1), 0, 'retained automatic selection');

    // A resize changes the expected automatic source. Compare a cold
    // promotion and a previously decoded large candidate. Blink can reuse
    // the large bitmap even after the original is resized.
    // At 125% zoom, the 64px image needs the 96w source in engines
    // that include zoom in the automatic size, even without currentCSSZoom.
    for (const [cold, zoom] of [
        [true, 1],
        [false, 1],
        [false, 1.25]
    ]) {
        await page.evaluate(
            async ({ cold, zoom }) => {
                const target = document.querySelector('main');
                target.style.width = 64 * zoom + 'px';
                target.style.height = 48 * zoom + 'px';
                target.innerHTML =
                    '<img loading="lazy" width="32" height="24" sizes="auto, ' +
                    (cold ? 32 : 96) +
                    'px" srcset="' +
                    (cold ? 'small.png 32w, medium.png 64w' : 'one.png 32w, two.png 64w, three.png 96w') +
                    '">';
                if (zoom !== 1) target.querySelector('img').style.zoom = String(zoom);
                await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
            },
            { cold, zoom }
        );
        await decodeAutomatic();
        if (cold) {
            // A detached selection must never start a request outside
            // a caller's own loader or origin policy.
            await page.evaluate(async () => {
                for (const foreignObjectRendering of [false, true]) {
                    const canvas = await html2canvas(document.querySelector('main'), {
                        scale: 1,
                        logging: false,
                        foreignObjectRendering,
                        customIsSameOrigin: (src, check) => check(src),
                        onclone: (_, copy) => {
                            const image = copy.querySelector('img');
                            image.style.width = '64px';
                            image.style.height = '48px';
                        }
                    });
                    canvas.width = canvas.height = 0;
                }
            });
            assert.equal(mediumRequests, 0, 'custom image policy');
        }
        const results = [];
        for (const foreignObjectRendering of [false, true]) {
            const bytes = await page.evaluate(async (foreignObjectRendering) => {
                const node = document.querySelector('main');
                const markup = node.outerHTML;
                let image;
                const canvas = await html2canvas(node, {
                    scale: 1,
                    logging: false,
                    foreignObjectRendering,
                    onclone: (_, copy) => {
                        image = copy.querySelector('img');
                        image.style.width = '64px';
                        image.style.height = '48px';
                    }
                });
                try {
                    if (image.sizes !== node.firstChild.sizes || image.loading !== 'eager' || node.outerHTML !== markup)
                        throw Error('changed responsive attributes');
                    return canvas.toDataURL().split(',')[1];
                } finally {
                    canvas.width = canvas.height = 0;
                }
            }, foreignObjectRendering);
            results.push(Buffer.from(bytes, 'base64'));
        }
        await page.evaluate(async () => {
            const img = document.images[0];
            img.style.width = '64px';
            img.style.height = '48px';
            await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        });
        await decodeAutomatic();
        await page.evaluate(() => {
            document.querySelector('main').style.height = '';
        });
        const resized = await page.screenshot({ clip: { x: 0, y: 0, width: 64 * zoom, height: 48 * zoom } });
        if (cold) assert.equal(compare(images['two.png'], resized, 1), 0, 'new candidate selected by the browser');
        for (const bytes of results)
            assert.equal(
                compare(resized, bytes, 1),
                0,
                'automatic candidate after resizing (cold=' + cold + ', zoom=' + zoom + ')'
            );
    }

    // WebKit can choose a <picture> source for the initial zero-width
    // iframe. An earlier load event then belongs to the wrong bitmap.
    await page.evaluate(async () => {
        const target = document.querySelector('main');
        target.style.width = '32px';
        target.innerHTML =
            '<picture><source media="(max-width:359px)" srcset="narrow.png 1x"><source srcset="one.png 1x"><img src="one.png"></picture>';
        await document.images[0].decode();
    });
    const wide = await page.screenshot({ clip: { ...clip, width: 32 } });
    for (const foreignObjectRendering of [false, true]) {
        const url = await page.evaluate(async (foreignObjectRendering) => {
            const canvas = await html2canvas(document.querySelector('main'), {
                windowWidth: 420,
                scale: 1,
                logging: false,
                foreignObjectRendering,
                onclone: (doc) => {
                    const image = doc.images[0];
                    if (!image.complete || !image.naturalWidth || !image.currentSrc.endsWith('/one.png'))
                        throw Error('pending responsive candidate');
                }
            });
            const data = canvas.toDataURL().split(',')[1];
            canvas.width = canvas.height = 0;
            return data;
        }, foreignObjectRendering);
        assert.equal(compare(wide, Buffer.from(url, 'base64'), 1), 0, 'picture in a wide frame');
    }
    if (page.context().browser().browserType().name() === 'webkit')
        assert.equal(narrowRequests, 0, 'provisional narrow viewport');

    // A synchronous hook may trigger a new request. Gecko can still
    // expose the previous currentSrc until the replacement is loaded.
    for (const replace of [false, true]) {
        for (const foreignObjectRendering of [false, true]) {
            const bytes = await page.evaluate(
                async ({ foreignObjectRendering, replace }) => {
                    const canvas = await html2canvas(document.querySelector('main'), {
                        scale: 1,
                        logging: false,
                        foreignObjectRendering,
                        onclone: (_, copy) => {
                            if (replace) {
                                const img = copy.querySelector('img').cloneNode(false);
                                copy.replaceChildren(img);
                                img.src = 'new.png';
                            } else copy.querySelector('source + source').srcset = 'new.png 1x';
                        }
                    });
                    const data = canvas.toDataURL().split(',')[1];
                    canvas.width = canvas.height = 0;
                    return data;
                },
                { foreignObjectRendering, replace }
            );
            assert.equal(
                compare(images['new.png'], Buffer.from(bytes, 'base64'), 1),
                0,
                'image replaced by onclone (replace=' + replace + ')'
            );
        }
    }
    assert.equal(
        compare(wide, await page.screenshot({ clip: { ...clip, width: 32 } }), 1),
        0,
        'unchanged original picture'
    );
}

// External URLs cannot be fetched by a serialized SVG image. The selected
// 2x candidate has single-pixel stripes, lost if sampled at naturalWidth.
export async function checkSerializedImages(page, compare) {
    const origin = 'https://serialized.invalid/';
    const pattern = new PNG({ width: 64, height: 48 });
    for (let i = 0; i < 64 * 48; i++) pattern.data.writeUInt32BE(i % 2 ? 0xff0000ff : 0x0000ffff, i * 4);
    const stripes = PNG.sync.write(pattern);
    pattern.data.fill(0, 0, pattern.data.length / 2);
    const partial = PNG.sync.write(pattern);
    // A large decoded raster can still be blank on WebKit's first paint
    // of the SVG even after the SVG image itself reports load.
    const large = new PNG({ width: 720, height: 405 });
    for (let i = 0; i < large.data.length; i += 4) large.data.writeUInt32BE(0x00ff00ff, i);
    const green = PNG.sync.write(large);
    await page.route(origin + '**', (route) => {
        const url = route.request().url();
        return url === origin
            ? route.fulfill({
                  contentType: 'text/html',
                  body: `<!doctype html><style>
                    body{margin:0}main{display:flex;width:96px}img{display:block;width:32px;height:24px}
                    </style><main><img decoding="async" src="green.png"><img srcset="stripes.png 2x">
                    <picture><source srcset="stripes.png 2x"><img src="green.png"></picture></main>`
              })
            : route.fulfill({
                  contentType: 'image/png',
                  body: url.endsWith('stripes.png') ? stripes : url.endsWith('partial.png') ? partial : green
              });
    });
    await page.goto(origin);
    await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
    await page.evaluate(() => Promise.all(Array.from(document.images, (img) => img.decode())));
    const reference = await page.screenshot({ clip: { x: 0, y: 0, width: 96, height: 24 } });
    const captured = await page.evaluate(async () => {
        let clone, markup, images;
        const canvas = await html2canvas(document.querySelector('main'), {
            logging: false,
            foreignObjectRendering: true,
            removeContainer: false,
            onclone: (_, element) => {
                clone = element;
                markup = element.outerHTML;
                images = Array.from(element.querySelectorAll('img'));
            }
        });
        if (clone.outerHTML !== markup || !images.every((image) => clone.contains(image)))
            throw new Error('Retained image sources changed');
        document.querySelector('iframe').remove();
        return canvas.toDataURL().split(',')[1];
    });
    assert.equal(compare(reference, Buffer.from(captured, 'base64'), 1), 0, 'serialized image sources');

    // A transparent row must not pick up pixels from another image
    // with the same size and sampling density.
    await page.evaluate(async () => {
        const img = document.createElement('img');
        img.srcset = 'partial.png 2x';
        const main = document.querySelector('main');
        main.style.width = '128px';
        main.appendChild(img);
        await img.decode();
    });
    const alpha = await page.locator('main').screenshot();
    const encoded = await page.locator('main').evaluate(async (el) => {
        const canvas = await html2canvas(el, { logging: false, foreignObjectRendering: true });
        return canvas.toDataURL().split(',')[1];
    });
    assert.equal(compare(alpha, Buffer.from(encoded, 'base64'), 1), 0, 'transparent rows after an opaque image');

    // Moving the selected image out of its picture can change currentSrc.
    const selected = await page.locator('picture img').screenshot();
    const captureImage = () =>
        page.locator('picture img').evaluate(async (img) => {
            const canvas = await html2canvas(img, { logging: false, foreignObjectRendering: true });
            return canvas.toDataURL().split(',')[1];
        });
    assert.equal(compare(selected, Buffer.from(await captureImage(), 'base64'), 1), 0, 'selected picture image');
    await page.locator('picture').evaluate(
        async (picture, url) => {
            picture.querySelector('source').srcset = url + ' 2x';
            await picture.querySelector('img').decode();
        },
        'data:image/png;base64,' + stripes.toString('base64')
    );
    assert.equal(compare(selected, Buffer.from(await captureImage(), 'base64'), 1), 0, 'selected inline image');
}

// Object fallback can be activated well after adoption. Check active
// bitmaps, successful fallback suppression and an actual decode failure.
export async function checkEmbeddedImages(page, compare, src) {
    const origin = 'https://bitmap.invalid/';
    const image = `<object data="${src}"><b></b></object>`;
    const markup = `<!doctype html><style>
        *{margin:0}main{width:100px}object,embed,b{width:100px;height:40px;display:block}
        b{background:lime}
        </style><main>${image}<embed type="image/png" src="${src}">
        <object data="data:image/png;base64,AAA"><b></b></object>
        <object data="missing" type="text/html">${image}</object></main>`;
    let copying = false;
    await page.route(origin + '**', async (route) => {
        const missing = route.request().url() !== origin;
        if (copying && missing) await new Promise((resolve) => setTimeout(resolve, 200));
        await route.fulfill({
            contentType: 'text/html',
            status: missing ? 404 : 200,
            headers: { 'cache-control': 'no-store' },
            body: missing ? 'missing' : markup
        });
    });
    await page.goto(origin);
    await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
    const reference = await page.screenshot({ clip: { x: 0, y: 0, width: 100, height: 160 } });
    const native = PNG.sync.read(reference);
    const colors = [20, 60, 100, 140].map((y) => native.data.readUInt32BE((y * 100 + 50) * 4));
    assert.deepEqual(colors, [0x0000ffff, 0x0000ffff, 0x00ff00ff, 0x0000ffff], 'active bitmap fallbacks');
    copying = true;
    const result = await page.evaluate(async () => {
        const canvas = await html2canvas(document.querySelector('main'), { logging: false, scale: 1 });
        return canvas.toDataURL().split(',')[1];
    });
    assert.equal(compare(reference, Buffer.from(result, 'base64'), 1), 0, 'embedded raster images');

    // Model a suppressed fallback whose box appears only in the clone.
    // Drop a source-only rule instead of racing a network failure.
    const activated = await page.evaluate(async () => {
        const rule = document.createElement('style');
        rule.setAttribute('data-html2canvas-ignore', '');
        rule.textContent = 'main>object:first-child,main>embed{display:none}';
        document.head.append(rule);
        const main = document.querySelector('main');
        if (main.firstElementChild.getClientRects().length) throw new Error('Expected a suppressed object');
        const canvas = await html2canvas(main, { logging: false, scale: 1 });
        return canvas.toDataURL().split(',')[1];
    });
    assert.equal(compare(reference, Buffer.from(activated, 'base64'), 1), 0, 'newly active raster images');
}

export async function checkMissingImages(page, compare) {
    await page.evaluate(() => {
        // Without a URL there is no platform-specific broken-image icon.
        document.body.innerHTML =
            '<main style="width:100px;height:40px"><img style="display:block;width:80px;height:30px;border:2px solid red;padding:2px"></main>';
    });
    const reference = await page.screenshot({ clip: { x: 0, y: 0, width: 100, height: 40 } });
    const [empty, errors, edges] = await page.evaluate(async () => {
        const main = document.querySelector('main');
        let errors = 0;
        const capture = () => html2canvas(main, { logging: false, onError: () => errors++ });
        const empty = await capture();
        const image = document.querySelector('img');
        image.src = 'data:image/png;base64,AA==';
        await image.decode().catch(() => {});
        const broken = await capture();
        // The frame is common to missing and undecodable resources.
        // Native broken-image icons in the interior vary across platforms.
        const bottom = (canvas) => {
            const y = 34 * devicePixelRatio - 1;
            return Array.from(canvas.getContext('2d').getImageData(30 * devicePixelRatio, y, 1, 1).data);
        };
        return [empty.toDataURL().split(',')[1], errors, [bottom(empty), bottom(broken)]];
    });
    assert.equal(errors, 1);
    assert.deepEqual(edges[0], edges[1]);
    assert.equal(compare(reference, Buffer.from(empty, 'base64'), 1), 0, 'missing image frame');
}

export async function checkBitmaps(page, compare, engine) {
    await checkCanvasSources(page);
    await checkSvgPatterns(page, compare);
    await checkBitmapLifetime(page);
    await checkRotatedBitmap(page, compare);
    if (engine === 'firefox') await checkResizing(page);
}

// Check the interior of a rotated, enlarged bitmap. Sampling onto an
// intermediate grid before rotation changes the widths of the stripes.
async function checkRotatedBitmap(page, compare) {
    await page.evaluate(async () => {
        const source = document.createElement('canvas');
        source.width = source.height = 60;
        const ctx = source.getContext('2d');
        for (let x = 0; x < source.width; x++) {
            ctx.fillStyle = x % 2 ? 'blue' : 'red';
            ctx.fillRect(x, 0, 1, source.height);
        }
        document.body.innerHTML =
            '<main style="width:48px;height:48px;position:relative;overflow:hidden">' +
            '<img style="position:absolute;left:-16px;top:-16px;width:80px;height:80px;image-rendering:pixelated;rotate:37deg">' +
            '</main>';
        document.querySelector('img').src = source.toDataURL();
        await document.querySelector('img').decode();
    });
    const reference = await page.locator('main').screenshot();
    const captured = await page.evaluate(async () => {
        const output = await html2canvas(document.querySelector('main'), { logging: false, scale: 1 });
        return output.toDataURL().split(',')[1];
    });
    assert.equal(compare(reference, Buffer.from(captured, 'base64'), 1), 0, 'rotated pixelated bitmap');
}

// Intercept the real asynchronous browser resizer. In the last case
// cancellation wins the race before the result can be painted.
async function checkResizing(page) {
    const results = await page.evaluate(async () => {
        const image = document.createElement('canvas');
        image.width = 120;
        image.height = 60;
        const ctx = image.getContext('2d');
        ctx.fillStyle = '#0000ff';
        ctx.fillRect(0, 0, image.width, image.height);
        document.body.innerHTML =
            '<main style="display:flex">' +
            `<img width="40" height="20" src="${image.toDataURL()}">`.repeat(3) +
            '</main>';
        const original = window.createImageBitmap;
        const values = {};
        try {
            for (const mode of ['repeat', 'quality', 'sharp', 'unsupported', 'error', 'abort']) {
                const bitmaps = [];
                const controller = new AbortController();
                let calls = 0;
                window.createImageBitmap =
                    mode === 'unsupported'
                        ? undefined
                        : async (...args) => {
                              calls++;
                              if (mode === 'error') throw new Error('Resize unavailable');
                              const bitmap = await original.call(window, ...args);
                              bitmaps.push(bitmap);
                              if (mode === 'abort') controller.abort();
                              return bitmap;
                          };
                let pixels;
                try {
                    const canvas = await html2canvas(document.querySelector('main'), {
                        scale: 1,
                        logging: false,
                        signal: controller.signal,
                        imageSmoothing: mode !== 'sharp',
                        imageSmoothingQuality: mode === 'quality' ? 'medium' : undefined
                    });
                    pixels = [0, 40, 80].map((x) => Array.from(canvas.getContext('2d').getImageData(x, 0, 1, 1).data));
                } catch (error) {
                    pixels = error.name;
                }
                await new Promise(requestAnimationFrame);
                values[mode] = {
                    pixels,
                    calls,
                    widths: bitmaps.map((b) => b.width),
                    frames: document.querySelectorAll('iframe').length
                };
            }
        } finally {
            window.createImageBitmap = original;
        }
        return values;
    });
    const direct = { pixels: Array.from({ length: 3 }, () => [0, 0, 255, 255]), calls: 0, widths: [], frames: 0 };
    assert.deepEqual(results, {
        repeat: { ...direct, calls: 1, widths: [0] },
        quality: direct,
        sharp: direct,
        unsupported: direct,
        error: { ...direct, calls: 3 },
        abort: { pixels: 'AbortError', calls: 1, widths: [0], frames: 0 }
    });
}

async function checkCanvasSources(page) {
    const url = 'https://assets.invalid/pixel.png';
    const pixel = new PNG({ width: 1, height: 1 });
    pixel.data.set([255, 0, 0, 255]);
    await page.route(url, (route) =>
        route.fulfill({
            contentType: 'image/png',
            headers: { 'access-control-allow-origin': 'https://other.invalid' },
            body: PNG.sync.write(pixel)
        })
    );
    const result = await page.evaluate(async (src) => {
        document.body.innerHTML = '<canvas style="display:block" width="40" height="20"></canvas><canvas></canvas>';
        const [source, unused] = document.querySelectorAll('canvas');
        const options = { logging: false, backgroundColor: null, scale: 1 };
        const ctx = source.getContext('2d');
        ctx.fillStyle = 'rgba(20,40,250,.5)';
        ctx.fillRect(0, 0, source.width, source.height);
        const capture = await html2canvas(source, options);
        const read = (canvas) => {
            try {
                return Array.from(canvas.getContext('2d').getImageData(0, 0, 1, 1).data);
            } catch (error) {
                return error.name;
            }
        };
        // A capture of a sibling must not take a 2D context from an unused
        // canvas, which would preclude other context types or an offscreen transfer.
        let available = true;
        if (unused.transferControlToOffscreen) {
            try {
                unused.transferControlToOffscreen();
            } catch {
                available = false;
            }
        }
        const image = new Image();
        image.src = src;
        await image.decode();
        image.style.cssText = 'display:block;width:80px;height:40px';
        document.body.appendChild(image);
        const unavailable = [];
        for (const policy of [
            { useCORS: true },
            { imageTimeout: 60, customIsSameOrigin: () => new Promise(() => {}) }
        ]) {
            let errors = 0;
            const canvas = await html2canvas(image, { ...options, ...policy, onError: () => errors++ });
            unavailable.push([read(canvas), errors]);
        }
        image.remove();
        // An explicit allowTaint permits drawing an image. It cannot
        // grant pixel access for a luminance conversion. Check both the
        // bottom layer and an isolated upper one against a real denial.
        const masked = document.createElement('div');
        masked.style.cssText =
            'background:red;width:20px;height:20px;mask-size:100% 100%;mask-repeat:no-repeat;mask-mode:luminance';
        document.body.appendChild(masked);
        const luminance = [];
        for (const layers of [`url(${src})`, `url(${src}),linear-gradient(white,white)`]) {
            masked.style.maskImage = layers;
            luminance.push(read(await html2canvas(masked, { ...options, allowTaint: true })));
        }
        masked.remove();
        const original = read(source);
        ctx.drawImage(image, 39, 19);
        return {
            alpha: read(capture),
            original,
            available,
            unavailable,
            luminance,
            denied: read(await html2canvas(source, options)),
            allowed: read(await html2canvas(source, { ...options, allowTaint: true })),
            source: read(source),
            frames: document.querySelectorAll('iframe').length
        };
    }, url);
    await page.unroute(url);
    const { alpha, original, ...taint } = result;
    assert.deepEqual(alpha, original);
    assert.deepEqual(taint, {
        available: true,
        unavailable: [
            [[0, 0, 0, 0], 1],
            [[0, 0, 0, 0], 1]
        ],
        luminance: [
            [0, 0, 0, 0],
            [0, 0, 0, 0]
        ],
        denied: [0, 0, 0, 0],
        allowed: 'SecurityError',
        source: 'SecurityError',
        frames: 0
    });
}

// WebKit permits drawImage for a same-origin SVG, but painting it as a
// CanvasPattern can taint the destination. A Blob has no filename to test.
async function checkSvgPatterns(page, compare) {
    const capture = await page.evaluate(async () => {
        const svg =
            '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><rect width="20" height="20" fill="red"/></svg>';
        const src = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
        try {
            document.body.innerHTML =
                '<main style="width:100px;height:40px">' +
                '<img width="10" height="10" style="display:block" src="' +
                src +
                '">' +
                '<div style="height:30px;background:red;mask:url(' +
                src +
                ') repeat"></div></main>';
            await document.images[0].decode();
            const canvas = await html2canvas(document.querySelector('main'), { logging: false, scale: 1 });
            return canvas.toDataURL().split(',')[1];
        } finally {
            URL.revokeObjectURL(src);
        }
    });
    const reference = await page.screenshot({ clip: { x: 0, y: 0, width: 100, height: 40 } });
    assert.equal(compare(reference, Buffer.from(capture, 'base64'), 1), 0, 'readable SVG images and repeating masks');
}

async function checkBitmapLifetime(page) {
    const outcomes = await page.evaluate(async () => {
        document.body.innerHTML =
            '<main><canvas id="inside" width="30" height="20"></canvas></main>' +
            '<canvas id="outside" width="50" height="40"></canvas><div id="last"></div>';
        const main = document.querySelector('main');
        const [inside, outside] = document.querySelectorAll('canvas');
        for (const canvas of [inside, outside]) {
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = canvas === inside ? 'red' : 'blue';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
            canvas.style.display = 'block';
        }
        const blue = (canvas) => canvas.getContext('2d').getImageData(0, 0, 1, 1).data[2];
        const outputs = {};
        for (const mode of ['normal', 'throw', 'abort', 'move', 'retain']) {
            const copied = new Set();
            const get = HTMLCanvasElement.prototype.getContext;
            const controller = new AbortController();
            let result;
            try {
                HTMLCanvasElement.prototype.getContext = function (...args) {
                    if (!this.isConnected && this.id) copied.add(this);
                    return get.apply(this, args);
                };
                const output = await html2canvas(main, {
                    logging: false,
                    scale: 1,
                    signal: controller.signal,
                    removeContainer: mode !== 'retain',
                    onProgress: (_, progress) => {
                        if (mode === 'abort' && progress === 30) controller.abort();
                    },
                    ignoreElements: (el) => {
                        if (mode === 'throw' && el.id === 'last') throw new Error('clone failed');
                        return false;
                    },
                    onclone:
                        mode === 'move' ? (doc, target) => target.prepend(doc.getElementById('outside')) : undefined
                });
                result = blue(output);
            } catch (error) {
                result = error.name === 'AbortError' ? error.name : error.message;
            } finally {
                HTMLCanvasElement.prototype.getContext = get;
            }
            const frame = document.querySelector('iframe');
            if (frame && mode === 'retain') {
                result = blue(frame.contentDocument.getElementById('outside'));
                frame.remove();
            }
            outputs[mode] = { result, areas: Array.from(copied, (canvas) => canvas.width * canvas.height) };
        }
        return { outputs, frames: document.querySelectorAll('iframe').length, original: [blue(inside), blue(outside)] };
    });
    assert.deepEqual(outcomes, {
        outputs: {
            normal: { result: 0, areas: [0] },
            throw: { result: 'clone failed', areas: [0] },
            abort: { result: 'AbortError', areas: [0] },
            move: { result: 255, areas: [600, 2000] },
            retain: { result: 255, areas: [600, 2000] }
        },
        frames: 0,
        original: [0, 255]
    });
}

// Loading one SVG must not depend on exporting a separate test canvas.
// Some hosts allow local drawing but reject encoding the bitmap.
export async function checkSvgReadback(page) {
    await page.setContent('<!doctype html><style>body{margin:0}</style><img width="32" height="16">');
    await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
    const result = await page.evaluate(async () => {
        const image = document.querySelector('img');
        const svg =
            '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="16"><rect width="32" height="16" fill="red"/></svg>';
        image.src = 'data:image/svg+xml,' + encodeURIComponent(svg);
        await image.decode();
        const proto = HTMLCanvasElement.prototype;
        const original = proto.toDataURL;
        let reads = 0;
        try {
            proto.toDataURL = function (...args) {
                if (this.width === 1 && this.height === 1) {
                    reads++;
                    throw new DOMException('Encoding unavailable', 'SecurityError');
                }
                return original.apply(this, args);
            };
            const canvas = await html2canvas(image, { logging: false, scale: 1 });
            const pixels = canvas.getContext('2d').getImageData(0, 0, 32, 16).data;
            let red = 0;
            for (let i = 0; i < pixels.length; i += 4) {
                if (pixels[i] === 255 && pixels[i + 1] === 0 && pixels[i + 2] === 0 && pixels[i + 3] === 255) red++;
            }
            return { red, reads };
        } finally {
            proto.toDataURL = original;
        }
    });
    assert.deepEqual(result, { red: 512, reads: 0 });
}
