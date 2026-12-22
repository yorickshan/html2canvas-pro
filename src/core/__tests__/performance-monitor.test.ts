import type { Logger } from '../logger';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { PerformanceMonitor } from '../performance-monitor';

describe('PerformanceMonitor', () => {
    let monitor: PerformanceMonitor;

    beforeEach(() => {
        monitor = new PerformanceMonitor(null, true);
    });

    it('start and end track a metric', () => {
        monitor.start('test');
        const metric = monitor.end('test');
        expect(metric).toBeDefined();
        expect(metric!.name).toBe('test');
        expect(metric!.duration).toBeGreaterThanOrEqual(0);
    });

    it('getMetrics returns completed metrics', () => {
        monitor.start('a');
        monitor.end('a');
        expect(monitor.getMetrics().length).toBe(1);
    });

    it('getMetric retrieves by name', () => {
        monitor.start('specific');
        monitor.end('specific');
        const m = monitor.getMetric('specific');
        expect(m).toBeDefined();
        expect(m!.name).toBe('specific');
    });

    it('getMetric returns undefined for unknown name', () => {
        expect(monitor.getMetric('nonexistent')).toBeUndefined();
    });

    it('disabled monitor does not track', () => {
        const disabled = new PerformanceMonitor(null, false);
        disabled.start('x');
        const m = disabled.end('x');
        expect(m).toBeUndefined();
        expect(disabled.getMetrics().length).toBe(0);
    });

    it('isEnabled reflects constructor param', () => {
        expect(new PerformanceMonitor(null, true).isEnabled()).toBe(true);
        expect(new PerformanceMonitor(null, false).isEnabled()).toBe(false);
    });

    it('clear removes all metrics', () => {
        monitor.start('a');
        monitor.end('a');
        monitor.start('b');
        monitor.end('b');
        monitor.clear();
        expect(monitor.getMetrics().length).toBe(0);
    });

    it('uses the outer timer for percentages without adding phases twice', () => {
        const clock = vi.spyOn(performance, 'now');
        try {
            clock.mockReturnValueOnce(0).mockReturnValueOnce(1).mockReturnValueOnce(5).mockReturnValueOnce(10);
            monitor.start('total');
            monitor.start('parse');
            monitor.end('parse');
            monitor.end('total');
            const summary = monitor.getSummary();
            expect(summary.totalDuration).toBe(10);
            expect(summary.breakdown).toEqual([{ name: 'parse', duration: 4, percentage: '40.0%' }]);
            expect(summary.metrics).toHaveLength(2);
        } finally {
            clock.mockRestore();
        }
    });

    it('getSummary returns breakdown', () => {
        monitor.start('x');
        monitor.end('x');
        const summary = monitor.getSummary();
        expect(summary.totalDuration).toBeGreaterThanOrEqual(0);
        expect(summary.breakdown.length).toBe(1);
        expect(summary.breakdown[0]?.name).toBe('x');
    });

    it('getActiveMetrics returns active metric names', () => {
        monitor.start('active1');
        monitor.start('active2');
        expect(monitor.getActiveMetrics()).toContain('active1');
        expect(monitor.getActiveMetrics()).toContain('active2');
        monitor.end('active1');
        expect(monitor.getActiveMetrics()).not.toContain('active1');
    });

    it('end without start returns undefined', () => {
        expect(monitor.end('never_started')).toBeUndefined();
    });

    it('ends failed synchronous and asynchronous measurements and rethrows', async () => {
        const failure = new Error('measurement failure');
        expect(() =>
            monitor.measure('sync', () => {
                throw failure;
            })
        ).toThrow(failure);
        await expect(
            monitor.measureAsync('async', async () => {
                throw failure;
            })
        ).rejects.toBe(failure);
        await expect(monitor.measureAsync('success', async () => 42)).resolves.toBe(42);
        expect(monitor.getActiveMetrics()).toEqual([]);
        expect(monitor.getMetrics().map((metric) => metric.name)).toEqual(['sync', 'async', 'success']);
    });

    it('logs phase timings in descending order with the wall-clock fallback', () => {
        const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn() };
        const now = vi.spyOn(Date, 'now');
        vi.stubGlobal('performance', undefined);
        try {
            const timed = new PerformanceMonitor(logger as unknown as Logger);
            timed.logSummary();
            expect(logger.info).not.toHaveBeenCalled();
            now.mockReturnValue(5);
            timed.start('first');
            now.mockReturnValue(7);
            timed.end('first');
            timed.start('second');
            now.mockReturnValue(15);
            timed.end('second');
            timed.logSummary();
            expect(logger.info.mock.calls[0]?.[0]).toContain('10.00ms');
            expect(logger.info.mock.calls[1]?.[0]).toContain('second');
            expect(logger.info.mock.calls[2]?.[0]).toContain('first');
            expect(timed.getMetrics().map((metric) => metric.name)).toEqual(['first', 'second']);
        } finally {
            vi.unstubAllGlobals();
            now.mockRestore();
        }
    });

    it('measure sync function', () => {
        const result = monitor.measure('sync', () => 42);
        expect(result).toBe(42);
        expect(monitor.getMetric('sync')).toBeDefined();
    });
});
