import { beforeEach, afterEach, describe, expect, test, vi } from "vitest";
import { createEventsRateLimiter } from "../functions/eventsRateLimiter.js";

describe("createEventsRateLimiter", () => {
    beforeEach(() => {
        vi.useFakeTimers();
        vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    test("Should allow first event", () => {
        const { check } = createEventsRateLimiter(2, 1000);

        expect(check("user01", "draw_card")).toBeTruthy();
    });

    test("Should allow events under the limit within the time window", () => {
        const { check } = createEventsRateLimiter(2, 1000);

        expect(check("user01", "draw_card")).toBeTruthy();
        expect(check("user01", "draw_card")).toBeTruthy();
    });

    test("Should reject events over the limit within the time window", () => {
        const { check } = createEventsRateLimiter(2, 1000);

        check("user01", "draw_card");
        check("user01", "draw_card");
        expect(check("user01", "draw_card")).toBeFalsy();
    });

    test("Should allow events after window expired", () => {
        const { check } = createEventsRateLimiter(2, 1000);

        check("user01", "draw_card");
        check("user01", "draw_card");
        check("user01", "draw_card");

        vi.advanceTimersByTime(1001);

        expect(check("user01", "draw_card")).toBeTruthy();
    });

    test("Should have different budget for different events", () => {
        const { check } = createEventsRateLimiter(2, 1000);
        check("user01", "draw_card");
        check("user01", "draw_card");
        check("user01", "draw_card");
        expect(check("user01", "end_turn")).toBeTruthy();
    });

    test("Should have different budget for different users", () => {
        const { check } = createEventsRateLimiter(2, 1000);
        check("user01", "draw_card");
        check("user01", "draw_card");
        check("user01", "draw_card");
        expect(check("user02", "draw_card")).toBeTruthy();
    });
});
