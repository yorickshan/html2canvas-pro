// Check the exact files sent to npm without workspace paths or dev dependencies.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const tarball = resolve(process.argv[2]);
const cwd = mkdtempSync(join(tmpdir(), 'html2canvas-consumer-'));
const run = (command, args) => execFileSync(command, args, { cwd, stdio: 'inherit' });
try {
    const dest = join(cwd, 'node_modules', 'html2canvas-pro');
    mkdirSync(dest, { recursive: true });
    run('tar', ['-xzf', tarball, '--strip-components=1', '-C', dest]);
    run(process.execPath, [
        '--input-type=module',
        '-e',
        `import assert from 'node:assert/strict';
         import { createRequire } from 'node:module';
         import render, { html2canvas, createStrictValidator } from 'html2canvas-pro';
         assert.equal(typeof render, 'function');
         assert.equal(render, html2canvas);
         assert.equal(typeof createStrictValidator, 'function');
         assert.equal(typeof createRequire(import.meta.url)('html2canvas-pro').html2canvas, 'function');`
    ]);
    const checks = `
        const canvas: Promise<HTMLCanvasElement> = render(document.body, { scale: 2, imageTimeout: 500 });
        // @ts-expect-error The renderer expects a numeric scale.
        render(document.body, { scale: '2' });
        // @ts-expect-error The resource options must retain their types too.
        render(document.body, { imageTimeout: '500' });
    `;
    writeFileSync(join(cwd, 'test.mts'), "import render from 'html2canvas-pro';\n" + checks);
    writeFileSync(
        join(cwd, 'test.cts'),
        "import lib = require('html2canvas-pro');\nconst render = lib.html2canvas;\n" + checks
    );
    const check = (...args) =>
        run(resolve('node_modules/.bin/tsc'), ['--strict', '--noEmit', '--target', 'es2022', ...args]);
    check('--module', 'nodenext', '--skipLibCheck', 'false', 'test.mts', 'test.cts');
    check('--module', 'nodenext', '--skipLibCheck', 'true', 'test.mts', 'test.cts');
    check('--module', 'esnext', '--moduleResolution', 'bundler', '--skipLibCheck', 'false', 'test.mts');
    console.info('Package imports and type checks passed');
} finally {
    rmSync(cwd, { recursive: true, force: true });
}
