import html2canvas from 'html2canvas-pro';

/**
 * Keep one preview up to date as the page changes. Use a separate instance
 * for each independent preview and call cancel() when it is unmounted.
 */
export function createPreview(show: (canvas: HTMLCanvasElement) => void, onError?: (error: Error) => void) {
    let active: AbortController | undefined;

    const cancel = () => {
        active?.abort();
        active = undefined;
    };

    const refresh = async (target: HTMLElement): Promise<void> => {
        cancel();
        const controller = new AbortController();
        active = controller;
        try {
            const canvas = await html2canvas(target, { signal: controller.signal, onError });
            if (active === controller) show(canvas);
        } catch (error) {
            if (!controller.signal.aborted || !(error instanceof DOMException) || error.name !== 'AbortError') {
                throw error;
            }
        } finally {
            if (active === controller) active = undefined;
        }
    };

    return { refresh, cancel };
}
