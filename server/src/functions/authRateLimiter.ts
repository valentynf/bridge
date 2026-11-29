export const createAuthRateLimiter = (
    maxPerWindow: number,
    windowMs: number
) => {
    const attempts = new Map<string, { count: number; windowStart: number }>();

    return {
        check: (ip: string): boolean => {
            const now = Date.now();

            for (const [key, entry] of attempts) {
                if (now - entry.windowStart > windowMs) {
                    attempts.delete(key);
                }
            }

            const entry = attempts.get(ip);
            if (!entry) {
                attempts.set(ip, { count: 1, windowStart: now });
                return true;
            }
            if (entry.count >= maxPerWindow) {
                return false;
            }

            entry.count++;
            return true;
        },
        reset: (): void => {
            attempts.clear();
        },
    };
};
