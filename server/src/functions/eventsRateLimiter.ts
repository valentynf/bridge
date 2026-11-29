import type { ClientToServerEvents } from "../../../shared/types.js";

export const createEventsRateLimiter = (
    maxPerWindow: number,
    windowMs: number
) => {
    const events = new Map<string, { count: number; windowStart: number }>();

    return {
        check: (
            userId: string,
            eventName: keyof ClientToServerEvents
        ): boolean => {
            const key = `${userId}:${eventName}`;
            const now = Date.now();

            for (const [entryKey, entry] of events) {
                if (now - entry.windowStart > windowMs) {
                    events.delete(entryKey);
                }
            }

            const entry = events.get(key);

            if (!entry || now - entry.windowStart > windowMs) {
                events.set(key, { count: 1, windowStart: now });
                return true;
            }
            if (entry.count >= maxPerWindow) {
                return false;
            }

            entry.count++;
            return true;
        },
        reset: (): void => {
            events.clear();
        },
    };
};
