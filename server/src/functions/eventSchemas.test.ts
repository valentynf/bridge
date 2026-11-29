import { describe, test, expect } from "vitest";
import {
    declareJackBonusSchema,
    declareSuitSchema,
    joinRoomSchema,
    playCardsSchema,
} from "./eventSchemas.js";

describe("joinRoomSchema", () => {
    test("Should accept a valid room code", () => {
        expect(joinRoomSchema.safeParse({ roomCode: "ab1c2" }).success).toBe(
            true
        );
    });

    test("Should reject a malformed room code", () => {
        expect(joinRoomSchema.safeParse({ roomCode: "AB1" }).success).toBe(
            false
        );
        expect(joinRoomSchema.safeParse({ roomCode: 12345 }).success).toBe(
            false
        );
    });
});

describe("playCardsSchema", () => {
    test("Should accept valid cards", () => {
        const result = playCardsSchema.safeParse({
            cardsToPlay: [
                { rank: "10", suit: "clubs" },
                { rank: "10", suit: "hearts" },
            ],
        });

        expect(result.success).toBe(true);
    });

    test("Should reject a payload that is not an array", () => {
        expect(playCardsSchema.safeParse({ cardsToPlay: 5 }).success).toBe(
            false
        );
    });

    test("Should reject an empty array", () => {
        expect(playCardsSchema.safeParse({ cardsToPlay: [] }).success).toBe(
            false
        );
    });

    test("Should reject an unknown rank or suit", () => {
        expect(
            playCardsSchema.safeParse({
                cardsToPlay: [{ rank: "2", suit: "clubs" }],
            }).success
        ).toBe(false);
        expect(
            playCardsSchema.safeParse({
                cardsToPlay: [{ rank: "10", suit: "swords" }],
            }).success
        ).toBe(false);
    });

    test("Should reject duplicate cards", () => {
        expect(
            playCardsSchema.safeParse({
                cardsToPlay: [
                    { rank: "10", suit: "clubs" },
                    { rank: "10", suit: "clubs" },
                ],
            }).success
        ).toBe(false);
    });
});

describe("declareSuitSchema", () => {
    test("Should accept a valid suit", () => {
        expect(declareSuitSchema.safeParse({ suit: "hearts" }).success).toBe(
            true
        );
    });

    test("Should reject an unknown suit", () => {
        expect(declareSuitSchema.safeParse({ suit: "swords" }).success).toBe(
            false
        );
    });
});

describe("declareJackBonusSchema", () => {
    test("Should accept a valid option", () => {
        expect(
            declareJackBonusSchema.safeParse({ option: "MINUS_20" }).success
        ).toBe(true);
    });

    test("Should reject an unknown option", () => {
        expect(
            declareJackBonusSchema.safeParse({ option: "WIN_GAME" }).success
        ).toBe(false);
    });
});
