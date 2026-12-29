// Check the exact files sent to npm without workspace paths or dev dependencies.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { rolldown } from 'rolldown';

const tarball = resolve(process.argv[2]);
const cwd = mkdtempSync(join(tmpdir(), 'html2canvas-consumer-'));
const run = (command, args) => execFileSync(command, args, { cwd, stdio: 'inherit' });

// Import the helpers from the installed package, with no renderer entry point.
// Keep names readable so the check identifies which subsystem leaked in.
async function checkHelperImports() {
    const helpers = [
        'Html2CanvasConfig',
        'PerformanceMonitor',
        'Validator',
        'createDefaultValidator',
        'createStrictValidator'
    ];
    const input = join(cwd, 'helpers.mjs');
    writeFileSync(input, `export { ${helpers.join(', ')} } from 'html2canvas-pro';\n`);
    const bundle = await rolldown({ cwd, input, platform: 'browser' });
    try {
        const { output } = await bundle.generate({ format: 'es' });
        assert.equal(output.length, 1);
        const [chunk] = output;
        assert.deepEqual(chunk.imports, []);
        assert.deepEqual([...chunk.exports].sort(), helpers);
        const retained = chunk.code.match(
            /\b(?:Tokenizer|ImageLoader|CanvasRenderer|parseFunctionArgs|borderColorForSide|VALID_VALUES|SVG_STYLE_PROPERTIES|GEORGIAN)\b/g
        );
        assert.deepEqual([...new Set(retained)], [], 'Helper imports retained rendering code');
    } finally {
        await bundle.close();
    }
}

try {
    const dest = join(cwd, 'node_modules', 'html2canvas-pro');
    mkdirSync(dest, { recursive: true });
    run('tar', ['-xzf', tarball, '--strip-components=1', '-C', dest]);
    const pkg = JSON.parse(readFileSync(join(dest, 'package.json'), 'utf8'));
    assert.deepEqual(Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies }), [], 'runtime dependencies');
    const workspace = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
    assert.deepEqual(pkg.browserslist, workspace.browserslist, 'browser support policy');
    await checkHelperImports();
    for (const filename of ['html2canvas-pro.js', 'html2canvas-pro.min.js']) {
        // Run the packed UMD as a script without a Node module loader.
        const browser = {};
        browser.window = browser;
        runInNewContext(readFileSync(join(dest, 'dist', filename), 'utf8'), browser, { filename });
        assert.equal(typeof browser.html2canvas, 'function');
        assert.equal(browser.html2canvas, browser.html2canvasExports.default);
        assert.equal(browser.html2canvas, browser.html2canvasExports.html2canvas);
        assert.equal(typeof browser.html2canvasExports.createStrictValidator, 'function');
    }
    run(process.execPath, [
        '--input-type=module',
        '-e',
        `import assert from 'node:assert/strict';
         import { createRequire } from 'node:module';
         import render, { html2canvas, createStrictValidator } from 'html2canvas-pro';
         assert.equal(typeof render, 'function');
         assert.equal(render, html2canvas);
         assert.equal(typeof createStrictValidator, 'function');
         const cjs = createRequire(import.meta.url)('html2canvas-pro');
         assert.equal(typeof cjs.html2canvas, 'function');
         assert.equal(cjs.default, cjs.html2canvas);
         assert.equal(typeof cjs.createStrictValidator, 'function');`
    ]);
    const checks = `
        const canvas: Promise<HTMLCanvasElement> = render(document.body, { scale: 2, imageTimeout: 500 });
        const options: Partial<import('html2canvas-pro').Options> = {
            signal: new AbortController().signal,
            onError(error) { error.message.toUpperCase(); },
            onProgress(phase, progress) { phase.toUpperCase(); progress.toFixed(2); },
            onclone(doc, cloned) { doc.body.contains(cloned); },
            validator: lib.createStrictValidator(['example.com'])
        };
        const named: typeof render = lib.html2canvas;
        named(document.body, options, new lib.Html2CanvasConfig({ window }));
        // @ts-expect-error The renderer expects a numeric scale.
        render(document.body, { scale: '2' });
        // @ts-expect-error The resource options must retain their types too.
        render(document.body, { imageTimeout: '500' });
        // @ts-expect-error Pass the signal, not its controller.
        render(document.body, { signal: new AbortController() });
        // @ts-expect-error Resource errors are Error instances.
        render(document.body, { onError(error: string) {} });
    `;
    writeFileSync(join(cwd, 'test.mts'), "import render, * as lib from 'html2canvas-pro';\n" + checks);
    writeFileSync(
        join(cwd, 'test.cts'),
        "import lib = require('html2canvas-pro');\nconst render = lib.html2canvas;\n" + checks
    );
    for (const compiler of ['typescript7/bin/tsc', 'typescript/bin/tsc6']) {
        const check = (...args) =>
            run(process.execPath, [
                resolve('node_modules', compiler),
                '--strict',
                '--noEmit',
                '--target',
                'es2022',
                ...args
            ]);
        check('--module', 'nodenext', '--skipLibCheck', 'false', 'test.mts', 'test.cts');
        check('--module', 'nodenext', '--skipLibCheck', 'true', 'test.mts', 'test.cts');
        check('--module', 'esnext', '--moduleResolution', 'bundler', '--skipLibCheck', 'false', 'test.mts');
    }
    console.info('Package imports and type checks passed');
} finally {
    rmSync(cwd, { recursive: true, force: true });
}
