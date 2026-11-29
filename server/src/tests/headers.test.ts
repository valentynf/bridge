import { describe, test, expect } from "vitest";
import request from "supertest";
import app from "../app.js";

describe("security headers", () => {
    test("Should set security headers and hide the stack", async () => {
        const response = await request(app).get("/health");

        expect(response.headers["x-content-type-options"]).toBe("nosniff");
        expect(response.headers["x-frame-options"]).toBe("SAMEORIGIN");
        expect(response.headers["x-powered-by"]).toBeUndefined();
    });
});
