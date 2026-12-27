// Compare the public bundle to same-engine, text-free native screenshots.
// Integer-aligned solid colors are exact. Smooth gradients have a separate
// per-channel allowance for browser dithering and interpolation.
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
const details = (attrs) =>
    `<details ${attrs}><summary style="list-style:none;height:20px;background:blue"></summary><div style="height:20px;background:red"></div></details>`;
const box = (styles) => `<div style="box-sizing:border-box;height:40px;${styles}"></div>`;
// Use an opaque bitmap for tile geometry. Some engines dither solid
// gradients by one colour level when they are repeated on a single axis.
const tile = new PNG({ width: 4, height: 4 });
for (let i = 0; i < tile.data.length; i += 4) tile.data.writeUInt32BE(0x0000ffff, i);
const tileURL = `url(data:image/png;base64,${PNG.sync.write(tile).toString('base64')})`;
// Asymmetric halves make a repeat starting at the wrong edge visible.
const borderTile = new PNG({ width: 44, height: 44 });
for (let y = 0; y < 44; y++) {
    for (let x = 0; x < 44; x++) {
        const color =
            x < 6 || x >= 38
                ? y < 6 || y >= 38
                    ? 0x00ff00ff
                    : y < 22
                      ? 0xffff00ff
                      : 0xff0000ff
                : x < 22
                  ? 0x0000ffff
                  : 0xff0000ff;
        borderTile.data.writeUInt32BE(color, 4 * (y * 44 + x));
    }
}
const borderURL = `url(data:image/png;base64,${PNG.sync.write(borderTile).toString('base64')})`;
// Alternating opaque and transparent device pixels disappear if the
// chosen 2x bitmap is first resized to its 1x CSS dimensions.
const retina = new PNG({ width: 40, height: 20 });
for (let y = 0; y < 20; y++) {
    for (let x = 0; x < 40; x++) retina.data.writeUInt32BE((x + y) % 2 ? 0xff0000ff : 0, 4 * (y * 40 + x));
}
const retinaURL = `url(data:image/png;base64,${PNG.sync.write(retina).toString('base64')})`;
const setURL = `image-set(${tileURL} 1x, ${retinaURL} 2x)`;
// Equal aspect ratios exercise the distinction between shrinking and
// cropping. Each band has an integer width at both resolutions.
const bands = new PNG({ width: 200, height: 80 });
for (let y = 0; y < 80; y++) {
    for (let x = 0; x < 200; x++) {
        bands.data.writeUInt32BE(x < 50 || x >= 150 ? 0xff0000ff : 0x0000ffff, 4 * (y * 200 + x));
    }
}
const bandsSrc = `data:image/png;base64,${PNG.sync.write(bands).toString('base64')}`;
const fittedImage = (fit, position) =>
    `<img src="${bandsSrc}" style="display:block;width:100px;height:40px;image-rendering:pixelated;object-fit:${fit};object-position:${position}">`;
const highDensity = [
    ['srcset-density', `<img style="display:block" srcset="${bandsSrc} 2x">`, {}],
    ['srcset-sizes', `<img style="display:block" srcset="${bandsSrc} 200w" sizes="100px">`, {}],
    ['image-set-centred', box(`background:${setURL} center no-repeat`), {}],
    ['image-set-repeat', box(`background:${setURL} repeat`), {}],
    ['image-set-mask', box(`background:blue;mask:${setURL} no-repeat`), {}],
    ['image-set-mask-repeat', box(`background:blue;mask:${setURL} repeat`), {}]
];

const samples = [
    ['plain', split, {}],
    ['object-fit-scale-down', fittedImage('scale-down', 'center'), {}],
    ['object-offset', fittedImage('none', '10px 4px'), {}],
    ['object-position-calc', fittedImage('none', 'right 10px bottom 4px'), {}],
    ['object-position-fill', fittedImage('fill', '10px -4px'), {}],
    ['object-position-outside', fittedImage('none', '100px 0'), {}],
    ['image-set-density', box(`background:image-set(${tileURL} 2x) center no-repeat`), {}],
    ['image-set-explicit', box(`background:image-set(${tileURL} 2x) 0 0/40px 16px no-repeat`), {}],
    ...['repeat', 'space', 'repeat space'].map((mode) => [
        'border-' + mode.replace(' ', '-'),
        box(`border:6px solid transparent;border-image:${borderURL} 6 fill ${mode}`),
        {}
    ]),
    [
        'important-transform',
        '<style>.important { transform: translateX(20px) !important }</style><div class="important" style="height:40px;width:40px;background:red"></div>',
        {}
    ],
    [
        'important-translate',
        '<style>.important { translate: 20px !important }</style><div class="important" style="height:40px;width:40px;background:red"></div>',
        {}
    ],
    ['outline-inside', box('background:blue;outline:4px solid red;outline-offset:-10px'), {}],
    [
        'translate-calc',
        '<div style="translate:20px calc(50% - 10px)">' + box('height:20px;background:red') + '</div>',
        {}
    ],
    ['radius-calc', box('border-radius:calc(10% - 20px);background:red'), {}],
    [
        'deleted-style-rule',
        '<style>#box { background: red !important }</style><div id="box" style="height:40px;background:blue"></div>',
        {}
    ],
    ['details-closed', details(''), {}],
    ['details-open', details('open'), {}],
    ['details-closed-visible', '<style>details::details-content{content-visibility:visible}</style>' + details(''), {}],
    [
        'multi-keywords',
        box(
            'background:red;contain:layout paint;font-style:oblique 15deg;font-variant-ligatures:no-common-ligatures discretionary-ligatures;white-space:break-spaces nowrap;text-transform:uppercase full-width;text-overflow:clip ellipsis'
        ),
        {}
    ],
    ['clip-calc', box('background:blue;clip-path:inset(0 calc(50% - 10px) 0 0)'), {}],
    [
        'clip-calc-polygon',
        box('background:blue;clip-path:polygon(0 0,calc(50% - 10px) 0,calc(50% - 10px) 100%,0 100%)'),
        {}
    ],
    [
        'clip-evenodd-polygon',
        box(
            'background:blue;clip-path:polygon(evenodd,0 0,80px 0,80px 40px,0 40px,0 0,20px 10px,60px 10px,60px 30px,20px 30px,20px 10px)'
        ),
        {}
    ],
    ['clip-evenodd-path', box("background:blue;clip-path:path(evenodd,'M0 0H80V40H0ZM20 10H60V30H20Z')"), {}],
    ['clip-content', box('padding:6px;background:red;clip-path:inset(2px) content-box'), {}],
    ['clip-padding', box('border:4px solid blue;background:red;clip-path:padding-box'), {}],
    ['clip-rect', box('background:red;clip-path:rect(5px 75px 35px 25px)'), {}],
    [
        'clip-stack',
        '<div style="clip-path:inset(0)"><div style="position:absolute;z-index:5;width:100px;height:40px;background:red"></div></div>' +
            box('position:relative;z-index:1;background:blue'),
        {}
    ],
    ['rotate-z', '<div style="rotate:z 180deg;transform-origin:50% 50% 10px">' + split + '</div>', {}],
    [
        'background-none',
        box(
            'background-image:none,linear-gradient(red,red);background-size:5px 5px,50px 40px;background-repeat:no-repeat;background-position:left top,right top'
        ),
        {}
    ],
    [
        'background-clip-color',
        box(
            'padding:6px;background-color:blue;background-image:linear-gradient(red,red),none;background-clip:content-box,padding-box'
        ),
        {}
    ],
    [
        'background-clip-layers',
        box(
            'padding:6px;background-image:linear-gradient(red,red),linear-gradient(blue,blue);background-clip:content-box,padding-box'
        ),
        {}
    ],
    [
        'background-origin-layers',
        box(
            'padding:6px;background-image:none,linear-gradient(blue,blue);background-origin:padding-box,content-box;background-repeat:no-repeat'
        ),
        {}
    ],
    [
        'background-cycle',
        box(
            'background-image:none,none,none,linear-gradient(red,red);background-size:20px 40px,70px 40px;background-position:left top,right top;background-repeat:no-repeat'
        ),
        {}
    ],
    [
        'background-blend-order',
        box(
            'background-image:linear-gradient(red,red),linear-gradient(blue,blue);background-blend-mode:multiply,normal'
        ),
        {}
    ],
    [
        'background-blend-color',
        box('background-color:blue;background-image:linear-gradient(red,red);background-blend-mode:multiply'),
        {}
    ],
    [
        'background-blend-isolation',
        '<div style="background:lime">' +
            box(
                'background-image:linear-gradient(red,red),linear-gradient(blue,blue);background-size:100% 100%,50% 100%;background-repeat:no-repeat;background-blend-mode:multiply'
            ) +
            '</div>',
        { scale: 2 }
    ],
    // Test the centre against a solid backdrop. WebKit dithers visible
    // gradient RGB channels, so check the full hard edge via its alpha mask.
    ['transparent-radial', box('background:radial-gradient(circle 100px,transparent 80px,red 80px) blue'), {}],
    [
        'transparent-radial-mask',
        box('background:blue;mask-image:radial-gradient(circle 8px,transparent 4px,black 4px)'),
        {}
    ],
    ['background-zero-size', box('background:linear-gradient(red,red) 0 0/0 20px repeat'), {}],
    [
        'background-repeat-x-padding',
        box(
            `padding:6px;background-image:${tileURL};background-size:100% 100%;background-origin:content-box;background-repeat:repeat-x`
        ),
        {}
    ],
    [
        'background-repeat-y-padding',
        box(
            `padding:6px;background-image:${tileURL};background-size:100% 100%;background-origin:content-box;background-repeat:repeat-y`
        ),
        {}
    ],
    [
        'mask-position',
        box(
            'background:blue;mask-image:linear-gradient(black,black);mask-size:40px 20px;mask-position:50% 50%;mask-repeat:no-repeat'
        ),
        { scale: 2 }
    ],
    [
        'mask-two-layers',
        box(
            'background:blue;mask-image:linear-gradient(black,black),linear-gradient(black,black);mask-size:10px 20px,40px 20px;mask-position:0 0,100% 0;mask-repeat:no-repeat'
        ),
        {}
    ],
    [
        'mask-repeat-x',
        box(
            'background:blue;mask-image:linear-gradient(90deg,black 10px,transparent 10px);mask-size:20px 20px;mask-position:5px 10px;mask-repeat:repeat-x'
        ),
        {}
    ],
    ['mask-zero-size', box('background:blue;mask-image:linear-gradient(black,black);mask-size:0 20px'), {}],
    [
        'mask-repeat-y',
        box(
            'background:blue;mask-image:linear-gradient(black 10px,transparent 10px);mask-size:40px 20px;mask-position:20px 0;mask-repeat:repeat-y'
        ),
        {}
    ],
    [
        'svg-current-color',
        '<svg width="100" height="40" style="display:block;color:red"><rect x="20" width="80" height="40" fill="currentColor"/></svg>',
        {}
    ],
    [
        'svg-use',
        '<svg width="100" height="40" style="display:block;color:blue"><defs><rect id="shape" width="40" height="40"/></defs><use x="20" href="#shape" fill="currentColor"/></svg>',
        {}
    ],
    [
        'mask-url-tile',
        box(`background:blue;mask-image:${tileURL};mask-size:10px 20px;mask-repeat:repeat-x;mask-position:50% 50%`),
        {}
    ],
    ['mask-all-none', box('background:blue;mask-image:none,none'), {}],
    [
        'svg-shared-symbol',
        '<svg width="0" height="0" style="position:absolute"><symbol id="swatch" viewBox="0 0 40 40"><rect width="40" height="40" fill="currentColor"/></symbol></svg><svg width="100" height="40" style="display:block"><use href="#swatch" width="40" height="40" color="blue"/><use href="#swatch" x="60" width="40" height="40" color="red"/></svg>',
        {}
    ],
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
    // The offscreen surface of a filtered or translucent group must cover its transformed descendants.
    [
        'surface-child-scale',
        '<div style="filter:invert(1)"><div style="width:20px;height:10px;background:red;transform-origin:0 0;transform:scale(2)"></div></div>',
        {}
    ],
    [
        'surface-child-translate',
        '<div style="width:20px;filter:invert(1)"><div style="width:20px;height:10px;background:red;translate:40px 20px"></div></div>',
        {}
    ],
    [
        'surface-child-zoom',
        '<div style="width:20px;filter:invert(1)"><div style="width:20px;height:10px;background:red;zoom:2"></div></div>',
        {}
    ],
    [
        'surface-ancestor-translate',
        '<div style="transform:translate(40px,20px)"><div style="width:20px;height:10px;background:red;filter:invert(1)"></div></div>',
        {}
    ],
    [
        'surface-own-translate',
        '<div style="width:20px;height:10px;background:red;translate:40px 20px;filter:invert(1)"></div>',
        {}
    ],
    [
        'surface-outline',
        '<div style="padding:10px"><div style="width:20px;filter:invert(1)"><div style="width:20px;height:10px;background:red;outline:4px solid blue;outline-offset:4px"></div></div></div>',
        {}
    ],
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

// Values are maximum differences on a single 8-bit colour channel at any
// pixel. Keep alpha exact and use 0 for every other case in this suite.
const gradients = [
    ['negative-stop', 'linear-gradient(90deg,red -50%,blue 100%)', 3],
    ['outside-stops', 'linear-gradient(90deg,red -50%,lime,blue 200%)', 4],
    ['transparent-fade', 'linear-gradient(90deg,red,transparent)', 4],
    ['transparent-middle', 'linear-gradient(90deg,red,transparent,blue)', 5],
    ['mixed-opacity', 'linear-gradient(90deg,rgba(255,0,0,0.5),blue)', 5],
    ['radial-first-stop', 'radial-gradient(red 0%,blue)', 4],
    ['radial-position', 'radial-gradient(circle at right 10px bottom 10px,red,blue)', 4],
    ['conic-position', 'conic-gradient(at right 10px bottom 10px,red,blue,red)', 5],
    ['calc-stops', 'linear-gradient(90deg,red calc(50% - 10px),blue calc(50% + 10px))', 8],
    ['hint-center', 'linear-gradient(90deg,red,50%,blue)', 4],
    ['hint-start', 'linear-gradient(90deg,red,0%,blue)', 2],
    ['hint-end', 'linear-gradient(90deg,red,100%,blue)', 2],
    ['explicit-oklab', 'linear-gradient(90deg in oklab,red,blue)', 9],
    ['implicit-oklab', 'linear-gradient(90deg,oklch(60% 0.14 20),oklch(50% 0.17 240))', 9],
    ['full-hue', 'linear-gradient(90deg in hsl longer hue,red,red)', 9],
    ['radial-extended', 'radial-gradient(circle 30px,red 0px,blue 60px)', 5],
    ['repeat-offset', 'repeating-linear-gradient(90deg,red 5px 15px,blue 15px 25px)', 2],
    ['repeat-negative', 'repeating-linear-gradient(90deg,red -5px 15px,blue 15px 25px)', 2],
    ['repeat-partial', 'repeating-linear-gradient(90deg,red,blue 30%)', 7]
].map(([id, gradient, tolerance]) => [id, box(`background:${gradient}`), {}, tolerance]);

// CSS leaves the shades of these borders to the browser and the renderer uses
// Chromium's. One side at a time keeps antialiased corner joins out of the diff.
const shadedBorders = ['groove', 'ridge', 'inset', 'outset'].flatMap((style) =>
    ['top', 'right', 'bottom', 'left'].map((side) => [
        `border-${style}-${side}`,
        box(`border-${side}:10px ${style} red`),
        {}
    ])
);

// WebKit draws no outline when a negative offset reaches the centre of the box.
const outlineLimit = [['outline-inside-limit', box('background:blue;outline:4px solid red;outline-offset:-40px'), {}]];

function compare(reference, captured, scale, tolerance = 0) {
    const a = PNG.sync.read(reference),
        b = PNG.sync.read(captured);
    const ratio = b.width / a.width;
    if (ratio !== scale || a.height * ratio !== b.height) throw new Error('Unexpected bitmap size');
    let diff = 0;
    for (let y = 0; y < b.height; y++) {
        for (let x = 0; x < b.width; x++) {
            const source = 4 * (Math.floor(y / ratio) * a.width + Math.floor(x / ratio));
            const target = 4 * (y * b.width + x);
            if (a.data.readUInt32BE(source) === b.data.readUInt32BE(target)) continue;
            if (
                !tolerance ||
                a.data[source + 3] !== b.data[target + 3] ||
                Math.abs(a.data[source] - b.data[target]) > tolerance ||
                Math.abs(a.data[source + 1] - b.data[target + 1]) > tolerance ||
                Math.abs(a.data[source + 2] - b.data[target + 2]) > tolerance
            )
                diff++;
        }
    }
    return diff;
}

async function checkPixels(page, engine, [id, markup, options, tolerance], deviceScaleFactor) {
    await page.evaluate(
        async ({ id, markup, red }) => {
            document.body.innerHTML = '<div id="wrap">' + markup + '</div>';
            if (id === 'deleted-style-rule') document.querySelector('#wrap style').sheet.deleteRule(0);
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
    const scale = options.scale ?? deviceScaleFactor;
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
    const diff = compare(reference, actual, scale / deviceScaleFactor, tolerance);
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
        const retained = [];
        el.innerHTML =
            '<div style="display:none;transform:scale(2) !important"></div><span style="text-transform:uppercase">Straße</span>';
        for (const foreignObjectRendering of [false, true]) {
            let clone;
            let initial;
            await html2canvas(el, {
                logging: false,
                foreignObjectRendering,
                removeContainer: false,
                onclone(doc, target) {
                    clone = target;
                    target.style.setProperty('transform', 'translateX(2px)', 'important');
                    target.style.setProperty('margin', '0px', 'important');
                    initial = target.outerHTML;
                }
            });
            const frame = document.querySelector('iframe');
            retained.push(frame?.contentDocument?.querySelector('#wrap') === clone && clone.outerHTML === initial);
            frame?.remove();
        }

        // Measure a large element without ever allocating its backing store.
        el.style.width = '20000px';
        const oversized = await html2canvas(el, { logging: false, scale: 2 }).then(
            () => false,
            (e) => e.message.includes('Canvas size')
        );
        return {
            iterations,
            iframeErrors,
            abort,
            retained,
            oversized,
            frames: document.querySelectorAll('iframe').length
        };
    });
    assert.deepEqual(result, {
        iterations: [
            [1, 100, 0],
            [1, 100, 0]
        ],
        iframeErrors: 1,
        abort: 'AbortError',
        retained: [true, true],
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
        const errors = [];
        const borders = engine === 'chromium' ? shadedBorders : [];
        const outlines = engine === 'webkit' ? [] : outlineLimit;
        for (const [deviceScaleFactor, fixtures] of [
            [1, [...samples, ...gradients, ...borders, ...outlines]],
            [2, highDensity]
        ]) {
            const page = await browser.newPage({ viewport: { width: 640, height: 360 }, deviceScaleFactor });
            page.on('pageerror', (e) => errors.push(e.message));
            await page.setContent(
                '<!doctype html><style>body{margin:0}#wrap{width:100px;height:40px;background:white}</style><body></body>'
            );
            await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
            for (const sample of fixtures) {
                try {
                    await checkPixels(page, engine, sample, deviceScaleFactor);
                } catch (error) {
                    errors.push(sample[0] + ' ' + error.message);
                }
            }
            if (deviceScaleFactor === 1) await checkLifecycle(page);
            await page.close();
        }
        assert.deepEqual(errors, [], engine + ' rendering errors: ' + errors.join(', '));
        console.info(
            `${engine} ${browser.version()} passed ${samples.length + borders.length + outlines.length + highDensity.length} exact pixel comparisons, ${gradients.length} gradients and lifecycle checks`
        );
    } finally {
        clearTimeout(deadline);
        await browser.close();
    }
}
