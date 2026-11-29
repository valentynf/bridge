export const safeHandler =
    (handler: (payload?: unknown) => void, onError: (error: unknown) => void) =>
    (payload?: unknown): void => {
        try {
            handler(payload);
        } catch (error) {
            onError(error);
        }
    };
