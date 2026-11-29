import { describe, test, expect } from "vitest";
import request from "supertest";
import app from "../app.js";

describe("GET /health", () => {
    test("Should returns 200 when the database is reachable", async () => {
        const response = await request(app).get("/health");

        expect(response.status).toBe(200);
        expect(response.body).toEqual({ status: "ok" });
    });
});
