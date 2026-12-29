// The operation being measured can itself be a timeout or a cancellation.
// Keep an independent deadline in Node so the caller can close the page
// even when the browser-side promise never settles.
export async function evaluateWithTimeout(page, label, operation, argument) {
    let timer;
    try {
        return await Promise.race([
            page.evaluate(operation, argument),
            new Promise((_, reject) => {
                timer = setTimeout(() => reject(new Error(`${label} timed out`)), 60_000);
            })
        ]);
    } finally {
        clearTimeout(timer);
    }
}
