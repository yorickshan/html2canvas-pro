// Check the exact files sent to npm without workspace paths or dev dependencies.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
    copyFileSync,
    mkdirSync,
    mkdtempSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { rolldown } from 'rolldown';

const tarball = resolve(process.argv[2]);
const cwd = mkdtempSync(join(tmpdir(), 'html2canvas-consumer-'));
const run = (command, args) => execFileSync(command, args, { cwd, stdio: 'inherit' });

// Check the actual tarball. Source maps are distributed separately, so no
// entry point should trigger a request for a missing debug asset.
function checkDistribution(dest) {
    let unpacked = 0;
    for (const entry of readdirSync(dest, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) continue;
        assert.ok(!entry.name.endsWith('.map'), `Unexpected npm source map: ${entry.name}`);
        unpacked += statSync(join(entry.parentPath, entry.name)).size;
    }
    const packed = statSync(tarball).size;
    console.info(`Package: ${packed} bytes compressed, ${unpacked} bytes unpacked`);
    // Keep the archive and installed files below half their 54d8444 sizes.
    assert.ok(packed * 2 < 2_554_176, 'Packed size regression');
    assert.ok(unpacked * 2 < 10_083_727, 'Unpacked size regression');
    // The regular entries have also halved. Keep the previously minified
    // entry and all gzip transfers below the old minified sizes.
    const original = { cjs: 859_832, 'esm.js': 859_563, js: 878_715, 'min.js': 454_954 };
    for (const [suffix, baseline] of Object.entries(original)) {
        const file = `html2canvas-pro.${suffix}`;
        const code = readFileSync(join(dest, 'dist', file));
        assert.ok(code.includes('Released under MIT License'), `${file} is missing its MIT notice`);
        assert.ok(!code.includes('sourceMappingURL='), `${file} has a dangling sourceMappingURL`);
        if (suffix === 'js' || suffix === 'min.js') {
            assert.equal(code.indexOf('\uFEFF'), 0, `${file} must identify its encoding on non-UTF-8 pages`);
        }
        const gzip = gzipSync(code, { level: 9 }).length;
        console.info(`${file}: ${code.length} bytes, ${gzip} bytes gzip`);
        assert.ok(code.length < (suffix === 'min.js' ? baseline : baseline / 2), `${file} size regression`);
        assert.ok(gzip < 160_667, `${file} exceeds the previous minified gzip size`);
    }
}

// Import the helpers from the installed package, with no renderer entry point.
// Check stable browser property names as well as unmangled source identifiers.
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
            /\b(?:Tokenizer|ImageLoader|CanvasRenderer|parseFunctionArgs|borderColorForSide|VALID_VALUES|SVG_STYLE_PROPERTIES|GEORGIAN|createElement|getImageData|drawImage|hypot|fround)\b/g
        );
        assert.deepEqual([...new Set(retained)], [], 'Helper imports retained rendering code');
        assert.ok(Buffer.byteLength(chunk.code) < 14 * 1024, 'Helper-only bundle exceeded 14 KiB');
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
    checkDistribution(dest);
    await checkHelperImports();
    copyFileSync(new URL('./check-package-runtime.mjs', import.meta.url), join(cwd, 'runtime.mjs'));
    run(process.execPath, ['runtime.mjs']);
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
