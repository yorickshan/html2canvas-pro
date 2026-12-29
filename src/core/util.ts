export const SMALL_IMAGE = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

/**
 * Indexed access where the shape/arity is guaranteed by construction (the CSS
 * grammar or a preceding length check). Throws on the impossible case instead
 * of silently propagating `undefined`.
 */
export const at = <T>(items: readonly T[], index: number): T => {
    const value = items[index];
    if (value === undefined) {
        throw new Error(`Missing element at index ${index}`);
    }
    return value;
};

// Hooks and DOM accessors can reject with any value. Failure reporting
// must not turn an optional resource into a fatal render error.
export const errorDetails = (reason: unknown): { error: Error; message: string } => {
    try {
        const error = reason instanceof Error ? reason : new Error(String(reason));
        return { error, message: String(error.message) };
    } catch {
        const error = new Error('Unknown error');
        return { error, message: error.message };
    }
};
