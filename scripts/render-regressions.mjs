// Compare the public bundle to same-engine, text-free native screenshots.
// Integer-aligned solid colors let us compare every RGBA value exactly.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium, firefox, webkit } from 'playwright';
import { PNG } from 'pngjs';

const split =
    '<div style="display:flex"><div style="width:50px;height:40px;background:red"></div><div style="width:50px;height:40px;background:blue"></div></div>';
const frame = (attrs) =>
    '<iframe ' +
    attrs +
    ' style="display:block;width:100px;height:40px;border:0" srcdoc=\'<body style="margin:0">' +
    split +
    "</body>'></iframe>";
const red = '<div style="width:100px;height:40px;background:red"></div>';
const image = (color) => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="25" height="40"><rect width="25" height="40" fill="${color}"/></svg>`;
    return `<img width="25" height="40" src="data:image/svg+xml,${encodeURIComponent(svg)}">`;
};
const vertical = '<div style="height:20px;background:red"></div><div style="height:20px;background:blue"></div>';
const samples = [
    ['plain', split, {}],
    ['iframe-attrs', frame('width="100" height="40"'), {}],
    ['iframe-css', frame(''), {}],
    [
        'iframe-padding',
        frame('').replace(
            'width:100px;height:40px;border:0',
            'width:92px;height:32px;padding:4px;border:0;background:lime'
        ),
        {}
    ],
    [
        'cache-overflow',
        '<div style="display:flex">' + ['red', 'blue', 'lime', 'blue'].map(image).join('') + '</div>',
        { maxCacheSize: 1 }
    ],
    ['hidden-parent', '<div style="opacity:0">' + red + '</div>', {}],
    ['crop-y', vertical, { y: 20, height: 20 }],
    ['crop-foreign-y', vertical, { y: 20, height: 20, foreignObjectRendering: true }],
    [
        'flex-index-tie',
        '<div style="display:flex"><div style="margin-left:-100px;width:100px;order:1;z-index:2;height:40px;background:red"></div><div style="width:100px;z-index:2;height:40px;background:blue"></div></div>',
        {}
    ],
    [
        'grid-index-tie',
        '<div style="display:grid"><div style="grid-area:1/1;order:1;z-index:1;height:40px;background:red"></div><div style="grid-area:1/1;z-index:1;height:40px;background:blue"></div></div>',
        {}
    ],
    [
        'z-index-merge',
        '<div style="position:relative;z-index:0"><div style="position:absolute;inset:0;width:100px;height:40px;background:red;z-index:5"></div><div><div style="position:absolute;inset:0;width:100px;height:40px;background:blue;z-index:1"></div></div></div>',
        {}
    ],
    ['iframe-scale2', frame('width="100" height="40"'), { scale: 2 }],
    ['iframe-percent', frame('width="100%" height="100%"'), {}],
    [
        'visibility',
        '<div style="visibility:hidden"><div style="visibility:visible;width:100px;height:40px;background:red"></div></div>',
        {}
    ],
    ['zoom', '<div style="zoom:2"><div style="width:25px;height:20px;background:red"></div></div>', {}],
    ['slot-fallback', '<x-review style="display:block;width:100px;height:40px"></x-review>', {}],
    ['slot-assigned', '<x-review style="display:block;width:100px;height:40px">' + split + '</x-review>', {}],
    ['shadow-root', '<x-review style="display:block;width:100px;height:40px"></x-review>', {}],
    ['shadow-parent', '<x-review style="display:block;width:100px;height:40px"></x-review>', {}],
    ['reuse', split, { scale: 2 }],
    ['crop', split, { x: 50, width: 50 }],
    ['crop-foreign', split, { x: 50, width: 50, foreignObjectRendering: true }],
    [
        'flex-z-index',
        '<div style="display:flex"><div style="width:100px;height:40px;background:red;z-index:5"></div><div style="margin-left:-100px;width:100px;height:40px;background:blue"></div></div>',
        {}
    ],
    [
        'grid-z-index',
        '<div style="display:grid"><div style="grid-area:1/1;width:100px;height:40px;background:red;z-index:5"></div><div style="grid-area:1/1;width:100px;height:40px;background:blue"></div></div>',
        {}
    ],
    [
        'flex-order',
        '<div style="display:flex"><div style="width:100px;height:40px;background:red;order:2;margin-left:-100px"></div><div style="width:100px;height:40px;background:blue;order:1"></div></div>',
        {}
    ],
    [
        'positioned',
        '<div style="position:relative"><div style="position:absolute;width:100px;height:40px;background:red;z-index:5"></div><div style="position:absolute;width:100px;height:40px;background:blue"></div></div>',
        {}
    ],
    ['display-contents', '<div style="display:contents">' + split + '</div>', {}],
    ['overflow-xy', '<div style="width:50px;height:40px;overflow-x:hidden;overflow-y:auto">' + red + '</div>', {}],
    [
        'iframe-border',
        frame('').replace('width:100px;height:40px;border:0', 'width:96px;height:36px;border:2px solid green'),
        {}
    ],
    [
        'hidden-stack',
        '<div style="visibility:hidden;position:relative;z-index:1;background:blue"><div style="visibility:visible;background:red;width:50px;height:40px"></div></div>',
        {}
    ],
    ['display-none', '<div style="display:none">' + red + '</div>', {}],
    [
        'zoom-offset',
        '<div style="margin-left:10px;zoom:2"><div style="margin-left:5px;width:25px;height:20px;background:red"></div></div>',
        {}
    ],
    [
        'zoom-nested',
        '<div style="zoom:2;padding:2px"><div style="zoom:0.5;margin-left:10px"><div style="width:30px;height:20px;background:red"></div></div></div>',
        {}
    ],
    [
        'zoom-root',
        '<div style="zoom:2;width:50px;height:20px"><div style="width:25px;height:20px;background:red"></div></div>',
        {}
    ],
    [
        'grid-order',
        '<div style="display:grid"><div style="grid-area:1/1;background:red;height:40px;order:2"></div><div style="grid-area:1/1;background:blue;order:-1"></div></div>',
        {}
    ],
    ['reuse-foreign', split, { scale: 2, foreignObjectRendering: true }],
    [
        'crop-foreign-offset',
        '<div style="margin-left:10px">' + split + '</div>',
        { x: 60, width: 40, foreignObjectRendering: true }
    ]
];

function compare(reference, captured, scale) {
    const a = PNG.sync.read(reference),
        b = PNG.sync.read(captured);
    const ratio = b.width / a.width;
    if (ratio !== scale || a.height * ratio !== b.height) throw new Error('Unexpected bitmap size');
    let diff = 0;
    for (let y = 0; y < b.height; y++) {
        for (let x = 0; x < b.width; x++) {
            const source = 4 * (Math.floor(y / ratio) * a.width + Math.floor(x / ratio));
            const target = 4 * (y * b.width + x);
            if (a.data.readUInt32BE(source) !== b.data.readUInt32BE(target)) diff++;
        }
    }
    return diff;
}

async function checkPixels(page, engine, [id, markup, options]) {
    await page.evaluate(
        async ({ id, markup, red }) => {
            document.body.innerHTML = '<div id="wrap">' + markup + '</div>';
            const host = document.querySelector('x-review');
            if (host)
                host.attachShadow({ mode: 'open' }).innerHTML = id.startsWith('slot')
                    ? '<section><slot>' + red + '</slot></section>'
                    : red;
            const frame = document.querySelector('iframe');
            if (frame)
                await new Promise((resolve, reject) => {
                    const timer = setTimeout(() => reject(new Error('iframe load timeout')), 5000);
                    frame.onload = () => {
                        clearTimeout(timer);
                        resolve();
                    };
                });
            await Promise.all(Array.from(document.images, (img) => img.decode()));
            await new Promise(requestAnimationFrame);
        },
        { id, markup, red }
    );
    const reference = await page.screenshot({
        clip: { x: options.x ?? 0, y: options.y ?? 0, width: options.width ?? 100, height: options.height ?? 40 }
    });
    const scale = options.scale ?? 1;
    const png = await page.evaluate(
        async ({ id, options, scale }) => {
            const target = document.querySelector(
                ['shadow-root', 'zoom-root'].includes(id) ? '#wrap > :first-child' : '#wrap'
            );
            const opts = { logging: false, scale, ...options };
            if (id.startsWith('reuse')) {
                const canvas = (opts.canvas = document.createElement('canvas'));
                canvas.width = 100 * scale;
                canvas.height = 40 * scale;
                const ctx = canvas.getContext('2d');
                ctx.fillStyle = '#123456';
                ctx.imageSmoothingEnabled = false;
                await html2canvas(target, opts);
                if (!ctx.getTransform().isIdentity || ctx.fillStyle !== '#123456' || ctx.imageSmoothingEnabled)
                    throw new Error('Caller canvas state leaked');
                ctx.clearRect(0, 0, canvas.width, canvas.height);
            }
            const canvas = await html2canvas(target, opts);
            return canvas.toDataURL().split(',')[1];
        },
        { id, options, scale }
    );
    const actual = Buffer.from(png, 'base64');
    const diff = compare(reference, actual, scale);
    if (diff) {
        const dir = 'tmp/snapshot-diffs';
        await mkdir(dir, { recursive: true });
        await writeFile(`${dir}/${engine}-${id}-native.png`, reference);
        await writeFile(`${dir}/${engine}-${id}-actual.png`, actual);
        throw new Error(`${diff} different pixels`);
    }
}

async function checkLifecycle(page) {
    const result = await page.evaluate(async () => {
        const broken = '<img width="20" height="20" src="data:image/png;base64,AA==">';
        document.body.innerHTML = '<div id="wrap">' + broken + broken + '</div>';
        const el = document.querySelector('#wrap');
        const { signal } = new AbortController();
        const listeners = new Set();
        const add = signal.addEventListener.bind(signal);
        const remove = signal.removeEventListener.bind(signal);
        signal.addEventListener = (type, fn, opts) => {
            if (type === 'abort') listeners.add(fn);
            add(type, fn, opts);
        };
        signal.removeEventListener = (type, fn, opts) => {
            if (type === 'abort') listeners.delete(fn);
            remove(type, fn, opts);
        };
        const iterations = [];
        for (const asyncFailure of [false, true]) {
            let errors = 0;
            let progress;
            const options = Object.freeze({
                logging: false,
                signal,
                scale: '1',
                onProgress: (_, p) => {
                    progress = p;
                    if (p === 50 && asyncFailure) return Promise.reject(new Error('progress failed'));
                },
                onError: () => {
                    errors++;
                    if (asyncFailure) return Promise.reject(new Error('async callback failed'));
                    throw new Error('callback failed');
                }
            });
            await html2canvas(el, options);
            iterations.push([errors, progress, listeners.size]);
        }

        el.innerHTML = '<iframe sandbox srcdoc="<body>Frame</body>"></iframe>';
        const frame = el.querySelector('iframe');
        await new Promise((resolve) => {
            frame.onload = resolve;
        });
        let iframeErrors = 0;
        await html2canvas(el, { logging: false, onError: () => iframeErrors++ });
        el.replaceChildren();

        const controller = new AbortController();
        const abort = await Promise.race([
            html2canvas(el, {
                logging: false,
                signal: controller.signal,
                onclone: () => new Promise(() => queueMicrotask(() => controller.abort()))
            }).then(
                () => 'resolved',
                (error) => error.name
            ),
            new Promise((resolve) => setTimeout(() => resolve('timeout'), 3000))
        ]);
        // Measure a large element without ever allocating its backing store.
        el.style.width = '20000px';
        const oversized = await html2canvas(el, { logging: false, scale: 2 }).then(
            () => false,
            (e) => e.message.includes('Canvas size')
        );
        return { iterations, iframeErrors, abort, oversized, frames: document.querySelectorAll('iframe').length };
    });
    assert.deepEqual(result, {
        iterations: [
            [1, 100, 0],
            [1, 100, 0]
        ],
        iframeErrors: 1,
        abort: 'AbortError',
        oversized: true,
        frames: 0
    });
}

const drivers = { chromium, firefox, webkit };
const requested = process.argv.slice(2);
for (const engine of requested.length ? requested : Object.keys(drivers)) {
    if (!Object.hasOwn(drivers, engine)) throw new Error(`Unknown browser ${engine}`);
    const browser = await drivers[engine].launch();
    const deadline = setTimeout(() => {
        void browser.close();
    }, 120_000);
    try {
        const page = await browser.newPage({ viewport: { width: 640, height: 360 }, deviceScaleFactor: 1 });
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.setContent(
            '<!doctype html><style>body{margin:0}#wrap{width:100px;height:40px;background:white}</style><body></body>'
        );
        await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
        for (const sample of samples) {
            try {
                await checkPixels(page, engine, sample);
            } catch (error) {
                errors.push(sample[0] + ' ' + error.message);
            }
        }
        await checkLifecycle(page);
        assert.deepEqual(errors, [], engine + ' rendering errors: ' + errors.join(', '));
        console.info(`${engine} ${browser.version()} passed ${samples.length} pixel comparisons and lifecycle checks`);
    } finally {
        clearTimeout(deadline);
        await browser.close();
    }
}
