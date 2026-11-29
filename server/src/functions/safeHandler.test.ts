import { describe, test, expect, vi } from "vitest";
import { safeHandler } from "./safeHandler.js";

describe("safeHandler", () => {
    test("Should pass the payload to the handler", () => {
        const handler = vi.fn();
        const onError = vi.fn();

        safeHandler(handler, onError)({ roomCode: "ab1c2" });

        expect(handler).toHaveBeenCalledWith({ roomCode: "ab1c2" });
        expect(onError).not.toHaveBeenCalled();
    });

    test("Should call onError instead of throwing", () => {
        const error = new Error("boom");
        const onError = vi.fn();

        expect(() =>
            safeHandler(() => {
                throw error;
            }, onError)()
        ).not.toThrow();
        expect(onError).toHaveBeenCalledWith(error);
    });
});
