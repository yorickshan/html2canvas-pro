import { describe, it, expect, vi } from 'vitest';
import { throwIfAborted, waitWithAbort } from '../abort-helper';

describe('throwIfAborted', () => {
    it('does not throw when signal is undefined', () => {
        expect(() => throwIfAborted(undefined)).not.toThrow();
    });

    it('does not throw when signal.aborted is false', () => {
        expect(() => throwIfAborted({ aborted: false } as AbortSignal)).not.toThrow();
    });

    it('throws DOMException with name AbortError when signal.aborted is true', () => {
        expect(() => throwIfAborted({ aborted: true } as AbortSignal)).toThrow(DOMException);
        try {
            throwIfAborted({ aborted: true } as AbortSignal);
        } catch (e) {
            expect((e as DOMException).name).toBe('AbortError');
        }
    });
});

describe('waitWithAbort', () => {
    it('removes the abort handler on success and failure', async () => {
        const { signal } = new AbortController();
        const add = vi.spyOn(signal, 'addEventListener');
        const remove = vi.spyOn(signal, 'removeEventListener');
        await expect(waitWithAbort(Promise.resolve(5), signal)).resolves.toBe(5);
        await expect(waitWithAbort(Promise.reject(new Error('load')), signal)).rejects.toThrow('load');
        expect(remove).toHaveBeenCalledTimes(2);
        for (const [, handler] of add.mock.calls) expect(remove).toHaveBeenCalledWith('abort', handler);
    });

    it('rejects a pending task and observes its later rejection', async () => {
        const controller = new AbortController();
        let fail!: (error: Error) => void;
        const waiting = waitWithAbort(
            new Promise((_, reject) => {
                fail = reject;
            }),
            controller.signal
        );
        controller.abort();
        await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
        fail(new Error('late failure'));
        await expect(waitWithAbort(Promise.resolve(), controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    });
});
