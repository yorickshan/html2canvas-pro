/**
 * Cancelled renders must let go of caller state even if a custom origin
 * check remains pending. Unresolved progress and error handlers must also
 * release the capture that invoked them. Chromium exposes ArrayBuffer storage separately
 * from the JS heap, so a known payload makes a retained callback visible.
 *
 * corepack pnpm build
 * BENCH_BASELINE=/path/to/before.js node scripts/benchmarks/cancellation.bench.mjs
 */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { evaluateWithTimeout } from './evaluate.mjs';

const batchSize = 50;
const payloadBytes = 256 * 1024;
const browser = await chromium.launch();

async function measure(bundle, scenario) {
    const timeout = scenario === 'Image timeout';
    const decode = scenario === 'Pending decode';
    const cancel = scenario === 'Cancellation' || decode;
    const progress = scenario === 'Pending progress';
    const error = scenario === 'Pending error';
    const page = await browser.newPage();
    try {
        const session = await page.context().newCDPSession(page);
        await page.setContent('<!doctype html><main style="width:8px;height:8px"></main>');
        await page.addScriptTag({ path: bundle });
        await page.evaluate(
            ({ timeout, cancel, progress, error, decode, payloadBytes }) => {
                const target = document.querySelector('main');
                target.style.backgroundImage = 'url(' + document.createElement('canvas').toDataURL() + ')';
                // Keep the same promise reachable across every capture and GC.
                const pending = new Promise(() => {});
                let checks = 0;
                let failures = 0;
                let cancelled = 0;
                const capture = async () => {
                    const payload = new Uint8Array(payloadBytes);
                    payload.fill(1);
                    const controller = new AbortController();
                    const original = HTMLImageElement.prototype.decode;
                    if (decode) {
                        HTMLImageElement.prototype.decode = () => {
                            queueMicrotask(() => controller.abort());
                            return pending;
                        };
                    }
                    try {
                        const result = await html2canvas(target, {
                            scale: 1,
                            logging: false,
                            signal: cancel ? controller.signal : undefined,
                            imageTimeout: timeout ? 20 : 0,
                            customIsSameOrigin: () => {
                                checks++;
                                if (progress || decode) return true;
                                if (error) return Promise.reject(new Error('test resource'));
                                if (cancel) queueMicrotask(() => controller.abort());
                                return pending;
                            },
                            onProgress: progress ? () => pending : undefined,
                            onError: () => {
                                failures += payload[0];
                                if (error) return pending;
                            }
                        });
                        result.width = 0;
                    } catch (error) {
                        if (error.name !== 'AbortError') throw error;
                        cancelled++;
                    } finally {
                        if (decode) HTMLImageElement.prototype.decode = original;
                    }
                };
                window.captureBatch = async (n) => {
                    for (let i = 0; i < n; i++) await capture();
                    return { checks, failures, cancelled, frames: document.querySelectorAll('iframe').length };
                };
            },
            { timeout, cancel, progress, error, decode, payloadBytes }
        );
        const sample = async (count) => {
            const stats = await evaluateWithTimeout(page, scenario + ' batch', (n) => window.captureBatch(n), count);
            assert.equal(stats.frames, 0);
            assert.equal(stats.cancelled, cancel ? stats.checks : 0);
            assert.equal(stats.failures, timeout || error ? stats.checks : 0);
            await session.send('HeapProfiler.collectGarbage');
            await session.send('HeapProfiler.collectGarbage');
            const { backingStorageSize } = await session.send('Runtime.getHeapUsage');
            assert.ok(Number.isFinite(backingStorageSize));
            return { checks: stats.checks, bytes: backingStorageSize };
        };
        const before = await sample(3);
        const after = await sample(batchSize);
        assert.equal(after.checks - before.checks, batchSize);
        return after.bytes - before.bytes;
    } finally {
        await page.close();
    }
}

try {
    console.log(`Chromium ${browser.version()}, ${batchSize} renders, ${payloadBytes} bytes per callback`);
    const current = fileURLToPath(new URL('../../dist/html2canvas-pro.js', import.meta.url));
    for (const scenario of ['Cancellation', 'Image timeout', 'Pending progress', 'Pending error', 'Pending decode']) {
        console.log(scenario);
        if (process.env.BENCH_BASELINE)
            console.log('local baseline', await measure(process.env.BENCH_BASELINE, scenario));
        const growth = await measure(current, scenario);
        console.log('current', growth, 'bytes after GC');
        assert.ok(growth < payloadBytes, 'retained callback payload');
    }
} finally {
    await browser.close();
}
