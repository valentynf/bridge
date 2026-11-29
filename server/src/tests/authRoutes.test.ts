import { describe, beforeEach, afterAll, test, expect } from "vitest";
import request from "supertest";
import app from "../app.js";
import { loginLimiter, registerLimiter } from "../routes/authRoutes.js";
import { db } from "../db/index.js";
import { users } from "../db/schema.js";

describe("auth routes", () => {
    beforeEach(async () => {
        await db.delete(users);
        loginLimiter.reset();
        registerLimiter.reset();
    });

    afterAll(async () => {
        await db.delete(users);
    });

    test("POST /register — should create user and return 201", async () => {
        const response = await request(app).post("/api/auth/register").send({
            email: "test@test.com",
            password: "password123",
            nickname: "testuser",
        });

        expect(response.status).toBe(201);
        expect(response.body).toEqual({
            id: expect.any(String),
            email: "test@test.com",
            nickname: "testuser",
        });
    });

    test("POST /register — invalid input - should return 400", async () => {
        const response = await request(app).post("/api/auth/register").send({
            email: "test5t.com",
            password: "pa",
            nickname: "testusertest",
        });

        expect(response.status).toBe(400);
        expect(response.body).toEqual({ error: "Invalid input" });
    });

    test("POST /register — existing email - should return 409", async () => {
        await request(app).post("/api/auth/register").send({
            email: "test@test.com",
            password: "password123",
            nickname: "testuser",
        });

        const response = await request(app).post("/api/auth/register").send({
            email: "test@test.com",
            password: "qwerytyd123",
            nickname: "testuser1",
        });

        expect(response.status).toBe(409);
        expect(response.body).toEqual({
            error: "Email or nickname already taken",
        });
    });

    test("POST /login - should return 200 and user object", async () => {
        const registerResponse = await request(app)
            .post("/api/auth/register")
            .send({
                email: "test@test.com",
                password: "password123",
                nickname: "testuser",
            });
        const { id } = registerResponse.body;
        const response = await request(app).post("/api/auth/login").send({
            identifier: "testuser",
            password: "password123",
        });
        expect(response.status).toBe(200);
        expect(response.body).toEqual({
            id,
            nickname: "testuser",
            email: "test@test.com",
        });
    });

    test("POST /login - wrong password - should return 401 and error", async () => {
        await request(app).post("/api/auth/register").send({
            email: "test@test.com",
            password: "password123",
            nickname: "testuser",
        });
        const response = await request(app).post("/api/auth/login").send({
            identifier: "testuser",
            password: "password12",
        });
        expect(response.status).toBe(401);
        expect(response.body).toEqual({
            error: "Invalid credentials",
        });
    });

    test("POST /login - non-exsitent user - should return 401 and error", async () => {
        const response = await request(app).post("/api/auth/login").send({
            identifier: "testuser",
            password: "password12",
        });
        expect(response.status).toBe(401);
        expect(response.body).toEqual({
            error: "Invalid credentials",
        });
    });

    test("POST /login - should set token cookie", async () => {
        await request(app).post("/api/auth/register").send({
            email: "test@test.com",
            password: "password123",
            nickname: "testuser",
        });

        const response = await request(app).post("/api/auth/login").send({
            identifier: "testuser",
            password: "password123",
        });

        expect(response.status).toBe(200);
        const cookies = response.headers["set-cookie"];
        expect(cookies).toBeDefined();
        expect(cookies[0]).toContain("token=");
        expect(cookies[0]).toContain("HttpOnly");
    });

    test("GET /me - should return 200 for valid cookie", async () => {
        const registerResponse = await request(app)
            .post("/api/auth/register")
            .send({
                email: "test@test.com",
                password: "password123",
                nickname: "testuser",
            });
        const cookie = registerResponse.headers["set-cookie"];
        const meResponse = await request(app)
            .get("/api/auth/me")
            .set("Cookie", cookie);
        expect(meResponse.status).toBe(200);
    });

    test("GET /me - should return 401 for no cookie", async () => {
        const meResponse = await request(app).get("/api/auth/me");
        expect(meResponse.status).toBe(401);
    });

    test("GET /me - should return 401 for invalid cookie", async () => {
        const meResponse = await request(app)
            .get("/api/auth/me")
            .set("Cookie", "token=hackertoken");
        expect(meResponse.status).toBe(401);
    });

    test("POST /logout - should clear token cookie", async () => {
        const response = await request(app).post("/api/auth/logout");
        expect(response.status).toBe(200);
        const cookies = response.headers["set-cookie"];
        expect(cookies).toBeDefined();
        expect(cookies[0]).toContain("token=;");
    });

    test("POST /login — should return 429 after 5 attempts", async () => {
        const attempt = () =>
            request(app).post("/api/auth/login").send({
                identifier: "nobody@test.com",
                password: "password123",
            });

        for (let i = 0; i < 5; i++) {
            expect((await attempt()).status).toBe(401);
        }
        const response = await attempt();

        expect(response.status).toBe(429);
        expect(response.body).toEqual({ error: "Too many requests" });
    });
});
