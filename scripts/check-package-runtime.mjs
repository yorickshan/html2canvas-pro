// Copied into an isolated consumer by check-package.mjs.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import render, * as esm from 'html2canvas-pro';

const arities = {
    Html2CanvasConfig: 0,
    PerformanceMonitor: 1,
    Validator: 0,
    createDefaultValidator: 0,
    createStrictValidator: 1,
    default: 1,
    html2canvas: 1
};

function checkApi(api, keepNames) {
    assert.deepEqual(Object.keys(api).sort(), Object.keys(arities));
    assert.equal(api.default, api.html2canvas);
    for (const [key, arity] of Object.entries(arities)) {
        assert.equal(typeof api[key], 'function', key);
        assert.equal(api[key].length, arity, key);
        if (keepNames) assert.equal(api[key].name, key === 'default' ? 'html2canvas' : key);
    }

    // Exercise objects exchanged with application code. Their property
    // names must survive both identifier and internal property mangling.
    const options = { window: {}, cache: {}, cspNonce: 'nonce' };
    const config = new api.Html2CanvasConfig(options).clone();
    for (const key of Object.keys(options)) assert.equal(config[key], options[key]);
    assert.ok(api.createDefaultValidator() instanceof api.Validator);
    const validator = api.createStrictValidator(['example.com']);
    assert.equal(validator.validateOptions({ scale: 0 }).valid, false);
    assert.equal(validator.validateDimensions(16, 8).sanitized.width, 16);
    const monitor = new api.PerformanceMonitor(null);
    const metadata = { styles: 1, pixels: 128 };
    monitor.start('render', metadata);
    assert.equal(monitor.end('render').metadata, metadata);
    assert.equal(monitor.getMetrics()[0].name, 'render');
}

assert.equal(render, esm.html2canvas);
checkApi(esm, true);
checkApi(createRequire(import.meta.url)('html2canvas-pro'), true);
for (const filename of ['html2canvas-pro.js', 'html2canvas-pro.min.js']) {
    // A plain script must work without a loader or dynamic code generation.
    const browser = {};
    browser.window = browser;
    const script = readFileSync(`node_modules/html2canvas-pro/dist/${filename}`, 'utf8');
    runInNewContext(script, browser, { filename, contextCodeGeneration: { strings: false, wasm: false } });
    assert.equal(browser.html2canvas, browser.html2canvasExports.default);
    checkApi(browser.html2canvasExports, filename === 'html2canvas-pro.js');
}
