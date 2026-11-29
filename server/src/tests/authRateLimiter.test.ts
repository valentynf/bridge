import { describe, test, expect, vi } from "vitest";
import { createAuthRateLimiter } from "../functions/authRateLimiter.js";

describe("createAuthRateLimiter", () => {
    test("Should allow up to the limit and block after it", () => {
        const limiter = createAuthRateLimiter(3, 60 * 1000);

        expect(limiter.check("1.1.1.1")).toBe(true);
        expect(limiter.check("1.1.1.1")).toBe(true);
        expect(limiter.check("1.1.1.1")).toBe(true);
        expect(limiter.check("1.1.1.1")).toBe(false);
    });

    test("Should track ips separately", () => {
        const limiter = createAuthRateLimiter(1, 60 * 1000);

        expect(limiter.check("1.1.1.1")).toBe(true);
        expect(limiter.check("2.2.2.2")).toBe(true);
        expect(limiter.check("1.1.1.1")).toBe(false);
    });

    test("Should drop expired entries", () => {
        vi.useFakeTimers();
        const limiter = createAuthRateLimiter(1, 60 * 1000);

        expect(limiter.check("1.1.1.1")).toBe(true);
        vi.advanceTimersByTime(60 * 1000 + 1);

        expect(limiter.check("1.1.1.1")).toBe(true);
        vi.useRealTimers();
    });
});
