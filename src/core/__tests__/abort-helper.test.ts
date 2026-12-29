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
    it.each([false, true])('shares one subscription across cancelled and live waits (failure=%s)', async (fail) => {
        let finish!: () => void;
        const value = { width: 100 };
        const reason = new Error('origin check failed');
        const work = new Promise<typeof value>((resolve, reject) => {
            finish = () => (fail ? reject(reason) : resolve(value));
        });
        const subscribe = vi.spyOn(work, 'then');
        for (let i = 0; i < 32; i++) {
            const controller = new AbortController();
            const wait = waitWithAbort(work, controller.signal);
            controller.abort();
            await expect(wait).rejects.toMatchObject({ name: 'AbortError' });
        }
        const first = waitWithAbort(work, new AbortController().signal);
        const second = waitWithAbort(work, new AbortController().signal);
        expect(subscribe).toHaveBeenCalledOnce();
        finish();
        for (const active of [first, second]) {
            if (fail) await expect(active).rejects.toBe(reason);
            else await expect(active).resolves.toBe(value);
        }
        // New waits after settlement must not use the drained subscriber list.
        const later = waitWithAbort(work, new AbortController().signal);
        if (fail) await expect(later).rejects.toBe(reason);
        else await expect(later).resolves.toBe(value);
    });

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
        const add = vi.spyOn(controller.signal, 'addEventListener');
        const remove = vi.spyOn(controller.signal, 'removeEventListener');
        let fail!: (error: Error) => void;
        const waiting = waitWithAbort(
            new Promise((_, reject) => {
                fail = reject;
            }),
            controller.signal
        );
        controller.abort();
        await expect(waiting).rejects.toMatchObject({ name: 'AbortError' });
        expect(remove).toHaveBeenCalledExactlyOnceWith('abort', add.mock.calls[0]![1]);
        fail(new Error('late failure'));
        await expect(waitWithAbort(Promise.resolve(), controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
        expect(remove).toHaveBeenCalledTimes(1);
    });
});
