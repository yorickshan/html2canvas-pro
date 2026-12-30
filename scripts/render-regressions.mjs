// Compare the public bundle to same-engine native screenshots.
// Integer-aligned solid colors are exact. Smooth gradients have a separate
// per-channel allowance for browser dithering and interpolation.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { chromium, firefox, webkit } from 'playwright';
import { PNG } from 'pngjs';
import {
    checkBitmaps,
    checkEmbeddedImages,
    checkMissingImages,
    checkResponsiveImages,
    checkSerializedImages,
    checkSvgReadback
} from './render-bitmap-regressions.mjs';
import { checkControls, checkControlTransforms } from './render-control-regressions.mjs';
import {
    checkCloneFont,
    checkListNavigation,
    checkPendingFont,
    checkRangeIsolation,
    checkTextBaseline,
    checkTextLayout,
    checkVerticalLayer
} from './render-text-regressions.mjs';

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
const box = (styles) => `<div style="box-sizing:border-box;height:40px;${styles}"></div>`;
const layer = (styles, content = '') => `<div style="width:20px;height:16px;background:red;${styles}">${content}</div>`;
const halfMask = 'mask:linear-gradient(90deg,black 50%,transparent 50%);';
const contents = (css, children = split) => `<div style="display:contents;${css}">${children}</div>`;
const component = (shadow, light = split, name = 'x-review', flags = '') =>
    `<${name} style="display:block;width:100px;height:40px" data-shadow="${encodeURIComponent(shadow)}" ${flags}>${light}</${name}>`;
const assigned = '<slot style="display:block;filter:invert(1)"></slot>';
const inside = '<section><slot>' + red + '</slot></section>';
const generatedShadow = (selector, middle = inside) =>
    `<style>${selector}::before{display:block;content:"";height:8px;width:80px;background:green}
    ${selector}::after{display:block;content:"";height:6px;width:60px;background:blue}</style>${middle}`;
const labelSlot = generatedShadow(':host', '<section><slot name="label"></slot></section>');
const labelItem = '<article style="background:red;height:10px;" slot="label"></article>';
const slotItem = '<article style="background:red;height:10px;"></article>';
const additive = [
    ['plus-lighter', layer('background:blue', layer('mix-blend-mode:plus-lighter')), {}],
    [
        'plus-lighter-group',
        layer('background:blue', layer('mix-blend-mode:plus-lighter', layer('background:lime'))),
        {}
    ],
    ['plus-lighter-opacity', layer('background:blue', layer('mix-blend-mode:plus-lighter;opacity:.5')), {}],
    [
        'plus-lighter-isolated',
        layer('background:blue', layer('background:none;isolation:isolate', layer('mix-blend-mode:plus-lighter'))),
        {}
    ]
];
const repeatedPseudo = [false, true].map((foreignObjectRendering) => [
    'repeated-pseudo' + (foreignObjectRendering ? '-foreign' : ''),
    `<style>
        i{display:block;height:10px;--fill:red}
        i::before,i::after{content:"";display:inline-block;vertical-align:top;height:10px;width:50px}
        i::before{background:var(--fill)!important}
        i::after{background:blue}
    </style><div style="font-size:0"><i></i><i style="--extra:1"></i><i style="--fill:green"></i><i></i></div>`,
    { foreignObjectRendering }
]);
// The colored runs measure the advances of nested quotation marks and
// the visible part before '/'. The alternative text must take no space.
const quoteRuns = [false, true].map((foreignObjectRendering) => [
    'generated-quotes' + (foreignObjectRendering ? '-foreign' : ''),
    `<style>
        .q{font:18px/20px Arial,sans-serif;white-space:nowrap;quotes:"[" "]" "\u00a0\u00a0" "\u00a0\u00a0"}
        .q::before,.q::after{display:inline-block;vertical-align:top;background:#139}
        .q::before{content:no-open-quote open-quote close-quote no-close-quote}
        .q::after{content:"\u00a0\u00a0";content:"\u00a0\u00a0" / "alternate";background:#d41}
    </style><div class="q"></div>`,
    { foreignObjectRendering }
]);
const slotted = [
    [
        'slot-wrapper-foreign',
        component('<section><slot>' + red + '</slot></section>'),
        { foreignObjectRendering: true }
    ],
    ...[false, true].map((foreignObjectRendering) => [
        foreignObjectRendering ? 'slot-target-foreign' : 'slot-target',
        component('<section><slot style="display:block;width:100px;height:40px">' + red + '</slot></section>'),
        { foreignObjectRendering }
    ]),
    ['slot-pseudo-host', component(labelSlot, labelItem), {}],
    ['slot-pseudo-fallback', component(generatedShadow(':host'), ''), {}],
    ['slot-pseudo-inner', component(generatedShadow('section'), slotItem, 'div'), {}],
    ['slot-pseudo-assigned', component(generatedShadow('slot'), slotItem), {}],
    [
        'slot-pseudo-box',
        component(generatedShadow('slot', '<slot style="display:block;background:black"></slot>'), slotItem, 'div'),
        {}
    ],
    ['slot-pseudo-manual', component(generatedShadow('slot'), slotItem, 'div', 'data-manual'), {}],
    ['slot-pseudo-host-foreign', component(labelSlot, labelItem), { foreignObjectRendering: true }],
    ['slot-pseudo-foreign', component(generatedShadow('slot'), slotItem), { foreignObjectRendering: true }],
    ['slot-hidden', component('<slot style="display:none"></slot>'), {}],
    ['slot-hidden-fallback', component('<section><slot style="display:none">' + red + '</slot></section>', ''), {}],
    ['slot-top', component(assigned), {}],
    ['slot-nested', component('<section>' + assigned + '</section>'), {}],
    ['slot-visible', component('<slot style="visibility:hidden"></slot>', layer('') + layer('visibility:visible')), {}],
    [
        'slot-grid',
        component(
            '<div style="display:grid"><slot></slot>' + box('grid-area:1/1;background:blue;') + '</div>',
            box('grid-area:1/1;order:2;background:red')
        ),
        {}
    ],
    ['slot-standard', component(inside, split, 'div'), {}],
    ['slot-clonable', component('<div style="height:20px;background:red"></div>', '', 'div', 'data-clonable'), {}],
    ['slot-manual-nested', component('<section><slot></slot></section>', vertical, 'x-review', 'data-manual'), {}],
    [
        'slot-manual-foreign',
        component('<slot></slot>', vertical, 'x-review', 'data-manual'),
        { foreignObjectRendering: true }
    ],
    ['slot-manual', component('<slot></slot>', vertical, 'x-review', 'data-manual'), {}],
    [
        'slot-named',
        component('<slot name="a">' + red + '</slot>', box('background:blue').replace('<div', '<div slot="a"')),
        {}
    ],
    ['slot-foreign', component(inside), { foreignObjectRendering: true }],
    ['slot-standard-foreign', component(inside, split, 'div'), { foreignObjectRendering: true }],
    ['slot-fallback-foreign', component(inside, ''), { foreignObjectRendering: true }],
    ['slot-shadow-foreign', component(red, ''), { foreignObjectRendering: true }]
];
const noBox = [
    ['contents-transparent', contents('opacity:0'), {}],
    ['contents-clip', contents('overflow:hidden;clip-path:inset(4px);border-radius:20px'), {}],
    ['contents-filter', contents('filter:invert(1);opacity:.5;transform:translateX(20px)'), {}],
    ['contents-mask', contents(halfMask), {}],
    [
        'contents-index',
        '<div style="position:relative;height:40px">' +
            layer('position:absolute;z-index:2;background:blue') +
            contents('position:relative;z-index:1', layer('position:absolute;z-index:3')) +
            '</div>',
        {}
    ],
    [
        'contents-grid-order',
        '<div style="display:grid">' +
            contents('order:-1', contents('', box('grid-area:1/1;order:2;background:red'))) +
            box('grid-area:1/1;background:blue') +
            '</div>',
        {}
    ],
    [
        'contents-flex-index',
        '<div style="display:flex">' +
            contents('', box('width:100px;z-index:2;background:red')) +
            box('width:100px;margin-left:-100px;z-index:1;background:blue') +
            '</div>',
        {}
    ],
    [
        'contents-flex-auto',
        '<div style="display:flex">' +
            contents('order:3', box('width:100px;background:red')) +
            box('width:100px;margin-left:-100px;background:blue') +
            '</div>',
        {}
    ],
    ['contents-visible-child', contents('visibility:hidden', layer('') + layer('visibility:visible')), {}]
];
// Compositors can round the remaining white backdrop by one level.
// Black makes the foreground alpha directly observable in the RGB channels.
const onBlack = (content) => `<div style="background:black;height:40px">${content}</div>`;
const listImage = (image, position, direction, extra = '') =>
    `<div style="display:list-item;margin:0 35px;font:20px/32px Arial;color:transparent;${extra};
         list-style-image:${image};list-style-position:${position};direction:${direction}">X</div>`;
const details = (attrs) =>
    `<details ${attrs}><summary style="list-style:none;height:20px;background:blue"></summary><div style="height:20px;background:red"></div></details>`;
const disclosureCounters = [
    [
        'disclosure-counter',
        '<style>.triangle::before{content:counter(n,disclosure-open)}</style><div class="triangle" style="font:10px/40px Arial;color:red"></div>',
        {}
    ],
    [
        'disclosure-counter-rtl',
        '<style>.triangle::after{content:counter(n,disclosure-closed)}</style><div class="triangle" dir="rtl" style="font:10px/40px Arial;color:red"></div>',
        {}
    ]
];

const disclosure = [
    ...disclosureCounters,
    ...['closed', 'open'].flatMap((state) => {
        const title = '<span style="font-size:32px">&nbsp;</span>';
        const frame = (body) => '<div style="padding:8px 34px;font:20px Arial;color:black">' + body + '</div>';
        return [
            [
                'disclosure-tall-summary-' + state,
                frame('<details ' + (state === 'open' ? 'open' : '') + '><summary>' + title + '</summary></details>'),
                {}
            ],
            ...[14, 56].map((width) => [
                'disclosure-inline-' + width + '-' + state,
                frame(
                    '<details ' +
                        (state === 'open' ? 'open' : '') +
                        '><summary style="width:' +
                        width +
                        'px">' +
                        title +
                        '</summary></details>'
                ),
                {}
            ]),
            [
                'disclosure-tall-item-' + state,
                frame(
                    '<ul style="margin:0;padding:0"><li style="list-style-type:disclosure-' +
                        state +
                        '">' +
                        title +
                        '</li></ul>'
                ),
                {}
            ]
        ];
    }),
    ...['', 'open'].flatMap((open) =>
        ['before', 'after', 'both'].map((side) => {
            const selector = side === 'both' ? 'details::before,details::after' : 'details::' + side;
            return [
                'details-generated-' + (open || 'closed') + '-' + side,
                '<style>' +
                    selector +
                    '{content:"";display:block;background:green;height:10px}' +
                    'details > summary{height:20px;list-style:none;background:blue}</style>' +
                    '<details ' +
                    open +
                    '><summary></summary><div style="height:20px;background:red"></div></details>' +
                    '<div style="height:10px;background:lime"></div>',
                { height: 80 }
            ];
        })
    ),
    ...['display:none', 'visibility:hidden', 'opacity:0'].map((rule) => [
        'summary-hidden-' + rule.split(':')[0],
        '<style>summary::-webkit-details-marker{' + rule + '}</style>' + details(''),
        {}
    ]),
    ...['', 'open'].map((attribute) => [
        'details-summary-' + (attribute || 'collapsed'),
        '<details ' +
            attribute +
            '><div style="height:10px;background:lime"></div>' +
            '<summary style="height:20px;background:blue;list-style:none"></summary>' +
            '<summary style="height:10px;background:red;list-style:none"></summary></details>',
        {}
    ]),
    ...['visible', 'hidden'].map((mode) => [
        'details-visibility-' + mode,
        '<style>details::details-content{content-visibility:' +
            mode +
            '}</style>' +
            '<details ' +
            (mode === 'hidden' ? 'open' : '') +
            '><summary style="height:18px;list-style:none;background:blue"></summary>' +
            '<div style="height:22px;background:red"></div></details>',
        {}
    ]),
    [
        'summary-closed',
        '<details><summary style="font:24px/40px Arial;color:red"><span style="color:transparent">X</span></summary></details>',
        {}
    ],
    [
        'summary-open-rtl',
        '<details open dir="rtl"><summary style="font:24px/40px Arial;color:red"><span style="color:transparent">X</span></summary></details>',
        {}
    ],
    [
        'disclosure-closed-inside-rtl',
        '<div dir="rtl" style="display:list-item;width:160px;height:40px;list-style:inside disclosure-closed;font:24px/40px Arial;color:red"><span style="color:transparent">X</span></div>',
        {}
    ],
    [
        'disclosure-aligned-summary-center',
        '<details><summary style="font:24px/40px Arial;text-align:center">&nbsp;</summary></details>',
        {}
    ],
    [
        'disclosure-aligned-item-rtl',
        '<li dir="rtl" style="list-style:inside disclosure-open;font:24px/40px Arial;text-align:left">&nbsp;</li>',
        {}
    ],
    [
        'disclosure-nested-center',
        '<details open><summary style="font:20px Arial;text-align:center"><span style="font-size:28px">&nbsp;</span></summary></details>',
        {}
    ],
    [
        'disclosure-nested-rtl',
        '<li dir="rtl" style="list-style:inside disclosure-closed;font:20px Arial;text-align:left"><span style="font-size:24px">&nbsp;</span></li>',
        {}
    ],
    [
        'disclosure-nested-last-line',
        '<li style="width:22px;list-style:inside disclosure-open;font:20px Arial;text-align:start;text-align-last:center"><span style="font-size:32px">&nbsp;</span></li>',
        {}
    ],
    [
        'disclosure-zoom-narrow',
        '<details open><summary style="zoom:.8;width:20px;font:20px Arial"><span style="font-size:32px">&nbsp;</span></summary></details>',
        {}
    ],
    [
        'disclosure-zoom-rtl',
        '<li dir="rtl" style="zoom:1.25;width:60px;list-style:inside disclosure-open;font:20px Arial;text-align:left"><span style="font-size:24px">&nbsp;</span></li>',
        {}
    ],
    [
        'disclosure-zoom-rtl-space',
        '<li dir="rtl" style="zoom:.8;width:17px;list-style:inside disclosure-closed;font:20px Arial;text-align:start">&nbsp;</li>',
        {}
    ],
    [
        'disclosure-zoom-rtl-space-end',
        '<li dir="rtl" style="zoom:1.25;width:17px;list-style:inside disclosure-closed;font:20px Arial;text-align:left">&nbsp;</li>',
        {}
    ],
    [
        'disclosure-aligned-wrapped',
        '<style>li::marker{color:black}</style><li style="list-style:inside disclosure-closed;font:20px/40px Arial;text-align:center;color:transparent">Long unbroken part</li>',
        {}
    ],
    [
        'disclosure-aligned-bidi',
        '<style>li::marker{color:black}</style><li dir="rtl" style="list-style:inside disclosure-open;font:18px/40px Arial;text-align:left;color:transparent">12 _ 34</li>',
        {}
    ],
    [
        'disclosure-aligned-solo',
        '<style>li::marker{color:black}</style><li style="list-style:inside disclosure-open;font:20px/40px Arial;text-align:center;color:transparent">Longwordnonbreaking</li>',
        {}
    ],
    [
        'disclosure-start-wrapped-rtl',
        '<style>li{float:right;width:42px;direction:rtl;list-style:inside disclosure-closed;font:14px/20px Arial;text-align:start;color:transparent}li::marker{color:black}</style><li>Longword</li><li>X</li>',
        {}
    ],
    [
        'disclosure-fractional-start-rtl',
        '<style>li::marker{color:black}</style><li dir="rtl" style="float:right;width:42px;margin-right:18.125px;list-style:inside disclosure-closed;font:14px/20px Arial;text-align:start;color:transparent">Longword</li>',
        {}
    ],
    ...['disclosure-open', 'disclosure-closed'].map((type, index) => [
        type + '-outside',
        `<div style="display:list-item;margin:0 32px;font:24px/40px Arial;color:red;list-style:${type} outside;direction:${index ? 'rtl' : 'ltr'}"><span style="color:transparent">X</span></div>`,
        {}
    ])
];
const markerURL = `url(data:image/svg+xml,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="36"><rect width="24" height="36" fill="red"/></svg>'
)})`;
// Some headless compositors expose computed backdrop-filter without
// displaying it. Compare against the same layout with exact inverted
// colours and also log the direct native result for every engine.
const glass = (style = '', color) =>
    `<div style="width:20px;height:16px;${style};${color ? 'background:' + color : 'backdrop-filter:invert(1)'}"></div>`;
const onSplit = (content) =>
    `<div style="position:relative;height:40px">${split}<div style="position:absolute;inset:0">${content}</div></div>`;
const offsetGlass = 'transform:translate(60px,8px)';
const innerGlass = (color) => onBlack(layer('opacity:.8', glass('', color)));
const maskedGlass = (color) => onSplit(glass(halfMask, color));
const translatedLayer = onBlack(layer('opacity:.8;transform:translate(40px,8px)'));
const magnifiedLayer = onBlack(
    layer(
        'transform-origin:0 0;transform:scale(2);background:none',
        layer('opacity:.8;background:blue', layer('width:10px'))
    )
);
const icon = (style, rect = '') =>
    `<svg width="40" height="30" style="display:block;${style}"><rect width="40" height="30" fill="red" ${rect}/></svg>`;
const oversize = (
    style = '',
    attrs = '',
    inner = '<rect width="100%" height="100%" fill="red" stroke="blue" stroke-width="8"/>'
) => `<svg width="40" height="20" style="display:block;overflow:visible;${style}" ${attrs}>${inner}</svg>`;
const svgOverflow = [
    ['svg-outside-stroke', oversize('position:relative;top:8px;left:12px'), {}],
    [
        'svg-outside-group',
        onBlack(oversize('position:relative;top:8px;left:12px;opacity:.8;transform:translateX(4px)')),
        {}
    ],
    ['svg-outside-viewbox', oversize('margin-left:16px;position:relative;top:10px', 'viewBox="0 0 20 10"'), {}],
    ['svg-outside-shape', oversize('', '', '<rect x="61" y="18" width="14" height="20" fill="blue"/>'), {}],
    [
        'svg-outside-use',
        '<svg style="position:absolute;width:0;height:0"><g id="item"><rect width="40" height="20" stroke="blue" stroke-width="8" fill="red"/></g></svg>' +
            oversize('position:relative;top:8px;left:12px', '', '<use href="#item"/>'),
        {}
    ],
    [
        'svg-outside-rounded',
        oversize('position:relative;left:12px;top:8px;border-radius:8px'),
        { x: 54, y: 14, width: 2, height: 6 }
    ],
    [
        'svg-outside-calc',
        oversize('position:relative;left:12px;top:8px;border-radius:calc(40% - 2px)'),
        { x: 54, y: 14, width: 2, height: 6 }
    ],
    ['svg-outside-filter', oversize('position:relative;top:8px;left:12px;filter:invert(1)'), {}],
    ['svg-outside-clip', '<div style="overflow:hidden;width:42px;height:21px">' + oversize() + '</div>', {}],
    ['svg-outside-hidden', oversize('overflow:hidden'), {}]
];
// Use an opaque bitmap for tile geometry. Some engines dither solid
// gradients by one colour level when they are repeated on a single axis.
const tile = new PNG({ width: 4, height: 4 });
for (let i = 0; i < tile.data.length; i += 4) tile.data.writeUInt32BE(0x0000ffff, i);
const tileURL = `url(data:image/png;base64,${PNG.sync.write(tile).toString('base64')})`;
const invalidMask = 'url(data:image/png;base64,AAAA)';
const leftMask = 'linear-gradient(90deg,black 50%,transparent 50%)';
const topMask = 'linear-gradient(black 50%,transparent 50%)';
const blackMask = 'linear-gradient(black,black)';
const splitLuma = 'linear-gradient(90deg,black 50%,white 50%)';
// The native WebKit gradient dithers even pure black and white. Keep its
// direct result and independently check every pixel against solid boxes.
const lumRect = (left, height) => box(`background:red;width:50px;margin-left:${left}px;height:${height}px`);
const maskLuminance = [
    [
        'mask-lum-black',
        box(`background:red;mask-image:${blackMask};mask-mode:luminance`),
        {},
        0,
        box('background:white')
    ],
    ['mask-lum-bands', box(`background:red;mask-image:${splitLuma};mask-mode:luminance`), {}, 0, lumRect(50, 40)],
    ['mask-lum-tile', box(`background:blue;mask-image:${tileURL};mask-mode:luminance`), {}],
    [
        'mask-lum-tile-top',
        box(`background:blue;mask-image:${tileURL},${topMask};mask-mode:luminance,alpha;mask-composite:intersect`),
        {}
    ],
    [
        'mask-lum-tile-bottom',
        box(
            `background:blue;mask-image:${leftMask},${tileURL};mask-mode:alpha,luminance;mask-composite:intersect;transform:rotate(180deg)`
        ),
        {}
    ],
    [
        'mask-lum-top',
        box(`background:red;mask-image:${splitLuma},${topMask};mask-mode:luminance,alpha;mask-composite:intersect`),
        {},
        0,
        lumRect(50, 20)
    ],
    [
        'mask-lum-bottom',
        box(`background:red;mask-image:${topMask},${splitLuma};mask-mode:alpha,luminance;mask-composite:subtract`),
        {},
        0,
        lumRect(0, 20)
    ],
    [
        'mask-lum-cycle',
        box(
            `background:red;mask-image:${splitLuma},${blackMask};mask-mode:luminance;mask-composite:add;transform:rotate(180deg)`
        ),
        {},
        0,
        lumRect(0, 40)
    ],
    ['mask-lum-source', box(`background:red;mask-image:${blackMask};mask-mode:match-source`), {}]
];
const maskBox = (declaration, child = '') =>
    `<div style="box-sizing:border-box;width:84px;height:36px;padding:6px 8px;border:4px solid red;background:blue;${declaration}">${child}</div>`;
const maskGeometry = [
    ['mask-geo-padding', maskBox(`mask:${blackMask} padding-box`), {}],
    ['mask-geo-content', maskBox(`mask:${blackMask} content-box`), {}],
    ['mask-geo-url', maskBox(`mask:${tileURL} right bottom/32px 8px no-repeat content-box`), {}],
    ['mask-geo-repeat', maskBox(`mask-image:${leftMask};mask-origin:content-box;mask-clip:padding-box`), {}],
    // Sibling groups can share a raster, but each mask owns its phase.
    [
        'mask-geo-shared-tiles',
        box(`height:20px;background:blue;mask:${leftMask} 5px 0/20px 20px repeat-x`) +
            box(`height:20px;background:red;mask:${leftMask} -3px 0/20px 20px repeat-x`),
        {}
    ],
    ['mask-geo-gradient', maskBox(`mask-image:${leftMask};mask-origin:padding-box;mask-clip:content-box`), {}],
    ['mask-geo-fill', maskBox(`mask-image:${blackMask};mask-clip:fill-box`), {}],
    ['mask-geo-fill-origin', maskBox(`mask-image:${leftMask};mask-origin:fill-box;mask-repeat:no-repeat`), {}],
    ...['intersect', 'subtract'].map((mode) => [
        'mask-geo-' + mode,
        maskBox(
            `mask-image:${topMask},${leftMask};mask-origin:padding-box,border-box;mask-clip:content-box,border-box;mask-composite:${mode}`
        ),
        {}
    ]),
    ['mask-geo-partial', maskBox(`mask:${blackMask} center/44% 50% no-repeat padding-box`), {}],
    [
        'mask-geo-mixed',
        maskBox(
            `mask-image:${topMask},${leftMask};mask-origin:content-box,border-box;mask-clip:padding-box,content-box;mask-composite:intersect`
        ),
        {}
    ],
    ['mask-geo-rotated', maskBox(`mask:${leftMask} content-box;transform:rotate(180deg)`), {}],
    ['mask-geo-shadow', maskBox(`mask:${blackMask} no-clip;box-shadow:10px 0 red`), {}],
    [
        'mask-geo-overflow',
        maskBox(`mask-image:${blackMask};mask-clip:no-clip`, layer('position:relative;left:60px')),
        {}
    ],
    ['mask-geo-edges', maskBox(`mask:${blackMask} padding-box;border-radius:4px`), {}]
];
const layerOps = [
    ...['add', 'intersect', 'subtract', 'exclude'].flatMap((mode) => [
        ['mask-composite-' + mode, box(`background:blue;mask-image:${leftMask},${topMask};mask-composite:${mode}`), {}],
        [
            'mask-size-' + mode,
            box(
                `background:blue;mask-image:${blackMask},${blackMask};mask-composite:${mode};mask-size:60% 100%;mask-repeat:no-repeat;mask-position:left,right`
            ),
            {}
        ]
    ]),
    ['mask-single-mode', box(`background:blue;mask-image:${leftMask};mask-composite:intersect`), {}],
    [
        'mask-composite-order',
        box(`background:blue;mask-image:${leftMask},${topMask},${blackMask};mask-composite:intersect,exclude`),
        {}
    ],
    [
        'mask-composite-list',
        box(
            `background:blue;mask-image:${leftMask},${topMask},${blackMask},${leftMask};mask-composite:subtract,intersect`
        ),
        {}
    ],
    [
        'mask-composite-image',
        box(
            `background:blue;mask-image:${tileURL},${topMask};mask-size:60% 100%,100% 100%;mask-repeat:no-repeat;mask-composite:subtract`
        ),
        {}
    ],
    ['mask-prefixed-xor', box(`background:blue;mask-image:${leftMask},${topMask};-webkit-mask-composite:xor`), {}]
];
const maskFailures = [
    ['mask-missing', box(`background:blue;mask-image:${invalidMask}`), {}],
    ['mask-missing-top', box(`background:blue;mask-image:${invalidMask},${leftMask}`), {}],
    ['mask-missing-bottom', box(`background:blue;mask-image:${leftMask},${invalidMask}`), {}],
    [
        'mask-missing-middle',
        box(`background:blue;mask-image:${leftMask},${invalidMask},${topMask};mask-composite:intersect`),
        {}
    ],
    ['mask-empty', box('background:blue;mask-image:url()'), {}],
    ['mask-empty-top', box(`background:blue;mask-image:url(),${leftMask}`), {}],
    ['mask-empty-bottom', box(`background:blue;mask-image:${leftMask},url()`), {}],
    ['mask-relative', box(`background:blue;mask-image:url(unresolved.png),${leftMask}`), {}],
    ['mask-none-layer', box(`background:blue;mask-image:none,${leftMask}`), {}]
];
// A half pixel on a repeating axis can be a fractional sampling phase
// even when the edges on its other axis snap to the device grid.
const phaseImage = (width, height) => {
    const tile = new PNG({ width, height });
    for (let i = 0; i < width * height; i++)
        tile.data.writeUInt32BE(i % width < width / 2 ? 0xc80000ff : 0x0000c8ff, 4 * i);
    return `url(data:image/png;base64,${PNG.sync.write(tile).toString('base64')})`;
};
const phaseURL = phaseImage(8, 8);
const tilePhases = [
    ['background-offset-x', box(`position:relative;left:.5px;width:94px;background:${phaseURL} repeat`), {}],
    ['background-offset-double', box(`position:relative;left:.25px;width:94px;background:${phaseURL} repeat`), {}],
    ['background-offset-tie', box(`position:relative;left:.5px;width:94px;background:${phaseURL} .5px 0 repeat`), {}],
    [
        'background-offset-tile',
        box(
            `position:relative;left:.5px;width:94px;background:${phaseURL} 0 0/8.5px 8px repeat;image-rendering:pixelated`
        ),
        {}
    ],
    [
        'mask-offset-x',
        box(
            `position:relative;left:.5px;width:94px;background:blue;mask:linear-gradient(to right,black 4px,transparent 4px) 0 0/8px 8px repeat`
        ),
        {}
    ],
    ['background-half-phase', box(`background:${phaseURL} .5px 0 repeat`), {}],
    ['background-half-x', box(`background:${phaseURL} .5px 0 repeat-x`), {}],
    ['background-half-pixelated', box(`background:${phaseURL} .5px 0 repeat;image-rendering:pixelated`), {}]
];
// A decoded SVG can have a default bitmap size (e.g. 300 x 150)
// without supplying either natural dimension to CSS.
const svgBackground = (attributes, layout, base64 = false) => {
    const xml =
        `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>` +
        '<rect width="100%" height="100%" fill="blue"/><rect width="50%" height="100%" fill="lime"/></svg>';
    const data = base64 ? ';base64,' + Buffer.from(xml).toString('base64') : ',' + encodeURIComponent(xml);
    return box(`background:red url(data:image/svg+xml${data}) ${layout}`);
};
const squareView = 'viewBox="0 0 12 12"';
const relativeSvg = encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="50%" height="50%">' +
        '<rect width="100%" height="100%" fill="blue"/><rect x="2" y="2" width="8" height="6" fill="lime"/></svg>'
);
const squareSvg = encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="blue"/></svg>'
);
// The element chooses an object rectangle. The SVG then fits its own
// viewBox inside that viewport, even for the default object-fit:fill.
const imageLayouts = [
    ['square', squareView, 'fill'],
    ['portrait', 'viewBox="0 0 6 12"', 'none;object-position:75% center'],
    ['wide', 'viewBox="0 0 48 12"', 'contain;object-position:left top'],
    ['free', '', 'contain'],
    ['single-axis', 'width="32"', 'cover'],
    ['horizontal', 'width="32" ' + squareView, 'scale-down', true],
    ['vertical', 'height="24" ' + squareView, 'scale-down', true],
    ['mixed', 'width="50%" height="24" ' + squareView, 'scale-down', true],
    ['complete', 'width="24" height="24" ' + squareView, 'scale-down', true],
    ['original', 'width="24" height="24" ' + squareView, 'none', true]
].map(([id, attributes, fit, dense]) => {
    const svg = encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" ${attributes}>` +
            '<rect width="100%" height="100%" fill="blue"/><rect width="50%" height="100%" fill="lime"/></svg>'
    );
    const source = `${dense ? 'srcset' : 'src'}="data:image/svg+xml,${svg}${dense ? ' 2x' : ''}"`;
    return [
        'svg-object-' + id,
        `<img ${source} style="display:block;width:100px;height:40px;background:red;object-fit:${fit}">`,
        {}
    ];
});
const repeatLayouts = [
    ['svg-percentage-units', box(`background:red url(data:image/svg+xml,${relativeSvg}) 0 0/auto repeat`), {}],
    [
        'svg-density-auto',
        box(`background:red image-set(url(data:image/svg+xml,${squareSvg}) 2x) center/auto no-repeat`),
        {}
    ],
    [
        'svg-density-contain',
        box(`background:red image-set(url(data:image/svg+xml,${relativeSvg}) 2x) center/contain no-repeat`),
        {}
    ],
    [
        'svg-density-cover',
        box(`background:red image-set(url(data:image/svg+xml,${relativeSvg}) 2x) center/cover no-repeat`),
        {}
    ],
    [
        'svg-density-axes',
        box(`background:red image-set(url(data:image/svg+xml,${relativeSvg}) 2x) center/auto no-repeat`),
        {}
    ],
    ['svg-auto-ratio', svgBackground(squareView, 'center/auto no-repeat'), {}],
    ['svg-auto-repeat', svgBackground(squareView, '0 0/auto repeat'), {}],
    ['svg-base64-fit', svgBackground(squareView, 'center/72px 36px no-repeat', true), {}],
    ['svg-slice', svgBackground(squareView + ' preserveAspectRatio="xMinYMin slice"', '0 0/72px 36px no-repeat'), {}],
    ['svg-width-only', svgBackground('width="24"', 'center/auto no-repeat'), {}],
    ['svg-height-only', svgBackground('height="20px"', '0 0/auto repeat'), {}],
    ['svg-no-dimensions', svgBackground('', 'center/auto no-repeat'), {}],
    ['svg-relative', svgBackground('width="100%" height="100%" ' + squareView, 'right/auto no-repeat'), {}],
    ['svg-fixed-widths', svgBackground('width="24" height="20"', '0 0/60px 36px no-repeat'), {}],
    ['background-space', box(`background:${tileURL} center/28px 18px space`), {}],
    ['background-space-once', box(`background:${tileURL} center/62px 28px space`), {}],
    ['background-space-y', box(`background:${tileURL} 12px 6px/36px 14px no-repeat space`), {}],
    // WebKit dithers repeated solid gradients. Compare this fill to the
    // same opaque bitmap on a transparent grid, retaining the raw native
    // comparison as well. The two-colour gradient also checks the tile phase.
    [
        'background-space-round',
        box('background:linear-gradient(blue,blue) center/28px 18px space round'),
        {},
        0,
        box(`background:${tileURL} center/28px 18px space round`)
    ],
    [
        'background-space-stops',
        box('background:linear-gradient(90deg,blue 50%,red 50%) center/28px 18px space round'),
        {}
    ],
    ['background-round-auto', box(`background:${tileURL} 0 0/22px auto round no-repeat`), {}],
    ['background-round-y', box(`background:${tileURL} 0 0/auto 18px no-repeat round`), {}],
    ['background-round-cover', box(`background:${tileURL} 0 0/cover no-repeat round`), {}],
    ['background-round-contain', box(`background:${tileURL} center/contain round no-repeat`), {}],
    ['background-round', box(`background:${phaseImage(20, 20)} 0 0/22px 18px round;image-rendering:pixelated`), {}],
    ['mask-space', box(`background:blue;mask:${tileURL} center/28px 18px space`), {}],
    ['mask-round-native', box(`background:blue;mask:${tileURL} 0 8px/auto round no-repeat`), {}],
    ['mask-space-once', box('background:blue;mask:linear-gradient(black,black) center/62px 28px space'), {}],
    ['mask-round-auto', box(`background:blue;mask:${tileURL} 0 0/22px auto round no-repeat`), {}],
    ['mask-repeat-space', box('background:blue;mask:linear-gradient(black,black) 6px 4px/16px 14px repeat space'), {}]
];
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
const invalidFormat = `${tileURL} type('image/unknown')`;
const typedImages = [
    ['type-fallback', box(`background:image-set(${invalidFormat},linear-gradient(red,red) 1x)`), {}],
    ['type-mask', box(`background:blue;mask-image:image-set(${invalidFormat})`), {}],
    ['type-empty', box(`background:red image-set(${invalidFormat})`), {}],
    ['type-density', box(`background:image-set(${invalidFormat} 2x, ${tileURL} 1x) no-repeat`), {}],
    [
        'type-optional',
        box(`background:image-set(${tileURL} type('image/avif'), linear-gradient(red,red)) no-repeat`),
        {}
    ],
    [
        'type-vector',
        box(`background:image-set(${tileURL} type('image/svg+xml'), linear-gradient(red,red)) no-repeat`),
        {}
    ]
];
// Equal aspect ratios exercise the distinction between shrinking and
// cropping. Each band has an integer width at both resolutions.
const bands = new PNG({ width: 200, height: 80 });
for (let y = 0; y < 80; y++) {
    for (let x = 0; x < 200; x++) {
        bands.data.writeUInt32BE(x < 50 || x >= 150 ? 0xff0000ff : 0x0000ffff, 4 * (y * 200 + x));
    }
}
const bandsSrc = `data:image/png;base64,${PNG.sync.write(bands).toString('base64')}`;
// Each destination pixel spans a bright line and its two dark neighbours.
// Sampling the centre alone turns this grey thumbnail completely white.
const stripes = new PNG({ width: 300, height: 120 });
for (let i = 0; i < stripes.width * stripes.height; i++)
    stripes.data.writeUInt32BE(i % 3 === 1 ? 0xffffffff : 0x000000ff, i * 4);
const stripeSrc = `data:image/png;base64,${PNG.sync.write(stripes).toString('base64')}`;
const stripedImage = `<img src="${stripeSrc}" style="display:block;width:100px;height:40px">`;
const stripeBackgrounds = ['repeat', 'no-repeat'].map((repeat) => [
    'background-downsample-' + repeat,
    box(`background:url(${stripeSrc}) 0 0 / 100px 40px ${repeat}`),
    {}
]);
const markerBands = new PNG({ width: 22, height: 20 });
for (let i = 0; i < markerBands.width * markerBands.height; i++) {
    const x = i % markerBands.width;
    markerBands.data.writeUInt32BE(x < 8 ? 0xf60014ff : x < 15 ? 0x001ff8ff : 0x00e90fff, i * 4);
}
const anchoredImage = (fit) =>
    `<img src="data:image/png;base64,${PNG.sync.write(markerBands).toString('base64')}" style="display:block;position:relative;left:6px;width:56.5px;height:40.25px;object-fit:${fit};object-position:82% 40%">`;
const fittedImage = (fit, position) =>
    `<img src="${bandsSrc}" style="display:block;width:100px;height:40px;image-rendering:pixelated;object-fit:${fit};object-position:${position}">`;
const poster = `<video poster="${bandsSrc}" style="display:block;width:100px;height:40px;object-fit:none;object-position:left top"></video>`;
const scaledCandidate = `<img srcset="${bandsSrc} 4x" style="display:block;width:80px;height:40px;object-fit:scale-down;image-rendering:pixelated">`;
const unscaledCandidate = scaledCandidate.replace('scale-down', 'none');
const tinyCanvas =
    '<canvas width="200" height="80" style="display:block;width:50px;height:20px;image-rendering:pixelated"></canvas>';
const fractionalImage = `<img src="${bandsSrc}" style="display:block;position:relative;left:4.25px;top:2.25px;width:80.5px;height:30.5px;object-fit:none;object-position:0 0;image-rendering:pixelated">`;
const pixelatedCanvas =
    '<canvas width="2" height="1" style="display:block;width:100px;height:40px;image-rendering:pixelated"></canvas>';
const fractionalCanvas =
    '<canvas width="2" height="1" style="position:relative;display:block;top:2.5px;left:3.5px;width:80px;height:30px;image-rendering:pixelated"></canvas>';
const fractionalRect = (extra, inside = '') =>
    `<div style="position:relative;left:3.25px;top:2.5px;width:80.5px;height:30.25px;box-sizing:border-box;background:blue;${extra}">${inside}</div>`;
const fractionalBoxes = [
    [
        'fractional-layer-turn',
        '<div style="position:absolute;left:14.5px;top:12.5px;width:20px;height:12px;background:blue;rotate:90deg"></div>',
        {}
    ],
    ['fractional-solid', fractionalRect(''), {}],
    ['fractional-border', fractionalRect('border:3px solid #f008'), {}],
    [
        'fractional-overflow',
        fractionalRect(
            'border:1px solid red;overflow:hidden',
            '<div style="width:150px;height:60px;background:lime"></div>'
        ),
        {}
    ]
];
const patternedBorders = [
    ['dotted-open', box('width:86px;border-top:4px dotted red'), {}],
    ['dotted-thin', box('width:99px;border:2px dotted red'), {}],
    ['dotted-translucent', onBlack(box('border:2px dotted rgba(255,0,0,.5)')), {}],
    ['dotted-narrow', box('width:36px;border-bottom:3px dotted red'), {}],
    ['dashed-open', box('border-top:6px dashed red'), {}],
    ['dashed-translucent', onBlack(box('border:4px dashed rgba(255,0,0,.5)')), { x: 4, width: 92 }],
    ['dashed-short', box('width:36px;border-top:8px dashed red'), {}],
    // Include the entire dash sequence between the two corner joins.
    ['dashed-joined', box('border:4px dashed red'), { x: 4, width: 92 }],
    ['dashed-side', box('border-right:3px dashed red'), {}]
];
const zoomTarget = (zoom) =>
    '<div style="zoom:2">' +
    box(`zoom:${zoom};width:${50 / zoom}px;height:${20 / zoom}px;border:4px solid red;background:blue`) +
    '</div>';
const zoomBoxes = [
    ['inherited-zoom', zoomTarget(1), {}],
    ['inherited-zoom-cancel', zoomTarget(0.5), {}],
    ['inherited-zoom-foreign', zoomTarget(1), { foreignObjectRendering: true }],
    ['inherited-zoom-cancel-foreign', zoomTarget(0.5), { foreignObjectRendering: true }],
    [
        'zoom-fractional',
        box('zoom:3;position:relative;left:2.25px;top:1.5px;width:18.5px;height:10.5px;background:blue'),
        {}
    ],
    ['zoom-thin', box('zoom:.8;width:68.75px;height:42.5px;border:1px solid red;background:blue'), {}],
    ['zoom-border', box('zoom:1.6;width:35px;height:20px;border:2px solid red;background:blue'), {}],
    ['zoom-translate', layer('zoom:2;transform:translate(4px,2px)'), {}],
    ['zoom-origin', layer('zoom:2;translate:4px 2px;rotate:180deg'), {}],
    ['zoom-scale', layer('zoom:2;transform:scale(.5)'), {}],
    ['zoom-mask', layer('zoom:2;translate:4px 2px;transform:scale(-1,1);' + halfMask), {}],
    [
        'zoom-overflow',
        '<div style="zoom:1.5;position:relative;left:1.5px;top:1.25px">' +
            '<div style="zoom:2;width:17.5px;height:10px;margin-left:1px;overflow:hidden;border:1px solid blue">' +
            red +
            '</div>' +
            '</div>',
        {}
    ],
    ['zoom-script', box('position:absolute;zoom:3;width:20px;height:9px;background:red'), {}]
];
const rotatedDownsample = `<div style="transform-origin:0 0;transform:translateX(100px) rotate(90deg)"><img src="${bandsSrc}" style="display:block;width:40px;height:100px"></div>`;
// A neutral filter still isolates the group. Round-tripping its translucent
// pixels through SVG can change the colour even when every step is neutral.
const identityFilters = [
    [
        'neutral-filter-chain',
        '<div style="filter:blur(0) brightness(1) contrast(100%) saturate(1) hue-rotate(0deg) ' +
            'grayscale(0) sepia(0) invert(0) opacity(1)">' +
            box('background:rgba(17,34,51,.1)') +
            '</div>',
        {}
    ],
    ['neutral-filter-mask', layer(halfMask + 'filter:contrast(1) brightness(1)'), {}],
    ['neutral-filter-opacity', onBlack(layer('opacity:.8;filter:saturate(1)')), {}],
    ['neutral-filter-mixed', layer('filter:contrast(1) invert(1) brightness(1)'), {}]
];

const searchField =
    '<input type="search" style="display:block;box-sizing:border-box;width:100px;height:32px;margin:0">';
const searchStripe = { x: 30, width: 40, height: 30 };
const tripleDensity = [
    ['search-rim-3x', `<div style="background:black">${searchField}</div>`, searchStripe],
    ['search-shadow-3x', searchField, searchStripe],
    // Thirds of a CSS pixel do not fit in WebKit's 1/64 px layout units.
    // Sample both opposite stripes across a half-pixel origin at native 3x.
    ['double-thin-3x', box('position:relative;top:.5px;height:36px;border:1px double black'), { x: 10, width: 80 }],
    [
        'double-round-3x',
        box('position:relative;top:.5px;height:36px;border:4px double black;border-radius:8px'),
        { x: 10, width: 80 }
    ]
];

// Both contours wind clockwise. Only evenodd cuts a hole in the middle.
const windingClips = ['evenodd', 'nonzero'].flatMap((rule) => [
    [
        'clip-polygon-' + rule,
        box(
            `background:red;clip-path:polygon(${rule},0 0,100% 0,100% 100%,0 100%,0 0,20px 0,20px 10px,80px 10px,80px 30px,20px 30px,20px 0)`
        ),
        {}
    ],
    [
        'clip-path-' + rule,
        box(`background:blue;margin-left:4px;clip-path:path(${rule},'M0 0H96V40H0Z M16 10H76V30H16Z')`),
        {}
    ]
]);

// Keep solid probes clear of fractional edge coverage. Each clipped box
// must retain its centre and only the corners without a radius.
const roundedClips = [
    ['inset', 'inset(0 round 20px 0)'],
    ['rect', 'rect(auto auto 40px 0 round 50% / 20px)'],
    ['xywh', 'xywh(0 0 100% 100% round 0 30px 0 30px / 20px)']
].map(([name, shape]) => [
    'clip-round-' + name,
    `<div style="height:40px;position:relative;clip-path:${shape}">
        <div style="position:absolute;inset:16px 25px;background:blue"></div>
        <div style="position:absolute;width:4px;height:4px;background:red;box-shadow:96px 0 red,0 36px red,96px 36px red"></div>
    </div>`,
    {}
]);

// A fractional position along a constant axis must not soften the hard
// stop on the other axis. Exercise both paint paths and both orientations.
const mixedRepeats = ['background', 'mask'].flatMap((property) =>
    [false, true].map((vertical) => {
        const width = vertical ? 80 : 120;
        const height = vertical ? 120 : 80;
        const size = vertical ? '21px 34px' : '34px 21px';
        const position = vertical ? '25% 20%' : '20% 25%';
        const repeat = vertical ? 'round space' : 'space round';
        const color = property === 'mask' ? 'background:blue;' : '';
        return [
            property + '-mixed-' + (vertical ? 'vertical' : 'horizontal'),
            `<div style="width:${width}px;height:${height}px;${color}` +
                `${property}-image:linear-gradient(${vertical ? 180 : 90}deg,red 50%,transparent 50%);` +
                `${property}-size:${size};${property}-repeat:${repeat};${property}-position:${position}"></div>`,
            { width, height }
        ];
    })
);

const calculatedPairs = [
    ['radius-calc', box('background:red;border-radius:calc(25% + 8px)'), { width: 5, height: 3 }],
    ['radius-calc-y', box('background:red;border-radius:32px / calc(25% - 16px)'), {}],
    ['translate-calc-x', layer('translate:calc(40% - 8px) 4px'), {}],
    ['translate-calc-y', layer('translate:8px calc(25% - 14px)'), {}]
];

const geometryClips = ['border-box', 'padding-box', 'content-box'].flatMap((edge, index) =>
    ['', 'inset(0) '].map((shape) => [
        'clip-geometry-' + edge + (shape ? '-inset' : ''),
        `<div style="height:40px;box-sizing:border-box;position:relative;border:4px solid transparent;
            padding:4px;border-radius:50%;clip-path:${shape}${edge}">
           <div style="position:absolute;inset:12px 20px;background:blue"></div>
           <div style="position:absolute;left:${index * 4 - 4}px;top:${index * 4 - 4}px;width:3px;height:3px;background:red"></div>
        </div>`,
        {}
    ])
);

// Probes well inside the curved edge can lie outside the reference box.
// Browsers without corner keywords serialize the unsupported shape as none.
const radialClips = [
    ['outside-left', 'circle(closest-side at -8px 14px)', -10, 12],
    ['outside-right', 'ellipse(closest-side 12px at 120% 14px)', 46, 12],
    ['outside-top', 'ellipse(12px closest-side at 16px -4px)', 14, -6],
    ['near-corner', 'circle(closest-corner)', 2, 2],
    ['far-corner', 'circle(farthest-corner at 10px 8px)', 34, 20],
    ['ellipse-corner', 'ellipse(closest-corner farthest-side)', 40, 12]
].map(([name, shape, left, top]) => [
    'clip-arc-' + name,
    `<div style="height:40px;position:relative">
       <div style="position:absolute;left:30px;top:6px;width:40px;height:28px;clip-path:${shape}">
           <div style="position:absolute;left:${left}px;top:${top}px;width:4px;height:4px;background:red"></div>
       </div></div>`,
    {}
]);

// The capture covers only the top-left 100 x 40 of a 640 x 360 viewport.
// Keep the image position independent of the clip, including inside a frame.
const fixedLayers = [
    [
        'fixed-bitmap',
        `<div style="margin-left:20px;width:66px;height:40px;background:url(${bandsSrc}) fixed no-repeat"></div>`
    ],
    [
        'fixed-list',
        `<div style="margin-left:8px;width:84px;height:40px;padding:4px;background:linear-gradient(red, red) 50% 0/20px 20px no-repeat,none,linear-gradient(blue, blue) 10% 5%/40px 40px no-repeat content-box;background-attachment:fixed,scroll"></div>`
    ],
    [
        'fixed-transform',
        `<div style="transform:translateX(8px)"><div style="width:80px;height:40px;background:linear-gradient(blue,blue) fixed center / 50% 50% no-repeat"></div></div>`
    ],
    [
        'fixed-layer',
        `<div style="transform:translateX(8px)"><div style="position:relative;width:80px;height:40px;background:linear-gradient(blue,blue) fixed center / 50% 50% no-repeat"></div></div>`
    ],
    [
        'fixed-hint',
        `<div style="will-change:opacity,translate"><div style="width:80px;height:40px;background:linear-gradient(blue,blue) fixed center / 50% 50% no-repeat"></div></div>`
    ],
    [
        'fixed-slot',
        component(
            '<div style="transform:translateX(8px)"><slot></slot></div>',
            '<div style="position:relative;width:80px;height:40px;background:linear-gradient(blue,blue) fixed center / 50% 50% no-repeat"></div>'
        )
    ],
    [
        'fixed-zoom',
        `<div style="zoom:2;position:relative;left:6px;width:40px;height:20px;background:linear-gradient(blue,blue) fixed 20px 6px / 16px 10px no-repeat"></div>`
    ],
    [
        'fixed-frame',
        `<iframe style="display:block;border:0;width:96px;height:40px" srcdoc="<body style='margin:0'><div style='width:80px;height:36px;background:linear-gradient(blue,blue) fixed center / 50% 50% no-repeat'></div>"></iframe>`
    ]
].map(([id, markup]) => [id, markup, {}]);

const localLayers = [
    ['local-image', `url(${bandsSrc}) local no-repeat`],
    ['local-size', 'linear-gradient(blue,blue) local center/50% 50% no-repeat content-box'],
    ['local-color', 'red local content-box', ''],
    ['local-border', 'red local', ''],
    ['local-end', 'linear-gradient(blue,blue) local content-box'],
    ['local-round', 'linear-gradient(blue,blue) local content-box', 'border-radius:4px'],
    ['local-zoom', 'linear-gradient(blue,blue) local center/50% 50% no-repeat', 'zoom:2;width:50px;height:20px'],
    ['local-rtl', 'linear-gradient(blue,blue) local center/50% 50% no-repeat', 'direction:rtl'],
    ['local-rtl-auto', 'linear-gradient(blue,blue) local center/50% 50% no-repeat', 'direction:rtl;overflow:auto'],
    [
        'local-rtl-mixed',
        'linear-gradient(red,red) center/20px 20px no-repeat scroll,linear-gradient(blue,blue) center/50% 50% no-repeat local',
        'direction:rtl;overflow:auto'
    ],
    ['local-clip', 'linear-gradient(blue,blue) local center/50% 50% no-repeat', 'overflow:clip'],
    [
        'local-mixed',
        'linear-gradient(red,red) center/20px 20px no-repeat scroll,linear-gradient(blue,blue) center/50% 50% no-repeat local'
    ]
].map(([id, background, extra = '']) => [
    id,
    `<div style="box-sizing:border-box;width:100px;height:40px;overflow:hidden;padding:4px 8px;border:4px solid transparent;background:${background};${extra}"><div style="width:${id === 'local-zoom' ? 82 : 160}px;height:80px"></div></div>`,
    {}
]);

const thinDoubleOutline = box(
    'position:relative;left:8px;top:7px;width:84px;height:26px;background:#3468aa;outline:1px double #c34'
);

const highDensity = [
    ['thin-double-outline-2x', thinDoubleOutline, {}],
    ...typedImages.map(([id, ...args]) => [id + '-2x', ...args]),
    ...localLayers.map(([id, ...args]) => [id + '-2x', ...args]),
    ...fixedLayers.map(([id, ...args]) => [id + '-2x', ...args]),
    ...radialClips.map(([id, ...args]) => [id + '-2x', ...args]),
    ['search-rim-2x', searchField, searchStripe],
    ...geometryClips.map(([id, ...args]) => [id + '-2x', ...args]),
    ...mixedRepeats.map(([id, ...args]) => [id + '-2x', ...args]),
    ...calculatedPairs.map(([id, ...args]) => [id + '-2x', ...args]),
    ...roundedClips.map(([id, ...args]) => [id + '-2x', ...args]),
    ...windingClips.map(([id, ...args]) => [id + '-2x', ...args]),
    ...disclosure.map(([id, ...args]) => [id + '-2x', ...args]),
    ['double-square-2x', box('border:4px double black'), { x: 10, width: 80 }],
    ['double-radius-2x', box('border:5px double black;border-radius:8px'), { y: 11, height: 18 }],
    ['double-thin-2x', box('border:1.5px double black'), { x: 10, width: 80 }],
    ...identityFilters.map(([id, ...args]) => [id + '-2x', ...args]),
    ...additive.map(([id, ...args]) => [id + '-2x', ...args]),
    ...quoteRuns.map(([id, ...args]) => [id + '-2x', ...args]),
    ...repeatedPseudo.map(([id, ...args]) => [id + '-2x', ...args]),
    ...slotted.map(([id, ...args]) => [id + '-2x', ...args]),
    ...noBox.map(([id, ...args]) => [id + '-2x', ...args]),
    ...imageLayouts.map(([id, ...args]) => [id + '-2x', ...args]),
    ...repeatLayouts.map(([id, ...args]) => [id + '-2x', ...args]),
    ...maskFailures.map(([id, ...args]) => [id + '-2x', ...args]),
    ...layerOps.map(([id, ...args]) => [id + '-2x', ...args]),
    ...maskGeometry.map(([id, ...args]) => [id + '-2x', ...args]),
    ...maskLuminance.map(([id, ...args]) => [id + '-2x', ...args]),
    ['background-five-tiles', box(`background:${phaseImage(20, 24)} repeat`), {}],
    ['background-four-tiles', box(`background:${phaseImage(21, 24)} repeat`), {}],
    ...stripeBackgrounds.map(([id, ...args]) => [id + '-2x', ...args]),
    ...tilePhases.map(([id, ...args]) => [id + '-2x', ...args]),
    ...svgOverflow.map(([id, ...args]) => [id + '-2x', ...args]),
    ...zoomBoxes.map(([id, ...args]) => [id + '-2x', ...args]),
    [
        'dotted-fractional-2x',
        box('position:relative;left:2.25px;top:2.5px;width:60px;height:32px;border:1px dotted red'),
        {}
    ],
    ...fractionalBoxes.map(([id, ...args]) => [id + '-2x', ...args]),
    ...patternedBorders.map(([id, ...args]) => [id + '-2x', ...args]),
    ['fractional-image-2x', fractionalImage, {}],
    ['srcset-scale-down-2x', scaledCandidate, {}],
    ['srcset-none-2x', unscaledCandidate, {}],
    ['pixelated-canvas-shrink-2x', tinyCanvas, {}],
    ['pixelated-canvas-2x', pixelatedCanvas, {}],
    ['pixelated-canvas-fractional-2x', fractionalCanvas, {}],
    ['rotated-downsample-2x', rotatedDownsample, {}],
    ['thin-lines-downsample-2x', stripedImage, {}],
    ['image-anchor-contain-2x', anchoredImage('contain'), {}],
    ['image-anchor-cover-2x', anchoredImage('cover'), {}],
    ['video-poster-2x', poster, {}],
    ['marker-density', listImage(`image-set(${markerURL} 2x)`, 'outside', 'ltr'), {}],
    ['marker-bitmap-density', listImage(`image-set(${tileURL} 2x)`, 'outside', 'ltr'), {}],
    ['image-set-svg-background', box(`background:image-set(${markerURL} 2x) no-repeat`), {}],
    ['image-set-svg-mask', box(`background:blue;mask:image-set(${markerURL} 2x) no-repeat`), {}],
    ['marker-gradient-2x', listImage('linear-gradient(red,red)', 'outside', 'rtl'), {}],
    ['backdrop-transform-2x', onSplit(glass(offsetGlass)), {}, 0, onSplit(glass(offsetGlass, 'yellow'))],
    ['magnified-opacity-2x', magnifiedLayer, {}],
    ['translated-layer-2x', translatedLayer, {}],
    ['mask-transform-order-2x', layer(halfMask + 'transform-origin:0 0;translate:24px;scale:2'), {}],
    ['srcset-density', `<img style="display:block" srcset="${bandsSrc} 2x">`, {}],
    ['srcset-sizes', `<img style="display:block" srcset="${bandsSrc} 200w" sizes="100px">`, {}],
    ['image-set-centred', box(`background:${setURL} center no-repeat`), {}],
    ['image-set-repeat', box(`background:${setURL} repeat`), {}],
    ['image-set-mask', box(`background:blue;mask:${setURL} no-repeat`), {}],
    ['image-set-mask-repeat', box(`background:blue;mask:${setURL} repeat`), {}]
];

const samples = [
    ['thin-double-outline', thinDoubleOutline, {}],
    ['translate-min-x', layer('translate:min(40px, 50%) 10px'), {}],
    ['translate-max-y', layer('translate:20px max(6px, 50%)'), {}],
    ['translate-clamp-x', layer('translate:clamp(4px, 30%, 10px) 8px'), {}],
    ...typedImages,
    ...localLayers,
    [
        'collapsed-radial',
        ['red,blue', 'red,transparent', 'red 0%,lime 20%,blue 8px', 'red 0px,blue 8px']
            .map((stops) => box(`float:left;width:25px;background:repeating-radial-gradient(circle 0px,${stops})`))
            .join(''),
        {}
    ],
    [
        'collapsed-ellipse',
        [
            'background-image:radial-gradient(0px 10px,red,blue)',
            'background-image:repeating-radial-gradient(10px 0px,red,red)',
            'mask-image:radial-gradient(0px 10px,white,transparent)',
            'mask-image:radial-gradient(0px 10px,white,transparent);mask-mode:luminance'
        ]
            .map((layer) => box(`float:left;width:25px;background:lime;${layer}`))
            .join(''),
        {}
    ],
    ...['inline', 'inline-block', 'inline-flex', 'inline-grid'].map((display) => [
        'overflow-clip-' + display,
        `<div style="font:10px/40px sans-serif"><span style="display:${display};height:16px;vertical-align:top;overflow:clip"><i style="display:inline-block;vertical-align:top;width:84px;height:40px;background:blue"></i></span></div>`,
        {}
    ]),
    [
        'overflow-inline-outer',
        '<div style="height:24px;overflow:hidden;font:10px/40px sans-serif"><span style="overflow:hidden"><i style="display:inline-block;vertical-align:top;width:84px;height:40px;background:blue"></i></span></div>',
        {}
    ],
    ...fixedLayers,
    ['search-rim', searchField, searchStripe],
    ['details-closed', details(''), {}],
    ['details-open', details('open'), {}],
    ['details-closed-visible', '<style>details::details-content{content-visibility:visible}</style>' + details(''), {}],
    ...disclosure,
    // The offscreen surface of a filtered group must cover its transformed descendants.
    [
        'surface-child-scale',
        '<div style="filter:blur(0px)"><div style="width:20px;height:10px;background:red;transform-origin:0 0;transform:scale(2)"></div></div>',
        {}
    ],
    [
        'surface-child-translate',
        '<div style="width:20px;filter:blur(0px)"><div style="width:20px;height:10px;background:red;translate:40px 20px"></div></div>',
        {}
    ],
    [
        'surface-child-zoom',
        '<div style="width:20px;filter:blur(0px)"><div style="width:20px;height:10px;background:red;zoom:2"></div></div>',
        {}
    ],
    [
        'surface-ancestor-translate',
        '<div style="transform:translate(40px,20px)"><div style="width:20px;height:10px;background:red;filter:blur(0px)"></div></div>',
        {}
    ],
    [
        'surface-own-translate',
        '<div style="width:20px;height:10px;background:red;translate:40px 20px;filter:blur(0px)"></div>',
        {}
    ],
    [
        'surface-outline',
        '<div style="padding:10px"><div style="width:20px;filter:blur(0px)"><div style="width:20px;height:10px;background:red;outline:4px solid blue;outline-offset:4px"></div></div></div>',
        {}
    ],
    ...identityFilters,
    ...additive,
    ...quoteRuns,
    ...repeatedPseudo,
    ...slotted,
    ...noBox,
    ...imageLayouts,
    ['background-space-both', box(`background-image:${tileURL};background-size:28px 16px;background-repeat:space`), {}],
    [
        'background-space-gradient',
        box(
            'background-image:linear-gradient(red,red);background-size:30px 15px;background-position:7px 3px;background-repeat:space'
        ),
        { scale: 2 },
        // WebKit dithers a repeated solid gradient by one colour level
        1
    ],
    [
        'background-space-one-tile',
        box(
            `background-image:${tileURL};background-size:60px 15px;background-position:100% 0;background-repeat:space no-repeat`
        ),
        {}
    ],
    [
        'background-round-auto-height',
        box(`background-image:${tileURL};background-size:28px;background-repeat:round no-repeat`),
        {}
    ],
    [
        'mask-space-gradient',
        box('background:blue;mask-image:linear-gradient(black,black);mask-size:30px 15px;mask-repeat:space'),
        {}
    ],
    ...repeatLayouts,
    ...maskFailures,
    ...layerOps,
    ...maskGeometry,
    ...maskLuminance,
    ...stripeBackgrounds,
    ...tilePhases,
    ...svgOverflow,
    ...zoomBoxes,
    ...fractionalBoxes,
    // Test one edge at a time without antialiased corner joins.
    ...['groove', 'ridge', 'inset', 'outset'].flatMap((style) =>
        ['top', 'right', 'bottom', 'left'].map((side) => [
            `border-${style}-${side}`,
            box(`border-${side}:10px ${style} red`),
            {}
        ])
    ),
    ...patternedBorders,
    ...['checkbox', 'radio'].map((type) => [
        'custom-' + type,
        `<input type="${type}" checked style="display:block;margin:0;appearance:none;width:60px;height:30px;background:green;border:3px solid blue;box-sizing:border-box">`,
        {}
    ]),
    [
        'style-attribute',
        '<style>.panel{height:40px;background:green;transition:all 2s}.panel[style]{background:red}</style><div class="panel"></div>',
        {}
    ],
    [
        'style-literal',
        '<style>.panel{height:40px;background:red}.panel[style="color:blue"]{background:green}</style><div class="panel" style="color:blue"></div>',
        {}
    ],
    ['important-transition', layer('transition:transform 1s!important;transform:translateX(28px)'), {}],
    ['plain', split, {}],
    ...['opacity:.8', 'transform:translateX(0)', 'isolation:isolate', 'filter:brightness(1)'].map((effect) => [
        'static-z-' + effect.split(':')[0],
        box('position:relative;z-index:1;background:blue') +
            box(`margin-top:-40px;z-index:10;background:red;${effect}`),
        {}
    ]),
    [
        'static-grid-z',
        '<div style="display:grid">' +
            box('grid-area:1/1;z-index:1;background:blue') +
            box('grid-area:1/1;z-index:2;isolation:isolate;background:red') +
            '</div>',
        {}
    ],
    ['square-border', box('border:4px solid red'), {}],
    ['unequal-solid-border', box('border:1px solid red;border-width:3px 7px 4px 2px'), {}],
    ['unequal-alpha-border', onBlack(box('border:1px solid rgba(255,0,0,.5);border-width:1px 2px 3px 4px')), {}],
    ['thin-border', box('border:1px solid black'), {}],
    ['double-square', box('border:5px double black'), {}],
    ['double-even', box('border:4px double black'), {}],
    ['double-alpha', box('border:5px double rgba(0,0,0,.5);background:red'), {}],
    ['double-radius', box('border:7px double black;border-radius:12px'), { x: 15, width: 70 }],
    // Sample the entire thickness of opposite sides clear of the diagonal joins.
    ['inset-border', box('border:8px inset red'), { x: 20, width: 60 }],
    ['outset-border', box('border:8px outset black'), { y: 12, height: 16 }],
    ['groove-border', box('border:8px groove green'), { x: 20, width: 60 }],
    ['ridge-border', box('border:8px ridge #101010'), { y: 12, height: 16 }],
    ['single-band-groove', box('border:1px groove green'), {}],
    ['odd-bands-ridge', box('border:5px ridge green'), { x: 18, width: 56 }],
    ['default-rule', '<hr style="margin:0">', { x: 4, width: 92 }],
    ['default-relief', box('border:8px inset;color:red!important'), { x: 20, width: 60 }],
    ['explicit-relief', box('border:8px inset red;color:red!important'), { x: 20, width: 60 }],
    [
        'table-relief-currentcolor',
        '<table border><tr><td style="width:80px;height:24px"></td></tr></table>',
        { x: 20, width: 48 }
    ],
    [
        'table-relief-cell-collapse',
        '<table style="border-collapse:separate;border-spacing:0"><tbody style="border-collapse:collapse">' +
            '<tr><td style="width:80px;height:24px;padding:0;border:4px outset"></td></tr></tbody></table>',
        { x: 20, width: 48 }
    ],
    [
        'table-relief-anonymous',
        '<div style="display:table-cell;width:80px;height:24px;border-collapse:collapse;border:4px inset"></div>',
        { x: 20, width: 48 }
    ],
    ...['inset', 'outset', 'groove', 'ridge'].map((style) => [
        'table-relief-collapsed-' + style,
        '<table style="border-collapse:collapse"><tr><td style="width:80px;height:24px;padding:0;' +
            `color:#3870a8;border:4px ${style}"></td></tr></table>`,
        { x: 20, width: 48 }
    ]),
    [
        'table-separate-row',
        '<table style="border-collapse:separate"><tbody style="border:4px ridge blue;border-collapse:collapse">' +
            '<tr style="border:6px solid red"><td style="width:40px;height:24px;padding:0;background:#3870a8"></td>' +
            '<td style="width:40px;padding:0"></td></tr>' +
            '</tbody></table>',
        {}
    ],
    [
        'table-separate-column',
        '<table style="border-collapse:separate"><colgroup style="border:6px solid red;border-collapse:collapse">' +
            '<col style="border:4px solid blue;border-image:linear-gradient(red,green) 1"></colgroup>' +
            '<tr><td style="width:80px;height:24px;padding:0"></td></tr></table>',
        {}
    ],
    [
        'stylesheet-relief',
        '<style>.bevel{border:8px outset currentColor;color:green}</style>' +
            '<div class="bevel" style="height:40px;box-sizing:border-box"></div>',
        { x: 20, width: 60 }
    ],
    ['collapsed-content-radii', box('border-radius:4px;padding:6px 9px 7px 12px;background:red content-box'), {}],
    ['collapsed-padding-radii', box('border-radius:3px;border:6px solid transparent;background:red padding-box'), {}],
    ['translucent-border', onBlack(box('border:4px solid rgba(255,0,0,.5)')), {}],
    ...['hidden', 'clip'].map((overflow) => [
        'legend-overflow-' + overflow,
        '<fieldset style="width:80px;height:36px;box-sizing:border-box;margin:0;padding:0;border:4px solid blue;min-width:0;overflow:' +
            overflow +
            '">' +
            '<legend style="padding:0;width:24px;height:16px;background:lime"></legend>' +
            '<div style="width:90px;height:30px;background:red"></div></fieldset>',
        {}
    ]),
    [
        'legend-absolute',
        '<fieldset style="position:relative;width:80px;height:36px;box-sizing:border-box;margin:0;padding:0;border:4px solid blue;min-width:0">' +
            '<legend style="position:absolute;left:0;top:0;padding:0;width:24px;height:16px;background:lime"></legend></fieldset>',
        {}
    ],
    [
        'legend-hidden-first',
        '<fieldset style="width:80px;height:36px;box-sizing:border-box;margin:0;padding:0;border:4px solid blue;min-width:0;overflow:hidden">' +
            '<legend style="display:none"></legend><legend style="padding:0;width:24px;height:16px;background:lime"></legend></fieldset>',
        {}
    ],
    [
        'legend-gap',
        '<fieldset style="width:100px;height:40px;box-sizing:border-box;margin:0;padding:0;border:4px solid red;min-width:0"><legend style="margin-left:8px;width:20px;height:12px;padding:0"></legend></fieldset>',
        {}
    ],
    [
        'backdrop-crop',
        onSplit(glass(offsetGlass)),
        { x: 62, y: 10, width: 10, height: 6 },
        0,
        onSplit(glass(offsetGlass, 'yellow'))
    ],
    [
        'backdrop-transform',
        onSplit(layer(offsetGlass + ';background:none', glass())),
        {},
        0,
        onSplit(glass(offsetGlass, 'yellow'))
    ],
    ['backdrop-nested', innerGlass(), {}, 0, innerGlass('cyan')],
    ['backdrop-masked', maskedGlass(), {}, 0, maskedGlass('cyan')],
    ['backdrop-wide', onBlack(glass('width:10000px')), {}, 0, onBlack(glass('width:10000px', 'white'))],
    ['svg-opacity', onBlack(icon('opacity:.8 !important')), {}],
    ['svg-border', icon('border:4px solid blue'), {}],
    ['svg-border-box', icon('box-sizing:border-box;border:4px solid blue'), {}],
    [
        'svg-styled-box',
        '<style>.boxed-svg{display:block;width:48px;height:30px;box-sizing:border-box;border:4px solid blue}</style>' +
            '<svg class="boxed-svg" viewBox="0 0 40 30"><rect width="40" height="30" fill="red"/></svg>',
        {}
    ],
    ['svg-padded-corner', icon('padding:8px;border-radius:20px'), { x: 8, y: 8, width: 2, height: 2 }],
    [
        'img-padded-corner',
        image('red').replace('<img ', '<img style="display:block;padding:8px;border-radius:20px" '),
        { x: 8, y: 8, width: 2, height: 2 }
    ],
    ['svg-padding', icon('padding:2px 4px 3px 6px'), {}],
    ['svg-zoom', icon('zoom:1.5'), {}],
    [
        'svg-background',
        onBlack(
            '<svg width="40" height="30" style="display:block;background:rgba(0,0,255,.8)"><rect width="10" height="10" fill="red"/></svg>'
        ),
        {}
    ],
    ['svg-css-clip', icon('border:4px solid blue;clip-path:inset(5px)'), {}],
    ['svg-ancestor-zoom', '<div style="zoom:1.5">' + icon('') + '</div>', {}],
    [
        'svg-viewbox',
        '<svg viewBox="0 0 40 30" style="display:block;border:4px solid blue;width:48px;height:30px"><rect width="40" height="30" fill="red"/></svg>',
        {}
    ],
    ['svg-child-opacity', onBlack(icon('opacity:.8', 'opacity="0.5"')), {}],
    ['svg-filter', icon('filter:invert(1)'), {}],
    ['svg-filter-child', icon('filter:invert(1)', 'style="filter:invert(1)"'), {}],
    ['svg-alpha-mask', onBlack(icon('mask:linear-gradient(#000c,#000c)')), {}],
    [
        'svg-stylesheet-size',
        '<style>.sized {display:block;width:100px;height:40px;color:blue}.sized rect {fill:currentColor}</style>' +
            '<svg class="sized" viewBox="0 0 50 20"><rect x="5" y="2" width="40" height="16"/></svg>',
        {}
    ],
    [
        'svg-shape-mask',
        '<style>.masked-box {mask:linear-gradient(black,black) 10px 0 / 20px 40px no-repeat}</style>' +
            '<svg style="display:block;width:100px;height:40px"><rect class="masked-box" width="100" height="40" fill="red"/></svg>',
        {}
    ],
    ...['fixed', 'sticky', 'mix-blend-mode'].map((kind) => [
        'stacking-' + kind,
        layer(
            (kind === 'mix-blend-mode' ? 'mix-blend-mode:multiply' : 'position:' + kind) + ';top:0;left:0',
            layer('position:relative;z-index:5')
        ) + layer('position:absolute;top:0;left:0;z-index:1;background:blue'),
        {}
    ]),
    [
        'isolate-blend',
        layer('background:blue', layer('background:none;isolation:isolate', layer('mix-blend-mode:multiply'))),
        {}
    ],
    [
        'transform-blend',
        layer('background:blue', layer('background:none;transform:translateX(8px)', layer('mix-blend-mode:multiply'))),
        {}
    ],
    ['clip-opacity-group', onBlack(layer('opacity:.8;background:blue;clip-path:inset(0 0 0 8px)', layer(''))), {}],
    [
        'markerless-opacity-group',
        onBlack(layer('opacity:.8;background:blue;display:list-item;list-style:none', layer(''))),
        {}
    ],
    ['marker-image-outside', listImage(markerURL, 'outside', 'ltr'), {}],
    ['marker-image-inside', listImage(markerURL, 'inside', 'ltr'), {}],
    ['marker-image-rtl', listImage(markerURL, 'outside', 'rtl'), {}],
    ['marker-gradient', listImage('linear-gradient(red,red)', 'outside', 'ltr'), {}],
    ...['open', 'closed'].map((state) => [
        'marker-hidden-disclosure-' + state,
        '<style>li::marker{content:""}</style><li style="list-style:disclosure-' +
            state +
            ' inside;font:20px Arial">&nbsp;</li>',
        {}
    ]),
    ...['open', 'closed'].flatMap((state) =>
        [
            ['transparent', 'color:transparent'],
            ['literal', 'content:"AZ";color:red'],
            ['symbol', 'color:red']
        ].map(([name, rule]) => [
            'marker-color-' + state + '-' + name,
            '<style>li::marker{' +
                rule +
                '}</style><li style="list-style:disclosure-' +
                state +
                ' inside;font:20px Arial;color:blue">&nbsp;</li>',
            {}
        ])
    ),
    ...['li', 'ul', 'ol'].map((owner) => {
        const item = '<li style="list-style:outside disclosure-closed;font:20px Arial">&nbsp;</li>';
        const list = owner === 'li' ? item : '<' + owner + ' style="margin:0;padding:0">' + item + '</' + owner + '>';
        return ['marker-placement-' + owner, '<div style="padding-left:40px">' + list + '</div>', {}];
    }),
    ['marker-gradient-rtl', listImage('linear-gradient(red,red)', 'outside', 'rtl'), {}],
    ['marker-gradient-inside', listImage('linear-gradient(red,red)', 'inside', 'ltr'), {}],
    ['marker-ink-outside-group', onBlack(listImage(markerURL, 'outside', 'ltr', 'opacity:.8')), {}],
    ...['disc', 'decimal', markerURL].map((marker, index) => [
        'marker-opacity-group-' + index,
        onBlack(layer(`opacity:.8;background:blue;display:list-item;list-style:${marker}`, layer(''))),
        {}
    ]),
    [
        'transformed-clip-opacity',
        onBlack(layer('opacity:.8;transform:translateX(32px);clip-path:inset(0 8px 0 0)', layer('background:blue'))),
        {}
    ],
    [
        'overflow-fixed',
        '<div style="position:relative;width:50px;height:20px;overflow:hidden;background:blue"><div style="position:fixed;left:25px;top:10px;width:50px;height:20px;background:red"></div></div>',
        {}
    ],
    [
        'overflow-absolute-translated',
        '<div style="transform:translate(10px,10px);width:50px;height:20px;overflow:hidden;background:blue"><div style="position:absolute;left:25px;top:10px;width:50px;height:20px;background:red"></div></div>',
        {}
    ],
    [
        'overflow-absolute-transform',
        layer('width:10px;height:10px;overflow:hidden;transform:translateX(20px)', layer('position:absolute')),
        {}
    ],
    [
        'overflow-fixed-transform',
        layer('width:10px;height:10px;overflow:hidden;transform:translateX(20px)', layer('position:fixed')),
        {}
    ],
    ...['absolute', 'fixed'].flatMap((position) =>
        ['transform', 'opacity', 'opacity, filter'].map((hint) => [
            'overflow-' + position + '-will-change-' + hint.replace(', ', '-'),
            layer(
                'overflow:hidden;will-change:' + hint,
                layer('position:' + position + ';left:10px;top:8px;background:blue')
            ),
            {}
        ])
    ),
    ...['absolute', 'fixed'].flatMap((position) =>
        [
            'perspective:400px',
            'transform-style:preserve-3d',
            'transform-style:flat',
            'will-change:transform-style',
            'container-type:inline-size',
            'container-type:size',
            'contain:size',
            'filter:blur(0px)'
        ].map((rule) => [
            'overflow-context-' + position + '-' + rule.replace(/[^a-z0-9-]+/g, '-'),
            layer('overflow:hidden;' + rule, layer('position:' + position + ';left:10px;top:8px;background:blue')),
            {}
        ])
    ),
    ['overflow-outer-shadow', layer('overflow:hidden;box-shadow:12px 0 0 blue'), {}],
    ...['translateX(44px)', 'translate(20px,4px) scale(2,1)', 'translate(52px,24px) rotate(180deg)'].map(
        (transform, i) => [
            'transformed-layer-shadow-' + i,
            onBlack(layer('opacity:.8;box-shadow:12px 0 0 blue;transform-origin:0 0;transform:' + transform)),
            {}
        ]
    ),
    ['outline-dotted-inset', box('width:84px;background:#3468aa;outline:2px dotted #c34;outline-offset:-8px'), {}],
    [
        'outline-dashed',
        box('width:84px;position:relative;top:7px;left:8px;background:#3468aa;outline:4px dashed #c34'),
        {}
    ],
    ...[-2, -10, -20, -40, -45].map((distance) => [
        'outline-negative-' + -distance,
        box('background:blue;outline:4px solid red;outline-offset:' + distance + 'px'),
        {}
    ]),
    [
        'outline-over-block',
        '<article style="outline:4px solid red;outline-offset:-6px">' + box('background:blue') + '</article>',
        {}
    ],
    [
        'outline-under-positioned',
        '<article style="outline:4px solid red;outline-offset:-6px">' +
            box('position:relative;background:blue') +
            '</article>',
        {}
    ],
    ['overflow-outline', layer('overflow:hidden;outline:4px solid blue'), {}],
    ['filter-invert', layer('transform:translateX(28px);filter:invert(1)'), {}],
    ['magnified-opacity', magnifiedLayer, {}],
    ['text-clip-empty', box('background:red;background-clip:text;color:transparent'), {}],
    [
        'text-clip-positioned',
        layer('background-clip:text;color:transparent', '<span style="position:absolute">outside</span>'),
        {}
    ],
    // For an empty text mask the opaque lower layer is the entire output.
    // Firefox accepts the clip list but paints the top layer over the box.
    [
        'text-clip-mixed-box',
        box('background:linear-gradient(red,red),linear-gradient(blue,blue);background-clip:text,border-box'),
        {},
        0,
        box('background:blue')
    ],
    [
        'text-clip-mixed-top',
        box('background:linear-gradient(red,red),linear-gradient(blue,blue);background-clip:border-box,text'),
        {}
    ],
    ['magnified-crop', magnifiedLayer, { x: 14, y: 8, width: 12, height: 8, scale: 2 }],
    // WebKit interpolates the edge of a scaled CSS filter bitmap. Compare
    // the exact shadow geometry with its native full-resolution equivalent.
    [
        'scaled-filter-shadow',
        layer('transform-origin:0 0;transform:scale(2);filter:drop-shadow(12px 0 blue)'),
        {},
        0,
        layer('width:40px;height:32px;filter:drop-shadow(24px 0 blue)')
    ],
    [
        'rotated-filter-shadow',
        layer('transform-origin:0 0;transform:translate(60px,20px) rotate(180deg);filter:drop-shadow(12px 0 blue)'),
        {}
    ],
    ['filter-ordered', layer('filter:brightness(0) invert(1) contrast(2)'), {}],
    ['filter-shadow-chain', layer('filter:drop-shadow(20px 0 blue) drop-shadow(40px 0 green)'), {}],
    ['filter-shadow-invert', layer('filter:drop-shadow(20px 0 blue) invert(1)'), {}],
    ['filter-invert-shadow', layer('filter:invert(1) drop-shadow(20px 0 blue)'), {}],
    ['translated-layer', translatedLayer, {}],
    ['translated-layer-crop', translatedLayer, { x: 44, y: 12, width: 12, height: 8, scale: 2 }],
    ['translated-parent', onBlack('<div style="transform:translateX(40px)">' + layer('opacity:.8') + '</div>'), {}],
    [
        'translated-descendant',
        onBlack(layer('width:5px;height:5px;opacity:.8;background:none', layer('transform:translateX(40px)'))),
        {}
    ],
    [
        'visible-overflow-descendant',
        onBlack(
            layer(
                'width:5px;height:5px;opacity:.8;background:none',
                '<div style="visibility:hidden">' + layer('visibility:visible;margin-left:40px') + '</div>'
            )
        ),
        {}
    ],
    ['mask-transform-order', layer(halfMask + 'transform-origin:0 0;translate:24px;scale:2'), {}],
    ['mask-and-opacity', onBlack(layer(halfMask + 'opacity:.8')), {}],
    ['filtered-mask-and-opacity', onBlack(layer(halfMask + 'opacity:.8;filter:invert(1)')), {}],
    [
        'nested-mask-opacity',
        layer(halfMask + 'width:48px;background:black', layer('transform:translateX(12px);opacity:.8;background:blue')),
        {}
    ],
    [
        'outline-opacity',
        onBlack(layer('position:relative;left:12px;top:10px;opacity:.8;outline:4px solid blue;outline-offset:2px')),
        {}
    ],
    ['object-fit-scale-down', fittedImage('scale-down', 'center'), {}],
    ['rotated-downsample', rotatedDownsample, {}],
    ['thin-lines-downsample', stripedImage, {}],
    ['srcset-scale-down', scaledCandidate, {}],
    ['srcset-none', unscaledCandidate, {}],
    ['pixelated-canvas-shrink', tinyCanvas, {}],
    ['image-anchor-fill', anchoredImage('fill'), {}],
    ['image-anchor-cover', anchoredImage('cover'), {}],
    [
        'fractional-image-border',
        `<img src="${bandsSrc}" style="display:block;position:relative;top:2.5px;left:3.5px;width:40px;height:20px;border:1px solid lime;image-rendering:pixelated">`,
        {}
    ],
    ['fractional-image', fractionalImage, {}],
    ['pixelated-canvas', pixelatedCanvas, {}],
    ['video-poster', poster, {}],
    [
        'video-placeholder',
        '<style>video{display:block;background:blue;padding:5px;border:3px solid lime;width:84px;height:24px}</style><video></video>',
        {}
    ],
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
    [
        'deleted-style-rule',
        '<style>#box { background: red !important }</style><div id="box" style="height:40px;background:blue"></div>',
        {}
    ],
    [
        'multi-keywords',
        box(
            'background:red;contain:layout paint;font-style:oblique 15deg;font-variant-ligatures:no-common-ligatures discretionary-ligatures;white-space:break-spaces nowrap;text-transform:uppercase full-width;text-overflow:clip ellipsis'
        ),
        {}
    ],
    ['clip-calc', box('background:blue;clip-path:inset(0 calc(50% - 10px) 0 0)'), {}],
    ['clip-calc-signed', box('background:blue;clip-path:inset(0 calc(-25% + 48px) 0 0)'), {}],
    ['size-calc-signed', box('background:linear-gradient(blue,blue) 0 0 / calc(-25% + 48px) 20px no-repeat'), {}],
    [
        'absolute-clip',
        box('position:absolute;left:4px;top:0;width:90px;background:red;clip:rect(5px,50px,auto,8px)'),
        {}
    ],
    ['fixed-clip', box('position:fixed;left:0;top:0;width:100px;background:red;clip:rect(auto 35px 26px auto)'), {}],
    ['relative-ignores-clip', box('position:relative;background:red;clip:rect(5px,50px,auto,8px)'), {}],
    [
        'intersect-clips',
        box(
            'position:absolute;width:100px;background:red;clip:rect(5px,50px,auto,8px);clip-path:inset(1px 2px 10px 20px)'
        ),
        {}
    ],
    [
        'group-clip',
        onBlack(layer('position:absolute;opacity:.8;background:blue;clip:rect(3px,12px,auto,auto)', layer(''))),
        {}
    ],
    [
        'clip-calc-polygon',
        box('background:blue;clip-path:polygon(0 0,calc(50% - 10px) 0,calc(50% - 10px) 100%,0 100%)'),
        {}
    ],
    ...windingClips,
    [
        'translate-calc',
        '<div style="translate:20px calc(50% - 10px)">' + box('height:20px;background:red') + '</div>',
        {}
    ],
    ['radius-calc-negative', box('border-radius:calc(10% - 20px);background:red'), {}],
    ...mixedRepeats,
    ...calculatedPairs,
    ...roundedClips,
    [
        'clip-evenodd-polygon',
        box(
            'background:blue;clip-path:polygon(evenodd,0 0,80px 0,80px 40px,0 40px,0 0,20px 10px,60px 10px,60px 30px,20px 30px,20px 10px)'
        ),
        {}
    ],
    ['clip-evenodd-path', box("background:blue;clip-path:path(evenodd,'M0 0H80V40H0ZM20 10H60V30H20Z')"), {}],
    ...geometryClips,
    ...radialClips,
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
    [
        'iframe-color-owner',
        `<iframe style="display:block;border:0;width:100px;height:40px;background:rgba(16,80,230,.5)" srcdoc="<!doctype html><style>body{margin:0;height:24px}</style><body><div style='background:lime;width:24px;height:12px'></div>"></iframe>`,
        {}
    ],
    [
        'iframe-color-body',
        `<iframe style="display:block;border:0;width:100px;height:40px;background:blue" srcdoc="<!doctype html><style>body{margin:0;height:24px}body{background:rgba(255,0,0,.5)}</style><body><div style='background:lime;width:24px;height:12px'></div>"></iframe>`,
        {}
    ],
    [
        'iframe-color-html',
        `<iframe style="display:block;border:0;width:100px;height:40px;background:blue" srcdoc="<!doctype html><style>body{margin:0;height:24px}html{background:rgba(255,0,0,.5)}</style><body><div style='background:lime;width:24px;height:12px'></div>"></iframe>`,
        {}
    ],
    [
        'iframe-color-both',
        `<iframe style="display:block;border:0;width:100px;height:40px;background:blue" srcdoc="<!doctype html><style>body{margin:0;height:24px}html{background:rgba(255,0,0,.5)}body{background:rgba(0,255,0,.5)}</style><body><div style='background:lime;width:24px;height:12px'></div>"></iframe>`,
        {}
    ],
    [
        'iframe-color-contain',
        `<iframe style="display:block;border:0;width:100px;height:40px;background:blue" srcdoc="<!doctype html><style>body{margin:0;height:24px}body{contain:layout;background:rgba(255,0,0,.5)}</style><body><div style='background:lime;width:24px;height:12px'></div>"></iframe>`,
        {}
    ],
    [
        'iframe-color-inline-size',
        `<iframe style="display:block;border:0;width:100px;height:40px;background:blue" srcdoc="<!doctype html><style>body{margin:0;height:24px}body{container-type:inline-size;background:rgba(255,0,0,.5)}</style><body><div style='background:lime;width:24px;height:12px'></div>"></iframe>`,
        {}
    ],
    [
        'iframe-color-root-image',
        `<iframe style="display:block;border:0;width:100px;height:40px;background:blue" srcdoc="<!doctype html><style>body{margin:0;height:24px}html{background-image:linear-gradient(transparent,transparent)}body{background:rgba(255,0,0,.5)}</style><body><div style='background:lime;width:24px;height:12px'></div>"></iframe>`,
        {}
    ],
    ['iframe-attrs', frame('width="100" height="40"'), {}],
    ['iframe-css', frame(''), {}],
    ['iframe-css-foreign', frame(''), { foreignObjectRendering: true }],
    [
        'iframe-tint-foreign',
        `<iframe style="display:block;width:100px;height:40px;border:0;background:#1383ea" srcdoc="<!doctype html><style>html{opacity:.17;background:#357}body{margin:0;background:#d342bd;width:58px;height:32px}</style><div style='background:#808080;width:32px;height:16px'></div>"></iframe>`,
        { foreignObjectRendering: true }
    ],
    [
        'iframe-opacity-foreign',
        `<iframe style="display:block;width:96px;height:36px;border:2px solid red;background:blue" srcdoc="<!doctype html><style>html{opacity:.5;background:red}body{margin:0}</style><div style='background:lime;width:32px;height:16px'></div>"></iframe>`,
        { foreignObjectRendering: true }
    ],
    [
        'iframe-color-foreign',
        `<iframe style="display:block;width:100px;height:40px;border:0;background:blue" srcdoc="<!doctype html><style>body{margin:0;height:24px;background:rgba(255,0,0,.5)}</style><body><div style='background:lime;width:24px;height:12px'></div>"></iframe>`,
        { foreignObjectRendering: true }
    ],
    [
        'iframe-layout-foreign',
        `<style>iframe{display:block;width:84px;height:24px;padding:4px;border:4px solid blue}</style><iframe srcdoc="<!doctype html><style>body{margin:0}@media(max-width:90px){div::before{content:'';display:block;height:20px;background:lime}}</style><div></div>"></iframe>`,
        { foreignObjectRendering: true }
    ],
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
    [
        'skip-contents',
        '<div style="box-sizing:border-box;width:100px;height:40px;border:4px solid blue;background:lime;content-visibility:hidden">' +
            '<div style="visibility:visible;position:relative;z-index:1">' +
            split +
            '</div></div>',
        {}
    ],
    [
        'skip-auto-overflow',
        '<section style="margin-left:12px;width:60px;height:32px;background:blue;content-visibility:auto">' +
            '<div style="width:90px;height:12px;background:lime"></div></section>',
        { foreignObjectRendering: true }
    ],
    [
        'skip-auto-containing-block',
        '<section style="margin-left:12px;width:60px;height:32px;background:blue;content-visibility:auto;contain:inline-size">' +
            '<div style="position:absolute;bottom:0;right:0;width:25px;height:12px;background:lime"></div></section>',
        { foreignObjectRendering: true }
    ],
    [
        'skip-auto-shadow',
        component(red, '').replace('display:block', 'content-visibility:auto;display:block'),
        { foreignObjectRendering: true }
    ],
    [
        'skip-auto-natural',
        '<section style="background:blue;content-visibility:auto"><div style="width:28px;height:16px;background:lime"></div></section>' +
            '<aside style="height:10px;background:red"></aside>',
        {}
    ],
    [
        'skip-auto-wrapper',
        '<section style="padding:3px;background:blue"><div style="content-visibility:auto;contain-intrinsic-size:10px">' +
            '<div style="width:28px;height:16px;background:lime"></div></div></section>',
        {}
    ],
    [
        'skip-auto-flex',
        '<section style="display:flex;align-items:center;background:blue"><div style="content-visibility:auto;width:70px;background:red">' +
            '<div style="width:28px;height:24px;background:lime"></div></div><div style="width:12px;height:8px;background:lime"></div></section>',
        {}
    ],
    ...['paint', 'content', 'strict', 'inline-size paint', 'layout', 'style'].map((contain) => [
        'contain-clip-' + contain.replace(' ', '-'),
        '<section style="width:60px;height:28px;border:3px solid blue;padding:2px;contain:' +
            contain +
            '">' +
            '<div style="width:90px;height:36px;background:lime"></div></section>',
        {}
    ]),
    [
        'contain-clip-absolute',
        '<section style="margin-left:8px;width:60px;height:28px;background:blue;contain:paint">' +
            '<div style="position:absolute;left:22px;top:10px;width:72px;height:30px;background:lime"></div></section>',
        {}
    ],
    [
        'contain-clip-auto',
        '<section style="margin-left:8px;width:60px;height:28px;background:blue;content-visibility:auto">' +
            '<div style="width:90px;height:36px;background:lime"></div></section>',
        {}
    ],
    [
        'contain-clip-layout-overflow',
        '<section style="margin-left:8px;width:60px;height:28px;background:blue;contain:layout">' +
            '<div style="position:absolute;left:22px;top:10px;width:72px;height:30px;background:lime"></div></section>',
        {}
    ],
    ...['clip visible', 'visible clip'].flatMap((overflow, index) =>
        [
            '',
            'border:2px solid blue;padding:2px;',
            'position:relative;transform:translate(4px,2px);',
            'opacity:0.5;',
            'contain:layout;',
            'contain:paint;'
        ].map((extra, i) => [
            'clip-axis-' + index + '-' + i,
            '<div style="width:44px;height:14px;background:#246;overflow:' +
                overflow +
                ';' +
                extra +
                '"><div style="width:78px;height:32px;background:lime"></div></div>',
            {}
        ])
    ),
    ...['clip visible', 'visible clip'].flatMap((overflow, index) =>
        ['opacity:.8;', 'filter:opacity(.8);'].map((group, i) => [
            'clip-axis-contained-' + index + '-' + i,
            '<div style="height:40px;background:black"><div style="width:42px;height:14px;background:blue;border:3px solid blue;overflow:' +
                overflow +
                ';contain:paint;' +
                group +
                '"><div style="width:76px;height:32px;background:red"></div></div></div>',
            {}
        ])
    ),
    ['skip-text', '<div style="content-visibility:hidden;width:100px;height:40px;background:blue">secret</div>', {}],
    ['skip-contents-boxless', contents('content-visibility:hidden'), {}],
    [
        'skip-contents-shadow',
        component(red, '').replace('display:block', 'content-visibility:hidden;background:lime;display:block'),
        {}
    ],
    [
        'skip-image',
        '<img style="content-visibility:hidden;width:100px;height:40px;background:blue" src="' + bandsSrc + '">',
        {}
    ],
    [
        'skip-control',
        '<input style="box-sizing:border-box;appearance:none;border:none;background:blue;width:100px;height:40px;content-visibility:hidden" value="secret">',
        {}
    ],
    ['skip-frame', frame('').replace('display:block', 'display:block;content-visibility:hidden;background:blue'), {}],
    [
        'skip-marker',
        '<ol style="margin:0;padding:0"><li style="background:blue;list-style:inside decimal;width:100px;height:40px;content-visibility:hidden">secret</li></ol>',
        {}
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

// Values are maximum differences on a single 8-bit colour channel at any
// pixel. Keep alpha exact and use 0 for every other case in this suite.
const gradientSample = ([id, gradient, tolerance]) => [id, box(`background:${gradient}`), {}, tolerance];

// Short gradients can have visibly quantized native colour ramps. An odd
// sampling factor preserves the exact centre of every original pixel.
const gradientScale = 7;
const denseControls = [[`search-shadow-${gradientScale}x`, searchField, searchStripe]];
const legacyGradients = [
    ['legacy-linear-points', '-webkit-gradient(linear,10 8,88 35,from(red),to(blue),color-stop(40%,lime))', 4],
    ['legacy-linear-down', '-webkit-gradient(linear,0% 0,0% 100%,from(red),color-stop(.3,black),to(blue))', 4],
    ['legacy-radial-circles', '-webkit-gradient(radial,45 18,5,52 20,30,from(red),to(blue),color-stop(65%,lime))', 4],
    ['prefixed-angle', '-webkit-linear-gradient(35deg,red,blue)', 4],
    ['prefixed-corner', '-webkit-linear-gradient(left top,red,blue)', 4],
    ['prefixed-first-stop', '-webkit-radial-gradient(red 0%,lime 30%,blue)', 4],
    ['prefixed-position', '-webkit-radial-gradient(top right,red 0%,lime 30%,blue)', 4],
    ['prefixed-shape', '-webkit-radial-gradient(circle contain,red,blue)', 4]
].map(gradientSample);

const gradients = [
    ['aligned-linear', 'linear-gradient(90deg,#332277,#ffcc00)', 1],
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
    ['radial-repeat-ellipse', 'repeating-radial-gradient(ellipse 50px 10px at 50% 0%,black,white 50%,black)', 4],
    ['radial-extended', 'radial-gradient(circle 30px,red 0px,blue 60px)', 5],
    ['repeat-offset', 'repeating-linear-gradient(90deg,red 5px 15px,blue 15px 25px)', 2],
    ['repeat-negative', 'repeating-linear-gradient(90deg,red -5px 15px,blue 15px 25px)', 2],
    ['repeat-partial', 'repeating-linear-gradient(90deg,red,blue 30%)', 7]
].map(gradientSample);

// These cases need the same per-scale diagnostics, timeout labels and
// native comparisons as the shared cases. Keep them in fixture order.
function engineSamples(engine, deviceScaleFactor) {
    const fixtures = [];
    for (const [shape, attrs, size] of [
        ['natural', 'viewBox="0 0 8 8"', 'auto'],
        ['fixed', 'width="8" height="8" viewBox="0 0 8 8"', '100% 100%'],
        ['single-axis', 'width="8" viewBox="0 0 8 8"', '100% 100%']
    ]) {
        const mask = encodeURIComponent(
            `<svg xmlns="http://www.w3.org/2000/svg" ${attrs}><rect width="100%" height="100%" fill="white"/></svg>`
        );
        fixtures.push([
            'mask-svg-fit-' + shape,
            box(`background:blue;mask:url(data:image/svg+xml,${mask}) center/${size} no-repeat`),
            {}
        ]);
    }
    if (engine === 'chromium') {
        fixtures.push([
            'blink-zoom-image',
            `<img src="${bandsSrc}" style="display:block;position:relative;zoom:2;left:3.5px;top:1.5px;width:40px;height:16px;image-rendering:pixelated">`,
            {}
        ]);
        fixtures.push([
            'blink-zoom-size',
            `<img src="${bandsSrc}" style="display:block;position:relative;zoom:2;left:3.5px;top:1.5px;width:40.5px;height:16.5px;image-rendering:pixelated">`,
            {}
        ]);
        // A fractional SVG period can use a different bitmap grid from
        // the CSS repeat interval. Check both axes at each device scale.
        for (const [axis, stripes, tile] of [
            ['x', 'x="25%" width="50%" height="100%"', '3.5px 40px'],
            ['y', 'width="100%" height="50%"', '100px 3.5px']
        ]) {
            const svg = encodeURIComponent(
                '<svg xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="blue"/>' +
                    `<rect ${stripes} fill="lime"/></svg>`
            );
            fixtures.push([
                'blink-svg-repeat-' + axis,
                box(`background:red url(data:image/svg+xml,${svg}) 0 0/${tile} repeat-${axis}`),
                {}
            ]);
        }
        // An off-axis transform or a composited sibling must not force all
        // scaled glyphs onto the same antialiasing path.
        for (const [name, transform, sibling] of [
            ['plain', 'scale:1.27', ''],
            ['filter', 'scale:1.27', 'filter:opacity(1)'],
            ['mirror', 'transform:scale(-1,1)', 'mask-image:linear-gradient(black,black)'],
            ['own', 'scale:1.27', 'filter:opacity(1);will-change:transform'],
            ['shift', 'transform:translate(2px,1px) scale(1.27)', 'filter:opacity(1)']
        ]) {
            fixtures.push([
                'blink-ink-' + name,
                `<div style="position:relative;left:18px;top:4px;width:56px;height:32px;font:16px/19px Arial;${transform}">` +
                    '<span>Abc 27</span></div>' +
                    `<aside style="position:absolute;top:8px;left:90px;width:8px;height:8px;background:black;${sibling}"></aside>`,
                {}
            ]);
        }
        // An ancestor can isolate or completely clip the filter.
        for (const [name, boundary] of [
            ['composited', 'will-change:opacity'],
            ['clipped', 'width:0;height:0;overflow:hidden'],
            ['identity', 'transform:translateZ(0)']
        ]) {
            fixtures.push([
                'blink-ink-' + name,
                '<div style="position:relative;left:18px;top:4px;width:56px;height:32px;font:16px/19px Arial;scale:1.27">Abc 27</div>' +
                    `<aside style="position:absolute;top:8px;left:90px;${boundary}">` +
                    '<div style="width:8px;height:8px;background:black;filter:opacity(1)"></div></aside>',
                {}
            ]);
        }
        // A clipped sprite keeps its fractional offset into the bitmap.
        for (const [name, box, position] of [
            ['sprite', 'width:100px;height:40px', '-4.5px -2px/200px 80px'],
            ['cover', 'width:88.5px;height:33.5px', '30% 60%/cover'],
            ['contain', 'width:88.5px;height:33.5px', '50% 50%/contain']
        ]) {
            fixtures.push([
                'blink-bitmap-' + name,
                `<div style="${box};background:url(${bandsSrc}) ${position} no-repeat"></div>`,
                {}
            ]);
        }
    }
    if (engine === 'firefox') {
        // The bitmap shrinks on both axes only after the transform.
        const reduced = 'transform-origin:0 0;scale:.5;width:200px;height:80px';
        for (const [name, html] of [
            ['image', `<img style="display:block;${reduced}" src="${stripeSrc}">`],
            ['background', `<div style="${reduced};background:url(${stripeSrc}) 0 0 / 100% 100% no-repeat"></div>`],
            [
                'turned',
                `<img style="display:block;transform-origin:0 0;transform:translateX(100px) rotate(90deg);width:30px;height:60px" src="${stripeSrc}">`
            ]
        ])
            fixtures.push(['gecko-projected-' + name, html, {}]);
        // Unsupported quality hints must keep the high-quality
        // resizer available for reduced images and backgrounds.
        for (const [name, html] of [['image', stripedImage], ...stripeBackgrounds])
            fixtures.push(['gecko-quality-' + name, html, { imageSmoothingQuality: 'high' }]);
        // Clip and sample use the translated device grid. The small
        // source exercises magnification and a non-centred anchor.
        const shifted =
            'display:block;position:absolute;left:12.25px;top:2.625px;width:55.75px;height:33.625px;translate:.5px .25px';
        for (const [fit, src, position] of [
            ['cover', stripeSrc, 'center'],
            ['contain', 'data:image/png;base64,' + PNG.sync.write(markerBands).toString('base64'), '82% 40%']
        ])
            fixtures.push([
                'gecko-shifted-' + fit,
                `<img src="${src}" style="${shifted};object-fit:${fit};object-position:${position}">`,
                {}
            ]);
        // Contain absorbs a subpixel remainder on either axis.
        for (const [side, size, repeat] of [
            ['bottom', 'width:98px;height:40px', 'no-repeat'],
            ['right', 'width:100px;height:39.75px', 'no-repeat'],
            ['repeat', 'width:98px;height:40px', 'repeat']
        ])
            fixtures.push([
                'gecko-contain-' + side,
                `<div style="${size};background:url(${stripeSrc}) center / contain ${repeat}"></div>`,
                {}
            ]);
        // Centering an odd source moves the sampling origin without
        // changing coverage of the final row and column.
        fixtures.push([
            'gecko-magnified-contain',
            `<div style="width:40px;height:40px;background:${phaseImage(15, 15)} center / contain"></div>`,
            {}
        ]);

        // Adjacent tiles share a sample at the seam. The fitted axis
        // fills the box, while the other axis keeps the source phase.
        fixtures.push([
            'gecko-repeated-contain',
            `<div style="width:60px;height:40px;background:${phaseImage(15, 15)} center / contain repeat"></div>`,
            {}
        ]);

        // The default repeat does not expose a neighbouring tile.
        // Compare both keyword and percentage sizing to the native grid.
        for (const [label, size] of [
            ['cover', 'cover'],
            ['percent', '100% 100%']
        ]) {
            fixtures.push([
                `gecko-exact-tile-${label}`,
                `<div style="width:40px;height:40px;background:${phaseImage(15, 15)} center / ${size}"></div>`,
                {}
            ]);
        }

        // Keep the width at five physical pixels to exercise a 3:1
        // horizontal reduction combined with vertical magnification.
        fixtures.push([
            'gecko-reduced-axis',
            `<div style="width:${5 / deviceScaleFactor}px;height:30px;background:${phaseImage(15, 15)} center / 100% 100% no-repeat"></div>`,
            {}
        ]);

        // Gecko can still interpolate a bitmap reduced on both axes
        // when drawImage is used with smoothing disabled.
        const pixels = `<div style="width:98px;height:40px;image-rendering:pixelated;background:url(${stripeSrc}) center / contain no-repeat"></div>`;
        fixtures.push(['gecko-pixelated-background', pixels, {}]);
        fixtures.push([
            'gecko-nearest-background',
            pixels.replace('image-rendering:pixelated;', ''),
            { imageSmoothing: false },
            undefined,
            pixels
        ]);

        // Shrinking a repeated texture through an intermediate drawImage
        // can interpolate even when both contexts disable smoothing.
        const repeated = (size) =>
            `<div style="width:100px;height:40px;image-rendering:pixelated;background:url(${stripeSrc}) -24px -12px / ${size} repeat"></div>`;
        fixtures.push(['gecko-pixelated-repeat', repeated('100px 40px'), {}]);
        const tiles = repeated('80px 32px');
        fixtures.push([
            'gecko-nearest-repeat',
            tiles.replace('image-rendering:pixelated;', ''),
            { imageSmoothing: false },
            undefined,
            tiles
        ]);

        // The centre of an odd number of texels is a fractional origin.
        const anchored = box(`image-rendering:pixelated;background:${phaseImage(75, 75)} center / 30px 22px repeat`);
        fixtures.push(['gecko-pixelated-repeat-center', anchored, {}]);
        fixtures.push([
            'gecko-nearest-repeat-center',
            anchored.replace('image-rendering:pixelated;', ''),
            { imageSmoothing: false },
            undefined,
            anchored
        ]);

        // In a dense grid a one-device-pixel phase error repeats across
        // the entire box. These two integer periods use different samplers.
        const dense = new PNG({ width: 75, height: 75 });
        for (let i = 0; i < 75 * 75; i++) dense.data.writeUInt32BE(i % 3 ? 0x0033ccff : 0xf03300ff, i * 4);
        const src = `url(data:image/png;base64,${PNG.sync.write(dense).toString('base64')})`;
        for (const [id, tile] of [
            ['wide', '25% 75% / 3px 1px'],
            ['square', 'center / 2px 2px']
        ]) {
            const css = `width:48px;height:36px;image-rendering:pixelated;background:${src} ${tile} repeat`;
            fixtures.push(['gecko-dense-repeat-' + id, box(css), {}]);
        }

        // A one-pixel direction cannot expose a different neighbour.
        // The larger paired periods exercise native source-grid ties.
        // Distinct colours on both axes expose a duplicated neighbour.
        const source = new PNG({ width: 64, height: 64 });
        for (let y = 0; y < 64; y++) {
            for (let x = 0; x < 64; x++) {
                source.data.set(
                    [(x * 43 + y * 163) & 255, (x * 209 + y * 7) & 255, (x * y) & 255, 255],
                    4 * (y * 64 + x)
                );
            }
        }
        const tile = `url(data:image/png;base64,${PNG.sync.write(source).toString('base64')})`;
        for (const [name, w, h, position] of [
            ['center-x', 1, 2, 'center'],
            ['center-y', 2, 1, 'center'],
            ['other-x', 1, 4, '50% 25%'],
            ['other-y', 4, 1, '75% 50%'],
            ['paired-square', 2, 2, '25% 75%'],
            ['paired-tall', 2, 4, '25% 50%'],
            ['paired-wide', 4, 2, '50% 75%']
        ]) {
            const size = `${w / deviceScaleFactor}px ${h / deviceScaleFactor}px`;
            fixtures.push([
                'gecko-thin-repeat-' + name,
                `<div style="width:100px;height:40px;image-rendering:pixelated;background:${tile} ${position} / ${size} repeat"></div>`,
                {}
            ]);
        }

        // Rounding can resolve to a repeating grid after sizing.
        fixtures.push([
            'gecko-dense-repeat-round',
            box(`width:56px;height:42px;image-rendering:pixelated;background:${src} 0 0 / 40px 24px round`),
            {}
        ]);

        // Clipped backgrounds keep their sample phase, including
        // fractional offsets that a local grid would discard.
        for (const [name, css, src, position] of [
            ['mirror', 'width:99px;height:40px;scale:-1 1', bandsSrc, '25% 0 / 100px 40px'],
            [
                'turn',
                'width:40px;height:99px;transform-origin:0 0;transform:translateX(100px) rotate(90deg)',
                stripeSrc,
                'center / cover'
            ],
            ['translated', 'width:99px;height:40px;translate:.25px 0', bandsSrc, '25% 0 / 100px 40px'],
            ['scale', 'width:66px;height:24px;transform-origin:0 0;scale:1.5', bandsSrc, '25% 0 / 100px 40px']
        ])
            fixtures.push([
                'gecko-position-' + name,
                `<div style="${css};background:url(${src}) ${position} no-repeat"></div>`,
                {}
            ]);
        // Axis-aligned fills snap after the layer rotation or scale.
        const item = 'position:absolute;top:12.25px;background:blue;';
        fixtures.push([
            'gecko-transformed-fill',
            `<div style="${item}left:14.25px;width:19.5px;height:12px;rotate:90deg"></div>` +
                `<div style="${item}left:60.25px;width:19px;height:13px;scale:2"></div>`,
            {}
        ]);
    }
    if (engine === 'webkit') {
        fixtures.push(
            ['webkit-relief-dark', box('border:8px groove #080919'), { x: 20, width: 60 }],
            ['webkit-relief-above-threshold', box('border:8px ridge #212121'), { x: 20, width: 60 }]
        );
        for (const [kind, ratio] of [
            ['ratio', 'viewBox="0 0 2 2"'],
            ['plain', '']
        ]) {
            const pixel = encodeURIComponent(
                `<svg xmlns="http://www.w3.org/2000/svg" width="1" height="2" ${ratio}>` +
                    '<rect width="2" height="2" fill="blue"/></svg>'
            );
            fixtures.push([
                'webkit-image-set-auto-edges-' + kind,
                box(`background:red image-set(url(data:image/svg+xml,${pixel}) 3x) center/auto no-repeat`),
                {}
            ]);
            fixtures.push([
                'webkit-image-set-auto-edges-mask-' + kind,
                box(`background:blue;mask:image-set(url(data:image/svg+xml,${pixel}) 3x) center/auto no-repeat`),
                {}
            ]);
        }
        for (const [shape, w, h, position, size] of [
            ['flat', 8, 1, 'center', '2px auto'],
            ['side', 1, 8, 'center', 'auto 2px'],
            ['fixed', 8, 4, 'center', '8px .25px'],
            ['clipped', 8, 4, '0 -.25px', '8px .25px'],
            ['empty', 8, 4, 'center', '.005px 8px']
        ]) {
            const src = encodeURIComponent(
                `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
                    '<rect width="100%" height="100%" fill="blue"/></svg>'
            );
            const layer = `url(data:image/svg+xml,${src}) ${position}/${size} no-repeat`;
            fixtures.push(['webkit-size-edge-bg-' + shape, box('background:red ' + layer), {}]);
            if (shape !== 'clipped')
                fixtures.push(['webkit-size-edge-mask-' + shape, box('background:blue;mask:' + layer), {}]);
        }
        // Exercise a full pattern cache, then reuse a recent gradient.
        // A half-device-pixel baseline is resolved before rotation.
        // A child inherits the transformed layer, while an untransformed
        // control keeps its original text path.
        const half = deviceScaleFactor === 1 ? 18.5 : 18.25;
        const top = deviceScaleFactor === 1 ? 11.5 : 11.75;
        for (const [name, transform, text] of [
            ['direct', 'rotate:37deg', 'Abc 27'],
            ['child', 'rotate:37deg', '<span>Abc 27</span>'],
            ['plain', '', 'Abc 27']
        ]) {
            const left = transform ? half : 18;
            fixtures.push([
                'webkit-transformed-text-' + name,
                `<div style="position:relative;left:${left}px;top:${top}px;width:56px;height:22px;font:16px/19px Arial;${transform}">` +
                    text +
                    '</div>',
                {}
            ]);
        }

        // At 1x and 2x each stop interval is a whole number of colour
        // levels per pixel, so no interpolation tolerance is needed.
        const swatches = Array.from({ length: 80 }, (_, i) => {
            const red = i === 76 ? 60 : i;
            return `<i style="height:5px;background:linear-gradient(90deg,rgb(${red},0,40),rgb(${red},200,240))"></i>`;
        });
        fixtures.push([
            'webkit-gradient-transfers',
            `<div style="display:grid;grid-template-columns:repeat(10,10px)">${swatches.join('')}</div>`,
            {}
        ]);
    }
    if (engine === 'webkit' && deviceScaleFactor === 1) {
        // Midtones expose colour shifts from a PNG/SVG round trip that
        // primaries and black/white inversion do not catch.
        const ramp = new PNG({ width: 16, height: 16 });
        for (let i = 0; i < 256; i++) ramp.data.set([i, 255 - i, (i * 13) % 256, 255], i * 4);
        const url = `data:image/png;base64,${PNG.sync.write(ramp).toString('base64')}`;
        fixtures.push(['webkit-invert-ramp', `<img style="display:block;filter:invert(100%)" src="${url}">`, {}]);

        // WebKit rounds the layer origin before rotation, and the
        // reference box of the neighbouring clip before insetting.
        const item = 'position:absolute;top:12.5px;width:20px;height:12px;background:blue;';
        fixtures.push([
            'webkit-fractional-layers',
            `<div style="${item}left:14.5px;rotate:90deg"></div>` +
                `<div style="${item}left:60.5px;clip-path:inset(2px 4px)"></div>`,
            {}
        ]);
    }

    return fixtures;
}

function matchesColor(a, i, b, j, tolerance) {
    return (
        a.readUInt32BE(i) === b.readUInt32BE(j) ||
        (tolerance > 0 &&
            a[i + 3] === b[j + 3] &&
            Math.abs(a[i] - b[j]) <= tolerance &&
            Math.abs(a[i + 1] - b[j + 1]) <= tolerance &&
            Math.abs(a[i + 2] - b[j + 2]) <= tolerance)
    );
}

function compare(reference, captured, scale, tolerance = 0) {
    const a = PNG.sync.read(reference),
        b = PNG.sync.read(captured);
    const ratio = b.width / a.width;
    if (ratio !== scale || a.height * ratio !== b.height) throw new Error('Unexpected bitmap size');
    const offset = ratio < 1 ? 0.5 : 0;
    let diff = 0;
    for (let y = 0; y < b.height; y++) {
        for (let x = 0; x < b.width; x++) {
            const source = 4 * (Math.floor((y + offset) / ratio) * a.width + Math.floor((x + offset) / ratio));
            const target = 4 * (y * b.width + x);
            if (!matchesColor(a.data, source, b.data, target, tolerance)) diff++;
        }
    }
    return diff;
}

// Check the 1x native result independently of the centre comparison.
// A banded 1x ramp can choose a different sample within the same pixel.
// Require evidence of that shift in the native renders themselves.
function checkGradientBands(id, reference, captured, dense, tolerance) {
    const { data, width, height } = PNG.sync.read(reference);
    const canvas = PNG.sync.read(captured).data;
    const native = PNG.sync.read(dense);
    const middle = Math.floor(gradientScale / 2);
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const pixel = 4 * (y * width + x);
            if (matchesColor(data, pixel, canvas, pixel, tolerance)) continue;
            const origin = 4 * gradientScale * (y * native.width + x);
            const center = origin + 4 * middle * (native.width + 1);
            const location = `${id} at (${x}, ${y})`;
            // If the native centre is stable to one rounding step the
            // direct 1x comparison must also pass.
            assert.ok(!matchesColor(data, pixel, native.data, center, 1), 'stable native colour ' + location);
            let matched = false;
            for (let row = 0; row < gradientScale && !matched; row++) {
                for (let col = 0; col < gradientScale && !matched; col++) {
                    const sample = origin + 4 * (row * native.width + col);
                    matched = matchesColor(data, pixel, native.data, sample, tolerance);
                }
            }
            assert.ok(matched, 'unexplained native gradient difference ' + location);
        }
    }
}

// A screenshot may include viewport chrome. Check it separately before
// comparing the complete content bitmap, with no excluded pixels. In
// WebKitGTK the overlay scrollbar can paint a 1px track even when idle.
async function captureContent(page, clip, viewport, id) {
    const original = await page.screenshot({ clip });
    if (!viewport) return original;
    const capture = (color) => page.screenshot({ clip, style: `:root { scrollbar-color:${color} ${color}; }` });
    const content = await capture('transparent');
    if (content.equals(original)) return original;

    // Require a positive identification from a third, distinctly coloured
    // track. These checks do not depend on any html2canvas output.
    const marked = await capture('rgb(11, 22, 33)');
    const [raw, clear, tag] = [original, content, marked].map((image) => PNG.sync.read(image).data);
    let changes = 0;
    for (let i = 0; i < raw.length; i += 4) {
        if (matchesColor(raw, i, clear, i, 0)) continue;
        assert.equal(tag.readUInt32BE(i), 0x0b1621ff, 'viewport track marker');
        for (let c = 0; c < 3; c++)
            assert.equal(raw[i + c], Math.round(clear[i + c] * 0.85), 'native black scrollbar at 15% opacity');
        assert.equal(raw[i + 3], clear[i + 3]);
        changes++;
    }
    if (changes) console.info(`webkit ${id} native viewport track covers ${changes} content pixel(s)`);
    return content;
}

async function checkPixels(page, engine, [id, markup, options, tolerance, referenceMarkup], deviceScaleFactor, dense) {
    // WebKit collapses this relief into a single dark band. Use its full
    // rectangular contour and check the native seam independently below.
    if (engine === 'webkit' && id === 'single-band-groove') referenceMarkup = box('border:1px solid #002c00');
    const viewport = await page.evaluate(
        async ({ id, markup, red }) => {
            document.body.innerHTML = '<div id="wrap">' + markup + '</div>';
            if (id.startsWith('mask-missing')) {
                const { maskImage } = document.querySelector('#wrap > div').style;
                if (!maskImage.includes('data:image/png;base64,AAAA')) throw new Error('Invalid mask fixture');
            }
            if (id.startsWith('local-')) {
                const scroll = document.querySelector('#wrap > div');
                if (id.startsWith('local-end')) scroll.scrollTo(scroll.scrollWidth, scroll.scrollHeight);
                else scroll.scrollTo(id.startsWith('local-rtl') ? -24 : 24, id.startsWith('local-color') ? 0 : 18);
            }
            if (id.startsWith('zoom-script')) {
                const target = document.querySelector('#wrap > div');
                target.style.left = 6.25 / 3 + 'px';
                target.style.setProperty('top', 5.5 / 3 + 'px', 'important');
            }
            if (id === 'deleted-style-rule') document.querySelector('#wrap style').sheet.deleteRule(0);
            const host = document.querySelector('x-review,[data-shadow]');
            if (host) {
                const manual = host.hasAttribute('data-manual');
                const root = host.attachShadow({
                    mode: 'open',
                    clonable: host.hasAttribute('data-clonable'),
                    slotAssignment: manual ? 'manual' : 'named'
                });
                root.innerHTML = host.hasAttribute('data-shadow')
                    ? decodeURIComponent(host.dataset.shadow)
                    : id.startsWith('slot')
                      ? '<section><slot>' + red + '</slot></section>'
                      : red;
                if (manual) root.querySelector('slot').assign(...Array.from(host.children).reverse());
            }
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
            const video = document.querySelector('video[poster]');
            if (video) {
                const poster = new Image();
                poster.src = video.poster;
                await poster.decode();
            }
            if (id.startsWith('pixelated-canvas')) {
                const ctx = document.querySelector('canvas').getContext('2d');
                ctx.fillStyle = 'red';
                const { width, height } = ctx.canvas;
                ctx.fillRect(0, 0, width, height);
                ctx.fillStyle = 'blue';
                ctx.fillRect(width === 2 ? 1 : width / 4, 0, width / 2, height);
            }
            // Let the first frame request CSS images and update auto visibility.
            // In WebKit the first callback can still see an empty background or mask.
            if (markup.includes('data:image/') || id.startsWith('skip-auto-') || id === 'contain-clip-auto') {
                await new Promise(requestAnimationFrame);
            }
            await new Promise(requestAnimationFrame);
            const root = document.documentElement;
            return !!frame || root.scrollWidth > innerWidth || root.scrollHeight > innerHeight;
        },
        { id, markup: referenceMarkup ?? markup, red }
    );
    const clip = { x: options.x ?? 0, y: options.y ?? 0, width: options.width ?? 100, height: options.height ?? 40 };
    const reference = await captureContent(page, clip, engine === 'webkit' && viewport, id);
    if (referenceMarkup) {
        await page.evaluate((html) => (document.querySelector('#wrap').innerHTML = html), markup);
        // Keep the raw same-markup comparison visible alongside the exact
        // full-resolution geometry assertion, including browser discrepancies.
        const native = await page.screenshot({ clip });
        const delta = compare(reference, native, 1);
        if (id === 'single-band-groove' && delta) {
            // WebKitGTK leaves one uncovered pixel where the right and
            // bottom sides join. Verify the position and both colours.
            const corner = 4 * ((clip.height - 1) * clip.width - 1);
            assert.equal(delta, 1, 'native groove seam');
            assert.equal(PNG.sync.read(native).data.readUInt32BE(corner), 0xffffffff);
            assert.equal(PNG.sync.read(reference).data.readUInt32BE(corner), 0x002c00ff);
        }
        if (id.startsWith('mask-lum-')) {
            assert.equal(
                compare(reference, native, 1, engine === 'webkit' ? 1 : 0),
                0,
                `${id} native luminance geometry`
            );
        }
        if (delta) console.info(`${engine} ${id} native vs equivalent geometry: ${delta} pixels`);
    }
    const scale = options.scale ?? deviceScaleFactor;
    const png = await page.evaluate(
        async ({ id, options, scale }) => {
            const target =
                id.startsWith('slot-target') || id.startsWith('slot-wrapper')
                    ? document
                          .querySelector('x-review')
                          .shadowRoot.querySelector(id.startsWith('slot-target') ? 'slot' : 'section')
                    : document.querySelector(
                          id.startsWith('inherited-zoom')
                              ? '#wrap > div > div'
                              : ['shadow-root', 'zoom-root'].includes(id)
                                ? '#wrap > :first-child'
                                : '#wrap'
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
    // Both render sizes of the eight legacy gradients use the same
    // independently sampled native ramp and the same channel limit.
    const diff = dense
        ? compare(dense, actual, 1 / gradientScale, tolerance)
        : compare(reference, actual, scale / deviceScaleFactor, tolerance);
    if (dense) {
        // Report native 1x banding separately from continuous geometry.
        const direct = compare(reference, actual, 1, tolerance);
        const nativeDelta = compare(dense, reference, 1 / gradientScale, tolerance);
        if (direct || nativeDelta)
            console.info(
                `${engine} ${id} 1x vs native: ${direct}, native 1x vs dense: ${nativeDelta}, canvas 1x vs dense: ${diff}`
            );
        if (direct) checkGradientBands(id, reference, actual, dense, tolerance);
    }
    if (diff) {
        const dir = 'tmp/snapshot-diffs';
        await mkdir(dir, { recursive: true });
        const prefix = `${dir}/${engine}-${deviceScaleFactor}x-${id}`;
        await writeFile(`${prefix}-native.png`, reference);
        await writeFile(`${prefix}-actual.png`, actual);
        throw new Error(`${diff} different pixels`);
    }
    return reference;
}

// A clip followed by a rectangular fill can lose all antialiasing in a
// large canvas. Keep the canvas narrow and read back only the first row of shapes.
async function checkTallGradients(page) {
    const results = await page.evaluate(async () => {
        document.body.innerHTML = `<main style="width:88px;height:44px;display:flex">
            <style>i{width:44px;height:44px;border-radius:50%}</style>
            <i style="background:radial-gradient(circle,black,#111)"></i>
            <i style="background:linear-gradient(black,#111) 0 0/11px 11px"></i>
        </main>`;
        const edges = [];
        for (const height of [44, 17000]) {
            const canvas = await html2canvas(document.querySelector('main'), { logging: false, height, scale: 1 });
            const ctx = canvas.getContext('2d');
            for (const x of [0, 44]) {
                const { data } = ctx.getImageData(x, 0, 44, 44);
                let count = 0;
                for (let i = 0; i < data.length; i += 4) if (data[i] > 17 && data[i] < 255) count++;
                edges.push(count);
            }
            canvas.width = 0;
        }
        return edges;
    });
    for (let i = 0; i < 2; i++) {
        // WebKit can switch rasterizers. Both must cover the curved edge.
        assert.ok(results[i] > 100 && results[i + 2] > 100, `missing gradient edge coverage ${results}`);
    }
}

async function checkRoundedBackground(page, scale, engine) {
    const [result, swapped] = await page.evaluate(async (scale) => {
        document.body.innerHTML = `<main style="width:240px;height:40px;background:white;display:flex">
            <style>i{background:black;width:36px;height:36px;margin:2px;border-radius:50%}
            main div{box-sizing:border-box;width:60px;height:40px;border:4px solid black;border-radius:8px}</style>
            <i></i><i style="overflow:hidden"></i><i style="border-radius:12px"></i>
            <div></div><div></div>
        </main>`;
        const capture = async () => {
            const canvas = await html2canvas(document.querySelector('main'), { logging: false, scale });
            return canvas.toDataURL().split(',')[1];
        };
        const first = await capture();
        const [a, b] = document.querySelectorAll('main i');
        a.style.overflow = 'hidden';
        b.style.overflow = 'visible';
        const second = await capture();
        a.style.overflow = '';
        b.style.overflow = 'hidden';
        return [first, second];
    }, scale);
    // Coverage is the sum of the black ink, including antialiased edge
    // pixels. Individual edge samples vary between native and Canvas paths.
    const coverage = ({ data, width, height }) => {
        assert.equal(width, 240 * scale);
        assert.equal(height, 40 * scale);
        const ink = [0, 0, 0, 0, 0];
        for (let y = 0; y < height; y++)
            for (let x = 0; x < width; x++)
                ink[x >= 180 * scale ? 4 : Math.min(3, Math.floor(x / (40 * scale)))] +=
                    255 - data[4 * (width * y + x)];
        return ink;
    };
    const ref = PNG.sync.read(await page.screenshot({ clip: { x: 0, y: 0, width: 240, height: 40 } }));
    const canvas = PNG.sync.read(Buffer.from(result, 'base64'));
    const alternate = PNG.sync.read(Buffer.from(swapped, 'base64'));
    assert.equal(alternate.width, canvas.width);
    assert.equal(alternate.height, canvas.height);
    assert.ok(alternate.data.equals(canvas.data), 'overflow should only clip the contents of the circle');
    const native = coverage(ref);
    const painted = coverage(canvas);
    // At 2x the first ring crosses a native raster tile boundary at
    // device x=256. Use the adjacent copy as an exact, unbroken native
    // reference for both rings. Also check each one's own coverage below.
    if (engine === 'chromium') {
        const row = (image, y, x) => {
            const start = 4 * (image.width * y + x * scale);
            return image.data.subarray(start, start + 4 * 60 * scale);
        };
        for (let y = 0; y < ref.height; y++) {
            for (const x of [120, 180]) {
                assert.ok(row(canvas, y, x).equals(row(ref, y, 180)), `rounded border x=${x} row ${y} at ${scale}x`);
            }
        }
    }
    if (native[0] === native[1]) {
        assert.equal(painted[0], painted[1], 'identical native circles should have equal coverage');
    } else {
        // Skia coverage can depend on device position. Check each circle
        // against its own native pixels as well as the swapped copy above.
        for (let y = 0; y < ref.height; y++) {
            const start = 4 * ref.width * y;
            const end = start + 4 * 80 * scale;
            assert.ok(canvas.data.subarray(start, end).equals(ref.data.subarray(start, end)), `circles row ${y}`);
        }
    }
    native.forEach((expected, index) => {
        assert.ok(
            expected > 0 && Math.abs(1 - painted[index] / expected) < 0.01,
            `rounded coverage ${index} at ${scale}x`
        );
    });
}

// A vertical red/blue split is constant along Y. Mirroring the backdrop
// at the top and bottom must preserve that invariant, even on tiny layers.
async function checkBackdropEdges(page, scale) {
    const result = await page.evaluate(
        async ({ split, scale }) => {
            const rows = [];
            for (const [width, height, blur] of [
                [48, 32, 2],
                [12, 4, 20]
            ]) {
                document.body.innerHTML = `<div id="wrap" style="position:relative">${split}
                <div style="position:absolute;left:${50 - width / 2}px;top:0;width:${width}px;height:${height}px;backdrop-filter:blur(${blur}px)"></div>
            </div>`;
                const canvas = await html2canvas(document.getElementById('wrap'), { scale, logging: false });
                const pixels = canvas.getContext('2d').getImageData(50 * scale, 0, 1, height * scale).data;
                rows.push(Array.from(pixels.filter((_, i) => i % 4 === 0)));
                canvas.width = canvas.height = 0;
            }
            return rows;
        },
        { split, scale }
    );
    for (const red of result) {
        assert.ok(red[0] > 0 && red[0] < 255, 'the split must be blurred');
        assert.ok(
            red.every((v) => v === red[0]),
            `blurred backdrop edges at ${scale}x: ${red}`
        );
    }
}

async function checkCanvasFailure(page) {
    const failures = await page.evaluate(async () => {
        const failures = [];
        const gecko = CSS.supports('-moz-appearance', 'none');
        for (const [method, markup, foreignObjectRendering = false, glyph] of [
            ['fillText', '<input value="text">'],
            ['fillText', '<textarea>text</textarea>'],
            ['arc', '<input type="radio" checked>'],
            // Gecko paints the bullet with its UA font. Fail only on
            // that glyph, even if the item text is drawn first.
            [gecko ? 'fillText' : 'arc', '<ul><li>item</li></ul>', false, gecko ? '•' : undefined],
            ['setLineDash', '<span style="text-decoration:underline dotted">text</span>'],
            [gecko ? 'lineTo' : 'bezierCurveTo', '<span style="text-decoration:underline wavy">text</span>'],
            ['stroke', '<span style="text-decoration:underline wavy">text</span>'],
            ['drawImage', '<div>text</div>', true]
        ]) {
            document.body.innerHTML = '<div id="wrap">' + markup + '</div>';
            const canvas = document.createElement('canvas');
            const ctx = canvas.getContext('2d');
            ctx.setTransform(2, 0, 0, 2, 9, 11);
            ctx.globalAlpha = 0.125;
            ctx.fillStyle = '#123456';
            const state = () => {
                const { a, b, c, d, e, f } = ctx.getTransform();
                return [a, b, c, d, e, f, ctx.globalAlpha, ctx.fillStyle, ctx.textBaseline].join();
            };
            const initial = state();
            const original = ctx[method];
            ctx[method] = (...args) => {
                if (glyph && args[0].trim() !== glyph) return original.apply(ctx, args);
                throw new Error('paint failed');
            };
            const message = await html2canvas(document.querySelector('#wrap'), {
                canvas,
                logging: false,
                scale: 2,
                foreignObjectRendering
            }).then(
                () => 'resolved',
                (e) => e.message
            );
            if (message !== 'paint failed' || state() !== initial || document.querySelector('iframe')) {
                failures.push({ markup, message, initial, actual: state() });
            }
        }
        return failures;
    });
    assert.deepEqual(failures, []);
}

// The backgroundColor option bypasses getComputedStyle, which would
// otherwise normalize all percentage channels and hue angles first.
async function checkColorOverrides(page, scale) {
    const colors = [
        'lab(25% 10% 0%)',
        'oklab(25% 10% 0%)',
        'lch(25% 10% .25turn)',
        'oklch(25% 10% .25turn)',
        'color(srgb 20% 60% 40%)',
        'color(display-p3 100% 0 0)',
        'color(rec2020 .5 .5 .5)',
        'color(rec2020 .17 .31 .5)',
        'color(from rgba(255, 0, 0, .4) srgb r g b)',
        'color(srgb 0 1 0 / 40%)'
    ];
    const renders = await page.evaluate(
        async ({ colors, scale }) => {
            document.body.innerHTML =
                '<main style="display:flex">' +
                colors.map((color) => `<i style="width:16px;height:16px;background:${color}"></i>`).join('') +
                '</main><div style="width:16px;height:16px"></div>';
            const target = document.querySelector('div');
            const previews = [];
            for (const foreignObjectRendering of [false, true]) {
                const strip = document.createElement('canvas');
                strip.width = colors.length * 16 * scale;
                strip.height = 16 * scale;
                const ctx = strip.getContext('2d');
                // Match the white page under translucent CSS swatches.
                ctx.fillStyle = 'white';
                ctx.fillRect(0, 0, strip.width, strip.height);
                for (const [index, backgroundColor] of colors.entries()) {
                    const canvas = await html2canvas(target, {
                        backgroundColor,
                        foreignObjectRendering,
                        logging: false,
                        scale
                    });
                    ctx.drawImage(canvas, index * 16 * scale, 0);
                }
                previews.push(strip.toDataURL().split(',')[1]);
            }
            return previews;
        },
        { colors, scale }
    );
    const reference = await page.screenshot({ clip: { x: 0, y: 0, width: 16 * colors.length, height: 16 } });
    assert.deepEqual(
        renders.map((png) => compare(reference, Buffer.from(png, 'base64'), 1)),
        [0, 0],
        'backgroundColor overrides'
    );
}

// Reading hidden descendants can unlock layout in the source document.
// Preserve both the fieldset border and the counters outside the lock.
async function checkSkippedSource(page) {
    // Width overrides can reveal content that the source did not paint.
    const pixel = await page.evaluate(async () => {
        document.body.innerHTML =
            '<style>@media(min-width:500px){section{content-visibility:hidden}}</style>' +
            '<main style="width:80px;height:40px"><section><canvas width="80" height="40"></canvas></section></main>';
        const ctx = document.querySelector('canvas').getContext('2d');
        ctx.fillStyle = 'red';
        ctx.fillRect(0, 0, 80, 40);
        const canvas = await html2canvas(document.querySelector('main'), {
            scale: 1,
            logging: false,
            windowWidth: 360
        });
        return [...canvas.getContext('2d').getImageData(10, 10, 1, 1).data];
    });
    assert.deepEqual(pixel, [255, 0, 0, 255], 'responsive content becomes visible in the clone');
    for (const foreignObjectRendering of [false, true]) {
        await page.evaluate(() => {
            document.body.innerHTML =
                '<style>main{counter-reset:n 7;width:240px;height:120px;background:white}' +
                'section,fieldset{display:block;box-sizing:border-box;margin:0;padding:0;width:120px;height:40px;' +
                'border:3px solid blue;background:lime;content-visibility:hidden}section{counter-increment:n}' +
                'i::before,u::before{content:counter(n)}</style>' +
                '<main><fieldset><legend>Label</legend><b></b></fieldset>' +
                '<section><i></i></section><u></u></main>';
        });
        const clip = { x: 0, y: 0, width: 240, height: 120 };
        const before = PNG.sync.read(await page.screenshot({ clip }));
        await page.evaluate(async (fo) => {
            const main = document.querySelector('main');
            const html = main.innerHTML;
            await html2canvas(main, { scale: 1, logging: false, foreignObjectRendering: fo });
            if (main.innerHTML !== html || document.querySelector('iframe'))
                throw new Error('Source or clone retained');
        }, foreignObjectRendering);
        const after = PNG.sync.read(await page.screenshot({ clip }));
        assert.ok(
            before.data.equals(after.data),
            'forced layout in content-visibility:hidden, foreignObjectRendering=' + foreignObjectRendering
        );
    }
}

async function checkGeneratedStyles(page) {
    const previews = await page.evaluate(async () => {
        document.body.innerHTML = `<style>
            span::before{display:inline-block;content:attr(data-label);border-radius:var(--r,3px);
                width:22px;height:16px;background:red}
        </style><main><span data-label="A"></span><span data-label="B"></span><span data-label="C" style="--r:6px"></span></main>`;
        let boxes;
        await html2canvas(document.querySelector('main'), {
            scale: 1,
            logging: false,
            onclone(doc, target) {
                boxes = Array.from(target.querySelectorAll('html2canvaspseudoelement'), (box) => [
                    box.textContent,
                    doc.defaultView.getComputedStyle(box).borderTopLeftRadius
                ]);
            }
        });
        return boxes;
    });
    assert.deepEqual(previews, [
        ['A', '3px'],
        ['B', '3px'],
        ['C', '6px']
    ]);
}

async function checkAutomaticQuotes(page, scale) {
    // Compare the browser's automatic punctuation with explicit pairs,
    // independently in the live page and in both rendering modes.
    const pairs = { en: '“”‘’', de: '„“‚‘', fr: '«»«»', ja: '「」『』', 'zh-Hant': '「」『』', pl: '„”«»' };
    const engine = page.context().browser().browserType().name();
    const mixed = engine === 'firefox' ? pairs.de : engine === 'webkit' ? pairs.fr : '„“«»';
    const capture = async (explicit) => {
        const output = await page.evaluate(
            async ({ explicit, pairs, mixed, scale }) => {
                document.body.innerHTML =
                    '<style>span::before{content:open-quote}span::after{content:close-quote}' +
                    '.silent *::before,.silent *::after,.end *::before{content:none}.end *::after{content:"!"}.hidden *::after{display:none}</style>' +
                    '<main style="width:200px;background:white;font:18px/28px Arial,sans-serif"></main>';
                const el = document.querySelector('main');
                // Unmatched quotes hidden by display:none or isolated inside
                // a style container must not change the following visible pairs.
                if (!explicit) {
                    el.insertAdjacentHTML(
                        'afterbegin',
                        '<style>i::before{content:no-open-quote}</style><div style="display:none"><b><i></i></b></div>' +
                            '<div style="contain:style;height:0;overflow:hidden"><i></i></div>'
                    );
                }
                for (const [lang, marks] of Object.entries(pairs)) {
                    const row = document.createElement('div');
                    row.lang = lang;
                    if (explicit) row.style.quotes = Array.from(marks, (x) => JSON.stringify(x)).join(' ');
                    // Explicit spans have no user-agent quote markers. Using
                    // q on both sides would miss duplicated quotes inside an SVG.
                    row.innerHTML = explicit ? '<span>A<span>B</span>C</span>' : '<q>A<q>B</q>C</q>';
                    el.append(row);
                }
                // Preserve run boundaries for kerning at non-integral advances.
                const tag = explicit ? 'span' : 'q';
                const single = `<${tag}>ABC</${tag}>`;
                const nested = `<${tag} lang="fr">A<${tag}>B</${tag}>C</${tag}>`;
                el.insertAdjacentHTML(
                    'beforeend',
                    `<div class="mixed" lang="de">${nested}</div><div class="silent">${nested}</div>` +
                        `<div class="end">${single}</div><div class="hidden" lang="de">${single}</div>`
                );
                if (explicit) {
                    el.querySelector('.mixed').style.quotes = Array.from(mixed, (x) => JSON.stringify(x)).join(' ');
                    el.querySelector('.hidden').style.quotes = '"„" "“"';
                }
                await document.fonts.ready;
                const snapshots = [];
                for (const foreignObjectRendering of [false, true]) {
                    const canvas = await html2canvas(el, { scale, foreignObjectRendering, logging: false });
                    snapshots.push(canvas.toDataURL().split(',')[1]);
                    canvas.width = canvas.height = 0;
                }
                return snapshots;
            },
            { explicit, pairs, mixed, scale }
        );
        const native = await page.screenshot({
            clip: { x: 0, y: 0, width: 200, height: (Object.keys(pairs).length + 4) * 28 }
        });
        return [native, ...output.map((value) => Buffer.from(value, 'base64'))];
    };
    const actual = await capture(false);
    const explicit = await capture(true);
    assert.deepEqual(
        actual.map((value, i) => compare(explicit[i], value, 1)),
        [0, 0, 0],
        'nested automatic quotes'
    );
}

async function checkSvgLayout(page) {
    const { source, clone, resized, png } = await page.evaluate(async () => {
        document.body.innerHTML =
            '<main style="width:784px"><svg style="display:block" width="50%" height="75%" viewBox="0 0 120 80"></svg></main>';
        const measure = (el) => el.querySelector('svg').getBoundingClientRect().height;
        const main = document.querySelector('main');
        const source = measure(main);
        let clone;
        await html2canvas(main, {
            logging: false,
            scale: 1,
            onclone: (_, target) => {
                clone = measure(target);
            }
        });

        main.style.width = '100px';
        main.innerHTML = ['width="50%" style="display:block"', 'style="display:block;width:50%"']
            .map((attrs) => '<svg ' + attrs + ' height="20"><rect width="100%" height="20" fill="red"/></svg>')
            .join('');
        let resized;
        const canvas = await html2canvas(main, {
            logging: false,
            scale: 1,
            width: 100,
            height: 40,
            onclone: (_, target) => {
                target.style.width = '80px';
                resized = Array.from(target.children, (svg) => svg.getBoundingClientRect().width);
            }
        });
        main.style.width = '80px';
        return { source, clone, resized, png: canvas.toDataURL().split(',')[1] };
    });
    const reference = await page.screenshot({ clip: { x: 0, y: 0, width: 100, height: 40 } });
    assert.deepEqual(
        [clone, resized, compare(reference, Buffer.from(png, 'base64'), 1)],
        [source, [40, 40], 0],
        'responsive SVG sizing'
    );
}

// Page-level smooth scrolling also applies to ordinary scrollTop writes.
// A screenshot must observe the settled offsets before a clone hook runs.
async function checkScrollRestore(page) {
    await page.setContent(
        '<!doctype html><style>*{margin:0;scroll-behavior:smooth}body{height:900px}main{position:absolute;top:120px;width:100px;height:40px;overflow:hidden}article{zoom:.8;width:125px;height:50px;overflow:hidden}div{position:relative;width:400px;height:320px;background:red}span{display:block;position:absolute;left:50px;top:40px;width:200px;height:140px;background:blue}</style><main><article><div><span></span></div></article></main></body>'
    );
    await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
    await page.evaluate(() => {
        window.scrollTo({ top: 64, behavior: 'instant' });
        document.querySelector('article').scrollTo({ left: 14, top: 17, behavior: 'instant' });
    });
    const reference = await page.screenshot({ clip: { x: 0, y: 56, width: 100, height: 40 } });
    const shot = await page.evaluate(async () => {
        const trace = (doc) => {
            const box = doc.querySelector('article');
            return [doc.defaultView.scrollY, box.scrollLeft, box.scrollTop];
        };
        const source = trace(document);
        let copy;
        const c = await html2canvas(document.querySelector('main'), {
            scale: 1,
            logging: false,
            onclone(doc) {
                copy = trace(doc);
            }
        });
        return { source, copy, after: trace(document), png: c.toDataURL().split(',')[1] };
    });
    assert.equal(shot.source[0], 64);
    assert.deepEqual(shot.after, shot.source, 'source scroll changed');
    assert.deepEqual(shot.copy, shot.source, 'clone scroll offsets');
    assert.equal(compare(reference, Buffer.from(shot.png, 'base64'), 1), 0, 'restored scroll');

    // Removing a spacer in the hook clamps the clone's scroll origin.
    // Whole-document captures use document coordinates, even in Gecko.
    await page.setContent(
        '<!doctype html><style>*{margin:0;scroll-behavior:smooth}main{width:100px;height:40px;background:#db6}' +
            'div{position:fixed;top:13px;left:27px;width:20px;height:18px;background:lime}' +
            'aside{width:1200px;height:960px}</style><main><div></div></main>'
    );
    await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
    const settled = await page.screenshot({ clip: { x: 0, y: 0, width: 100, height: 40 } });
    const clamped = await page.evaluate(async () => {
        const spacer = document.body.appendChild(document.createElement('aside'));
        const png = [];
        try {
            for (const foreignObjectRendering of [false, true]) {
                const canvas = await html2canvas(document.documentElement, {
                    width: 100,
                    height: 40,
                    scale: 1,
                    logging: false,
                    scrollX: 17,
                    scrollY: 31,
                    foreignObjectRendering,
                    onclone(doc) {
                        doc.querySelector('aside').remove();
                    }
                });
                png.push(canvas.toDataURL().split(',')[1]);
            }
            return png;
        } finally {
            spacer.remove();
        }
    });
    for (const data of clamped)
        assert.equal(compare(settled, Buffer.from(data, 'base64'), 1), 0, 'clamped root after onclone');

    // Scrolling DOM properties vanish during SVG serialization. Check
    // both inherited offsets and offsets first set inside the clone hook.
    await page.setContent(
        '<!doctype html><style>*{margin:0;scroll-behavior:smooth}main{width:100px;height:40px;overflow:hidden;background:red}' +
            'section{width:230px;height:170px;position:relative;background:#275;left:3px;top:2px}' +
            'article{width:93px;height:36px;overflow:hidden;position:absolute;left:24px;top:18px}' +
            'div{width:150px;height:86px;background:blue}i{display:block;position:relative;left:21px;top:15px;width:72px;height:50px;background:#ffc}</style>' +
            '<main><section><article><div><i></i></div></article></section></main>'
    );
    await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
    await page.evaluate(() => {
        window.movePanels = (doc, reset) => {
            for (const [tag, x, y] of [
                ['main', 19, 12],
                ['article', 13, 8]
            ]) {
                doc.querySelector(tag).scrollTo({ left: reset ? 0 : x, top: reset ? 0 : y, behavior: 'instant' });
            }
        };
        window.movePanels(document, false);
    });
    const panels = await page.screenshot({ clip: { x: 0, y: 0, width: 100, height: 40 } });
    for (const mode of ['source', 'hook', 'retained']) {
        const result = await page.evaluate(async (mode) => {
            const target = document.querySelector('main');
            const read = (doc) =>
                ['main', 'article'].flatMap((tag) => {
                    const el = doc.querySelector(tag);
                    return [el.scrollLeft, el.scrollTop];
                });
            window.movePanels(document, mode === 'hook');
            const before = read(document);
            let copy;
            let prior;
            const c = await html2canvas(target, {
                scale: 1,
                logging: false,
                foreignObjectRendering: true,
                removeContainer: mode !== 'retained',
                onclone:
                    mode === 'source'
                        ? undefined
                        : (doc) => {
                              copy = doc;
                              if (mode === 'hook') window.movePanels(doc, false);
                              prior = doc.querySelector('main').outerHTML;
                          }
            });
            const retained = mode === 'retained';
            const mounted = document.querySelectorAll('iframe').length;
            try {
                return {
                    png: c.toDataURL().split(',')[1],
                    before,
                    after: read(document),
                    mounted,
                    restored:
                        !retained ||
                        (prior === copy.querySelector('main').outerHTML && read(copy).join() === before.join())
                };
            } finally {
                if (retained) copy.defaultView.frameElement.remove();
                c.width = c.height = 0;
            }
        }, mode);
        assert.deepEqual(result.after, result.before, 'foreignObject source positions');
        assert.equal(result.mounted, mode === 'retained' ? 1 : 0, 'foreignObject mount count');
        assert.ok(result.restored, 'retained clone style or scroll changed');
        assert.equal(compare(panels, Buffer.from(result.png, 'base64'), 1), 0, `foreignObject scroll ${mode}`);
    }

    // A scroll offset applied to each margin changes how neighbouring
    // margins collapse. Static rows have to keep their normal spacing.
    await page.evaluate(() => {
        const list = document.createElement('aside');
        list.style.cssText = 'width:100px;height:40px;overflow:auto;scrollbar-width:none';
        list.innerHTML = Array.from(
            { length: 12 },
            (_, i) => '<p style="margin:6px;height:12px;background:' + (i % 2 ? '#126' : '#eb7') + '"></p>'
        ).join('');
        document.body.append(list);
        list.scrollTo({ top: 17, behavior: 'instant' });
    });
    const rows = await page.screenshot({ clip: { x: 0, y: 40, width: 100, height: 40 } });
    const list = await page.evaluate(async () => {
        const panel = document.querySelector('aside');
        const target = await html2canvas(panel, { scale: 1, logging: false, foreignObjectRendering: true });
        const data = target.toDataURL().split(',')[1];
        target.width = target.height = 0;
        return data;
    });
    assert.equal(compare(rows, Buffer.from(list, 'base64'), 1), 0, 'foreignObject scrolled margins');

    // The local scale is 1.2 but the embedding frame reduces it below 1.
    const nested = await page.evaluate(async () => {
        const frame = document.createElement('iframe');
        frame.style.zoom = '0.8';
        document.body.append(frame);
        try {
            const doc = frame.contentDocument;
            doc.open();
            doc.write(
                '<!doctype html><style>html{zoom:1.5}body{zoom:.8}article{width:120px;height:64px;overflow:hidden}div{width:320px;height:280px}</style><body><article><div></div></article>'
            );
            doc.close();
            const box = doc.querySelector('article');
            box.scrollLeft = 11;
            box.scrollTop = 17;
            const position = (el) => [el.scrollLeft, el.scrollTop];
            const original = position(box);
            let cloned;
            await html2canvas(box, {
                logging: false,
                onclone: (_, el) => {
                    cloned = position(el);
                }
            });
            return { original, cloned };
        } finally {
            frame.remove();
        }
    });
    assert.deepEqual(nested.cloned, nested.original, 'scroll inside a scaled frame');
}

// These switches live on the sheets themselves, not in the markup.
async function checkDisabledSheets(page) {
    await page.setContent(`<!doctype html>
        <style>main{width:35rem;height:1em;color:blue}</style>
        <style id="theme">html{font-size:17px}main{height:3em}</style>
        <link rel="stylesheet" href="data:text/css,main%7Bwidth%3A12rem%7D">
        <main></main>`);
    await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
    const sizes = await page.evaluate(async () => {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync('main{color:red}');
        document.adoptedStyleSheets = [sheet];
        const main = document.querySelector('main');
        const styles = (el) => {
            const style = el.ownerDocument.defaultView.getComputedStyle(el);
            return [style.width, style.height, style.color];
        };
        const active = styles(main);
        document.querySelector('#theme').sheet.disabled = true;
        document.querySelector('link').sheet.disabled = true;
        sheet.disabled = true;
        const source = styles(main);
        let clone;
        await html2canvas(main, {
            logging: false,
            onclone(doc, target) {
                clone = styles(target);
            }
        });
        return { active, source, clone, after: styles(main) };
    });
    assert.deepEqual(sizes.active, ['204px', '51px', 'rgb(255, 0, 0)']);
    assert.deepEqual(sizes.source, ['560px', '16px', 'rgb(0, 0, 255)']);
    assert.deepEqual(sizes.clone, sizes.source);
    assert.deepEqual(sizes.after, sizes.source);
}

// A source-only selector can stop matching in the iframe (scripts are
// deliberately omitted). One extra pixel on the root turns 35rem into
// 595px instead of 560px and lets both words fit in the last grid cell.
async function checkRootFont(page) {
    await page.setContent(`<!doctype html><style>
        html { font-size: 17px }
        html:has(script#theme) { font-size: 16px }
        @media (max-width: 400px), (max-height: 280px) { html { font-size: 12px } }
        main { display: grid; grid-template-columns: repeat(3, 1fr); gap: 15px; width: 35rem;
               padding: 0 30px; box-sizing: border-box; line-height: 1.5 }
        section { grid-column: 3; padding: 0 17px }
        i { display: inline-block; width: 65px; height: 10px }
    </style><script type="application/json" id="theme">{}</script>
    <main><section><i></i><wbr><i></i></section></main>`);
    await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
    const sizes = await page.evaluate(async () => {
        const main = document.querySelector('main');
        const result = [[main.offsetWidth, main.offsetHeight]];
        for (const options of [
            {},
            { windowWidth: 360 },
            { windowHeight: 240 },
            {
                onclone(doc, target) {
                    result.push([target.offsetWidth, target.offsetHeight]);
                    doc.documentElement.style.fontSize = '20px';
                }
            }
        ]) {
            const canvas = await html2canvas(main, { scale: 2, logging: false, ...options });
            result.push([canvas.width, canvas.height]);
        }
        const sheet = document.head.appendChild(document.createElement('style'));
        sheet.textContent = 'html{font-size:17px!important}html:has(script#theme){font-size:16px!important}';
        const canvas = await html2canvas(main, { scale: 2, logging: false });
        result.push([canvas.width, canvas.height]);
        return result;
    });
    assert.deepEqual(sizes, [
        [560, 48],
        [1120, 96],
        [840, 72],
        [840, 72],
        [560, 48],
        [1400, 60],
        [1120, 96]
    ]);
}

// A mount inherits its container's CSS zoom. The cloned document also
// contains the original styles. Check layout before either painter runs.
async function checkMountZoom(page) {
    await page.setContent(
        '<!doctype html><style>*{margin:0}body{zoom:1.25}iframe{zoom:3!important}main{background:blue;width:80px;height:32px}aside{width:100px;height:40px;border:1px solid}</style><main></main><aside></aside><div style="zoom:2"></div>'
    );
    await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
    const reference = await page.screenshot({ clip: { x: 0, y: 0, width: 100, height: 40 } });
    for (const custom of [false, true]) {
        const { actual, original, captured } = await page.evaluate(async (custom) => {
            const geometry = (doc) => {
                const rect = doc.querySelector('aside').getBoundingClientRect();
                return [doc.defaultView.devicePixelRatio, rect.width, rect.height];
            };
            const original = geometry(document);
            const iframeContainer = custom ? document.querySelector('div').attachShadow({ mode: 'open' }) : undefined;
            let actual;
            const canvas = await html2canvas(document.querySelector('main'), {
                logging: false,
                scale: 1,
                iframeContainer,
                onclone(doc) {
                    actual = geometry(doc);
                }
            });
            if ((iframeContainer ?? document).querySelector('iframe')) throw new Error('zoomed frame retained');
            return { actual, original, captured: canvas.toDataURL().split(',')[1] };
        }, custom);
        assert.deepEqual(actual, original, 'mount zoom affected clone geometry');
        assert.equal(compare(reference, Buffer.from(captured, 'base64'), 1), 0, 'zoomed mount');
    }

    // The captured document may itself be displayed at a fractional
    // zoom. Round the edge between the two fills in the embedding page.
    await page.setContent('<!doctype html><style>*{margin:0;border:0}</style><iframe></iframe>');
    await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
    for (const zoom of [1.5, 1.25]) {
        await page.evaluate((zoom) => {
            const frame = document.querySelector('iframe');
            frame.style.zoom = String(zoom);
            const doc = frame.contentDocument;
            const edge = zoom === 1.25 ? 'box-sizing:border-box;border:1px solid lime' : '';
            doc.open();
            doc.write(
                `<!doctype html><style>*{margin:0}main{width:calc(100px / ${zoom});height:calc(40px / ${zoom});background:blue}div{width:50%;height:100%;background:red;${edge}}</style><main><div></div></main>`
            );
            doc.close();
        }, zoom);
        const native = await page.screenshot({ clip: { x: 0, y: 0, width: 100, height: 40 } });
        const image = await page.evaluate(async (zoom) => {
            const doc = document.querySelector('iframe').contentDocument;
            const c = await html2canvas(doc.querySelector('main'), {
                logging: false,
                width: 100 / zoom,
                height: 40 / zoom,
                scale: zoom
            });
            return c.toDataURL().split(',')[1];
        }, zoom);
        assert.equal(compare(native, Buffer.from(image, 'base64'), 1), 0, `nested source zoom ${zoom}`);
    }
}

// The clone adopts the document after closing its initial about:blank.
// Delay only the repeated navigation and srcdoc stylesheet. The source
// must have finished painting before we take the native reference.
async function checkAutomaticHeight(page) {
    await page.setContent(
        '<!doctype html><style>*{margin:0}main{width:100px;padding-bottom:4px;background:blue}' +
            'section{background:red}b{display:block;width:28px;height:16px;background:lime}</style><main><section><b></b></section></main>'
    );
    await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
    const reference = await page.screenshot({ clip: { x: 0, y: 0, width: 100, height: 20 } });
    for (const change of [false, true]) {
        const result = await page.evaluate(async (change) => {
            const main = document.querySelector('main');
            main.firstElementChild.style.contentVisibility = change ? 'visible' : 'auto';
            await new Promise(requestAnimationFrame);
            await new Promise(requestAnimationFrame);
            const before = main.outerHTML;
            let copy, original;
            try {
                const canvas = await html2canvas(main, {
                    logging: false,
                    scale: 1,
                    removeContainer: false,
                    onclone(doc, root) {
                        copy = root.firstElementChild;
                        if (change) copy.style.setProperty('content-visibility', 'auto', 'important');
                        original = copy.getAttribute('style');
                    }
                });
                if (copy.getAttribute('style') !== original || main.outerHTML !== before)
                    throw new Error('auto style changed');
                return canvas.toDataURL().split(',')[1];
            } finally {
                document.querySelector('iframe.html2canvas-container')?.remove();
            }
        }, change);
        assert.equal(
            compare(reference, Buffer.from(result, 'base64'), 1),
            0,
            'automatic capture height, hook=' + change
        );
    }
    await page.evaluate(async () => {
        const main = document.querySelector('main');
        main.firstElementChild.style.contentVisibility = 'auto';
        for (const mode of ['normalize', 'preserve', 'hide']) {
            const ctrl = new AbortController();
            let copy, original, measured, failure;
            try {
                await html2canvas(main, {
                    logging: false,
                    scale: 1,
                    removeContainer: false,
                    normalizeDom: mode !== 'preserve',
                    signal: ctrl.signal,
                    onclone(doc, root) {
                        copy = root.firstElementChild;
                        if (mode === 'hide') copy.style.setProperty('content-visibility', 'hidden', 'important');
                        original = copy.getAttribute('style');
                    },
                    onProgress(phase) {
                        if (phase === 'parse') {
                            measured = copy.style.contentVisibility;
                            ctrl.abort();
                        }
                    }
                });
            } catch (error) {
                failure = error.name;
            }
            try {
                const expected = mode === 'normalize' ? 'visible' : mode === 'hide' ? 'hidden' : 'auto';
                if (failure !== 'AbortError' || measured !== expected || copy.getAttribute('style') !== original)
                    throw new Error('automatic style after cancellation, ' + mode + ' ' + measured + ' ' + failure);
            } finally {
                document.querySelector('iframe.html2canvas-container')?.remove();
            }
        }
    });
}

async function checkDocumentColors(page, engine) {
    for (const css of [
        'body{background:rgba(255,0,0,.5)}',
        'html{background:rgba(255,0,0,.5)}body{background:blue}',
        'html{background:blue}body{display:none}',
        'html{background:red;display:none}',
        'html{display:none}body{background:blue}',
        'iframe{display:none!important}body{background:blue}'
    ]) {
        await page.setContent(
            '<!doctype html><html><style>body{margin:0;height:24px}' +
                css +
                '</style><body><div style="background:lime;width:24px;height:12px"></div></body></html>'
        );
        await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
        const clip = { x: 0, y: 0, width: 100, height: 40 };
        const reference = await page.screenshot({ clip });
        for (const foreignObjectRendering of [false, true]) {
            const result = await page.evaluate(
                async ({ clip, foreignObjectRendering }) => {
                    const root = document.documentElement;
                    const before = root.outerHTML;
                    const bitmap = await html2canvas(root, {
                        ...clip,
                        logging: false,
                        scale: 1,
                        backgroundColor: null,
                        foreignObjectRendering
                    });
                    if (before !== root.outerHTML) throw new Error('document modified');
                    // A viewport screenshot is already composited onto white.
                    const ctx = bitmap.getContext('2d');
                    ctx.globalCompositeOperation = 'destination-over';
                    ctx.fillStyle = 'white';
                    ctx.fillRect(0, 0, bitmap.width, bitmap.height);
                    return bitmap.toDataURL().split(',')[1];
                },
                { clip, foreignObjectRendering }
            );
            assert.equal(
                compare(reference, Buffer.from(result, 'base64'), 1),
                0,
                css + ' foreignObjectRendering=' + foreignObjectRendering
            );
        }
    }
    // An 8-bit transparent intermediate rounds differently from a CSS
    // group drawn directly over white. Test both operations independently.
    for (const [opacity, html, body] of [
        [0, 'red', 'transparent'],
        [0, 'red', 'blue'],
        [0, 'transparent', 'red'],
        [0.8, 'red', 'transparent'],
        [0.8, 'transparent', 'blue'],
        [0.8, 'red', 'blue']
    ]) {
        const clip = { x: 0, y: 0, width: 100, height: 40 };
        const css =
            'html{background:' + html + ';opacity:' + opacity + '}body{margin:0;height:24px;background:' + body + '}';
        await page.setContent(
            '<!doctype html><html><style>' +
                css +
                '</style><body><div style="background:lime;width:24px;height:12px"></div></body></html>'
        );
        await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
        const reference = await page.screenshot({ clip });
        for (const fo of [false, true]) {
            const [composited, transparent] = await page.evaluate(
                async ({ clip, fo }) => {
                    const root = document.documentElement,
                        markup = root.outerHTML;
                    const images = [];
                    for (const supplied of [true, false]) {
                        const canvas = supplied ? document.createElement('canvas') : undefined;
                        if (canvas) {
                            canvas.width = clip.width;
                            canvas.height = clip.height;
                            const ctx = canvas.getContext('2d');
                            ctx.fillStyle = 'white';
                            ctx.fillRect(0, 0, canvas.width, canvas.height);
                        }
                        const bitmap = await html2canvas(root, {
                            ...clip,
                            canvas,
                            logging: false,
                            scale: 1,
                            backgroundColor: null,
                            foreignObjectRendering: fo
                        });
                        if (
                            root.outerHTML !== markup ||
                            (canvas && (bitmap !== canvas || bitmap.getContext('2d').globalAlpha !== 1))
                        )
                            throw Error('changed document or caller state');
                        images.push(bitmap.toDataURL().split(',')[1]);
                        bitmap.width = bitmap.height = 0;
                    }
                    return images;
                },
                { clip, fo }
            );
            const label = css + ' foreignObjectRendering=' + fo;
            assert.equal(compare(reference, Buffer.from(composited, 'base64'), 1), 0, 'white ' + label);
            const expected = PNG.sync.read(reference);
            if (engine === 'chromium') {
                // The viewport colour and its descendants form a single
                // layer. Every pixel has exactly the root opacity.
                for (let y = 0; y < clip.height; y++)
                    for (let x = 0; x < clip.width; x++) {
                        const green = x < 24 && y < 12,
                            blue = body === 'blue' && (html === 'transparent' || y < 24);
                        const pixel = green ? 0x00ff00cc : blue ? 0x0000ffcc : 0xff0000cc;
                        expected.data.writeUInt32BE(opacity ? pixel : 0, (y * clip.width + x) * 4);
                    }
            }
            assert.equal(compare(PNG.sync.write(expected), Buffer.from(transparent, 'base64'), 1), 0, 'alpha ' + label);
        }
    }
}

async function checkFrameScroll(page) {
    const block = '<div style="height:26px;background:red"></div><div style="height:48px;background:blue"></div>';
    const wide =
        '<div style="height:100px;width:208px;background:blue"><div style="height:29px;width:66px;background:red"></div></div>';
    const corner = (position) =>
        '<div style="position:' + position + ';right:0;bottom:0;background:lime;width:18px;height:19px"></div>';
    const items = [
        '<style>html{filter:brightness(.8)}</style>' + block + corner('fixed'),
        '<style>html{position:relative;top:4px;zoom:1.25}</style>' + wide,
        '<style>html{direction:rtl}</style>' + wide,
        '<div id="inner" style="position:relative;overflow:hidden;height:40px"><div>' +
            block +
            corner('absolute') +
            '</div></div>',
        '<div style="height:26px"></div><div id="inner" style="overflow:hidden;height:40px">' + wide + '</div>',
        '<div id="inner" style="overflow:hidden;height:40px">' +
            block.replace('26px', '26px;position:sticky;top:0') +
            '</div>'
    ];
    const doc =
        '<!doctype html><style>*{border:0;margin:0;padding:0}html{overflow:hidden}body{background:white}</style><body>';
    await page.setContent(
        '<!doctype html><style>*{border:0;margin:0}main{display:grid;grid-template-columns:repeat(3,100px);width:300px}iframe{display:block;width:100px;height:40px}</style><main>' +
            items.map((item) => '<iframe srcdoc="' + (doc + item).replaceAll('"', '&quot;') + '"></iframe>').join('') +
            '</main>'
    );
    await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
    const offsets = [
        [0, 26],
        [21, 19],
        [-23, 22],
        [0, 26],
        [22, 19],
        [0, 23]
    ];
    const before = await page.evaluate((offsets) => {
        return [...document.querySelectorAll('iframe')].map((frame, i) => {
            const win = frame.contentWindow;
            const inner = win.document.getElementById('inner');
            (inner || win).scrollTo(...offsets[i]);
            if (i === 4) win.scrollTo(0, 26);
            return [win.scrollX, win.scrollY, inner?.scrollLeft || 0, inner?.scrollTop || 0];
        });
    }, offsets);
    const ref = await page.screenshot({ clip: { x: 0, y: 0, width: 300, height: 80 } });
    const { image, after } = await page.evaluate(async (offsets) => {
        const main = document.querySelector('main');
        const image = await html2canvas(main, {
            foreignObjectRendering: true,
            scale: 1,
            logging: false,
            onclone: (_, copy) => {
                [...copy.children].forEach((frame, i) => {
                    const win = frame.contentWindow;
                    const inner = win.document.getElementById('inner');
                    (inner || win).scrollTo(...offsets[i]);
                    if (i === 4) win.scrollTo(0, 26);
                });
            }
        });
        const after = [...main.children].map((frame) => {
            const win = frame.contentWindow;
            const inner = win.document.getElementById('inner');
            return [win.scrollX, win.scrollY, inner?.scrollLeft || 0, inner?.scrollTop || 0];
        });
        return { image: image.toDataURL().split(',')[1], after };
    }, offsets);
    assert.deepEqual(after, before);
    assert.equal(compare(ref, Buffer.from(image, 'base64'), 1), 0, 'scrolling child viewport and inner boxes');
    const saved = await page.evaluate(async () => {
        const main = document.querySelector('main');
        const positions = (target) =>
            [...target.children].map((frame) => {
                const win = frame.contentWindow;
                const inner = win.document.getElementById('inner');
                return [win.scrollX, win.scrollY, inner?.scrollLeft || 0, inner?.scrollTop || 0];
            });
        const records = [];
        for (const foreignObjectRendering of [false, true]) {
            const opts = { logging: false, scale: 1, foreignObjectRendering };
            const plain = await html2canvas(main, opts);
            const altered = await html2canvas(main, {
                ...opts,
                onclone: (_, target) => {
                    records.push(positions(target));
                    target.children[3].contentDocument.getElementById('inner').scrollTop = 0;
                }
            });
            const pixel = (canvas) => [...canvas.getContext('2d').getImageData(5, 45, 1, 1).data];
            records.push([pixel(plain), pixel(altered)]);
            if (foreignObjectRendering) records.push(plain.toDataURL().split(',')[1]);
        }
        return { records, after: positions(main) };
    });
    const pixels = [
        [0, 0, 255, 255],
        [255, 0, 0, 255]
    ];
    assert.deepEqual(saved.after, before);
    assert.deepEqual(
        saved.records.slice(0, 4),
        [before, pixels, before, pixels],
        'restore child scroll before the hook'
    );
    assert.equal(compare(ref, Buffer.from(saved.records[4], 'base64'), 1), 0, 'scrolling child without hook');
    await page.setContent(
        '<!doctype html><style>*{margin:0;border:0}main,iframe{display:block;width:100px;height:40px}iframe{background:#169f61}</style><main><iframe srcdoc="<!doctype html><style>html{overflow:hidden;opacity:.5;background:white}body{margin:0}div{background:red;height:26px}section{background:blue;height:48px}</style><div></div><section></section>"></iframe></main>'
    );
    await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
    const rendered = await page.evaluate(async () => {
        const element = document.querySelector('main');
        const frame = element.firstElementChild;
        frame.contentWindow.scrollTo(0, 26);
        const result = await html2canvas(element, { foreignObjectRendering: true, scale: 1, logging: false });
        return result.toDataURL().split(',')[1];
    });
    const expected = await page.screenshot({ clip: { x: 0, y: 0, width: 100, height: 40 } });
    assert.equal(compare(expected, Buffer.from(rendered, 'base64'), 1), 0, 'blending the scrolled child viewport');
}

// Gecko can finish loading a large frame before its first paint, even
// when the frame has no child frames. Vary the computed declarations so
// the serialized document stays large when repeated styles are shared.
async function checkLargeFrame(page) {
    const rows = Array.from(
        { length: 1024 },
        (_, i) => `<div style='color:rgb(1,${i >> 8},${i & 255})'><span></span></div>`
    );
    const body =
        '<!doctype html><style>*{margin:0}html{overflow:hidden}header{height:26px;background:yellow}body{background:lime}</style><header></header>' +
        rows.join('');
    await page.setContent(
        `<!doctype html><style>*{margin:0;border:0}main,iframe{display:block;width:100px;height:40px}</style><main><iframe srcdoc="${body}"></iframe></main>`
    );
    await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
    const reference = await page.screenshot({ clip: { x: 0, y: 0, width: 100, height: 40 } });
    const captured = await page.evaluate(async () => {
        const canvas = await html2canvas(document.querySelector('main'), {
            logging: false,
            scale: 1,
            foreignObjectRendering: true
        });
        return canvas.toDataURL().split(',')[1];
    });
    assert.equal(compare(reference, Buffer.from(captured, 'base64'), 1), 0, 'large same-origin frame on first draw');
}

async function checkStylePolicy(page) {
    const url = 'https://style-policy.invalid/';
    const nonce = 'MTIzNDU2Nzg5MGFiY2RlZg==';
    const rows = '<div><span></span><span></span></div>'.repeat(4);
    await page.route(url, (route) =>
        route.fulfill({
            contentType: 'text/html',
            headers: { 'Content-Security-Policy': `style-src-attr 'unsafe-inline'; style-src-elem 'nonce-${nonce}'` },
            body: `<!doctype html><style nonce="${nonce}">
                *{margin:0;border:0;padding:0}main{width:120px;height:80px;overflow:hidden}
                header{background:lime;height:20px}div{height:20px;display:flex;gap:4px}
                span{height:20px;width:50px;background:blue}
                </style><main><header></header>${rows}</main>`
        })
    );
    try {
        await page.goto(url);
        await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
        await page.evaluate(() => {
            document.querySelector('main').scrollTop = 20;
        });
        const reference = await page.screenshot({ clip: { x: 0, y: 0, width: 120, height: 80 } });
        // A rejected clone stylesheet must not collapse the scroll range.
        for (const cspNonce of [nonce, undefined]) {
            const result = await page.evaluate(async (cspNonce) => {
                const main = document.querySelector('main');
                const canvas = await html2canvas(main, {
                    logging: false,
                    scale: 1,
                    foreignObjectRendering: true,
                    cspNonce
                });
                return { top: main.scrollTop, png: canvas.toDataURL().split(',')[1] };
            }, cspNonce);
            assert.equal(result.top, 20);
            assert.equal(
                compare(reference, Buffer.from(result.png, 'base64'), 1),
                0,
                'scroll with restricted stylesheets'
            );
        }
    } finally {
        await page.unroute(url);
        await page.goto('about:blank');
    }
}

async function checkFrameViewport(page) {
    const boxes = [
        ['height:22px;width:50px;overflow:hidden', ''],
        ['overflow:visible', 'height:22px;width:50px;overflow:hidden'],
        ['overflow:visible clip', 'height:18px;overflow:hidden'],
        ['overflow:hidden;contain:paint;height:25px', ''],
        ['height:25px;overflow:hidden', 'overflow:hidden;height:20px'],
        ['overflow:hidden;contain:layout paint;height:25px', ''],
        ['overflow:hidden;direction:rtl', ''],
        ['overflow:hidden', '']
    ];
    const html = boxes.map(([root, body]) => {
        const content =
            '<!doctype html><style>*{border:0;margin:0;scrollbar-width:none}html{' +
            root +
            '}body{background:white;' +
            body +
            '}section{width:210px;height:100px;background:blue}div{height:32px;width:65px;background:red}i{position:fixed;right:0;bottom:0;background:lime;width:20px;height:16px}</style><section><div></div></section><i></i>';
        return '<iframe srcdoc="' + content + '"></iframe>';
    });
    await page.setContent(
        '<!doctype html><style>*{border:0;margin:0}main{display:grid;grid-template-columns:repeat(4,100px);width:400px}iframe{display:block;width:100px;height:40px}</style><main>' +
            html.join('') +
            '</main>'
    );
    await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
    const data = await page.evaluate(async () => {
        const main = document.querySelector('main');
        const scroll = (target) =>
            [...target.children].map((frame, i) => {
                const win = frame.contentWindow;
                win.scrollTo(i === 6 ? -23 : i === 7 ? 100 : 22, i === 7 ? 59 : 19);
                return [win.scrollX, win.scrollY];
            });
        const offsets = scroll(main);
        const images = [];
        for (const foreignObjectRendering of [false, true]) {
            const image = await html2canvas(main, {
                foreignObjectRendering,
                scale: 1,
                logging: false,
                onclone: (_, copy) => {
                    scroll(copy);
                }
            });
            images.push(image.toDataURL().split(',')[1]);
        }
        return { images, offsets };
    });
    assert.deepEqual(data.offsets.slice(-2), [
        [-23, 19],
        [100, 59]
    ]);
    const native = await page.screenshot({ clip: { x: 0, y: 0, width: 400, height: 80 } });
    assert.deepEqual(
        data.images.map((image) => compare(native, Buffer.from(image, 'base64'), 1)),
        [0, 0],
        'document and body viewport clips'
    );
}

async function checkLiveFrames(page) {
    await checkFrameViewport(page);
    await checkFrameScroll(page);
    await page.setContent(
        '<!doctype html><style>*{margin:0;border:0}main{display:flex;width:100px}iframe{width:50px;height:40px}</style><main><iframe></iframe><iframe src="about:blank"></iframe></main>'
    );
    await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
    await page.evaluate(() => {
        const [left, right] = Array.from(document.querySelectorAll('iframe'), (frame) => frame.contentDocument);
        left.open();
        left.write(
            '<!doctype html><style>body{background:lime;margin:0}</style><body><canvas width="20" height="28"></canvas>'
        );
        left.close();
        const ctx = left.querySelector('canvas').getContext('2d');
        ctx.fillStyle = 'red';
        ctx.fillRect(0, 0, 20, 28);
        right.body.style.cssText = 'background:blue;margin:0';
        right.body.innerHTML = '<div style="background:red;width:25px;height:15px"></div>';
    });
    const native = await page.screenshot({ clip: { x: 0, y: 0, width: 100, height: 40 } });
    for (const foreignObjectRendering of [false, true]) {
        const result = await page.evaluate(async (foreignObjectRendering) => {
            const main = document.querySelector('main');
            const before = main.innerHTML;
            const original = main.firstElementChild.contentDocument;
            const opts = { scale: 1, logging: false, foreignObjectRendering };
            const image = await html2canvas(main, opts);
            let calls = 0;
            const altered = await html2canvas(main, {
                ...opts,
                onclone: (_doc, copy) => {
                    calls++;
                    const child = copy.firstElementChild.contentDocument;
                    if (child === original || !child.querySelector('canvas'))
                        throw new Error('Missing cloned child canvas');
                    child.body.style.background = 'blue';
                    child.querySelector('canvas').remove();
                }
            });
            if (
                main.innerHTML !== before ||
                main.firstElementChild.contentDocument !== original ||
                !original.querySelector('canvas') ||
                document.querySelector('.html2canvas-container')
            )
                throw new Error('Lost frame or leaked clone');
            return {
                url: image.toDataURL().split(',')[1],
                calls,
                pixel: [...altered.getContext('2d').getImageData(4, 4, 1, 1).data]
            };
        }, foreignObjectRendering);
        assert.equal(
            compare(native, Buffer.from(result.url, 'base64'), 1),
            0,
            'script-populated iframe ' + foreignObjectRendering
        );
        assert.equal(result.calls, 1);
        assert.deepEqual(result.pixel, [0, 0, 255, 255]);
        // The caller can detach the source as soon as cloning yields.
        // Keep the snapshot, and run the filter only on the original.
        const detached = await page.evaluate(async (foreignObjectRendering) => {
            const host = document.body.appendChild(document.createElement('div'));
            try {
                const frame = host.appendChild(document.createElement('iframe'));
                const doc = frame.contentDocument;
                doc.body.style.cssText = 'margin:0;background:blue';
                doc.body.innerHTML =
                    '<div id="keep" onclick="return false" style="width:40px;height:28px;background:red"></div>';
                const visits = [];
                const request = html2canvas(host, {
                    foreignObjectRendering,
                    scale: 1,
                    logging: false,
                    ignoreElements: (node) => {
                        if (node.id === 'keep') visits.push(node.ownerDocument === doc);
                        return false;
                    },
                    onclone: (_doc, target) => {
                        const child = target.firstElementChild.contentDocument;
                        if (!child.getElementById('keep') || child.querySelector('[onclick]'))
                            throw new Error('Unexpected detached markup');
                    }
                });
                frame.remove();
                const canvas = await request;
                return [visits, [...canvas.getContext('2d').getImageData(1, 1, 1, 1).data]];
            } finally {
                host.remove();
            }
        }, foreignObjectRendering);
        assert.deepEqual(detached, [[true], [255, 0, 0, 255]]);
    }
}

async function checkNestedFrames(page) {
    const origin = 'https://frame.invalid/';
    const markup = `<!doctype html><style>
        *{margin:0;border:0}main{display:flex;width:100px}iframe{width:50px;height:40px}
        </style><main><iframe src="child"></iframe><iframe srcdoc="<link rel=stylesheet href=child.css>"></iframe></main>`;
    const path = [];
    let copying = false;
    await page.route(origin + '**', async (route) => {
        const url = route.request().url();
        if (copying) await new Promise((resolve) => setTimeout(resolve, 200));
        const css = url.endsWith('.css');
        if (!copying) path.push(url);
        await route.fulfill({
            contentType: css ? 'text/css' : 'text/html',
            headers: { 'cache-control': 'no-store' },
            body: css
                ? 'html{background:blue}'
                : url === origin
                  ? markup
                  : url.endsWith('/outer')
                    ? '<!doctype html><body style="margin:0"><iframe style="width:100px;height:40px;border:0" src="/inner"></iframe>'
                    : '<!doctype html><body style="background:lime">'
        });
    });
    await page.goto(origin);
    await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
    const reference = await page.screenshot({ clip: { x: 0, y: 0, width: 100, height: 40 } });
    copying = true;
    for (const foreignObjectRendering of [false, true]) {
        const captured = await page.evaluate(async (foreignObjectRendering) => {
            const canvas = await html2canvas(document.querySelector('main'), {
                logging: false,
                scale: 1,
                foreignObjectRendering
            });
            return canvas.toDataURL().split(',')[1];
        }, foreignObjectRendering);
        assert.equal(
            compare(reference, Buffer.from(captured, 'base64'), 1),
            0,
            'delayed same-origin frames ' + foreignObjectRendering
        );
    }
    // Every nested image is cold. Check the first draw and ensure
    // serializing the SVG never reloads the retained frame.
    copying = false;
    await page.evaluate(async () => {
        const main = document.querySelector('main');
        const frame = document.createElement('iframe');
        frame.style.width = '100px';
        const ready = new Promise((resolve) => {
            frame.onload = resolve;
        });
        frame.src = '/outer';
        main.replaceChildren(frame);
        await ready;
    });
    const native = await captureContent(page, { x: 0, y: 0, width: 100, height: 40 }, true, 'iframe-nested-foreign');
    path.length = 0;
    const snapshot = await page.evaluate(async () => {
        let child;
        const main = document.querySelector('main');
        try {
            const canvas = await html2canvas(main, {
                scale: 1,
                logging: false,
                removeContainer: false,
                foreignObjectRendering: true,
                onclone: (_doc, copy) => {
                    child = copy.firstElementChild.contentDocument;
                }
            });
            const mount = document.querySelector('.html2canvas-container');
            const retained = mount.contentDocument.querySelector('main iframe');
            if (!child || retained.contentDocument !== child) throw Error('Replaced the retained frame document');
            return canvas.toDataURL().split(',')[1];
        } finally {
            document.querySelector('.html2canvas-container')?.remove();
        }
    });
    assert.equal(compare(native, Buffer.from(snapshot, 'base64'), 1), 0, 'nested frame on first draw');
    assert.deepEqual(path, [origin + 'outer', origin + 'inner']);
}

// A parent page can capture a same-origin child whose base URL differs.
// Catch misdirected requests even if the browser corrects the image later.
async function checkRelativeSources(page) {
    const origin = 'https://relative.invalid';
    const unexpected = [];
    const blue = PNG.sync.write(tile);
    await page.route(origin + '/**', async (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path === '/host') {
            return route.fulfill({
                contentType: 'text/html',
                body: '<!doctype html><body style="margin:0"><iframe style="border:0" src="/child"></iframe>'
            });
        }
        if (path === '/child') {
            return route.fulfill({
                contentType: 'text/html',
                body: `<!doctype html><base href="/catalog/pages/">
                    <style>body{margin:0}main{display:flex;width:48px}img,div{width:16px;height:16px}</style>
                    <main><img src="../img/a.png"><img srcset="../img/b.png 1x">
                    <div style="background:url(../img/c.png)"></div></main>`
            });
        }
        if (route.request().resourceType() === 'image' && !path.startsWith('/catalog/img/')) unexpected.push(path);
        return route.fulfill({ contentType: 'image/png', body: blue });
    });
    await page.goto(origin + '/host');
    await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
    const reference = await page.screenshot({ clip: { x: 0, y: 0, width: 48, height: 16 } });
    const captured = await page.evaluate(async () => {
        const target = document.querySelector('iframe').contentDocument.querySelector('main');
        const canvas = await html2canvas(target, { logging: false, scale: 1 });
        return canvas.toDataURL().split(',')[1];
    });
    assert.deepEqual(unexpected, [], 'relative URLs during adoption');
    assert.equal(compare(reference, Buffer.from(captured, 'base64'), 1), 0, 'relative image and background URLs');
}

// The output fits in a canvas, but an isolation surface for the parent
// is wider than the per-layer budget. Its small child still needs one.
async function checkGroupBudget(page, engine) {
    await page.evaluate(() => {
        document.body.innerHTML =
            '<div style="width:8193px;height:8px;background:white;isolation:isolate">' +
            '<div style="width:24px;height:8px;background:blue;mix-blend-mode:multiply;' +
            'mask-image:linear-gradient(to right,black 16px,transparent 16px)">' +
            '<div style="width:8px;height:8px;background:white"></div></div></div>';
    });
    const clip = { x: 0, y: 0, width: 24, height: 8 };
    const expected = PNG.sync.read(await captureContent(page, clip, engine === 'webkit', 'group-budget'));
    const actual = await page.evaluate(async () => {
        const canvas = await html2canvas(document.body.firstElementChild, { scale: 1, logging: false });
        return {
            size: [canvas.width, canvas.height],
            pixels: Array.from(canvas.getContext('2d').getImageData(0, 0, 24, 8).data)
        };
    });
    assert.deepEqual(actual.size, [8193, 8]);
    assert.deepEqual(Buffer.from(actual.pixels), expected.data, 'nested mask and blend after surface budget fallback');
}

async function checkBlendedBackdrop(page, engine) {
    // Some headless compositors accept backdrop-filter but do not display
    // it. Use the exact colour of the inverted red backing for the reference.
    const samples = [
        ['difference', 'transparent', 'cyan'],
        ['difference', 'yellow', 'magenta'],
        ['multiply', 'yellow', 'lime'],
        ['screen', 'red', 'white'],
        ['difference', 'yellow', 'magenta', 'opacity:.5'],
        ['difference', 'yellow', 'magenta', 'filter:invert(1)'],
        ['multiply', 'blue', 'blue', 'filter:invert(1)'],
        ['screen', 'red', 'white', 'filter:invert(1)'],
        ['multiply', 'yellow', 'lime', 'mask-image:linear-gradient(to right,black 50%,transparent 50%)'],
        ['difference', 'yellow', 'magenta', 'transform:translateX(2px)']
    ];
    // A normal foreground can still need its own backing. Use actual
    // compositor output for colour clamping and descendant blending.
    if (engine === 'chromium') {
        const nested = '<div style="width:6px;height:8px;backdrop-filter:invert(1)"></div>';
        const inside = (style) => '<div style="width:8px;height:8px;' + style + '">' + nested + '</div>';
        samples.push(
            ['normal', 'transparent', null, '', nested],
            ['normal', 'transparent', null, '', inside('transform:translateX(1px)')],
            ['normal', 'lime', null, '', inside('clip-path:inset(1px)')],
            ['normal', 'lime', null, '', inside('position:relative;z-index:0')],
            ['normal', 'lime', null, '', inside('will-change:transform, opacity')],
            ['normal', 'lime', null, '', inside('will-change:clip-path')],
            ['normal', 'lime', null, '', inside('will-change:transform')],
            ['normal', 'lime', null, '', inside('will-change:--opacity, transform')],
            ['normal', 'rgb(255 0 0 / .5)', null, 'filter:brightness(2)'],
            ['normal', 'rgb(255 0 0 / .5)', null, 'filter:brightness(2);clip-path:inset(1px)'],
            [
                'normal',
                'transparent',
                null,
                '',
                '<div style="width:8px;height:8px;background:yellow;mix-blend-mode:multiply"></div>'
            ]
        );
    }
    const draw = (expected) =>
        page.evaluate(
            ({ samples, expected, engine }) => {
                document.body.innerHTML = samples
                    .map(
                        ([mode, color, reference, effects = '', child = '']) =>
                            '<section style="width:16px;height:8px;background:red"><div style="width:8px;height:8px;' +
                            // Blink filters the isolated foreground and its
                            // backing separately. Compare directly to that compositor.
                            (expected && reference && !(engine === 'chromium' && effects.startsWith('filter:'))
                                ? 'background:' + reference
                                : 'backdrop-filter:invert(1);mix-blend-mode:' + mode + ';background:' + color) +
                            ';' +
                            effects +
                            '">' +
                            child +
                            '</div></section>'
                    )
                    .join('');
            },
            { samples, expected, engine }
        );
    await draw(true);
    const expected = PNG.sync.read(
        await page.screenshot({ clip: { x: 0, y: 0, width: 16, height: 8 * samples.length } })
    );
    await draw(false);
    const output = await page.evaluate(async () => {
        const values = [];
        for (const el of document.querySelectorAll('section')) {
            const canvas = await html2canvas(el, { scale: 1, logging: false });
            values.push(...canvas.getContext('2d').getImageData(0, 0, 16, 8).data);
            canvas.width = canvas.height = 0;
        }
        return values;
    });
    assert.deepEqual(
        Buffer.from(output),
        expected.data,
        'isolated foreground and filtered backdrop use the engine paint order'
    );
}

// Paint identical content against a canvas backdrop, an isolated layer
// and a caller's existing pixels. Keep colours integral at the boundaries.
async function checkRootBackdrop(page) {
    await page.evaluate(() => {
        const child = '<div style="width:8px;height:8px;background:red;mix-blend-mode:difference"></div>';
        const box = (style, content = child) =>
            '<section style="width:16px;height:8px;' + style + '">' + content + '</section>';
        document.body.innerHTML =
            '<div style="background:white">' +
            box('position:relative') +
            '</div>' +
            box('isolation:isolate') +
            box('isolation:isolate;background:white') +
            box('background:white;filter:invert(1)', '') +
            box('background:white linear-gradient(red, red);background-blend-mode:difference', '') +
            '<div style="display:flex"><div style="display:contents">' +
            box('z-index:1') +
            '</div></div>' +
            '<div style="background:yellow">' +
            box('') +
            '</div>';
    });
    const expected = PNG.sync.read(await page.screenshot({ clip: { x: 0, y: 0, width: 16, height: 56 } }));
    const actual = await page.evaluate(async () => {
        const pixels = [];
        for (const el of document.querySelectorAll('section')) {
            const options = { scale: 1, logging: false };
            if (el.parentElement === document.body.lastElementChild) {
                const canvas = document.createElement('canvas');
                canvas.width = 16;
                canvas.height = 8;
                const ctx = canvas.getContext('2d');
                ctx.fillStyle = 'yellow';
                ctx.fillRect(0, 0, 16, 8);
                options.canvas = canvas;
                options.backgroundColor = null;
            }
            const output = await html2canvas(el, options);
            if (options.canvas && options.canvas !== output) throw new Error('lost the caller canvas');
            pixels.push(...output.getContext('2d').getImageData(0, 0, 16, 8).data);
        }
        return pixels;
    });
    assert.deepEqual(Buffer.from(actual), expected.data, 'capture root backdrop and isolation');
}

// A hook can instrument loading and cancel inside listener registration.
// Wait for the abort itself, even when no image deadline was requested.
async function checkImageSubscription(page) {
    const url = 'https://subscription.invalid/slow.png';
    await page.route(url, (route) => route.abort());
    const result = await page.evaluate(async (src) => {
        const controller = new AbortController();
        const listeners = new Map();
        const target = document.body.appendChild(document.createElement('div'));
        let immediate = false;
        let attached = 0;
        try {
            const name = await html2canvas(target, {
                logging: false,
                imageTimeout: 0,
                signal: controller.signal,
                onclone(doc, el) {
                    const img = el.appendChild(doc.createElement('img'));
                    const add = img.addEventListener.bind(img);
                    const remove = img.removeEventListener.bind(img);
                    img.addEventListener = (type, fn, options) => {
                        add(type, fn, options);
                        listeners.set(type, fn);
                        if (++attached === 2) {
                            controller.abort();
                            queueMicrotask(() => {
                                immediate = listeners.size === 0;
                            });
                        }
                    };
                    img.removeEventListener = (type, fn, options) => {
                        if (listeners.get(type) === fn) listeners.delete(type);
                        remove(type, fn, options);
                    };
                    img.src = src;
                }
            }).then(
                () => 'resolved',
                (e) => e.name
            );
            return [
                name,
                attached,
                immediate,
                listeners.size,
                document.querySelectorAll('.html2canvas-container').length
            ];
        } finally {
            target.remove();
        }
    }, url);
    assert.deepEqual(result, ['AbortError', 2, true, 0, 0], 'abort inside image subscription');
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

        // All three paint sites observe the failed load. Reporting and
        // ownership remain with the cache, and the failed mask hides the ink.
        const url = 'url(data:image/png;base64,AA==)';
        el.innerHTML =
            '<div style="width:20px;height:20px;background:red ' +
            url +
            ';border:2px solid blue;border-image-source:' +
            url +
            ';mask-image:' +
            url +
            '"></div>';
        let notifications = 0;
        const failed = await html2canvas(el.firstElementChild, {
            logging: false,
            signal,
            scale: 1,
            backgroundColor: null,
            onError: () => notifications++
        });
        const sharedFailure = [notifications, listeners.size, failed.getContext('2d').getImageData(8, 8, 1, 1).data[3]];
        failed.width = 0;

        el.innerHTML =
            '<img style="display:none" src="data:image/png;base64,AQ==">' +
            '<img style="opacity:0;position:absolute" src="data:image/png;base64,Ag==">' +
            '<div style="opacity:0;background-image:url(data:image/png;base64,Aw==)"></div>' +
            '<iframe style="display:none"></iframe>' +
            '<section style="visibility:hidden"><div style="visibility:visible;height:20px;background:red"></div></section>';
        let hiddenErrors = 0;
        let hiddenFrames = 0;
        const visible = await html2canvas(el, {
            logging: false,
            signal,
            scale: 1,
            onError: () => hiddenErrors++,
            onclone: (_, target) => {
                Object.defineProperty(target.querySelector('iframe'), 'contentWindow', {
                    get: () => {
                        hiddenFrames++;
                        return null;
                    }
                });
            }
        });
        const direct = [];
        for (const child of el.querySelectorAll('img,div[style*="opacity"],iframe')) {
            const surface = await html2canvas(child, {
                logging: false,
                signal,
                scale: 1,
                width: 20,
                height: 20,
                backgroundColor: null,
                onError: () => hiddenErrors++,
                onclone: (_, target) => {
                    if (target.tagName === 'IFRAME')
                        Object.defineProperty(target, 'contentWindow', {
                            get() {
                                hiddenFrames++;
                                return null;
                            }
                        });
                }
            });
            direct.push(surface.getContext('2d').getImageData(1, 1, 1, 1).data[3]);
            surface.width = 0;
        }
        const pruned = [
            hiddenErrors,
            hiddenFrames,
            listeners.size,
            ...visible.getContext('2d').getImageData(2, 2, 1, 1).data
        ];
        visible.width = 0;

        // Abort while painting an ordinary block. A later sibling need not
        // establish a stacking context for the cancellation to take effect.
        el.innerHTML = '<div style="height:8px;background:red"></div>'.repeat(4);
        const painting = new AbortController();
        const caller = document.createElement('canvas');
        caller.width = 100;
        caller.height = 40;
        const ctx = caller.getContext('2d');
        const fillRect = ctx.fillRect.bind(ctx);
        let fills = 0;
        ctx.fillRect = (...args) => {
            fillRect(...args);
            if (args[3] === 8 && ++fills === 1) painting.abort();
        };
        const midPaint = await html2canvas(el, {
            canvas: caller,
            logging: false,
            scale: 1,
            signal: painting.signal
        }).then(
            () => 'finished',
            (error) => error.name
        );
        const paintAbort = [midPaint, fills, caller.width, ctx.getTransform().isIdentity];
        caller.width = 0;

        el.innerHTML = '<iframe sandbox srcdoc="<body>Frame</body>"></iframe>';
        const frame = el.querySelector('iframe');
        await new Promise((resolve) => {
            frame.onload = resolve;
        });
        let iframeErrors = 0;
        await html2canvas(el, { logging: false, onError: () => iframeErrors++ });
        el.replaceChildren();

        const selected = [];
        const png = 'data:image/png;base64,AA==';
        el.style.backgroundImage = `image-set(url(${png}) type("image/not-a-format"), linear-gradient(red,red))`;
        await html2canvas(el, {
            logging: false,
            customIsSameOrigin: (url) => {
                selected.push(url);
                return true;
            }
        });
        el.style.backgroundImage = '';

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
            '<div style="display:none;transform:scale(2) !important"></div><span style="text-transform:uppercase">Straße</span>' +
            '<style>details::before,details::after{content:"";display:block;height:3px}</style>' +
            '<details><summary style="height:16px">Title</summary>Hidden</details>' +
            // Restoring a CSSOM write must not leave style="" on an initially unstyled clone.
            '<details><summary>Plain</summary></details>' +
            '<style>.translated{transform:translateX(2px)}</style>' +
            '<span class="translated"></span><span class="translated" style=""></span>';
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
                    const heading = target.querySelector('details > summary');
                    if (heading.textContent !== 'Title') throw Error('Changed summary before onclone');
                    heading.style.color = 'maroon';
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
            sharedFailure,
            direct,
            pruned,
            paintAbort,
            iframeErrors,
            selected,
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
        sharedFailure: [1, 0, 0],
        direct: [0, 0, 0, 0],
        pruned: [0, 0, 0, 255, 0, 0, 255],
        paintAbort: ['AbortError', 1, 100, true],
        iframeErrors: 1,
        selected: [],
        abort: 'AbortError',
        retained: [true, true],
        oversized: true,
        frames: 0
    });
}

async function openTestPage(browser, deviceScaleFactor, errors) {
    const page = await browser.newPage({ viewport: { width: 640, height: 360 }, deviceScaleFactor });
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setContent(
        '<!doctype html><style>body{margin:0}#wrap{width:100px;height:40px;background:white}</style><body></body>'
    );
    await page.addScriptTag({ path: process.env.BUNDLE || 'dist/html2canvas-pro.min.js' });
    return page;
}

// Emulating deviceScaleFactor alone changes the output resolution but
// leaves Blink's CSS layout grid unchanged. Exercise both independently.
async function checkDisplayScale(browser, errors) {
    const page = await openTestPage(browser, 2, errors);
    const counter = [
        'fractional-counter',
        '<style>.triangle::before{content:counter(n,disclosure-open)}</style><div class="triangle" style="position:relative;top:.25px;font:10px/40px Arial;color:red"></div>',
        {}
    ];
    const fitted = ['image-anchor-contain-2x', 'image-anchor-cover-2x', 'fractional-image-2x'].map((id) => {
        const sample = highDensity.find(([name]) => name === id);
        assert.ok(sample, id);
        return sample;
    });
    // A percentage crop whose near edge is a half pixel at 1x. Compare
    // both output scales with the same native two-pixel layout grid.
    const sprite = new PNG({ width: 28, height: 16 });
    for (let y = 0; y < 16; y++) {
        for (let x = 0; x < 28; x++) {
            const color = x < 14 !== y < 8 ? 0xd51d27ff : x % 4 === 1 ? 0x04ac75ff : 0x12338dff;
            sprite.data.writeUInt32BE(color, 4 * (x + y * 28));
        }
    }
    const src = `data:image/png;base64,${PNG.sync.write(sprite).toString('base64')}`;
    const cover = [
        'fractional-cover-photo',
        `<div style="position:relative;left:8.875px;top:6.25px;width:91.25px;height:41.875px;background:url(${src}) center / cover no-repeat"></div>`,
        {}
    ];
    const normal = await openTestPage(browser, 1, errors);
    await checkPixels(normal, 'chromium', cover, 1);
    const checkBorders = async (target, fixtures, dpr, count) => {
        const stripes = fixtures.filter(([name]) => name.startsWith('double-') || name.startsWith('dotted-'));
        assert.equal(stripes.length, count);
        for (const sample of stripes) await checkPixels(target, 'chromium', sample, dpr);
    };
    await checkBorders(normal, samples, 1, 8);
    const relief = samples.filter(([name]) => /^(inset|outset|ridge|groove)-border$/.test(name));
    const frame = samples.find(([name]) => name === 'fractional-image-border');
    assert.ok(frame);
    await checkPixels(page, 'chromium', frame, 2);
    await checkPixels(
        normal,
        'chromium',
        [
            'fractional-canvas-frame',
            '<canvas width="80" height="40" style="display:block;position:relative;top:2.5px;left:3.5px;width:40px;height:20px;border:1px solid lime"></canvas>',
            {}
        ],
        1
    );
    const oddBands = samples.find(([name]) => name === 'odd-bands-ridge');
    assert.ok(oddBands);
    await checkPixels(normal, 'chromium', oddBands, 1);
    const groove = samples.find(([name]) => name === 'single-band-groove');
    assert.ok(groove);
    await checkPixels(normal, 'chromium', groove, 1);
    // Include the joins in the comparison, including a hard corner
    // and one whose two edges use different shades.
    for (const style of ['ridge', 'groove']) {
        // Blink can clip the antialiased edge to the previous layer's
        // damage rect. Measure each angle on a fresh page at the same DPR.
        const clean = await openTestPage(browser, 2, errors);
        try {
            await checkPixels(clean, 'chromium', ['bevel-' + style, box('border:5px ' + style + ' green'), {}], 2);
        } finally {
            await clean.close();
        }
    }
    assert.equal(relief.length, 4);
    for (const sample of relief) await checkPixels(normal, 'chromium', sample, 1);
    await checkBorders(page, highDensity, 2, 8);
    const triple = await openTestPage(browser, 3, errors);
    await checkBorders(triple, tripleDensity, 3, 2);
    await triple.close();
    await normal.close();
    await checkPixels(page, 'chromium', cover, 2);
    await checkPixels(
        page,
        'chromium',
        [
            'dense-zoom-image',
            `<img src="${bandsSrc}" style="display:block;position:relative;zoom:2;left:3.25px;top:1.25px;width:40px;height:16px;image-rendering:pixelated">`,
            {}
        ],
        2
    );
    await checkPixels(
        page,
        'chromium',
        [
            'dense-zoom-size',
            `<img src="${bandsSrc}" style="display:block;position:relative;zoom:2;left:3.25px;top:1.25px;width:40.25px;height:16.25px;image-rendering:pixelated">`,
            {}
        ],
        2
    );
    await checkPixels(
        page,
        'chromium',
        [
            'dense-zoom-border',
            `<img src="${bandsSrc}" style="display:block;position:relative;zoom:1.125;left:7.66667px;top:5.77778px;width:68.55556px;height:26.33333px;box-sizing:border-box;border:1px solid red;image-rendering:pixelated">`,
            {}
        ],
        2
    );
    const bitmaps = engineSamples('chromium', 2).filter(([name]) => name.startsWith('blink-bitmap-'));
    assert.equal(bitmaps.length, 3);
    // At a two-pixel layout grid, the ascent can be a half CSS pixel.
    // Use both marker positions to exercise opposite rounding ties.
    for (const position of ['inside', 'outside']) {
        const marker = listImage('linear-gradient(red,red)', position, 'ltr', 'font-size:14px');
        await checkPixels(page, 'chromium', ['dense-gradient-marker-' + position, marker, {}], 2);
    }
    for (const sample of [...fractionalBoxes, ...disclosureCounters, counter, ...tilePhases, ...fitted, ...bitmaps]) {
        await checkPixels(page, 'chromium', sample, 2);
    }
    await checkControlTransforms(page, 2);
    await page.close();
    const dense = await openTestPage(browser, 7, errors);
    await checkControlTransforms(dense, 7);
    assert.deepEqual(errors, []);
}

const drivers = { chromium, firefox, webkit };
const timeoutMs = 120_000;
async function checkEngine(engine, displayScale = false) {
    const browser = await drivers[engine].launch({
        executablePath: engine === 'chromium' ? process.env.CHROMIUM_EXECUTABLE_PATH : undefined,
        args: displayScale ? ['--force-device-scale-factor=2'] : undefined
    });
    let phase = 'initializing';
    let timedOut = false;
    const deadline = setTimeout(() => {
        timedOut = true;
        void browser.close();
    }, timeoutMs);
    try {
        const errors = [];
        if (displayScale) {
            phase = 'physical display scale';
            await checkDisplayScale(browser, errors);
            console.info(
                `chromium ${browser.version()} passed 2x display scale geometry, images, borders and controls at 1x, 2x, 3x and 7x`
            );
            return;
        }
        phase = 'first list capture';
        await checkListNavigation(browser);
        const dense = new Map();
        const at1x = engineSamples(engine, 1);
        const at2x = engineSamples(engine, 2);
        // Fractional filter layers in Firefox use a local raster grid.
        // Keep the reference and the public export at the same density.
        const fractional = [];
        const zoomed = [];
        if (engine === 'firefox') {
            const panel = (effect, css = '') =>
                `<div style="position:relative;left:14px;top:6px;width:60px;height:28px;filter:${effect}">` +
                `<i style="position:absolute;left:3px;top:4px;width:24px;height:12px;background:#193422;${css}"></i></div>`;
            fractional.push(
                ['gecko-filter-origin', panel('brightness(.72)'), {}],
                ['gecko-filter-crop', panel('contrast(.5)'), { x: 20, width: 68 }],
                ['gecko-filter-zoom', panel('brightness(.72)', 'zoom:1.5'), {}],
                [
                    'gecko-filter-zoom-bitmap',
                    '<div style="position:relative;left:14px;top:6px;width:60px;height:28px;filter:brightness(.72)">' +
                        `<img src="${tileURL.slice(4, -1)}" style="position:absolute;zoom:4;left:1.1px;top:1.1px"></div>`,
                    {}
                ],
                [
                    'gecko-filter-zoom-tie',
                    panel('brightness(.72)', 'zoom:2;left:2.2px;top:2.2px;width:12px;height:8px'),
                    {}
                ]
            );

            // At 2.5x the filter origin may be aligned on either axis.
            // Both the near and far edges can fall on a different grid.
            for (const [name, left, top, w, h] of [
                ['right', 9, 6, 11.9, 8],
                ['bottom', 8, 7, 12, 7.9],
                ['both', 9, 7, 11.9, 7.9],
                ['full', 9, 7, 12, 8],
                ['unshifted', 8, 6, 11.9, 8]
            ]) {
                zoomed.push([
                    'gecko-filter-extent-' + name,
                    `<div style="position:relative;left:${left}px;top:${top}px;width:33px;height:28px;filter:brightness(.72)">` +
                        `<i style="position:absolute;zoom:2;left:3.7px;top:3.7px;width:${w}px;height:${h}px;background:#193422"></i></div>`,
                    {}
                ]);
            }
            // A rounded far edge alone must not grow a 32-device-pixel box.
            zoomed.push([
                'gecko-filter-extent-trailing',
                '<div style="position:relative;width:240px;height:240px">' +
                    '<section style="position:absolute;left:208.2px;top:209.55px;width:17px;height:16px;filter:brightness(.7)">' +
                    '<div style="position:absolute;zoom:2;left:2.1083333333333334px;top:1.7px;width:6.491666666666666px;height:4.45px;background:#1f3e57"></div></section></div>',
                { width: 240, height: 240 }
            ]);
        }
        for (const [deviceScaleFactor, fixtures] of [
            [gradientScale, [...legacyGradients, ...denseControls]],
            [1, [...samples, ...gradients, ...legacyGradients, ...at1x]],
            [2, [...highDensity, ...at2x]],
            [3, tripleDensity],
            ...(fractional.length
                ? [
                      [1.25, fractional],
                      [2.5, zoomed]
                  ]
                : [])
        ]) {
            phase = `opening ${deviceScaleFactor}x page`;
            const page = await openTestPage(browser, deviceScaleFactor, errors);
            for (const sample of fixtures) {
                phase = `${deviceScaleFactor}x ${sample[0]}`;
                try {
                    const reference = await checkPixels(page, engine, sample, deviceScaleFactor, dense.get(sample[0]));
                    if (deviceScaleFactor === gradientScale) dense.set(sample[0], reference);
                } catch (error) {
                    if (timedOut) throw error;
                    errors.push(phase + ' ' + error.message);
                }
            }
            phase = `${deviceScaleFactor}x supplemental checks`;
            if (deviceScaleFactor === gradientScale) await checkControlTransforms(page, deviceScaleFactor);
            if (fixtures === zoomed) {
                await checkVerticalLayer(page, deviceScaleFactor);
                await checkColorOverrides(page, deviceScaleFactor);
                await checkControls(page, deviceScaleFactor);
                await checkBackdropEdges(page, deviceScaleFactor);
                await checkMissingImages(page, compare);
            }
            if (
                deviceScaleFactor === gradientScale ||
                fixtures === tripleDensity ||
                fixtures === fractional ||
                fixtures === zoomed
            ) {
                await page.close();
                continue;
            }
            if (deviceScaleFactor === 1) {
                await checkTallGradients(page);
                await checkGroupBudget(page, engine);
                await checkRootBackdrop(page);
                await checkBlendedBackdrop(page, engine);
                await checkImageSubscription(page);
                await checkLifecycle(page);
                await checkCanvasFailure(page);
                await checkSkippedSource(page);
                await checkGeneratedStyles(page);
                await checkSvgLayout(page);
                await checkBitmaps(page, compare, engine);
                await checkPendingFont(page);
                await checkCloneFont(page);
                await checkTextLayout(page, engine);
            }
            await checkAutomaticQuotes(page, deviceScaleFactor);
            await checkTextBaseline(page, deviceScaleFactor);
            await checkColorOverrides(page, deviceScaleFactor);
            await checkRoundedBackground(page, deviceScaleFactor, engine);
            try {
                await checkControls(page, deviceScaleFactor);
            } catch (error) {
                errors.push(error.message);
            }
            await checkBackdropEdges(page, deviceScaleFactor);
            await checkMissingImages(page, compare);
            if (deviceScaleFactor === 1) {
                phase = 'responsive image selection';
                await checkResponsiveImages(page, compare);
                phase = 'embedded raster images';
                await checkEmbeddedImages(page, compare, bandsSrc);
                phase = 'restored scroll positions';
                await checkScrollRestore(page);
                phase = 'disabled stylesheets';
                await checkDisabledSheets(page);
                phase = 'root font and rem layout';
                await checkRootFont(page);
                phase = 'mounted iframe zoom';
                await checkMountZoom(page);
                phase = 'document fill';
                await checkDocumentColors(page, engine);
                phase = 'automatic capture height';
                await checkAutomaticHeight(page);
                phase = 'script-populated frames';
                await checkLiveFrames(page);
                phase = 'large same-origin iframe';
                await checkLargeFrame(page);
                phase = 'scroll with restricted stylesheets';
                await checkStylePolicy(page);
                phase = 'delayed iframe navigation';
                await checkNestedFrames(page);
                phase = 'relative URLs in a same-origin child';
                await checkRelativeSources(page);
                phase = 'range measurement isolation';
                await checkRangeIsolation(page);
                phase = 'SVG without canvas export';
                await checkSvgReadback(page);
            } else if (deviceScaleFactor === 2) {
                phase = 'serialized images';
                await checkSerializedImages(page, compare);
            }
            await page.close();
        }
        assert.deepEqual(errors, [], engine + ' rendering errors: ' + errors.join(', '));
        console.info(
            `${engine} ${browser.version()} passed ${samples.length + highDensity.length + tripleDensity.length + denseControls.length} exact pixel comparisons, ${gradients.length} gradients, ${legacyGradients.length} legacy gradients at 1x and ${gradientScale}x, engine-specific comparisons (${at1x.length + at2x.length + fractional.length + zoomed.length}), controls, text layout and lifecycle checks`
        );
    } catch (cause) {
        // Playwright reports a closed page when the watchdog stops a hung run.
        if (timedOut) throw new Error(`${engine} timed out after ${timeoutMs}ms during ${phase}`, { cause });
        throw cause;
    } finally {
        clearTimeout(deadline);
        await browser.close();
    }
}

const requested = process.argv.slice(2);
for (const engine of requested.length ? requested : Object.keys(drivers)) {
    if (!Object.hasOwn(drivers, engine)) throw new Error(`Unknown browser ${engine}`);
    await checkEngine(engine);
    if (engine === 'chromium') await checkEngine(engine, true);
}
