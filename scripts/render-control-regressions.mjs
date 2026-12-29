import assert from 'node:assert/strict';
import { PNG } from 'pngjs';

// Map each CSS coordinate to a device pixel before computing the row
// stride. A fractional y times the stride can land in a different control.
const pixelOffset = (width, x, y, scale = 1) => 4 * (Math.floor(y * scale) * width + Math.floor(x * scale));

// Use one live control tree for both rendering paths and the native
// screenshot. A cropped output can otherwise pass colour spot checks.
async function captureControls(page, scale, width, height) {
    const [canvas, foreignObject] = await page.evaluate(async (scale) => {
        const target = document.body.firstElementChild;
        const render = async (foreignObjectRendering) => {
            const output = await html2canvas(target, { scale, logging: false, foreignObjectRendering });
            return output.toDataURL().split(',')[1];
        };
        return [await render(false), await render(true)];
    }, scale);
    const images = {
        native: PNG.sync.read(await page.screenshot({ clip: { x: 0, y: 0, width, height } })),
        canvas: PNG.sync.read(Buffer.from(canvas, 'base64')),
        foreignObject: PNG.sync.read(Buffer.from(foreignObject, 'base64'))
    };
    for (const [name, image] of Object.entries(images)) {
        assert.equal(image.width, width * scale, `${name} width at ${scale}x`);
        assert.equal(image.height, height * scale, `${name} height at ${scale}x`);
    }
    return images;
}

// Compare visible states instead of prescribing an OS theme for native widgets.
async function checkNonTextInputs(page, scale) {
    await page.evaluate(() => {
        document.body.innerHTML = `<main style="width:260px;height:64px;position:relative">
        <style>input{display:block;margin:0;width:180px;height:32px;accent-color:#ed1740}</style>
        <input type="range" min="-20" max="80"><input dir="rtl" type="range" min="-20" max="80">
        <input type="color" style="position:absolute;left:190px;top:0;width:66px" value="#000000"></main>`;
        const target = document.querySelector('main');
        for (const input of target.querySelectorAll('input[type=range]')) input.valueAsNumber = 5;
        target.querySelector('input[type=color]').value = '#e72b69';
    });
    const { native, ...outputs } = await captureControls(page, scale, 260, 64);
    const sample = (png, x, y) => {
        const offset = pixelOffset(png.width, x, y, scale);
        return Array.from(png.data.subarray(offset, offset + 3));
    };
    for (const [path, image] of Object.entries(outputs)) {
        assert.deepEqual(sample(image, 220, 15), sample(native, 220, 15), 'live color swatch, path ' + path);
        for (const [x, y] of [
            [49, 16],
            [131, 48],
            [24, 16],
            [155, 48],
            [89, 16],
            [89, 48]
        ]) {
            const ref = sample(native, x, y);
            const actual = sample(image, x, y);
            assert.ok(
                actual.every((value, c) => Math.abs(value - ref[c]) <= 8),
                `range ${path} at ${x},${y} wanted ${ref} got ${actual}`
            );
        }
    }
}

// Native and SVG sliders follow different drawing paths in Firefox. Compare
// the opaque interior of each control with this browser's default palette.
async function checkAutomaticAccent(page, scale) {
    await page.evaluate(() => {
        document.body.innerHTML = `<main style="width:184px;height:64px">
            <style>input{display:block;float:left;margin:0;width:32px;height:32px;accent-color:auto}</style>
            <input type="checkbox" checked><input type="radio" checked>
            <input type="range" style="width:180px;clear:both"></main>`;
    });
    const { native: ref, ...outputs } = await captureControls(page, scale, 184, 64);
    for (const [index, image] of Object.entries(outputs)) {
        for (const [x, y] of [
            [5, 5],
            [48, 16],
            [32, 48]
        ]) {
            const i = pixelOffset(ref.width, x, y, scale);
            assert.equal(
                image.data.readUInt32BE(i),
                ref.data.readUInt32BE(i),
                `automatic accent at ${x},${y}, path ${index}`
            );
        }
    }
}

async function checkDisabledControls(page, scale, webkit) {
    await page.evaluate(() => {
        const controls =
            '<input type="checkbox"><input type="checkbox" checked><input type="checkbox" class="mixed"><input type="radio" checked>';
        const row =
            '<fieldset disabled>' +
            controls +
            '</fieldset><fieldset disabled style="color-scheme:dark">' +
            controls +
            '</fieldset>';
        document.body.innerHTML = `<main style="width:256px;height:64px;background:black">
            <style>input,fieldset{float:left;margin:0;padding:0;border:0;height:32px;width:32px}fieldset{width:128px}</style>
            ${row}<div style="float:left;background:white">${row}</div></main>`;
        for (const field of document.querySelectorAll('.mixed')) field.indeterminate = true;
    });
    const { native: ref, ...outputs } = await captureControls(page, scale, 256, 64);
    // Desktop WebKit centres a small native checkbox vertically and uses
    // a leading inset even when the CSS box is 32px wide.
    const samples = webkit
        ? [
              [9, 16],
              [73, 11]
          ]
        : [
              [16, 16],
              [38, 6],
              [80, 16],
              [112, 16]
          ];
    for (const [index, image] of Object.entries(outputs)) {
        for (const row of [0, 32])
            for (const offset of [0, 128])
                for (const [x, y] of samples) {
                    const i = pixelOffset(ref.width, offset + x, row + y, scale);
                    const rgb = (img) => Array.from(img.data.subarray(i, i + 3));
                    const expected = rgb(ref);
                    const actual = rgb(image);
                    assert.ok(
                        actual.every((v, j) => Math.abs(v - expected[j]) <= 2),
                        `disabled control at ${offset + x},${row + y}, path ${index}: ${actual} vs ${expected}`
                    );
                }
    }
}

export async function checkControlTransforms(page, scale) {
    // The native widget can be smaller than its CSS box. Transform origins
    // and percentage translations still use the full box.
    const transformed = await page.evaluate(async (scale) => {
        document.body.innerHTML = `<main style="width:400px;height:80px;position:relative">
            <style>input{position:absolute;display:block;accent-color:#ed1740;margin:0;width:16px;height:30px}</style>
            <input type="checkbox" checked style="left:24px;top:20px;transform:scale(2)">
            <input type="radio" checked style="left:90px;top:32px;width:30px;height:16px;translate:50% -50%">
            <input type="checkbox" checked style="left:90px;top:4px;zoom:2">
            <input type="checkbox" checked style="left:264px;top:24px;clip-path:inset(10px 0)">
            <input type="checkbox" checked style="left:344.25px;top:24px;width:14.5px">
        </main>`;
        return (await html2canvas(document.querySelector('main'), { logging: false, scale })).toDataURL().split(',')[1];
    }, scale);
    const native = await page.screenshot({ clip: { x: 0, y: 0, width: 400, height: 80 } });
    const boxes = (png) => {
        const { data, width, height } = PNG.sync.read(png);
        return [0, 1, 2, 3, 4].map((i) => {
            let left = width,
                top = height,
                right = -1,
                bottom = -1;
            for (let y = 0; y < height; y++) {
                for (let x = i * 80 * scale; x < (i + 1) * 80 * scale; x++) {
                    const offset = 4 * (y * width + x);
                    if (data[offset] - data[offset + 1] <= 90) continue;
                    left = Math.min(left, x);
                    top = Math.min(top, y);
                    right = Math.max(right, x);
                    bottom = Math.max(bottom, y);
                }
            }
            assert.ok(left < right && top < bottom);
            return [left, top, right, bottom];
        });
    };
    assert.deepEqual(boxes(Buffer.from(transformed, 'base64')), boxes(native), `control transforms at ${scale}x`);
}

// WebKitGTK can rasterize HTML in an SVG image differently from the same
// inline document at high densities. Keep the native difference visible
// and verify every channel of the serializable controls against drawImage.
async function checkAdwaitaImage(page, scale, native, output) {
    const raw = await page.evaluate(async (scale) => {
        const fields = new XMLSerializer().serializeToString(document.querySelector('#wrap'));
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="100" height="40"><foreignObject width="100" height="40">${fields}</foreignObject></svg>`;
        const img = new Image();
        img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
        await img.decode();
        const canvas = document.createElement('canvas');
        canvas.width = 100 * scale;
        canvas.height = 40 * scale;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = 'white';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.scale(scale, scale);
        ctx.drawImage(img, 0, 0, 100, 40);
        return canvas.toDataURL().split(',')[1];
    }, scale);
    const image = PNG.sync.read(Buffer.from(raw, 'base64'));
    assert.equal(output.width, image.width);
    assert.equal(output.height, image.height);
    let delta = 0;
    for (let y = 0; y < 20 * scale; y++) {
        for (let x = 0; x < 80 * scale; x++) {
            // Indeterminate has no HTML attribute. Its centre line is
            // checked against the original document in checkToggleStates.
            if (x >= 20 * scale && x < 40 * scale) continue;
            const offset = (y * image.width + x) * 4;
            const pixel = image.data.readUInt32BE(offset);
            assert.equal(output.data.readUInt32BE(offset), pixel, `foreignObject control at ${x},${y}`);
            if (pixel !== native.data.readUInt32BE(offset)) delta++;
        }
    }
    if (scale <= 2) assert.equal(delta, 0);
    if (delta) console.info(`webkit native vs SVG image at ${scale}x differs in ${delta} control pixels`);
}

async function checkToggleStates(page, scale, { adwaita, desktop }) {
    await page.evaluate(() => {
        document.body.innerHTML =
            '<div id="wrap" style="display:flex"><input type="checkbox" checked><input type="checkbox"><input type="checkbox" disabled checked><input type="radio" checked></div>';
        const controls = document.querySelectorAll('input');
        for (const control of controls)
            control.style.cssText = 'width:16px;height:16px;margin:2px;accent-color:#ed1740';
        controls[1].indeterminate = true;
    });
    const images = await captureControls(page, scale, 100, 40);
    if (scale === 1) {
        // An outer SVG can finish before a nested control image paints
        // on the first call. Compare the cold and warm captures exactly.
        const second = await page.evaluate(async () => {
            const result = await html2canvas(document.body.firstElementChild, {
                foreignObjectRendering: true,
                logging: false,
                scale: 1
            });
            return result.toDataURL().split(',')[1];
        });
        const repeat = PNG.sync.read(Buffer.from(second, 'base64'));
        assert.ok(images.foreignObject.data.equals(repeat.data), 'first and repeated SVG widgets differ');
    }
    if (adwaita) await checkAdwaitaImage(page, scale, images.native, images.foreignObject);
    if (desktop) await checkDesktopToggles(page, scale, images.native, images.canvas);

    // Desktop WebKit's vector theme retains a faded accent and uses a
    // shorter dash. Identify it from the native image, independently of
    // the renderer's layout probe, then compare both paths to that image.
    const tint = (image, x) => image.data.readUInt32BE(pixelOffset(image.width, x, 5, scale));
    const vector = desktop && tint(images.native, 48) === 0xf58a9fff;
    let nativeCenters;
    for (const [name, { data, width }] of Object.entries(images)) {
        const states = Array.from({ length: 4 }, (_, i) => {
            let accent = 0;
            let center = 0;
            for (let y = 2 * scale; y < 18 * scale; y++) {
                for (let x = 2 * scale; x < 18 * scale; x++) {
                    const p = (y * width + i * 20 * scale + x) * 4;
                    if (data[p] - data[p + 1] > 100) accent++;
                    if (y === 10 * scale && data[p + 1] >= 120) center++;
                }
            }
            return { accent: accent / (scale * scale), center: center / scale };
        });
        const [checked, mixed, disabled, radio] = states;
        const message = `${name} control states at ${scale}x: ${JSON.stringify(states)}`;
        assert.ok(checked.accent > 96 && mixed.accent > 96 && radio.accent > 48, message);
        if (vector) {
            assert.equal(tint(images[name], 8), 0xed1740ff, message);
            assert.equal(tint(images[name], 48), tint(images.native, 48), message);
            assert.ok(disabled.accent > 96 && disabled.accent < checked.accent, message);
            if (name === 'native') nativeCenters = states.map(({ center }) => center);
            assert.equal(mixed.center, nativeCenters[1], message);
            assert.ok(mixed.center > checked.center && mixed.center >= 6, message);
        } else if (adwaita) {
            const centers = states.map(({ center }) => center);
            if (name === 'native') nativeCenters = centers;
            else if (name === 'foreignObject') assert.equal(mixed.center, nativeCenters[1], message);
            else assert.deepEqual(centers, nativeCenters, message);
            // Adwaita composites the disabled control at half opacity.
            // Check the actual fill as well as the area of the retained accent.
            const rgb = (x) => {
                const start = pixelOffset(width, x, 5, scale);
                return Array.from(data.subarray(start, start + 3));
            };
            assert.deepEqual(rgb(8), [237, 23, 64], message);
            assert.ok(disabled.accent > 96 && disabled.accent < checked.accent, message);
            const faded = rgb(48);
            assert.ok(
                faded.every((v, i) => Math.abs(v - [245, 138, 158][i]) <= 1),
                message
            );
        } else assert.equal(disabled.accent, 0, message);
        if (!vector) assert.ok(mixed.center > checked.center && mixed.center >= 8, message);
    }
}

async function checkDesktopToggles(page, scale, native, canvas) {
    // The desktop theme tints the selected face. Sample the gradient,
    // the knee of the tick, and matching points on the other controls.
    const samples = ({ data, width }) => {
        return [9, 29, 69].flatMap((x) =>
            [5, 15].flatMap((y) => {
                const i = pixelOffset(width, x, y, scale);
                return Array.from(data.subarray(i, i + 3));
            })
        );
    };
    const expected = samples(native);
    const rendered = samples(canvas);
    assert.ok(
        rendered.every((v, i) => Math.abs(v - expected[i]) <= 4),
        `desktop control tint at ${scale}x: ${rendered} vs ${expected}`
    );
    const mini = await page.evaluate(async (scale) => {
        document.body.innerHTML =
            '<main style="display:flex;width:84px;height:32px"><input type="checkbox" checked><input type="radio" checked><input type="checkbox" checked></main>';
        for (const input of document.querySelectorAll('input'))
            input.style.cssText = 'width:10px;height:10px;margin:8px;accent-color:#ddd;color-scheme:light';
        document.querySelector('input:last-child').style.height = '11.5px';
        return (await html2canvas(document.querySelector('main'), { scale, backgroundColor: null, logging: false }))
            .toDataURL()
            .split(',')[1];
    }, scale);
    const miniRef = await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: 84, height: 32 } });
    let bottom;
    for (const [source, image] of [
        ['native', miniRef],
        ['canvas', Buffer.from(mini, 'base64')]
    ]) {
        const { width, data } = PNG.sync.read(image);
        const alpha = (x, y) => data[pixelOffset(width, x, y) + 3];
        let last = 32 * scale - 1;
        while (last >= 0 && alpha(65 * scale, last) < 128) last--;
        assert.ok(last > 0);
        if (source === 'native') bottom = last;
        else assert.equal(last, bottom, `mini checkbox bottom at ${scale}x`);
        for (const [x, y] of [
            [13, 19],
            [38, 18]
        ]) {
            const edge = y * scale;
            assert.ok(alpha(x * scale, edge - 3 * scale) > 240, `${source} missing mini control`);
            assert.equal(
                alpha(x * scale, edge + (scale > 2 ? 1 : 0)),
                0,
                `${source} mini shadow at ${x},${y} at ${scale}x`
            );
        }
    }
}

async function checkControlBorders(page, scale) {
    // A custom border or background can switch off the theme without
    // changing computed appearance. Check both bands away from the corners.
    const outlines = await page.evaluate(async (scale) => {
        // WebKit paints theme shadows outside the control at 2x. Keep
        // them away from the preceding row's CSS border samples.
        document.body.innerHTML = `<main style="display:flex;flex-wrap:wrap;row-gap:2px;width:400px;background:black">
            <style>
                main>*{margin:0;box-sizing:border-box;width:80px;height:32px}
                .custom{border-color:black;border-width:2px;background:white}
                @layer field { :where(.explicit){border-width:2px;background-color:white} }
            </style>
            <input class="custom"><button class="custom"></button>
            <div style="appearance:auto;border:2px inset black"></div>
            <input><input class="explicit">
            <input disabled><input style="color-scheme:dark"><input disabled style="color-scheme:dark">
            <input type="search" disabled><input type="search" style="color-scheme:dark">
        </main>`;
        return (await html2canvas(document.querySelector('main'), { logging: false, scale })).toDataURL().split(',')[1];
    }, scale);
    const bands = (png) => {
        const { data, width } = PNG.sync.read(png);
        const pixel = (x, y) => data.readUInt32BE(pixelOffset(width, x, y, scale));
        return [
            ...[40, 120, 200, 360].flatMap((x) => [0, 1, 30, 31].map((y) => pixel(x, y))),
            pixel(280, 1),
            pixel(280, 30),
            ...[40, 120, 200, 280, 360].map((x) => pixel(x, 46))
        ];
    };
    const screenshot = await page.screenshot({ clip: { x: 0, y: 0, width: 400, height: 66 } });
    assert.deepEqual(bands(Buffer.from(outlines, 'base64')), bands(screenshot), `control borders at ${scale}x`);

    const shadowSearch = await page.evaluate(async (scale) => {
        document.body.innerHTML = '<main style="width:120px;height:32px;background:black"></main>';
        const host = document.querySelector('main');
        host.attachShadow({ mode: 'open' }).innerHTML =
            '<input type="search" style="box-sizing:border-box;display:block;width:100px;height:32px;margin:0">';
        const canvas = await html2canvas(host, { scale, logging: false });
        return canvas.toDataURL().split(',')[1];
    }, scale);
    const stripe = (image) => {
        const { data, width, height } = PNG.sync.read(image);
        return Array.from({ length: height }, (_, y) => data.readUInt32BE(pixelOffset(width, 50 * scale, y)));
    };
    const searchReference = await page.screenshot({ clip: { x: 0, y: 0, width: 120, height: 32 } });
    assert.deepEqual(
        stripe(Buffer.from(shadowSearch, 'base64')),
        stripe(searchReference),
        `shadow search at ${scale}x`
    );
}

async function checkListSelection(page, scale) {
    const list = await page.evaluate(async (scale) => {
        document.body.innerHTML = `<select multiple style="display:block;width:160px;height:128px;
            margin:0;padding:4px;border:0;background:white;font:16px Arial">
            <option selected>One</option><option>Two</option><option>Three</option>
        </select>`;
        const field = document.querySelector('select');
        field.options[2].selected = true;
        const rows = Array.from(field.options, (option) => {
            const r = option.getBoundingClientRect();
            return Math.floor(r.top + r.height / 2);
        });
        const canvas = await html2canvas(field, { logging: false, scale });
        return { rows, png: canvas.toDataURL().split(',')[1] };
    }, scale);
    const nativeList = await page.screenshot({ clip: { x: 0, y: 0, width: 160, height: 128 } });
    const fills = (png) => {
        const { data, width } = PNG.sync.read(png);
        return list.rows.map((row) => data.readUInt32BE(pixelOffset(width, 108, row, scale)));
    };
    const expected = fills(nativeList);
    assert.notEqual(expected[0], expected[1]);
    assert.equal(expected[0], expected[2]);
    assert.deepEqual(fills(Buffer.from(list.png, 'base64')), expected, `selection backgrounds at ${scale}x`);
}

async function checkMenuArrows(page, scale, adwaita) {
    // Even an empty closed menu has an indicator at the inline end.
    const menus = await page.evaluate(async (scale) => {
        document.body.innerHTML = `<main style="display:flex;width:300px">
            <style>select{margin:0;width:100px;height:36px;border:0;padding:0;background:white;color:red;font:16px Arial}</style>
            <select><option></option></select><select dir="rtl"><option></option></select>
            <select style="appearance:none"><option></option></select>
        </main>`;
        return (await html2canvas(document.querySelector('main'), { logging: false, scale })).toDataURL().split(',')[1];
    }, scale);
    const arrows = await page.screenshot({ clip: { x: 0, y: 0, width: 300, height: 36 } });
    for (const [label, png] of [
        ['native', arrows],
        ['canvas', Buffer.from(menus, 'base64')]
    ]) {
        const { data, width, height } = PNG.sync.read(png);
        const marks = [0, 0, 0, 0, 0, 0];
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                const offset = 4 * (y * width + x);
                // The Adwaita arrow has a system colour regardless of the
                // label. Match its opaque interior, excluding the frame.
                const mark = adwaita ? data.readUInt32BE(offset) === 0x2e3436ff : data[offset] - data[offset + 1] > 100;
                if (mark) marks[Math.floor(x / (50 * scale))]++;
            }
        }
        if (adwaita) {
            for (const x of [87, 113]) {
                assert.equal(data.readUInt32BE(pixelOffset(width, x, 17, scale)), 0x2e3436ff, label);
            }
        }
        assert.deepEqual(
            marks.map((n) => n > 6 * scale * scale),
            [false, true, true, false, false, false],
            `${label} select arrows at ${scale}x: ${marks}`
        );
    }
}

export async function checkControls(page, scale) {
    const theme = await page.evaluate(() => {
        const webkit = CSS.supports('-webkit-hyphens', 'auto');
        const system = CSS.supports('color', '-webkit-control-background');
        return {
            gecko: CSS.supports('-moz-appearance', 'none'),
            webkit,
            adwaita: webkit && !system,
            desktop: system && matchMedia('(pointer:fine)').matches
        };
    });
    await checkNonTextInputs(page, scale);
    if (theme.gecko) await checkAutomaticAccent(page, scale);
    await checkDisabledControls(page, scale, theme.webkit);
    await checkToggleStates(page, scale, theme);
    await checkControlTransforms(page, scale);
    await checkControlBorders(page, scale);
    await checkListSelection(page, scale);
    await checkMenuArrows(page, scale, theme.adwaita);
}
