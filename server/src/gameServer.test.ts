import { Server } from "socket.io";
import { io as ioc, type Socket as ClientSocket } from "socket.io-client";
import {
    afterAll,
    afterEach,
    beforeAll,
    beforeEach,
    describe,
    expect,
    test,
    vi,
} from "vitest";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { GameServer } from "./gameServer.js";
import type {
    Card,
    ClientToServerEvents,
    LobbyRoom,
    ServerToClientEvents,
} from "../../shared/types.js";
import { reverseDealCards, shuffleDeck } from "./functions/deck.js";
import { areSameCards } from "./functions/utility.js";
import { MAX_ROOM_SIZE, START_HAND_SIZE } from "../../shared/consts.js";
import type { SocketData } from "./types/socketio.js";
import { db } from "./db/index.js";
import { users } from "./db/schema.js";
import { signToken } from "./functions/jwt.js";
import type { InferSelectModel } from "drizzle-orm";
import { socketAuth } from "./middlewares/socketAuth.js";
import { createEventsRateLimiter } from "./functions/eventsRateLimiter.js";

describe("registerSocketEvents", () => {
    let io: Server<
        ClientToServerEvents,
        ServerToClientEvents,
        Record<string, never>,
        SocketData
    >;
    let gameServer: GameServer;
    let tokens: string[];
    let insertedUsers: InferSelectModel<typeof users>[];
    let port: number;
    const getScore = (
        scores: { playerId: string; score: number }[],
        playerIndex: number
    ): number | undefined =>
        scores.find((s) => s.playerId === insertedUsers[playerIndex].id)?.score;
    const rooms: Map<string, LobbyRoom> = new Map<string, LobbyRoom>();
    const userRooms: Map<string, string> = new Map<string, string>();
    const clientSockets: ClientSocket<
        ServerToClientEvents,
        ClientToServerEvents
    >[] = [];
    const extraSockets: ClientSocket<
        ServerToClientEvents,
        ClientToServerEvents
    >[] = [];
    const rateLimiter = createEventsRateLimiter(10, 1000);
    const TEST_GRACE_MS = 300;
    const mathRandomSpy = vi.spyOn(Math, "random");
    let predictableDeck: Card[] | undefined = undefined;
    const predictableShuffleDeck = (unshuffledDeck: Card[]): Card[] => {
        if (predictableDeck) return predictableDeck;
        return shuffleDeck(unshuffledDeck);
    };

    beforeAll(async () => {
        const httpServer = createServer();
        io = new Server<
            ClientToServerEvents,
            ServerToClientEvents,
            Record<string, never>,
            SocketData
        >(httpServer);
        io.use(socketAuth);
        gameServer = new GameServer(io, {
            customShuffle: predictableShuffleDeck,
            rooms,
            userRooms,
            graceMs: TEST_GRACE_MS,
            lobbyGraceMs: TEST_GRACE_MS,
            roomIdleMs: 1000,
            sweepIntervalMs: 20,
            rateLimiter,
        });

        await db.delete(users);
        insertedUsers = await db
            .insert(users)
            .values([
                {
                    email: "u1@t.com",
                    nickname: "testUser1",
                    passwordHash: "hash",
                },
                {
                    email: "u2@t.com",
                    nickname: "testUser2",
                    passwordHash: "hash",
                },
                {
                    email: "u3@t.com",
                    nickname: "testUser3",
                    passwordHash: "hash",
                },
                {
                    email: "u4@t.com",
                    nickname: "testUser4",
                    passwordHash: "hash",
                },
                {
                    email: "u5@t.com",
                    nickname: "testUser5",
                    passwordHash: "hash",
                },
            ])
            .returning();

        tokens = insertedUsers.map((u) => signToken({ userId: u.id }));

        await new Promise<void>((resolve) => {
            httpServer.listen(() => resolve());
        });
        port = (httpServer.address() as AddressInfo).port;

        for (let i = 0; i < 5; i++) {
            const clientSocket = ioc(`http://localhost:${port}`, {
                extraHeaders: { Cookie: `token=${tokens[i]}` },
            });
            clientSockets.push(clientSocket);
        }
        gameServer.registerSocketEvents();

        await Promise.all(
            clientSockets.map(
                (clientSocket) =>
                    new Promise((res) => {
                        clientSocket.on("connect", () => res(undefined));
                    })
            )
        );
    });

    afterAll(async () => {
        await db.delete(users);
        mathRandomSpy.mockRestore();
        io.close();
        clientSockets.forEach((clientSocket) => {
            clientSocket.disconnect();
        });
    });

    afterEach(() => {
        rateLimiter.reset();
        return new Promise<void>((resolve) => {
            extraSockets.forEach((extraSocket) => {
                extraSocket.removeAllListeners();
                extraSocket.disconnect();
            });
            extraSockets.length = 0;
            clientSockets.forEach((clientSocket) => {
                clientSocket.removeAllListeners();
                clientSocket.disconnect();
            });
            rooms.forEach((_, roomId) => io.socketsLeave(roomId));
            rooms.clear();
            userRooms.clear();

            clientSockets.forEach((clientSocket) => clientSocket.connect());
            Promise.all(
                clientSockets.map(
                    (clientSocket) =>
                        new Promise((res) => {
                            clientSocket.once("connect", () => res(undefined));
                        })
                )
            ).then(() => resolve());
        });
    });

    describe("create_room", () => {
        test("Should create room", () => {
            const roomCreatedPromise = new Promise<void>((resolve) => {
                clientSockets[0].on("room_created", ({ roomCode }) => {
                    expect(typeof roomCode).toBe("string");
                    expect(roomCode.length).toBe(5);
                    resolve();
                });
            });

            const roomJoinedPromise = new Promise<void>((resolve) => {
                clientSockets[0].on("room_updated", ({ roomMembers }) => {
                    expect(roomMembers.length).toBe(1);
                    resolve();
                });
            });
            clientSockets[0].emit("create_room");
            return Promise.all([roomCreatedPromise, roomJoinedPromise]);
        });
        test("Should receive error, already in a room", () => {
            return new Promise<void>((resolve) => {
                clientSockets[0].on("error", ({ error }) => {
                    expect(error.includes("already in the room")).toBe(true);
                    resolve();
                });
                clientSockets[0].once("room_created", () => {
                    clientSockets[0].emit("create_room");
                });
                clientSockets[0].emit("create_room");
            });
        });
    });
    describe("join_room", () => {
        test("Should join room", () => {
            return new Promise<void>((resolve) => {
                clientSockets[1].on("room_updated", ({ roomMembers }) => {
                    expect(roomMembers.length).toBe(2);
                    expect(
                        roomMembers.every(
                            ({ id }) =>
                                id === insertedUsers[0].id ||
                                id === insertedUsers[1].id
                        )
                    ).toBe(true);
                    resolve();
                });

                clientSockets[0].on("room_created", ({ roomCode }) => {
                    clientSockets[1].emit("join_room", {
                        roomCode,
                    });
                });

                clientSockets[0].emit("create_room");
            });
        });
        test("Should receive error, already in a room", () => {
            return new Promise<void>((resolve) => {
                clientSockets[1].on("error", ({ error }) => {
                    expect(error.includes("already in the room")).toBe(true);
                    resolve();
                });
                clientSockets[0].on("room_created", ({ roomCode }) => {
                    clientSockets[1].once("room_updated", () => {
                        clientSockets[1].emit("join_room", { roomCode });
                    });
                    clientSockets[1].emit("join_room", { roomCode });
                });
                clientSockets[0].emit("create_room");
            });
        });
        test("Should receive error, non-existing room", () => {
            return new Promise<void>((resolve) => {
                clientSockets[0].on("error", ({ error }) => {
                    expect(error.includes(`doesn't exist`)).toBe(true);
                    resolve();
                });
                clientSockets[0].emit("join_room", {
                    roomCode: "noice",
                });
            });
        });
        test("Should receive error, full room", () => {
            return new Promise<void>((resolve) => {
                let roomCode: string;
                clientSockets[0].on(
                    "room_created",
                    (payload) => (roomCode = payload.roomCode)
                );
                clientSockets[0].once("room_updated", () => {
                    clientSockets[1].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[1].once("room_updated", () => {
                    clientSockets[2].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[2].once("room_updated", () => {
                    clientSockets[3].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[3].once("room_updated", () => {
                    clientSockets[4].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[4].on("error", ({ error }) => {
                    expect(error.includes(`is full`)).toBe(true);
                    resolve();
                });

                clientSockets[0].emit("create_room");
            });
        });
        test("Should receive error, game in progress", () => {
            return new Promise<void>((resolve) => {
                rooms.set("a1b2c", {
                    id: "a1b2c",
                    status: "in_progress",
                    members: [],
                    gameState: undefined,
                    lastActivityAt: Date.now(),
                });
                clientSockets[0].on("error", ({ error }) => {
                    expect(error.includes("in progress")).toBe(true);
                    resolve();
                });
                clientSockets[0].emit("join_room", {
                    roomCode: "a1b2c",
                });
            });
        });
        test("Should receive error, roomCode do not pass validation", () => {
            const errorReceivedPromise = new Promise<void>((resolve) => {
                clientSockets[0].on("error", ({ error }) => {
                    expect(error.toLowerCase()).toContain("validation");
                    resolve();
                });
            });
            clientSockets[0].emit("join_room", {
                roomCode: "code",
            });

            return errorReceivedPromise;
        });
    });
    describe("disconnect", () => {
        test("Should remove the member from the room and notify the rest", () => {
            return new Promise<void>((resolve) => {
                let roomCode: string;
                clientSockets[0].once(
                    "room_created",
                    (payload) => (roomCode = payload.roomCode)
                );
                clientSockets[0].once("room_updated", () => {
                    clientSockets[1].emit("join_room", { roomCode });
                });
                clientSockets[1].once("room_updated", () => {
                    clientSockets[0].once("room_updated", ({ roomMembers }) => {
                        expect(roomMembers.length).toBe(1);
                        expect(roomMembers[0].id).toBe(insertedUsers[0].id);
                        resolve();
                    });
                    clientSockets[1].disconnect();
                });

                clientSockets[0].emit("create_room");
            });
        });
        test("Should reset readiness of the remaining members", () => {
            return new Promise<void>((resolve) => {
                let roomCode: string;
                clientSockets[0].once(
                    "room_created",
                    (payload) => (roomCode = payload.roomCode)
                );
                clientSockets[0].once("room_updated", () => {
                    clientSockets[1].emit("join_room", { roomCode });
                });
                clientSockets[1].once("room_updated", () => {
                    clientSockets[2].emit("join_room", { roomCode });
                });
                clientSockets[2].once("room_updated", () => {
                    clientSockets[0].emit("player_ready");
                });
                clientSockets[0].once("player_ready_update", () => {
                    clientSockets[0].once("room_updated", ({ roomMembers }) => {
                        expect(roomMembers.length).toBe(2);
                        expect(
                            roomMembers.every(({ isReady }) => !isReady)
                        ).toBe(true);
                        resolve();
                    });
                    clientSockets[2].disconnect();
                });

                clientSockets[0].emit("create_room");
            });
        });
        test("Should delete the room when the last member leaves", async () => {
            const roomCode = await new Promise<string>((resolve) => {
                clientSockets[0].once("room_created", (payload) =>
                    resolve(payload.roomCode)
                );
                clientSockets[0].emit("create_room");
            });

            clientSockets[0].disconnect();

            await vi.waitFor(() => {
                expect(rooms.has(roomCode)).toBe(false);
                expect(userRooms.has(insertedUsers[0].id)).toBe(false);
            });
        });

        describe("Mid-game disconnect", () => {
            let roomCode: string;

            beforeEach(
                () =>
                    new Promise<void>((resolve) => {
                        clientSockets[0].once(
                            "room_created",
                            (payload) => (roomCode = payload.roomCode)
                        );
                        clientSockets[0].once("room_updated", () => {
                            clientSockets[1].emit("join_room", {
                                roomCode,
                            });
                        });
                        clientSockets[1].once("room_updated", () => {
                            clientSockets[2].emit("join_room", {
                                roomCode,
                            });
                        });
                        clientSockets[2].once("room_updated", () => {
                            mathRandomSpy.mockReturnValue(0.1);
                            clientSockets[0].emit("player_ready");
                            clientSockets[1].emit("player_ready");
                            clientSockets[2].emit("player_ready");
                        });
                        clientSockets[0].once("round_started", () => resolve());

                        clientSockets[0].emit("create_room");
                    })
            );

            test("Should mark the player as disconnected and notify the room", async () => {
                const disconnectedPromise = new Promise((res) => {
                    clientSockets[0].once(
                        "player_disconnected",
                        ({ playerId, graceMs }) => {
                            expect(playerId).toBe(insertedUsers[2].id);
                            expect(graceMs).toBe(TEST_GRACE_MS);
                            res(undefined);
                        }
                    );
                });

                clientSockets[2].disconnect();

                await disconnectedPromise;

                const currentRoom = rooms.get(roomCode)!;
                expect(currentRoom.members.length).toBe(3);
                expect(currentRoom.members[2].isConnected).toBe(false);
                expect(userRooms.has(insertedUsers[2].id)).toBe(true);
            });

            test("Should forfeit the player and deal a fresh round when the grace period ends", async () => {
                rooms
                    .get(roomCode)!
                    .gameState!.players.forEach(
                        (player, index) => (player.score = index * 10)
                    );

                const forfeitedPromise = new Promise((res) => {
                    clientSockets[0].once(
                        "player_forfeited",
                        ({ playerId }) => {
                            expect(playerId).toBe(insertedUsers[2].id);
                            res(undefined);
                        }
                    );
                });

                const roundStartedPromise = new Promise((res) => {
                    clientSockets[0].once("round_started", ({ players }) => {
                        expect(players.length).toBe(2);
                        expect(players.map(({ score }) => score)).toEqual([
                            0, 10,
                        ]);
                        res(undefined);
                    });
                });

                clientSockets[2].disconnect();

                await Promise.all([forfeitedPromise, roundStartedPromise]);

                expect(rooms.get(roomCode)!.members.length).toBe(2);
                expect(userRooms.has(insertedUsers[2].id)).toBe(false);
            });
        });

        describe("Mid-game disconnect, two players", () => {
            let roomCode: string;

            beforeEach(
                () =>
                    new Promise<void>((resolve) => {
                        clientSockets[0].once(
                            "room_created",
                            (payload) => (roomCode = payload.roomCode)
                        );
                        clientSockets[0].once("room_updated", () => {
                            clientSockets[1].emit("join_room", {
                                roomCode,
                            });
                        });
                        clientSockets[1].once("room_updated", () => {
                            mathRandomSpy.mockReturnValue(0.1);
                            clientSockets[0].emit("player_ready");
                            clientSockets[1].emit("player_ready");
                        });
                        clientSockets[0].once("round_started", () => resolve());

                        clientSockets[0].emit("create_room");
                    })
            );

            test("Should end the game when only one player remains", async () => {
                const gameOverPromise = new Promise((res) => {
                    clientSockets[0].once(
                        "game_over",
                        ({ finalScores, winnerId }) => {
                            expect(winnerId).toBe(insertedUsers[0].id);
                            expect(finalScores.length).toBe(1);
                            res(undefined);
                        }
                    );
                });

                clientSockets[1].disconnect();

                await gameOverPromise;

                expect(rooms.has(roomCode)).toBe(false);
                expect(userRooms.has(insertedUsers[0].id)).toBe(false);
            });
        });
    });
    describe("player_ready", () => {
        test("Should generate new game state, fire game_started", () => {
            return new Promise<void>((resolve) => {
                let roomCode: string;
                const roundStartedPromises = clientSockets
                    .filter((_, i) => i < 4)
                    .map(
                        (socket) =>
                            new Promise((res) => {
                                socket.once(
                                    "round_started",
                                    ({
                                        hand,
                                        dealerIndex,
                                        currentPlayerIndex,
                                        players,
                                        drawPileSize,
                                    }) => {
                                        expect(Array.isArray(hand)).toBe(true);
                                        expect(
                                            Number.isInteger(dealerIndex)
                                        ).toBe(true);
                                        expect(currentPlayerIndex).toBe(
                                            dealerIndex
                                        );
                                        expect(players.length).toBe(4);
                                        expect(drawPileSize).toBe("medium");

                                        res(undefined);
                                    }
                                );
                            })
                    );
                const gameStartedPromise = new Promise<void>((res) => {
                    clientSockets[0].once("game_started", () => {
                        res(undefined);
                    });
                });
                clientSockets[0].on(
                    "room_created",
                    (payload) => (roomCode = payload.roomCode)
                );
                clientSockets[0].once("room_updated", () => {
                    clientSockets[1].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[1].once("room_updated", () => {
                    clientSockets[2].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[2].once("room_updated", () => {
                    clientSockets[3].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[3].once("room_updated", () => {
                    clientSockets[0].emit("player_ready");
                });
                clientSockets[0].once("player_ready_update", () => {
                    clientSockets[1].emit("player_ready");
                });
                clientSockets[1].once("player_ready_update", () => {
                    clientSockets[2].emit("player_ready");
                });
                clientSockets[2].once("player_ready_update", () => {
                    clientSockets[3].emit("player_ready");
                });

                clientSockets[0].emit("create_room");

                Promise.all([
                    ...roundStartedPromises,
                    gameStartedPromise,
                ]).finally(() => resolve());
            });
        });
        test("Should be able to choose last player as dealer", () => {
            return new Promise<void>((resolve) => {
                let roomCode: string;
                clientSockets[0].once("round_started", ({ dealerIndex }) => {
                    expect(dealerIndex).toBe(1);
                    resolve();
                });
                clientSockets[0].on(
                    "room_created",
                    (payload) => (roomCode = payload.roomCode)
                );
                clientSockets[0].once("room_updated", () => {
                    clientSockets[1].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[1].once("room_updated", () => {
                    mathRandomSpy.mockReturnValue(0.9);
                    clientSockets[0].emit("player_ready");
                    clientSockets[1].emit("player_ready");
                });

                clientSockets[0].emit("create_room");
            });
        });
    });

    describe("reconnect", () => {
        test("Should keep the lobby member and resend the room when they return", async () => {
            const roomCode = await new Promise<string>((resolve) => {
                clientSockets[0].once("room_created", (payload) =>
                    resolve(payload.roomCode)
                );
                clientSockets[0].emit("create_room");
            });

            await new Promise((res) => {
                clientSockets[1].once("room_updated", () => res(undefined));
                clientSockets[1].emit("join_room", { roomCode });
            });

            const droppedSpy = vi.fn();
            clientSockets[0].on("room_updated", droppedSpy);

            const rejoinedPromise = new Promise((res) => {
                clientSockets[1].once("room_updated", ({ roomMembers }) => {
                    expect(roomMembers.length).toBe(2);
                    res(undefined);
                });
            });

            clientSockets[1].disconnect();
            clientSockets[1].connect();

            await rejoinedPromise;
            await new Promise((res) => setTimeout(res, TEST_GRACE_MS * 2));

            expect(droppedSpy).not.toHaveBeenCalled();
            expect(rooms.get(roomCode)!.members.length).toBe(2);
            expect(userRooms.has(insertedUsers[1].id)).toBe(true);
        });

        test("Should tell a socket with no room that it has none", async () => {
            clientSockets[0].disconnect();

            await new Promise((res) => {
                clientSockets[0].once("no_active_room", () => res(undefined));
                clientSockets[0].connect();
            });
        });

        test("Should drop a stale room index on reconnect", async () => {
            userRooms.set(insertedUsers[0].id, "ZZZZZ");

            clientSockets[0].disconnect();
            await new Promise((res) => {
                clientSockets[0].once("no_active_room", () => res(undefined));
                clientSockets[0].connect();
            });

            expect(userRooms.has(insertedUsers[0].id)).toBe(false);
        });

        test("Should keep the member when one of their tabs closes", async () => {
            const roomCode = await new Promise<string>((resolve) => {
                clientSockets[0].once("room_created", (payload) =>
                    resolve(payload.roomCode)
                );
                clientSockets[0].emit("create_room");
            });

            const secondTab: ClientSocket<
                ServerToClientEvents,
                ClientToServerEvents
            > = ioc(`http://localhost:${port}`, {
                extraHeaders: { Cookie: `token=${tokens[0]}` },
            });
            extraSockets.push(secondTab);

            await new Promise((res) => {
                secondTab.once("room_updated", () => res(undefined));
            });

            secondTab.disconnect();
            await new Promise((res) => setTimeout(res, TEST_GRACE_MS * 2));

            expect(rooms.get(roomCode)!.members.length).toBe(1);
            expect(userRooms.has(insertedUsers[0].id)).toBe(true);
        });

        describe("Mid-game reconnect", () => {
            let roomCode: string;

            beforeEach(
                () =>
                    new Promise<void>((resolve) => {
                        clientSockets[0].once(
                            "room_created",
                            (payload) => (roomCode = payload.roomCode)
                        );
                        clientSockets[0].once("room_updated", () => {
                            clientSockets[1].emit("join_room", {
                                roomCode,
                            });
                        });
                        clientSockets[1].once("room_updated", () => {
                            clientSockets[2].emit("join_room", {
                                roomCode,
                            });
                        });
                        clientSockets[2].once("room_updated", () => {
                            mathRandomSpy.mockReturnValue(0.1);
                            clientSockets[0].emit("player_ready");
                            clientSockets[1].emit("player_ready");
                            clientSockets[2].emit("player_ready");
                        });
                        clientSockets[0].once("round_started", () => resolve());

                        clientSockets[0].emit("create_room");
                    })
            );

            test("Should send a snapshot to the returning player and notify the room", async () => {
                const returningPlayerSpy = vi.fn();
                clientSockets[2].on("player_reconnected", returningPlayerSpy);

                await new Promise((res) => {
                    clientSockets[0].once("player_disconnected", () =>
                        res(undefined)
                    );
                    clientSockets[2].disconnect();
                });

                const reconnectedPromise = new Promise((res) => {
                    clientSockets[0].once(
                        "player_reconnected",
                        ({ playerId }) => {
                            expect(playerId).toBe(insertedUsers[2].id);
                            res(undefined);
                        }
                    );
                });

                const snapshotPromise = new Promise((res) => {
                    clientSockets[2].once("state_snapshot", (snapshot) => {
                        expect(snapshot.hand.length).toBe(START_HAND_SIZE);
                        expect(snapshot.players.length).toBe(3);
                        expect(
                            snapshot.players.every(
                                ({ isConnected }) => isConnected
                            )
                        ).toBe(true);
                        expect(snapshot.pendingPrompt).toBe(null);
                        res(undefined);
                    });
                });

                clientSockets[2].connect();

                await Promise.all([reconnectedPromise, snapshotPromise]);

                expect(returningPlayerSpy).not.toHaveBeenCalled();
                expect(rooms.get(roomCode)!.members[2].isConnected).toBe(true);
            });

            test("Should reflect the current round state in the snapshot", async () => {
                const { gameState } = rooms.get(roomCode)!;
                gameState!.players[1].hand.pop();
                gameState!.activePile.unshift({ rank: "J", suit: "hearts" });
                gameState!.jackSuit = "clubs";
                gameState!.currentPlayerIndex = 2;
                gameState!.isPendingSuitDeclaration = true;

                await new Promise((res) => {
                    clientSockets[0].once("player_disconnected", () =>
                        res(undefined)
                    );
                    clientSockets[2].disconnect();
                });

                const snapshotPromise = new Promise((res) => {
                    clientSockets[2].once("state_snapshot", (snapshot) => {
                        expect(snapshot.players[1].handCount).toBe(
                            START_HAND_SIZE - 1
                        );
                        expect(snapshot.activePileTopCard).toEqual({
                            rank: "J",
                            suit: "hearts",
                        });
                        expect(snapshot.jackSuit).toBe("clubs");
                        expect(snapshot.currentPlayerIndex).toBe(2);
                        expect(snapshot.pendingPrompt).toBe("suit_pick");
                        res(undefined);
                    });
                });

                clientSockets[2].connect();

                await snapshotPromise;
            });

            test("Should not forfeit the player when they return in time", async () => {
                const forfeitedSpy = vi.fn();
                clientSockets[0].on("player_forfeited", forfeitedSpy);

                await new Promise((res) => {
                    clientSockets[0].once("player_disconnected", () =>
                        res(undefined)
                    );
                    clientSockets[2].disconnect();
                });

                await new Promise((res) => {
                    clientSockets[2].once("state_snapshot", () =>
                        res(undefined)
                    );
                    clientSockets[2].connect();
                });

                await new Promise((res) => setTimeout(res, TEST_GRACE_MS * 2));

                expect(forfeitedSpy).not.toHaveBeenCalled();
                expect(rooms.get(roomCode)!.members.length).toBe(3);
                expect(rooms.get(roomCode)!.gameState!.players.length).toBe(3);
                expect(userRooms.has(insertedUsers[2].id)).toBe(true);
            });

            test("Should not announce a reconnect when another tab opens", async () => {
                const reconnectedSpy = vi.fn();
                clientSockets[0].on("player_reconnected", reconnectedSpy);

                const secondTab: ClientSocket<
                    ServerToClientEvents,
                    ClientToServerEvents
                > = ioc(`http://localhost:${port}`, {
                    extraHeaders: { Cookie: `token=${tokens[2]}` },
                });
                extraSockets.push(secondTab);

                await new Promise((res) => {
                    secondTab.once("state_snapshot", () => res(undefined));
                });

                expect(reconnectedSpy).not.toHaveBeenCalled();
                expect(rooms.get(roomCode)!.members[2].isConnected).toBe(true);
            });
        });
    });
    describe("play_cards", () => {
        let dealerIndex: number;
        let currentPlayerIndex: number;

        afterEach(() => {
            predictableDeck = undefined;
        });

        describe("Dealer turn", () => {
            beforeEach(
                () =>
                    new Promise<void>((resolve) => {
                        let roomCode: string;
                        clientSockets[0].once(
                            "room_created",
                            (payload) => (roomCode = payload.roomCode)
                        );
                        clientSockets[0].once("room_updated", () => {
                            clientSockets[1].emit("join_room", {
                                roomCode,
                            });
                        });
                        clientSockets[1].once("room_updated", () => {
                            clientSockets[2].emit("join_room", {
                                roomCode,
                            });
                        });
                        clientSockets[2].once("room_updated", () => {
                            clientSockets[3].emit("join_room", {
                                roomCode,
                            });
                        });
                        clientSockets[3].once("room_updated", () => {
                            predictableDeck = reverseDealCards([
                                [
                                    { rank: "6", suit: "diamonds" },
                                    { rank: "Q", suit: "clubs" },
                                    { rank: "10", suit: "clubs" },
                                    { rank: "10", suit: "hearts" },
                                    { rank: "10", suit: "clubs" },
                                ],
                                [],
                                [],
                                [],
                            ]);
                            mathRandomSpy.mockReturnValue(0.1); //this makes dealerIndex 0 for testing purposes
                            clientSockets[0].emit("player_ready");
                            clientSockets[1].emit("player_ready");
                            clientSockets[2].emit("player_ready");
                            clientSockets[3].emit("player_ready");
                        });
                        clientSockets[0].once("round_started", (payload) => {
                            dealerIndex = payload.dealerIndex;
                            resolve();
                        });

                        clientSockets[0].emit("create_room");
                    })
            );

            test("Should advance turn when dealer plays no cards", () => {
                const turnStartedPromise = new Promise((res) => {
                    clientSockets[0].on(
                        "turn_started",
                        ({ currentPlayerIndex }) => {
                            expect(currentPlayerIndex).toBe(
                                (dealerIndex + 1) % 4
                            );
                            res(undefined);
                        }
                    );
                });

                clientSockets[dealerIndex].emit("end_turn");

                return turnStartedPromise;
            });
            test("Should advance turn when dealer ends turn without playing", () => {
                const turnStartedPromise = new Promise((res) => {
                    clientSockets[0].on(
                        "turn_started",
                        ({ currentPlayerIndex }) => {
                            expect(currentPlayerIndex).toBe(
                                (dealerIndex + 1) % 4
                            );
                            res(undefined);
                        }
                    );
                });

                clientSockets[dealerIndex].emit("end_turn");

                return turnStartedPromise;
            });
            test("Should advance turn when dealer plays same rank card", async () => {
                const playedCard: Card = { rank: "10", suit: "hearts" };
                const turnStartedPromise = new Promise((res) => {
                    clientSockets[2].on(
                        "turn_started",
                        ({ currentPlayerIndex }) => {
                            expect(currentPlayerIndex).toBe(
                                (dealerIndex + 1) % 4
                            );
                            res(undefined);
                        }
                    );
                });

                const cardsPlayedPromise = new Promise((res) => {
                    clientSockets[1].on(
                        "cards_played",
                        ({ cardsPlayed, activePileTopCard }) => {
                            expect(cardsPlayed[0]).toEqual(playedCard);
                            expect(activePileTopCard).toEqual(playedCard);
                            res(undefined);
                        }
                    );
                });

                const handUpdatedPromise = new Promise((res) => {
                    clientSockets[0].on("hand_update", ({ updatedHand }) => {
                        const isPlayedCardOnHand: boolean = updatedHand.some(
                            (card) => areSameCards(card, playedCard)
                        );
                        expect(isPlayedCardOnHand).toBe(false);
                        res(undefined);
                    });
                });

                const noHandUpdatePromise = new Promise((res) => {
                    clientSockets[1].on("hand_update", () => {
                        expect.fail();
                    });
                    setTimeout(() => {
                        res(undefined);
                    }, 10);
                });

                clientSockets[dealerIndex].emit("play_cards", {
                    cardsToPlay: [playedCard],
                });

                await Promise.all([
                    cardsPlayedPromise,
                    handUpdatedPromise,
                    noHandUpdatePromise,
                ]);

                clientSockets[dealerIndex].emit("end_turn");

                return turnStartedPromise;
            });
            test("Should advance turn when dealer plays same rank cards", () => {
                const playedCards: Card[] = [
                    { rank: "10", suit: "clubs" },
                    { rank: "10", suit: "hearts" },
                ];
                const cardsPlayedPromise = new Promise((res) => {
                    clientSockets[1].on(
                        "cards_played",
                        ({ activePileTopCard }) => {
                            expect(activePileTopCard).toEqual(playedCards[0]);
                            res(undefined);
                        }
                    );
                });

                clientSockets[dealerIndex].emit("play_cards", {
                    cardsToPlay: playedCards,
                });

                return cardsPlayedPromise;
            });
        });

        describe("Dealer turn with effects", () => {
            let dealerIndex: number = 0;

            afterEach(() => {
                predictableDeck = undefined;
            });

            test("Should skip next player turn, Ace", async () => {
                await new Promise<void>((resolve) => {
                    let roomCode: string;
                    clientSockets[0].once(
                        "room_created",
                        (payload) => (roomCode = payload.roomCode)
                    );
                    clientSockets[0].once("room_updated", () => {
                        clientSockets[1].emit("join_room", {
                            roomCode,
                        });
                    });
                    clientSockets[1].once("room_updated", () => {
                        clientSockets[2].emit("join_room", {
                            roomCode,
                        });
                    });
                    clientSockets[2].once("room_updated", () => {
                        clientSockets[3].emit("join_room", {
                            roomCode,
                        });
                    });
                    clientSockets[3].once("room_updated", () => {
                        predictableDeck = reverseDealCards([
                            [
                                { rank: "6", suit: "diamonds" },
                                { rank: "Q", suit: "clubs" },
                                { rank: "10", suit: "clubs" },
                                { rank: "10", suit: "hearts" },
                                { rank: "A", suit: "clubs" },
                            ],
                            [],
                            [],
                            [],
                        ]);
                        mathRandomSpy.mockReturnValue(0.1); //this makes dealerIndex 0 for testing purposes
                        clientSockets[0].emit("player_ready");
                        clientSockets[1].emit("player_ready");
                        clientSockets[2].emit("player_ready");
                        clientSockets[3].emit("player_ready");
                    });
                    clientSockets[0].once("round_started", (payload) => {
                        dealerIndex = payload.dealerIndex;
                        resolve();
                    });

                    clientSockets[0].emit("create_room");
                });

                const turnStartedPromise = new Promise((res) => {
                    clientSockets[0].on(
                        "turn_started",
                        ({ currentPlayerIndex }) => {
                            expect(currentPlayerIndex).toBe(
                                (dealerIndex + 2) % MAX_ROOM_SIZE
                            );
                            res(undefined);
                        }
                    );
                });

                clientSockets[dealerIndex].emit("end_turn");

                return turnStartedPromise;
            });
            test("Should skip next player turn, draw two cards, 8", async () => {
                const twoCardsReceivedPromise = new Promise<void>((res) => {
                    clientSockets[1].once("round_started", ({ hand }) => {
                        expect(hand.length).toBe(START_HAND_SIZE + 2);
                        res();
                    });
                });
                await new Promise<void>((resolve) => {
                    let roomCode: string;
                    clientSockets[0].once(
                        "room_created",
                        (payload) => (roomCode = payload.roomCode)
                    );
                    clientSockets[0].once("room_updated", () => {
                        clientSockets[1].emit("join_room", {
                            roomCode,
                        });
                    });
                    clientSockets[1].once("room_updated", () => {
                        clientSockets[2].emit("join_room", {
                            roomCode,
                        });
                    });
                    clientSockets[2].once("room_updated", () => {
                        clientSockets[3].emit("join_room", {
                            roomCode,
                        });
                    });
                    clientSockets[3].once("room_updated", () => {
                        predictableDeck = reverseDealCards([
                            [
                                { rank: "8", suit: "diamonds" },
                                { rank: "Q", suit: "clubs" },
                                { rank: "10", suit: "clubs" },
                                { rank: "10", suit: "hearts" },
                                { rank: "8", suit: "clubs" },
                            ],
                            [],
                            [],
                            [],
                        ]);
                        mathRandomSpy.mockReturnValue(0.1); //this makes dealerIndex 0 for testing purposes
                        clientSockets[0].emit("player_ready");
                        clientSockets[1].emit("player_ready");
                        clientSockets[2].emit("player_ready");
                        clientSockets[3].emit("player_ready");
                    });
                    clientSockets[0].once("round_started", (payload) => {
                        dealerIndex = payload.dealerIndex;
                        resolve();
                    });

                    clientSockets[0].emit("create_room");
                });

                const turnStartedPromise = new Promise((res) => {
                    clientSockets[0].on(
                        "turn_started",
                        ({ currentPlayerIndex }) => {
                            expect(currentPlayerIndex).toBe(
                                (dealerIndex + 2) % MAX_ROOM_SIZE
                            );
                            res(undefined);
                        }
                    );
                });

                clientSockets[dealerIndex].emit("end_turn");

                return Promise.all([
                    turnStartedPromise,
                    twoCardsReceivedPromise,
                ]);
            });
            test("Should start next turn draw two cards, 7s", async () => {
                await new Promise<void>((resolve) => {
                    let roomCode: string;
                    clientSockets[0].once(
                        "room_created",
                        (payload) => (roomCode = payload.roomCode)
                    );
                    clientSockets[0].once("room_updated", () => {
                        clientSockets[1].emit("join_room", {
                            roomCode,
                        });
                    });
                    clientSockets[1].once("room_updated", () => {
                        clientSockets[2].emit("join_room", {
                            roomCode,
                        });
                    });
                    clientSockets[2].once("room_updated", () => {
                        clientSockets[3].emit("join_room", {
                            roomCode,
                        });
                    });
                    clientSockets[3].once("room_updated", () => {
                        predictableDeck = reverseDealCards([
                            [
                                { rank: "7", suit: "diamonds" },
                                { rank: "Q", suit: "clubs" },
                                { rank: "10", suit: "clubs" },
                                { rank: "10", suit: "hearts" },
                                { rank: "7", suit: "clubs" },
                            ],
                            [],
                            [],
                            [],
                        ]);
                        mathRandomSpy.mockReturnValue(0.1); //this makes dealerIndex 0 for testing purposes
                        clientSockets[0].emit("player_ready");
                        clientSockets[1].emit("player_ready");
                        clientSockets[2].emit("player_ready");
                        clientSockets[3].emit("player_ready");
                    });
                    clientSockets[0].once("round_started", (payload) => {
                        dealerIndex = payload.dealerIndex;
                        resolve();
                    });

                    clientSockets[0].emit("create_room");
                });

                const turnStartedPromise = new Promise((res) => {
                    clientSockets[0].on(
                        "turn_started",
                        ({ currentPlayerIndex }) => {
                            expect(currentPlayerIndex).toBe(
                                (dealerIndex + 1) % MAX_ROOM_SIZE
                            );
                            res(undefined);
                        }
                    );
                });

                const twoCardsReceivedPromise = new Promise((res) => {
                    clientSockets[(dealerIndex + 1) % MAX_ROOM_SIZE].on(
                        "hand_update",
                        ({ updatedHand }) => {
                            expect(updatedHand.length).toBe(
                                START_HAND_SIZE + 2
                            );
                            res(undefined);
                        }
                    );
                });

                clientSockets[dealerIndex].emit("play_cards", {
                    cardsToPlay: [{ rank: "7", suit: "diamonds" }],
                });

                await twoCardsReceivedPromise;

                clientSockets[dealerIndex].emit("end_turn");

                return turnStartedPromise;
            });
        });

        describe("Usual turn", () => {
            beforeEach(
                () =>
                    new Promise<void>((resolve) => {
                        let roomCode: string;
                        clientSockets[0].once(
                            "room_created",
                            (payload) => (roomCode = payload.roomCode)
                        );
                        clientSockets[0].once("room_updated", () => {
                            clientSockets[1].emit("join_room", {
                                roomCode,
                            });
                        });
                        clientSockets[1].once("room_updated", () => {
                            clientSockets[2].emit("join_room", {
                                roomCode,
                            });
                        });
                        clientSockets[2].once("room_updated", () => {
                            clientSockets[3].emit("join_room", {
                                roomCode,
                            });
                        });
                        clientSockets[3].once("room_updated", () => {
                            predictableDeck = reverseDealCards([
                                [
                                    { rank: "6", suit: "diamonds" },
                                    { rank: "Q", suit: "clubs" },
                                    { rank: "10", suit: "spades" },
                                    { rank: "10", suit: "hearts" },
                                    { rank: "10", suit: "clubs" },
                                ],
                                [
                                    { rank: "K", suit: "clubs" },
                                    { rank: "8", suit: "clubs" },
                                    { rank: "8", suit: "diamonds" },
                                    { rank: "7", suit: "clubs" },
                                    { rank: "A", suit: "clubs" },
                                ],
                                [],
                                [],
                            ]);
                            mathRandomSpy.mockReturnValue(0.1); //this makes dealerIndex 0 for testing purposes
                            clientSockets[0].emit("player_ready");
                            clientSockets[1].emit("player_ready");
                            clientSockets[2].emit("player_ready");
                            clientSockets[3].emit("player_ready");
                        });
                        clientSockets[0].once("round_started", (payload) => {
                            dealerIndex = payload.dealerIndex;
                            clientSockets[dealerIndex].emit("end_turn");
                            clientSockets[2].on(
                                "turn_started",
                                ({ currentPlayerIndex: newIndex }) => {
                                    currentPlayerIndex = newIndex;
                                    resolve();
                                }
                            );
                        });

                        clientSockets[0].emit("create_room");
                    })
            );

            test("Should not allow to play cards several times during one turn", async () => {
                const cardsPlayedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on("cards_played", () => {
                        res(undefined);
                    });
                });

                const handUpdatedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on("hand_update", () => {
                        res(undefined);
                    });
                });

                clientSockets[currentPlayerIndex].emit("play_cards", {
                    cardsToPlay: [{ rank: "K", suit: "clubs" }],
                });

                await Promise.all([cardsPlayedPromise, handUpdatedPromise]);

                clientSockets[currentPlayerIndex].emit("play_cards", {
                    cardsToPlay: [{ rank: "8", suit: "clubs" }],
                });

                const errorReceivedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on("error", () => {
                        res(undefined);
                    });
                });

                return errorReceivedPromise;
            });

            test("Should advance turn after non-special proper card was played", async () => {
                const cardsPlayedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on("cards_played", () => {
                        res(undefined);
                    });
                });

                const handUpdatedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on("hand_update", () => {
                        res(undefined);
                    });
                });

                clientSockets[currentPlayerIndex].emit("play_cards", {
                    cardsToPlay: [{ rank: "K", suit: "clubs" }],
                });

                await Promise.all([cardsPlayedPromise, handUpdatedPromise]);

                clientSockets[currentPlayerIndex].emit("end_turn");

                const turnStartedPromise = new Promise((res) => {
                    clientSockets[0].on("turn_started", () => {
                        res(undefined);
                    });
                });

                return turnStartedPromise;
            });

            test("Should peform special effects, two 8s", async () => {
                const cardsPlayedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on("cards_played", () => {
                        res(undefined);
                    });
                });

                const handUpdatedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on("hand_update", () => {
                        res(undefined);
                    });
                });

                const fourCardsReceivedPromise = new Promise((res) => {
                    clientSockets[(currentPlayerIndex + 1) % MAX_ROOM_SIZE].on(
                        "hand_update",
                        ({ updatedHand }) => {
                            expect(updatedHand.length).toBe(
                                START_HAND_SIZE + 4
                            );
                            res(undefined);
                        }
                    );
                });

                const effectsAppliedReceivedPromise = new Promise((res) => {
                    clientSockets[3].on(
                        "effects_applied",
                        ({ specialEffects, affectedPlayerIndex }) => {
                            expect(specialEffects).toEqual([
                                "TAKE_CARD",
                                "TAKE_CARD",
                                "TAKE_CARD",
                                "TAKE_CARD",
                                "SKIP_TURN",
                            ]);
                            expect(affectedPlayerIndex).toBe(
                                (currentPlayerIndex + 1) % MAX_ROOM_SIZE
                            );
                            res(undefined);
                        }
                    );
                });

                clientSockets[currentPlayerIndex].emit("play_cards", {
                    cardsToPlay: [
                        { rank: "8", suit: "diamonds" },
                        { rank: "8", suit: "clubs" },
                    ],
                });

                await Promise.all([
                    cardsPlayedPromise,
                    handUpdatedPromise,
                    fourCardsReceivedPromise,
                    effectsAppliedReceivedPromise,
                ]);

                clientSockets[currentPlayerIndex].emit("end_turn");

                const turnStartedPromise = new Promise((res) => {
                    clientSockets[0].on(
                        "turn_started",
                        ({ currentPlayerIndex: newIndex }) => {
                            expect(newIndex).toBe(
                                (currentPlayerIndex + 2) % MAX_ROOM_SIZE
                            );
                            res(undefined);
                        }
                    );
                });

                return turnStartedPromise;
            });

            test("Should peform special effects, 7", async () => {
                const cardsPlayedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on("cards_played", () => {
                        res(undefined);
                    });
                });

                const handUpdatedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on("hand_update", () => {
                        res(undefined);
                    });
                });

                const oneCardReceivedPromise = new Promise((res) => {
                    clientSockets[(currentPlayerIndex + 1) % MAX_ROOM_SIZE].on(
                        "hand_update",
                        ({ updatedHand }) => {
                            expect(updatedHand.length).toBe(
                                START_HAND_SIZE + 1
                            );
                            res(undefined);
                        }
                    );
                });

                const effectsAppliedReceivedPromise = new Promise((res) => {
                    clientSockets[3].on(
                        "effects_applied",
                        ({ specialEffects, affectedPlayerIndex }) => {
                            expect(specialEffects).toEqual(["TAKE_CARD"]);
                            expect(affectedPlayerIndex).toBe(
                                (currentPlayerIndex + 1) % MAX_ROOM_SIZE
                            );
                            res(undefined);
                        }
                    );
                });

                clientSockets[currentPlayerIndex].emit("play_cards", {
                    cardsToPlay: [{ rank: "7", suit: "clubs" }],
                });

                await Promise.all([
                    cardsPlayedPromise,
                    handUpdatedPromise,
                    oneCardReceivedPromise,
                    effectsAppliedReceivedPromise,
                ]);

                clientSockets[currentPlayerIndex].emit("end_turn");

                const turnStartedPromise = new Promise((res) => {
                    clientSockets[0].on(
                        "turn_started",
                        ({ currentPlayerIndex: newIndex }) => {
                            expect(newIndex).toBe(
                                (currentPlayerIndex + 1) % MAX_ROOM_SIZE
                            );
                            res(undefined);
                        }
                    );
                });

                return turnStartedPromise;
            });

            test("Should peform special effects, Ace", async () => {
                const cardsPlayedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on("cards_played", () => {
                        res(undefined);
                    });
                });

                const handUpdatedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on("hand_update", () => {
                        res(undefined);
                    });
                });

                const handUpdateNotReceived = new Promise((res) => {
                    clientSockets[(currentPlayerIndex + 1) % MAX_ROOM_SIZE].on(
                        "hand_update",
                        () => {
                            expect.fail();
                        }
                    );
                    setTimeout(() => {
                        res(undefined);
                    }, 10);
                });

                const effectsAppliedReceivedPromise = new Promise((res) => {
                    clientSockets[3].on(
                        "effects_applied",
                        ({ specialEffects, affectedPlayerIndex }) => {
                            expect(specialEffects).toEqual(["SKIP_TURN"]);
                            expect(affectedPlayerIndex).toBe(
                                (currentPlayerIndex + 1) % MAX_ROOM_SIZE
                            );
                            res(undefined);
                        }
                    );
                });

                clientSockets[currentPlayerIndex].emit("play_cards", {
                    cardsToPlay: [{ rank: "A", suit: "clubs" }],
                });

                await Promise.all([
                    cardsPlayedPromise,
                    handUpdatedPromise,
                    handUpdateNotReceived,
                    effectsAppliedReceivedPromise,
                ]);

                clientSockets[currentPlayerIndex].emit("end_turn");

                const turnStartedPromise = new Promise((res) => {
                    clientSockets[0].on(
                        "turn_started",
                        ({ currentPlayerIndex: newPlayerIndex }) => {
                            expect(newPlayerIndex).toBe(
                                (currentPlayerIndex + 2) % MAX_ROOM_SIZE
                            );
                            res(undefined);
                        }
                    );
                });

                return turnStartedPromise;
            });
        });
        describe("Same rank sequential plays", () => {
            beforeEach(
                () =>
                    new Promise<void>((resolve) => {
                        let roomCode: string;
                        clientSockets[0].once(
                            "room_created",
                            (payload) => (roomCode = payload.roomCode)
                        );
                        clientSockets[0].once("room_updated", () => {
                            clientSockets[1].emit("join_room", { roomCode });
                        });
                        clientSockets[1].once("room_updated", () => {
                            predictableDeck = reverseDealCards([
                                [
                                    { rank: "K", suit: "clubs" },
                                    { rank: "Q", suit: "clubs" },
                                    { rank: "9", suit: "spades" },
                                    { rank: "8", suit: "spades" },
                                    { rank: "10", suit: "spades" },
                                ],
                                [
                                    { rank: "10", suit: "diamonds" },
                                    { rank: "10", suit: "hearts" },
                                    { rank: "9", suit: "diamonds" },
                                    { rank: "K", suit: "hearts" },
                                    { rank: "Q", suit: "hearts" },
                                ],
                            ]);
                            mathRandomSpy.mockReturnValue(0.1);
                            clientSockets[0].emit("player_ready");
                            clientSockets[1].emit("player_ready");
                        });
                        clientSockets[0].once("round_started", (payload) => {
                            dealerIndex = payload.dealerIndex;
                            clientSockets[dealerIndex].emit("end_turn");
                            clientSockets[0].once(
                                "turn_started",
                                ({ currentPlayerIndex: newIndex }) => {
                                    currentPlayerIndex = newIndex;
                                    resolve();
                                }
                            );
                        });

                        clientSockets[0].emit("create_room");
                    })
            );

            test("Should allow playing a second card of the same rank during the same turn", async () => {
                await new Promise((res) => {
                    clientSockets[currentPlayerIndex].once("cards_played", res);
                    clientSockets[currentPlayerIndex].emit("play_cards", {
                        cardsToPlay: [{ rank: "10", suit: "diamonds" }],
                    });
                });

                const secondPlayPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].once("cards_played", res);
                });
                clientSockets[currentPlayerIndex].emit("play_cards", {
                    cardsToPlay: [{ rank: "10", suit: "hearts" }],
                });
                return secondPlayPromise;
            });

            test("Should emit error when playing a different rank during the same turn", async () => {
                await new Promise((res) => {
                    clientSockets[currentPlayerIndex].once("cards_played", res);
                    clientSockets[currentPlayerIndex].emit("play_cards", {
                        cardsToPlay: [{ rank: "10", suit: "diamonds" }],
                    });
                });

                const errorPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].once("error", res);
                });
                clientSockets[currentPlayerIndex].emit("play_cards", {
                    cardsToPlay: [{ rank: "9", suit: "diamonds" }],
                });
                return errorPromise;
            });
        });

        describe("Special usual turns", () => {
            beforeEach(
                () =>
                    new Promise<void>((resolve) => {
                        let roomCode: string;
                        clientSockets[0].once(
                            "room_created",
                            (payload) => (roomCode = payload.roomCode)
                        );
                        clientSockets[0].once("room_updated", () => {
                            clientSockets[1].emit("join_room", {
                                roomCode,
                            });
                        });
                        clientSockets[1].once("room_updated", () => {
                            clientSockets[2].emit("join_room", {
                                roomCode,
                            });
                        });
                        clientSockets[2].once("room_updated", () => {
                            clientSockets[3].emit("join_room", {
                                roomCode,
                            });
                        });
                        clientSockets[3].once("room_updated", () => {
                            predictableDeck = reverseDealCards([
                                [
                                    { rank: "6", suit: "diamonds" },
                                    { rank: "Q", suit: "clubs" },
                                    { rank: "9", suit: "spades" },
                                    { rank: "9", suit: "hearts" },
                                    { rank: "10", suit: "clubs" },
                                ],
                                [
                                    { rank: "J", suit: "hearts" },
                                    { rank: "6", suit: "clubs" },
                                    { rank: "10", suit: "spades" },
                                    { rank: "10", suit: "hearts" },
                                    { rank: "10", suit: "diamonds" },
                                ],
                                [
                                    { rank: "Q", suit: "spades" },
                                    { rank: "Q", suit: "hearts" },
                                    { rank: "8", suit: "clubs" },
                                    { rank: "J", suit: "clubs" },
                                    { rank: "J", suit: "diamonds" },
                                ],
                                [
                                    { rank: "A", suit: "clubs" },
                                    { rank: "A", suit: "hearts" },
                                    { rank: "A", suit: "diamonds" },
                                    { rank: "A", suit: "spades" },
                                    { rank: "K", suit: "spades" },
                                ],
                            ]);
                            mathRandomSpy.mockReturnValue(0.1); //this makes dealerIndex 0 for testing purposes
                            clientSockets[0].emit("player_ready");
                            clientSockets[1].emit("player_ready");
                            clientSockets[2].emit("player_ready");
                            clientSockets[3].emit("player_ready");
                        });
                        clientSockets[0].once("round_started", (payload) => {
                            dealerIndex = payload.dealerIndex;
                            clientSockets[dealerIndex].emit("end_turn");
                            clientSockets[2].on(
                                "turn_started",
                                ({ currentPlayerIndex: newIndex }) => {
                                    currentPlayerIndex = newIndex;
                                    resolve();
                                }
                            );
                        });

                        clientSockets[0].emit("create_room");
                    })
            );

            test("Should advance turn, trigger Jack suit declaring", async () => {
                const cardsPlayedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on("cards_played", () => {
                        res(undefined);
                    });
                });

                const handUpdatedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on("hand_update", () => {
                        res(undefined);
                    });
                });

                const setJackSuitReceivedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on(
                        "set_jack_suit",
                        () => {
                            res(undefined);
                        }
                    );
                });

                clientSockets[currentPlayerIndex].emit("play_cards", {
                    cardsToPlay: [{ rank: "J", suit: "hearts" }],
                });

                await Promise.all([
                    cardsPlayedPromise,
                    handUpdatedPromise,
                    setJackSuitReceivedPromise,
                ]);

                clientSockets[currentPlayerIndex].emit("declare_suit", {
                    suit: "spades",
                });

                clientSockets[currentPlayerIndex].emit("end_turn");

                const turnStartedPromise = new Promise((res) => {
                    clientSockets[0].on("turn_started", () => {
                        res(undefined);
                    });
                });

                return turnStartedPromise;
            });

            test("Should trigger Jack suit declaring when Jack covers six in one play", async () => {
                const cardsPlayedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on("cards_played", () => {
                        res(undefined);
                    });
                });

                const handUpdatedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on("hand_update", () => {
                        res(undefined);
                    });
                });

                const setJackSuitReceivedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on(
                        "set_jack_suit",
                        () => {
                            res(undefined);
                        }
                    );
                });

                clientSockets[currentPlayerIndex].emit("play_cards", {
                    cardsToPlay: [
                        { rank: "J", suit: "hearts" },
                        { rank: "6", suit: "clubs" },
                    ],
                });

                return Promise.all([
                    cardsPlayedPromise,
                    handUpdatedPromise,
                    setJackSuitReceivedPromise,
                ]);
            });
            test("Should reject end_turn when suit has not been declared", async () => {
                const cardsPlayedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on("cards_played", () => {
                        res(undefined);
                    });
                });

                const handUpdatedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on("hand_update", () => {
                        res(undefined);
                    });
                });

                const setJackSuitReceivedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on(
                        "set_jack_suit",
                        () => {
                            res(undefined);
                        }
                    );
                });

                clientSockets[currentPlayerIndex].emit("play_cards", {
                    cardsToPlay: [{ rank: "J", suit: "hearts" }],
                });

                await Promise.all([
                    cardsPlayedPromise,
                    handUpdatedPromise,
                    setJackSuitReceivedPromise,
                ]);

                clientSockets[currentPlayerIndex].emit("end_turn");

                const errorReceivedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on("error", () => {
                        res(undefined);
                    });
                });

                return errorReceivedPromise;
            });
            test("Should end round after bridge declaring", async () => {
                const cardsPlayedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on("cards_played", () => {
                        res(undefined);
                    });
                });

                const handUpdatedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on("hand_update", () => {
                        res(undefined);
                    });
                });

                const canBridgePromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on("can_bridge", () => {
                        res(undefined);
                    });
                });

                clientSockets[currentPlayerIndex].emit("play_cards", {
                    cardsToPlay: [
                        { rank: "10", suit: "spades" },
                        { rank: "10", suit: "hearts" },
                        { rank: "10", suit: "diamonds" },
                    ],
                });

                await Promise.all([
                    cardsPlayedPromise,
                    handUpdatedPromise,
                    canBridgePromise,
                ]);

                clientSockets[currentPlayerIndex].emit("declare_bridge");

                const roundEndedPromise = new Promise((res) => {
                    clientSockets[0].on(
                        "round_ended",
                        ({
                            scores,
                            winnerId,
                            eliminatedIds,
                            reshuffleMultiplier,
                        }) => {
                            expect(scores.map((s) => s.score)).toEqual([
                                10, 20, 60, 70,
                            ]);
                            expect(eliminatedIds).toEqual([]);
                            expect(reshuffleMultiplier).toBe(0);
                            expect(winnerId).toBe(
                                insertedUsers[currentPlayerIndex].id
                            );
                            res(undefined);
                        }
                    );
                });

                return roundEndedPromise;
            });
            test("Should not successfuly declare bridge - illegal play", () => {
                const bridgeDeclaredNotReceivedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on(
                        "bridge_declared",
                        () => {
                            expect.fail();
                        }
                    );
                    setTimeout(() => {
                        res(undefined);
                    }, 10);
                });

                clientSockets[currentPlayerIndex].emit("declare_bridge");

                return bridgeDeclaredNotReceivedPromise;
            });
        });

        describe("6 case, cover on hands", () => {
            beforeEach(
                () =>
                    new Promise<void>((resolve) => {
                        let roomCode: string;
                        clientSockets[0].once(
                            "room_created",
                            (payload) => (roomCode = payload.roomCode)
                        );
                        clientSockets[0].once("room_updated", () => {
                            clientSockets[1].emit("join_room", {
                                roomCode,
                            });
                        });
                        clientSockets[1].once("room_updated", () => {
                            clientSockets[2].emit("join_room", {
                                roomCode,
                            });
                        });
                        clientSockets[2].once("room_updated", () => {
                            clientSockets[3].emit("join_room", {
                                roomCode,
                            });
                        });
                        clientSockets[3].once("room_updated", () => {
                            predictableDeck = reverseDealCards([
                                [
                                    { rank: "6", suit: "diamonds" },
                                    { rank: "Q", suit: "clubs" },
                                    { rank: "10", suit: "spades" },
                                    { rank: "10", suit: "clubs" },
                                    { rank: "10", suit: "hearts" },
                                ],
                                [
                                    { rank: "K", suit: "hearts" },
                                    { rank: "8", suit: "diamonds" },
                                    { rank: "7", suit: "spades" },
                                    { rank: "6", suit: "hearts" },
                                    { rank: "A", suit: "spades" },
                                ],
                                [],
                                [],
                            ]);
                            mathRandomSpy.mockReturnValue(0.1); //this makes dealerIndex 0 for testing purposes
                            clientSockets[0].emit("player_ready");
                            clientSockets[1].emit("player_ready");
                            clientSockets[2].emit("player_ready");
                            clientSockets[3].emit("player_ready");
                        });
                        clientSockets[0].once("round_started", (payload) => {
                            dealerIndex = payload.dealerIndex;
                            clientSockets[dealerIndex].emit("end_turn");
                            clientSockets[2].on(
                                "turn_started",
                                ({ currentPlayerIndex: newIndex }) => {
                                    currentPlayerIndex = newIndex;
                                    resolve();
                                }
                            );
                        });

                        clientSockets[0].emit("create_room");
                    })
            );

            test("Should cover six right away", async () => {
                const cardsPlayedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on("cards_played", () => {
                        res(undefined);
                    });
                });
                clientSockets[currentPlayerIndex].emit("play_cards", {
                    cardsToPlay: [
                        { rank: "K", suit: "hearts" },
                        { rank: "6", suit: "hearts" },
                    ],
                });
                return cardsPlayedPromise;
            });
            test("Should allow playing a six alone while holding a cover", async () => {
                const cardsPlayedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].on("cards_played", () => {
                        res(undefined);
                    });
                });
                clientSockets[currentPlayerIndex].emit("play_cards", {
                    cardsToPlay: [{ rank: "6", suit: "hearts" }],
                });
                return cardsPlayedPromise;
            });
        });

        test("Dealer turn: Should prompt dealer to declare suit when ending turn with Jack face up", async () => {
            await new Promise<void>((resolve) => {
                let roomCode: string;
                clientSockets[0].once(
                    "room_created",
                    (payload) => (roomCode = payload.roomCode)
                );
                clientSockets[0].once("room_updated", () => {
                    clientSockets[1].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[1].once("room_updated", () => {
                    predictableDeck = reverseDealCards([
                        [
                            { rank: "K", suit: "clubs" },
                            { rank: "Q", suit: "clubs" },
                            { rank: "10", suit: "spades" },
                            { rank: "9", suit: "spades" },
                            { rank: "J", suit: "diamonds" },
                        ],
                        [
                            { rank: "K", suit: "hearts" },
                            { rank: "9", suit: "diamonds" },
                            { rank: "8", suit: "diamonds" },
                            { rank: "7", suit: "hearts" },
                            { rank: "Q", suit: "hearts" },
                        ],
                    ]);
                    mathRandomSpy.mockReturnValue(0.1);
                    clientSockets[0].emit("player_ready");
                    clientSockets[1].emit("player_ready");
                });
                clientSockets[0].once("round_started", (payload) => {
                    dealerIndex = payload.dealerIndex;
                    resolve();
                });

                clientSockets[0].emit("create_room");
            });

            const setJackSuitReceivedPromise = new Promise((res) => {
                clientSockets[dealerIndex].once("set_jack_suit", () => {
                    res(undefined);
                });
            });

            clientSockets[dealerIndex].emit("end_turn");

            return setJackSuitReceivedPromise;
        });

        test("Dealer turn: Should end turn after dealer declared suit for face up Jack", async () => {
            await new Promise<void>((resolve) => {
                let roomCode: string;
                clientSockets[0].once(
                    "room_created",
                    (payload) => (roomCode = payload.roomCode)
                );
                clientSockets[0].once("room_updated", () => {
                    clientSockets[1].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[1].once("room_updated", () => {
                    predictableDeck = reverseDealCards([
                        [
                            { rank: "K", suit: "clubs" },
                            { rank: "Q", suit: "clubs" },
                            { rank: "10", suit: "spades" },
                            { rank: "9", suit: "spades" },
                            { rank: "J", suit: "diamonds" },
                        ],
                        [
                            { rank: "K", suit: "hearts" },
                            { rank: "9", suit: "diamonds" },
                            { rank: "8", suit: "diamonds" },
                            { rank: "7", suit: "hearts" },
                            { rank: "Q", suit: "hearts" },
                        ],
                    ]);
                    mathRandomSpy.mockReturnValue(0.1);
                    clientSockets[0].emit("player_ready");
                    clientSockets[1].emit("player_ready");
                });
                clientSockets[0].once("round_started", (payload) => {
                    dealerIndex = payload.dealerIndex;
                    resolve();
                });

                clientSockets[0].emit("create_room");
            });

            const turnStartedPromise = new Promise((res) => {
                clientSockets[0].once(
                    "turn_started",
                    ({ currentPlayerIndex }) => {
                        expect(currentPlayerIndex).toBe((dealerIndex + 1) % 2);
                        res(undefined);
                    }
                );
            });

            clientSockets[dealerIndex].once("set_jack_suit", () => {
                clientSockets[dealerIndex].emit("declare_suit", {
                    suit: "spades",
                });
            });

            clientSockets[dealerIndex].once("suit_declared", () => {
                clientSockets[dealerIndex].emit("end_turn");
            });

            clientSockets[dealerIndex].emit("end_turn");

            return turnStartedPromise;
        });

        test("Dealer turn: Should not prompt dealer to declare suit when Jack is face up", async () => {
            await new Promise<void>((resolve) => {
                let roomCode: string;
                clientSockets[0].once(
                    "room_created",
                    (payload) => (roomCode = payload.roomCode)
                );
                clientSockets[0].once("room_updated", () => {
                    clientSockets[1].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[1].once("room_updated", () => {
                    predictableDeck = reverseDealCards([
                        [
                            { rank: "K", suit: "clubs" },
                            { rank: "Q", suit: "clubs" },
                            { rank: "10", suit: "spades" },
                            { rank: "9", suit: "spades" },
                            { rank: "J", suit: "diamonds" },
                        ],
                        [
                            { rank: "K", suit: "hearts" },
                            { rank: "9", suit: "diamonds" },
                            { rank: "8", suit: "diamonds" },
                            { rank: "7", suit: "hearts" },
                            { rank: "Q", suit: "hearts" },
                        ],
                    ]);
                    mathRandomSpy.mockReturnValue(0.1);
                    clientSockets[0].emit("player_ready");
                    clientSockets[1].emit("player_ready");
                });
                clientSockets[0].once("round_started", (payload) => {
                    dealerIndex = payload.dealerIndex;
                    resolve();
                });

                clientSockets[0].emit("create_room");
            });

            const noSetJackSuitPromise = new Promise((res) => {
                clientSockets[dealerIndex].on("set_jack_suit", () => {
                    expect.fail();
                });
                setTimeout(() => {
                    res(undefined);
                }, 10);
            });

            return noSetJackSuitPromise;
        });

        test("Dealer turn: Should prompt dealer to declare suit after playing second Jack", async () => {
            await new Promise<void>((resolve) => {
                let roomCode: string;
                clientSockets[0].once(
                    "room_created",
                    (payload) => (roomCode = payload.roomCode)
                );
                clientSockets[0].once("room_updated", () => {
                    clientSockets[1].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[1].once("room_updated", () => {
                    predictableDeck = reverseDealCards([
                        [
                            { rank: "K", suit: "clubs" },
                            { rank: "Q", suit: "clubs" },
                            { rank: "10", suit: "spades" },
                            { rank: "J", suit: "clubs" },
                            { rank: "J", suit: "diamonds" },
                        ],
                        [
                            { rank: "K", suit: "hearts" },
                            { rank: "9", suit: "diamonds" },
                            { rank: "8", suit: "diamonds" },
                            { rank: "7", suit: "hearts" },
                            { rank: "Q", suit: "hearts" },
                        ],
                    ]);
                    mathRandomSpy.mockReturnValue(0.1);
                    clientSockets[0].emit("player_ready");
                    clientSockets[1].emit("player_ready");
                });
                clientSockets[0].once("round_started", (payload) => {
                    dealerIndex = payload.dealerIndex;
                    resolve();
                });

                clientSockets[0].emit("create_room");
            });

            const setJackSuitReceivedPromise = new Promise((res) => {
                clientSockets[dealerIndex].once("set_jack_suit", () => {
                    res(undefined);
                });
            });

            clientSockets[dealerIndex].emit("play_cards", {
                cardsToPlay: [{ rank: "J", suit: "clubs" }],
            });

            return setJackSuitReceivedPromise;
        });

        test("Dealer turn: Should not repeat dealer opening after other player drew", async () => {
            await new Promise<void>((resolve) => {
                let roomCode: string;
                clientSockets[0].once(
                    "room_created",
                    (payload) => (roomCode = payload.roomCode)
                );
                clientSockets[0].once("room_updated", () => {
                    clientSockets[1].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[1].once("room_updated", () => {
                    predictableDeck = reverseDealCards(
                        [
                            [
                                { rank: "6", suit: "diamonds" },
                                { rank: "Q", suit: "clubs" },
                                { rank: "10", suit: "spades" },
                                { rank: "10", suit: "hearts" },
                                { rank: "10", suit: "clubs" },
                            ],
                            [
                                { rank: "K", suit: "hearts" },
                                { rank: "9", suit: "diamonds" },
                                { rank: "8", suit: "diamonds" },
                                { rank: "7", suit: "hearts" },
                                { rank: "Q", suit: "hearts" },
                            ],
                        ],
                        [{ rank: "9", suit: "spades" }]
                    );
                    mathRandomSpy.mockReturnValue(0.1);
                    clientSockets[0].emit("player_ready");
                    clientSockets[1].emit("player_ready");
                });
                clientSockets[0].once("round_started", (payload) => {
                    dealerIndex = payload.dealerIndex;
                    clientSockets[dealerIndex].emit("end_turn");
                    clientSockets[1].once("turn_started", () => {
                        resolve();
                    });
                });

                clientSockets[0].emit("create_room");
            });

            const cardsPlayedPromise = new Promise((res) => {
                clientSockets[0].once("cards_played", () => {
                    res(undefined);
                });
            });

            clientSockets[1].once("card_drawn", () => {
                clientSockets[1].emit("end_turn");
            });

            clientSockets[0].once("turn_started", () => {
                clientSockets[dealerIndex].emit("play_cards", {
                    cardsToPlay: [{ rank: "Q", suit: "clubs" }],
                });
            });

            clientSockets[1].emit("draw_card");

            return cardsPlayedPromise;
        });

        test("Should play a card right after drawing it", async () => {
            await new Promise<void>((resolve) => {
                let roomCode: string;
                clientSockets[0].once(
                    "room_created",
                    (payload) => (roomCode = payload.roomCode)
                );
                clientSockets[0].once("room_updated", () => {
                    clientSockets[1].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[1].once("room_updated", () => {
                    clientSockets[2].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[2].once("room_updated", () => {
                    clientSockets[3].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[3].once("room_updated", () => {
                    predictableDeck = reverseDealCards(
                        [
                            [
                                { rank: "6", suit: "diamonds" },
                                { rank: "Q", suit: "clubs" },
                                { rank: "10", suit: "spades" },
                                { rank: "10", suit: "clubs" },
                                { rank: "10", suit: "hearts" },
                            ],
                            [
                                { rank: "K", suit: "spades" },
                                { rank: "8", suit: "diamonds" },
                                { rank: "7", suit: "spades" },
                                { rank: "9", suit: "clubs" },
                                { rank: "A", suit: "spades" },
                            ],
                            [],
                            [],
                        ],
                        [{ rank: "Q", suit: "hearts" }]
                    );
                    mathRandomSpy.mockReturnValue(0.1); //this makes dealerIndex 0 for testing purposes
                    clientSockets[0].emit("player_ready");
                    clientSockets[1].emit("player_ready");
                    clientSockets[2].emit("player_ready");
                    clientSockets[3].emit("player_ready");
                });
                clientSockets[0].once("round_started", (payload) => {
                    dealerIndex = payload.dealerIndex;
                    clientSockets[dealerIndex].emit("end_turn");
                    clientSockets[2].on(
                        "turn_started",
                        ({ currentPlayerIndex: newIndex }) => {
                            currentPlayerIndex = newIndex;
                            resolve();
                        }
                    );
                });

                clientSockets[0].emit("create_room");
            });

            const cardsPlayedPromise = new Promise((res) => {
                clientSockets[currentPlayerIndex].on("cards_played", () => {
                    res(undefined);
                });
            });

            clientSockets[currentPlayerIndex].on("card_drawn", () => {
                clientSockets[currentPlayerIndex].emit("play_cards", {
                    cardsToPlay: [{ rank: "Q", suit: "hearts" }],
                });
            });

            clientSockets[currentPlayerIndex].emit("draw_card");

            return cardsPlayedPromise;
        });

        test("Should end turn after drawing a card that cannot be played", async () => {
            await new Promise<void>((resolve) => {
                let roomCode: string;
                clientSockets[0].once(
                    "room_created",
                    (payload) => (roomCode = payload.roomCode)
                );
                clientSockets[0].once("room_updated", () => {
                    clientSockets[1].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[1].once("room_updated", () => {
                    clientSockets[2].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[2].once("room_updated", () => {
                    clientSockets[3].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[3].once("room_updated", () => {
                    predictableDeck = reverseDealCards(
                        [
                            [
                                { rank: "6", suit: "diamonds" },
                                { rank: "Q", suit: "clubs" },
                                { rank: "10", suit: "spades" },
                                { rank: "10", suit: "clubs" },
                                { rank: "10", suit: "hearts" },
                            ],
                            [
                                { rank: "K", suit: "spades" },
                                { rank: "8", suit: "diamonds" },
                                { rank: "7", suit: "spades" },
                                { rank: "9", suit: "clubs" },
                                { rank: "A", suit: "spades" },
                            ],
                            [],
                            [],
                        ],
                        [{ rank: "9", suit: "diamonds" }]
                    );
                    mathRandomSpy.mockReturnValue(0.1); //this makes dealerIndex 0 for testing purposes
                    clientSockets[0].emit("player_ready");
                    clientSockets[1].emit("player_ready");
                    clientSockets[2].emit("player_ready");
                    clientSockets[3].emit("player_ready");
                });
                clientSockets[0].once("round_started", (payload) => {
                    dealerIndex = payload.dealerIndex;
                    clientSockets[dealerIndex].emit("end_turn");
                    clientSockets[2].on(
                        "turn_started",
                        ({ currentPlayerIndex: newIndex }) => {
                            currentPlayerIndex = newIndex;
                            resolve();
                        }
                    );
                });

                clientSockets[0].emit("create_room");
            });

            const turnStartedPromise = new Promise((res) => {
                clientSockets[0].once("turn_started", () => {
                    res(undefined);
                });
            });

            clientSockets[currentPlayerIndex].on("card_drawn", () => {
                clientSockets[currentPlayerIndex].emit("end_turn");
            });

            clientSockets[currentPlayerIndex].emit("draw_card");

            return turnStartedPromise;
        });

        test("Should cover six with a drawn card", async () => {
            await new Promise<void>((resolve) => {
                let roomCode: string;
                clientSockets[0].once(
                    "room_created",
                    (payload) => (roomCode = payload.roomCode)
                );
                clientSockets[0].once("room_updated", () => {
                    clientSockets[1].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[1].once("room_updated", () => {
                    clientSockets[2].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[2].once("room_updated", () => {
                    clientSockets[3].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[3].once("room_updated", () => {
                    predictableDeck = reverseDealCards(
                        [
                            [
                                { rank: "6", suit: "diamonds" },
                                { rank: "Q", suit: "clubs" },
                                { rank: "10", suit: "spades" },
                                { rank: "10", suit: "clubs" },
                                { rank: "10", suit: "hearts" },
                            ],
                            [
                                { rank: "K", suit: "spades" },
                                { rank: "8", suit: "diamonds" },
                                { rank: "7", suit: "spades" },
                                { rank: "6", suit: "hearts" },
                                { rank: "A", suit: "spades" },
                            ],
                            [],
                            [],
                        ],
                        [{ rank: "7", suit: "hearts" }]
                    );
                    mathRandomSpy.mockReturnValue(0.1); //this makes dealerIndex 0 for testing purposes
                    clientSockets[0].emit("player_ready");
                    clientSockets[1].emit("player_ready");
                    clientSockets[2].emit("player_ready");
                    clientSockets[3].emit("player_ready");
                });
                clientSockets[0].once("round_started", (payload) => {
                    dealerIndex = payload.dealerIndex;
                    clientSockets[dealerIndex].emit("end_turn");
                    clientSockets[2].on(
                        "turn_started",
                        ({ currentPlayerIndex: newIndex }) => {
                            currentPlayerIndex = newIndex;
                            resolve();
                        }
                    );
                });

                clientSockets[0].emit("create_room");
            });

            const sixPlayedPromise = new Promise<void>((res) => {
                clientSockets[currentPlayerIndex].once("cards_played", () => {
                    clientSockets[currentPlayerIndex].on(
                        "cards_played",
                        ({ activePileTopCard, handCount }) => {
                            expect(activePileTopCard).toEqual({
                                rank: "7",
                                suit: "hearts",
                            });
                            expect(handCount).toBe(4);
                            clientSockets[currentPlayerIndex].emit("end_turn");
                        }
                    );

                    clientSockets[currentPlayerIndex].on("card_drawn", () => {
                        clientSockets[currentPlayerIndex].emit("play_cards", {
                            cardsToPlay: [{ rank: "7", suit: "hearts" }],
                        });
                    });

                    clientSockets[currentPlayerIndex].on("turn_started", () => {
                        res();
                    });

                    clientSockets[currentPlayerIndex].on(
                        "effects_applied",
                        ({ affectedPlayerIndex }) => {
                            expect(affectedPlayerIndex).toBe(
                                (currentPlayerIndex + 1) % MAX_ROOM_SIZE
                            );
                        }
                    );

                    clientSockets[currentPlayerIndex].emit("draw_card");
                });
            });

            clientSockets[currentPlayerIndex].emit("play_cards", {
                cardsToPlay: [{ rank: "6", suit: "hearts" }],
            });

            return sixPlayedPromise;
        });

        describe("6 case, cover in pile after another 6", () => {
            beforeEach(
                () =>
                    new Promise<void>((resolve) => {
                        let roomCode: string;
                        clientSockets[0].once(
                            "room_created",
                            (payload) => (roomCode = payload.roomCode)
                        );
                        clientSockets[0].once("room_updated", () => {
                            clientSockets[1].emit("join_room", {
                                roomCode,
                            });
                        });
                        clientSockets[1].once("room_updated", () => {
                            clientSockets[2].emit("join_room", {
                                roomCode,
                            });
                        });
                        clientSockets[2].once("room_updated", () => {
                            clientSockets[3].emit("join_room", {
                                roomCode,
                            });
                        });
                        clientSockets[3].once("room_updated", () => {
                            predictableDeck = reverseDealCards(
                                [
                                    [
                                        { rank: "6", suit: "diamonds" },
                                        { rank: "Q", suit: "clubs" },
                                        { rank: "10", suit: "spades" },
                                        { rank: "10", suit: "clubs" },
                                        { rank: "10", suit: "hearts" },
                                    ],
                                    [
                                        { rank: "K", suit: "spades" },
                                        { rank: "8", suit: "diamonds" },
                                        { rank: "7", suit: "spades" },
                                        { rank: "6", suit: "hearts" },
                                        { rank: "A", suit: "spades" },
                                    ],
                                    [],
                                    [],
                                ],
                                [
                                    { rank: "6", suit: "clubs" },
                                    { rank: "9", suit: "clubs" },
                                ]
                            );
                            mathRandomSpy.mockReturnValue(0.1); //this makes dealerIndex 0 for testing purposes
                            clientSockets[0].emit("player_ready");
                            clientSockets[1].emit("player_ready");
                            clientSockets[2].emit("player_ready");
                            clientSockets[3].emit("player_ready");
                        });
                        clientSockets[0].once("round_started", (payload) => {
                            dealerIndex = payload.dealerIndex;
                            clientSockets[dealerIndex].emit("end_turn");
                            clientSockets[2].on(
                                "turn_started",
                                ({ currentPlayerIndex: newIndex }) => {
                                    currentPlayerIndex = newIndex;

                                    clientSockets[currentPlayerIndex].once(
                                        "cards_played",
                                        () => {
                                            resolve();
                                        }
                                    );

                                    clientSockets[currentPlayerIndex].emit(
                                        "play_cards",
                                        {
                                            cardsToPlay: [
                                                { rank: "6", suit: "hearts" },
                                            ],
                                        }
                                    );
                                }
                            );
                        });

                        clientSockets[0].emit("create_room");
                    })
            );
            test("Should not end turn without covering six", () => {
                const errorReceivedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].once("error", () => {
                        clearTimeout(timeout);
                        res(undefined);
                    });
                    const timeout = setTimeout(() => {
                        expect.fail();
                    }, 10);
                });

                clientSockets[currentPlayerIndex].emit("end_turn");

                return errorReceivedPromise;
            });
            test("Should not draw card again if can play from hand", () => {
                const errorReceivedPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].once("card_drawn", () => {
                        clientSockets[currentPlayerIndex].once("error", () => {
                            clearTimeout(timeout);
                            res(undefined);
                        });

                        clientSockets[currentPlayerIndex].emit("draw_card");

                        const timeout = setTimeout(() => {
                            expect.fail();
                        }, 10);
                    });
                });

                clientSockets[currentPlayerIndex].emit("draw_card");

                return errorReceivedPromise;
            });
            test("Should play another six (drawn) and cover with 9 (drawn)", () => {
                const sixCoveredPromise = new Promise((res) => {
                    clientSockets[currentPlayerIndex].once("card_drawn", () => {
                        clientSockets[currentPlayerIndex].once(
                            "cards_played",
                            () => {
                                clientSockets[currentPlayerIndex].once(
                                    "card_drawn",
                                    () => {
                                        clientSockets[currentPlayerIndex].once(
                                            "cards_played",
                                            () => {
                                                res(undefined);
                                            }
                                        );

                                        clientSockets[currentPlayerIndex].emit(
                                            "play_cards",
                                            {
                                                cardsToPlay: [
                                                    {
                                                        rank: "9",
                                                        suit: "clubs",
                                                    },
                                                ],
                                            }
                                        );
                                    }
                                );

                                clientSockets[currentPlayerIndex].emit(
                                    "draw_card"
                                );
                            }
                        );

                        clientSockets[currentPlayerIndex].emit("play_cards", {
                            cardsToPlay: [{ rank: "6", suit: "clubs" }],
                        });
                    });
                });

                clientSockets[currentPlayerIndex].emit("draw_card");

                return sixCoveredPromise;
            });
        });

        test("Dealer turn: Should cover six with a card from hand", async () => {
            await new Promise<void>((resolve) => {
                let roomCode: string;
                clientSockets[0].once(
                    "room_created",
                    (payload) => (roomCode = payload.roomCode)
                );
                clientSockets[0].once("room_updated", () => {
                    clientSockets[1].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[1].once("room_updated", () => {
                    clientSockets[2].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[2].once("room_updated", () => {
                    clientSockets[3].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[3].once("room_updated", () => {
                    predictableDeck = reverseDealCards([
                        [
                            { rank: "6", suit: "diamonds" },
                            { rank: "Q", suit: "hearts" },
                            { rank: "10", suit: "spades" },
                            { rank: "10", suit: "clubs" },
                            { rank: "6", suit: "hearts" },
                        ],
                        [],
                        [],
                        [],
                    ]);
                    mathRandomSpy.mockReturnValue(0.1); //this makes dealerIndex 0 for testing purposes
                    clientSockets[0].emit("player_ready");
                    clientSockets[1].emit("player_ready");
                    clientSockets[2].emit("player_ready");
                    clientSockets[3].emit("player_ready");
                });
                clientSockets[0].once("round_started", (payload) => {
                    dealerIndex = payload.dealerIndex;
                    resolve();
                });

                clientSockets[0].emit("create_room");
            });

            const sixCoveredPromise = new Promise<void>((res) => {
                clientSockets[dealerIndex].once(
                    "cards_played",
                    ({ activePileTopCard, handCount }) => {
                        expect(activePileTopCard).toEqual({
                            rank: "Q",
                            suit: "hearts",
                        });
                        expect(handCount).toBe(3);
                        res();
                    }
                );
            });

            clientSockets[dealerIndex].emit("play_cards", {
                cardsToPlay: [{ rank: "Q", suit: "hearts" }],
            });

            return sixCoveredPromise;
        });

        test("Dealer turn: Should cover six with a drawn card", async () => {
            await new Promise<void>((resolve) => {
                let roomCode: string;
                clientSockets[0].once(
                    "room_created",
                    (payload) => (roomCode = payload.roomCode)
                );
                clientSockets[0].once("room_updated", () => {
                    clientSockets[1].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[1].once("room_updated", () => {
                    clientSockets[2].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[2].once("room_updated", () => {
                    clientSockets[3].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[3].once("room_updated", () => {
                    predictableDeck = reverseDealCards(
                        [
                            [
                                { rank: "7", suit: "diamonds" },
                                { rank: "Q", suit: "spades" },
                                { rank: "10", suit: "spades" },
                                { rank: "10", suit: "clubs" },
                                { rank: "6", suit: "hearts" },
                            ],
                            [],
                            [],
                            [],
                        ],
                        [{ rank: "7", suit: "hearts" }]
                    );
                    mathRandomSpy.mockReturnValue(0.1); //this makes dealerIndex 0 for testing purposes
                    clientSockets[0].emit("player_ready");
                    clientSockets[1].emit("player_ready");
                    clientSockets[2].emit("player_ready");
                    clientSockets[3].emit("player_ready");
                });
                clientSockets[0].once("round_started", (payload) => {
                    dealerIndex = payload.dealerIndex;
                    resolve();
                });

                clientSockets[0].emit("create_room");
            });

            const sixCoveredPromise = new Promise<void>((res) => {
                clientSockets[dealerIndex].once("card_drawn", () => {
                    clientSockets[dealerIndex].once(
                        "cards_played",
                        ({ activePileTopCard, handCount }) => {
                            expect(activePileTopCard).toEqual({
                                rank: "7",
                                suit: "hearts",
                            });
                            expect(handCount).toBe(4);
                        }
                    );

                    clientSockets[dealerIndex].on(
                        "effects_applied",
                        ({ affectedPlayerIndex }) => {
                            expect(affectedPlayerIndex).toBe(
                                (dealerIndex + 1) % MAX_ROOM_SIZE
                            );
                            res();
                        }
                    );

                    clientSockets[dealerIndex].emit("play_cards", {
                        cardsToPlay: [{ rank: "7", suit: "hearts" }],
                    });
                });
            });

            clientSockets[dealerIndex].emit("draw_card");

            return sixCoveredPromise;
        });
        test("Dealer turn: Should not end turn when a second six is played", async () => {
            await new Promise<void>((resolve) => {
                let roomCode: string;
                clientSockets[0].once(
                    "room_created",
                    (payload) => (roomCode = payload.roomCode)
                );
                clientSockets[0].once("room_updated", () => {
                    clientSockets[1].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[1].once("room_updated", () => {
                    clientSockets[2].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[2].once("room_updated", () => {
                    clientSockets[3].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[3].once("room_updated", () => {
                    predictableDeck = reverseDealCards([
                        [
                            { rank: "6", suit: "spades" },
                            { rank: "7", suit: "spades" },
                            { rank: "10", suit: "clubs" },
                            { rank: "Q", suit: "clubs" },
                            { rank: "6", suit: "hearts" },
                        ],
                        [],
                        [],
                        [],
                    ]);
                    mathRandomSpy.mockReturnValue(0.1); //this makes dealerIndex 0 for testing purposes
                    clientSockets[0].emit("player_ready");
                    clientSockets[1].emit("player_ready");
                    clientSockets[2].emit("player_ready");
                    clientSockets[3].emit("player_ready");
                });
                clientSockets[0].once("round_started", (payload) => {
                    dealerIndex = payload.dealerIndex;
                    resolve();
                });

                clientSockets[0].emit("create_room");
            });

            const failOnTurnStarted = () => {
                expect.fail();
            };
            const turnStartedNotReceived = new Promise((res) => {
                clientSockets[dealerIndex].once(
                    "turn_started",
                    failOnTurnStarted
                );
                setTimeout(() => {
                    res(undefined);
                }, 50);
            });

            clientSockets[dealerIndex].emit("play_cards", {
                cardsToPlay: [{ rank: "6", suit: "spades" }],
            });

            await turnStartedNotReceived;
            clientSockets[dealerIndex].off("turn_started", failOnTurnStarted);

            const turnStartedPromise = new Promise((res) => {
                clientSockets[dealerIndex].once("turn_started", () => {
                    res(undefined);
                });
            });

            const coverPlayedPromise = new Promise((res) => {
                clientSockets[dealerIndex].once("cards_played", () => {
                    res(undefined);
                });
            });

            clientSockets[dealerIndex].emit("play_cards", {
                cardsToPlay: [{ rank: "7", suit: "spades" }],
            });

            await coverPlayedPromise;

            clientSockets[dealerIndex].emit("end_turn");

            return turnStartedPromise;
        });

        test("Should end round", async () => {
            await new Promise<void>((resolve) => {
                let roomCode: string;
                clientSockets[0].once(
                    "room_created",
                    (payload) => (roomCode = payload.roomCode)
                );
                clientSockets[0].once("room_updated", () => {
                    clientSockets[1].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[1].once("room_updated", () => {
                    clientSockets[2].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[2].once("room_updated", () => {
                    clientSockets[3].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[3].once("room_updated", () => {
                    predictableDeck = reverseDealCards([
                        [
                            { rank: "7", suit: "diamonds" },
                            { rank: "Q", suit: "spades" },
                            { rank: "10", suit: "spades" },
                            { rank: "10", suit: "clubs" },
                            { rank: "9", suit: "diamonds" },
                        ],
                        [],
                        [],
                        [],
                    ]);
                    mathRandomSpy.mockReturnValue(0.1); //this makes dealerIndex 0 for testing purposes
                    clientSockets[0].emit("player_ready");
                    clientSockets[1].emit("player_ready");
                    clientSockets[2].emit("player_ready");
                    clientSockets[3].emit("player_ready");
                });
                clientSockets[0].once("round_started", (payload) => {
                    const currentRoom = rooms.get(roomCode);
                    if (currentRoom && currentRoom.gameState) {
                        currentRoom.gameState.players[1].hand = [
                            { rank: "10", suit: "diamonds" },
                        ];
                    }
                    dealerIndex = payload.dealerIndex;
                    clientSockets[dealerIndex].emit("end_turn");
                    clientSockets[2].on(
                        "turn_started",
                        ({ currentPlayerIndex: newIndex }) => {
                            currentPlayerIndex = newIndex;
                            resolve();
                        }
                    );
                });

                clientSockets[0].emit("create_room");
            });

            const roundEndedPromise = new Promise((res) => {
                clientSockets[3].once("round_ended", ({ winnerId }) => {
                    expect(winnerId).toBe(insertedUsers[currentPlayerIndex].id);
                    res(undefined);
                });
            });

            clientSockets[currentPlayerIndex].emit("play_cards", {
                cardsToPlay: [{ rank: "10", suit: "diamonds" }],
            });

            return roundEndedPromise;
        });

        test("Should not be able to end round with a 6", async () => {
            await new Promise<void>((resolve) => {
                let roomCode: string;
                clientSockets[0].once(
                    "room_created",
                    (payload) => (roomCode = payload.roomCode)
                );
                clientSockets[0].once("room_updated", () => {
                    clientSockets[1].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[1].once("room_updated", () => {
                    clientSockets[2].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[2].once("room_updated", () => {
                    clientSockets[3].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[3].once("room_updated", () => {
                    predictableDeck = reverseDealCards([
                        [
                            { rank: "7", suit: "diamonds" },
                            { rank: "Q", suit: "spades" },
                            { rank: "10", suit: "spades" },
                            { rank: "10", suit: "clubs" },
                            { rank: "9", suit: "diamonds" },
                        ],
                        [{ rank: "6", suit: "diamonds" }],
                        [],
                        [],
                    ]);
                    mathRandomSpy.mockReturnValue(0.1); //this makes dealerIndex 0 for testing purposes
                    clientSockets[0].emit("player_ready");
                    clientSockets[1].emit("player_ready");
                    clientSockets[2].emit("player_ready");
                    clientSockets[3].emit("player_ready");
                });
                clientSockets[0].once("round_started", (payload) => {
                    const currentRoom = rooms.get(roomCode);
                    if (currentRoom && currentRoom.gameState) {
                        currentRoom.gameState.players[1].hand = [
                            { rank: "6", suit: "diamonds" },
                        ];
                    }
                    dealerIndex = payload.dealerIndex;
                    clientSockets[dealerIndex].emit("end_turn");
                    clientSockets[2].on(
                        "turn_started",
                        ({ currentPlayerIndex: newIndex }) => {
                            currentPlayerIndex = newIndex;
                            resolve();
                        }
                    );
                });

                clientSockets[0].emit("create_room");
            });

            const roundEndedNotReceivedPromise = new Promise((res) => {
                clientSockets[3].once("round_ended", () => {
                    expect.fail();
                });
                setTimeout(() => {
                    res(undefined);
                }, 10);
            });

            clientSockets[currentPlayerIndex].emit("play_cards", {
                cardsToPlay: [{ rank: "6", suit: "diamonds" }],
            });

            return roundEndedNotReceivedPromise;
        });

        test("Should end round with Jack + double effect", async () => {
            await new Promise<void>((resolve) => {
                let roomCode: string;
                clientSockets[0].once(
                    "room_created",
                    (payload) => (roomCode = payload.roomCode)
                );
                clientSockets[0].once("room_updated", () => {
                    clientSockets[1].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[1].once("room_updated", () => {
                    clientSockets[2].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[2].once("room_updated", () => {
                    clientSockets[3].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[3].once("room_updated", () => {
                    predictableDeck = reverseDealCards([
                        [
                            { rank: "7", suit: "diamonds" },
                            { rank: "Q", suit: "spades" },
                            { rank: "10", suit: "spades" },
                            { rank: "10", suit: "clubs" },
                            { rank: "9", suit: "diamonds" },
                        ],
                        [{ rank: "J", suit: "diamonds" }],
                        [],
                        [],
                    ]);
                    mathRandomSpy.mockReturnValue(0.1); //this makes dealerIndex 0 for testing purposes
                    clientSockets[0].emit("player_ready");
                    clientSockets[1].emit("player_ready");
                    clientSockets[2].emit("player_ready");
                    clientSockets[3].emit("player_ready");
                });
                clientSockets[0].once("round_started", (payload) => {
                    const currentRoom = rooms.get(roomCode);
                    if (currentRoom && currentRoom.gameState) {
                        currentRoom.gameState.players[1].hand = [
                            { rank: "J", suit: "diamonds" },
                        ];
                    }
                    dealerIndex = payload.dealerIndex;
                    clientSockets[dealerIndex].emit("end_turn");
                    clientSockets[2].on(
                        "turn_started",
                        ({ currentPlayerIndex: newIndex }) => {
                            currentPlayerIndex = newIndex;
                            resolve();
                        }
                    );
                });

                clientSockets[0].emit("create_room");
            });

            const roundEndedPromise = new Promise((res) => {
                clientSockets[3].once("round_ended", ({ scores }) => {
                    expect(getScore(scores, dealerIndex)).toBe(60);
                    res(undefined);
                });
            });

            const chooseJackBonusReceivedPromise = new Promise((res) => {
                clientSockets[currentPlayerIndex].once(
                    "choose_jack_bonus",
                    ({ jackCount }) => {
                        expect(jackCount).toBe(1);
                        clientSockets[currentPlayerIndex].emit(
                            "declare_jack_bonus",
                            { option: "DOUBLE_ALL" }
                        );
                        res(undefined);
                    }
                );
            });

            clientSockets[currentPlayerIndex].emit("play_cards", {
                cardsToPlay: [{ rank: "J", suit: "diamonds" }],
            });

            return Promise.all([
                roundEndedPromise,
                chooseJackBonusReceivedPromise,
            ]);
        });

        test("Should end round with two Jacks + minus20 effect + multiplier", async () => {
            await new Promise<void>((resolve) => {
                let roomCode: string;
                clientSockets[0].once(
                    "room_created",
                    (payload) => (roomCode = payload.roomCode)
                );
                clientSockets[0].once("room_updated", () => {
                    clientSockets[1].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[1].once("room_updated", () => {
                    clientSockets[2].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[2].once("room_updated", () => {
                    clientSockets[3].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[3].once("room_updated", () => {
                    clientSockets[0].once("round_started", (payload) => {
                        const currentRoom = rooms.get(roomCode);
                        if (currentRoom && currentRoom.gameState) {
                            currentRoom.gameState.players[1].hand = [
                                { rank: "J", suit: "diamonds" },
                                { rank: "J", suit: "spades" },
                            ];
                            currentRoom.gameState.players[1].score = 110;
                        }
                        dealerIndex = payload.dealerIndex;
                        clientSockets[2].once(
                            "turn_started",
                            ({ currentPlayerIndex: newIndex }) => {
                                const currentRoom = rooms.get(roomCode);
                                if (currentRoom && currentRoom.gameState)
                                    currentRoom.gameState.reshuffleCount = 1;
                                currentPlayerIndex = newIndex;
                                resolve();
                            }
                        );
                        clientSockets[dealerIndex].emit("end_turn");
                    });
                    predictableDeck = reverseDealCards([
                        [
                            { rank: "7", suit: "diamonds" },
                            { rank: "Q", suit: "spades" },
                            { rank: "10", suit: "spades" },
                            { rank: "10", suit: "clubs" },
                            { rank: "9", suit: "diamonds" },
                        ],
                        [
                            { rank: "J", suit: "diamonds" },
                            { rank: "J", suit: "spades" },
                        ],
                        [],
                        [],
                    ]);
                    mathRandomSpy.mockReturnValue(0.1); //this makes dealerIndex 0 for testing purposes
                    clientSockets[0].emit("player_ready");
                    clientSockets[1].emit("player_ready");
                    clientSockets[2].emit("player_ready");
                    clientSockets[3].emit("player_ready");
                });

                clientSockets[0].emit("create_room");
            });

            const roundEndedPromise = new Promise((res) => {
                clientSockets[3].once("round_ended", ({ scores }) => {
                    expect(getScore(scores, dealerIndex)).toBe(60);
                    expect(getScore(scores, currentPlayerIndex)).toBe(70);
                    res(undefined);
                });
            });

            const chooseJackBonusReceivedPromise = new Promise((res) => {
                clientSockets[currentPlayerIndex].once(
                    "choose_jack_bonus",
                    ({ jackCount }) => {
                        expect(jackCount).toBe(2);
                        clientSockets[currentPlayerIndex].emit(
                            "declare_jack_bonus",
                            { option: "MINUS_20" }
                        );
                        res(undefined);
                    }
                );
            });

            clientSockets[currentPlayerIndex].emit("play_cards", {
                cardsToPlay: [
                    { rank: "J", suit: "diamonds" },
                    { rank: "J", suit: "spades" },
                ],
            });

            return Promise.all([
                roundEndedPromise,
                chooseJackBonusReceivedPromise,
            ]);
        });

        test("Should end round with eliminated player", async () => {
            await new Promise<void>((resolve) => {
                let roomCode: string;
                clientSockets[0].once(
                    "room_created",
                    (payload) => (roomCode = payload.roomCode)
                );
                clientSockets[0].once("room_updated", () => {
                    clientSockets[1].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[1].once("room_updated", () => {
                    clientSockets[2].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[2].once("room_updated", () => {
                    clientSockets[3].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[3].once("room_updated", () => {
                    clientSockets[0].once("round_started", (payload) => {
                        const currentRoom = rooms.get(roomCode);
                        if (currentRoom && currentRoom.gameState) {
                            currentRoom.gameState.players[1].hand = [
                                { rank: "K", suit: "diamonds" },
                            ];
                            currentRoom.gameState.players[0].score = 100;
                        }
                        dealerIndex = payload.dealerIndex;
                        clientSockets[dealerIndex].emit("end_turn");
                        clientSockets[2].once(
                            "turn_started",
                            ({ currentPlayerIndex: newIndex }) => {
                                currentPlayerIndex = newIndex;
                                resolve();
                            }
                        );
                    });
                    predictableDeck = reverseDealCards([
                        [
                            { rank: "7", suit: "diamonds" },
                            { rank: "Q", suit: "spades" },
                            { rank: "10", suit: "spades" },
                            { rank: "10", suit: "clubs" },
                            { rank: "9", suit: "diamonds" },
                        ],
                        [{ rank: "K", suit: "diamonds" }],
                        [],
                        [],
                    ]);
                    mathRandomSpy.mockReturnValue(0.1); //this makes dealerIndex 0 for testing purposes
                    clientSockets[0].emit("player_ready");
                    clientSockets[1].emit("player_ready");
                    clientSockets[2].emit("player_ready");
                    clientSockets[3].emit("player_ready");
                });

                clientSockets[0].emit("create_room");
            });

            const roundEndedPromise = new Promise((res) => {
                clientSockets[3].once("round_ended", ({ eliminatedIds }) => {
                    expect(eliminatedIds).toEqual([insertedUsers[0].id]);
                    res(undefined);
                });
            });

            const roundStartedPromise = new Promise((res) => {
                clientSockets[2].once("round_started", ({ players }) => {
                    expect(players.length).toBe(3);
                    res(undefined);
                });
            });

            clientSockets[currentPlayerIndex].emit("play_cards", {
                cardsToPlay: [{ rank: "K", suit: "diamonds" }],
            });

            return Promise.all([roundEndedPromise, roundStartedPromise]);
        });

        test("Should end game", async () => {
            let roomCode: string;
            await new Promise<void>((resolve) => {
                clientSockets[0].once(
                    "room_created",
                    (payload) => (roomCode = payload.roomCode)
                );
                clientSockets[0].once("room_updated", () => {
                    clientSockets[1].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[1].once("room_updated", () => {
                    predictableDeck = reverseDealCards([
                        [
                            { rank: "7", suit: "diamonds" },
                            { rank: "Q", suit: "spades" },
                            { rank: "10", suit: "spades" },
                            { rank: "10", suit: "clubs" },
                            { rank: "9", suit: "diamonds" },
                        ],
                        [{ rank: "K", suit: "diamonds" }],
                    ]);
                    mathRandomSpy.mockReturnValue(0.1); //this makes dealerIndex 0 for testing purposes
                    clientSockets[0].emit("player_ready");
                    clientSockets[1].emit("player_ready");
                });
                clientSockets[0].once("round_started", (payload) => {
                    const currentRoom = rooms.get(roomCode);
                    if (currentRoom && currentRoom.gameState) {
                        currentRoom.gameState.players[1].hand = [
                            { rank: "K", suit: "diamonds" },
                        ];
                        currentRoom.gameState.players[0].score = 100;
                    }
                    dealerIndex = payload.dealerIndex;
                    clientSockets[dealerIndex].emit("end_turn");
                    clientSockets[1].on(
                        "turn_started",
                        ({ currentPlayerIndex: newIndex }) => {
                            currentPlayerIndex = newIndex;
                            resolve();
                        }
                    );
                });

                clientSockets[0].emit("create_room");
            });

            const gameEndedPromise = new Promise((res) => {
                clientSockets[1].once(
                    "game_over",
                    ({ finalScores, winnerId }) => {
                        expect(winnerId).toBe(insertedUsers[1].id);
                        expect(finalScores.map((s) => s.score)).toEqual([
                            130, 0,
                        ]);
                        res(undefined);
                    }
                );
            });

            clientSockets[currentPlayerIndex].emit("play_cards", {
                cardsToPlay: [{ rank: "K", suit: "diamonds" }],
            });

            await gameEndedPromise;

            expect(rooms.has(roomCode!)).toBe(false);
            expect(userRooms.has(insertedUsers[0].id)).toBe(false);
            expect(userRooms.has(insertedUsers[1].id)).toBe(false);
        });
    });
    describe("end_turn", () => {
        let dealerIndex: number;
        let currentPlayerIndex: number;

        beforeEach(
            () =>
                new Promise<void>((resolve) => {
                    let roomCode: string;
                    clientSockets[0].once(
                        "room_created",
                        (payload) => (roomCode = payload.roomCode)
                    );
                    clientSockets[0].once("room_updated", () => {
                        clientSockets[1].emit("join_room", {
                            roomCode,
                        });
                    });
                    clientSockets[1].once("room_updated", () => {
                        clientSockets[2].emit("join_room", {
                            roomCode,
                        });
                    });
                    clientSockets[2].once("room_updated", () => {
                        clientSockets[3].emit("join_room", {
                            roomCode,
                        });
                    });
                    clientSockets[3].once("room_updated", () => {
                        predictableDeck = reverseDealCards([
                            [
                                { rank: "6", suit: "diamonds" },
                                { rank: "Q", suit: "clubs" },
                                { rank: "10", suit: "spades" },
                                { rank: "10", suit: "hearts" },
                                { rank: "10", suit: "clubs" },
                            ],
                            [
                                { rank: "K", suit: "clubs" },
                                { rank: "8", suit: "clubs" },
                                { rank: "8", suit: "diamonds" },
                                { rank: "6", suit: "clubs" },
                                { rank: "A", suit: "clubs" },
                            ],
                            [],
                            [],
                        ]);
                        mathRandomSpy.mockReturnValue(0.1); //this makes dealerIndex 0 for testing purposes
                        clientSockets[0].emit("player_ready");
                        clientSockets[1].emit("player_ready");
                        clientSockets[2].emit("player_ready");
                        clientSockets[3].emit("player_ready");
                    });
                    clientSockets[0].once("round_started", (payload) => {
                        dealerIndex = payload.dealerIndex;
                        clientSockets[dealerIndex].emit("end_turn");
                        clientSockets[2].on(
                            "turn_started",
                            ({ currentPlayerIndex: newIndex }) => {
                                currentPlayerIndex = newIndex;
                                resolve();
                            }
                        );
                    });

                    clientSockets[0].emit("create_room");
                })
        );

        afterEach(() => {
            predictableDeck = undefined;
        });

        test("Should end turn and return next player index", async () => {
            const cardsPlayedPromise = new Promise((res) => {
                clientSockets[currentPlayerIndex].on("cards_played", () => {
                    res(undefined);
                });
            });

            const handUpdatedPromise = new Promise((res) => {
                clientSockets[currentPlayerIndex].on("hand_update", () => {
                    res(undefined);
                });
            });

            clientSockets[currentPlayerIndex].emit("play_cards", {
                cardsToPlay: [{ rank: "K", suit: "clubs" }],
            });

            await Promise.all([cardsPlayedPromise, handUpdatedPromise]);

            clientSockets[currentPlayerIndex].emit("end_turn");

            const turnStartedPromise = new Promise((res) => {
                clientSockets[0].on(
                    "turn_started",
                    ({ currentPlayerIndex: newIndex }) => {
                        expect(newIndex).toBe(
                            (currentPlayerIndex + 1) % MAX_ROOM_SIZE
                        );
                        res(undefined);
                    }
                );
            });

            return turnStartedPromise;
        });
    });
    describe("draw_card", () => {
        let dealerIndex: number;
        let currentPlayerIndex: number;

        afterEach(() => {
            predictableDeck = undefined;
        });

        test("Should draw a card successfully", async () => {
            await new Promise<void>((resolve) => {
                let roomCode: string;
                clientSockets[0].once(
                    "room_created",
                    (payload) => (roomCode = payload.roomCode)
                );
                clientSockets[0].once("room_updated", () => {
                    clientSockets[1].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[1].once("room_updated", () => {
                    clientSockets[2].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[2].once("room_updated", () => {
                    clientSockets[3].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[3].once("room_updated", () => {
                    predictableDeck = reverseDealCards([
                        [
                            { rank: "6", suit: "diamonds" },
                            { rank: "Q", suit: "clubs" },
                            { rank: "10", suit: "spades" },
                            { rank: "10", suit: "hearts" },
                            { rank: "10", suit: "clubs" },
                        ],
                        [
                            { rank: "K", suit: "hearts" },
                            { rank: "8", suit: "spades" },
                            { rank: "8", suit: "diamonds" },
                            { rank: "7", suit: "spades" },
                            { rank: "A", suit: "spades" },
                        ],
                        [],
                        [],
                    ]);
                    mathRandomSpy.mockReturnValue(0.1); //this makes dealerIndex 0 for testing purposes
                    clientSockets[0].emit("player_ready");
                    clientSockets[1].emit("player_ready");
                    clientSockets[2].emit("player_ready");
                    clientSockets[3].emit("player_ready");
                });
                clientSockets[0].once("round_started", (payload) => {
                    dealerIndex = payload.dealerIndex;
                    clientSockets[dealerIndex].emit("end_turn");
                    clientSockets[2].on(
                        "turn_started",
                        ({ currentPlayerIndex: newIndex }) => {
                            currentPlayerIndex = newIndex;
                            resolve();
                        }
                    );
                });

                clientSockets[0].emit("create_room");
            });

            const cardDrawnPromise = new Promise((res) => {
                clientSockets[currentPlayerIndex].on("card_drawn", () => {
                    res(undefined);
                });
            });

            clientSockets[currentPlayerIndex].emit("draw_card");

            return cardDrawnPromise;
        });
        test("Should not draw a card successfully - can play", async () => {
            await new Promise<void>((resolve) => {
                let roomCode: string;
                clientSockets[0].once(
                    "room_created",
                    (payload) => (roomCode = payload.roomCode)
                );
                clientSockets[0].once("room_updated", () => {
                    clientSockets[1].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[1].once("room_updated", () => {
                    clientSockets[2].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[2].once("room_updated", () => {
                    clientSockets[3].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[3].once("room_updated", () => {
                    predictableDeck = reverseDealCards([
                        [
                            { rank: "6", suit: "diamonds" },
                            { rank: "Q", suit: "clubs" },
                            { rank: "10", suit: "spades" },
                            { rank: "10", suit: "hearts" },
                            { rank: "10", suit: "clubs" },
                        ],
                        [
                            { rank: "K", suit: "clubs" },
                            { rank: "8", suit: "spades" },
                            { rank: "8", suit: "diamonds" },
                            { rank: "7", suit: "spades" },
                            { rank: "A", suit: "spades" },
                        ],
                        [],
                        [],
                    ]);
                    mathRandomSpy.mockReturnValue(0.1); //this makes dealerIndex 0 for testing purposes
                    clientSockets[0].emit("player_ready");
                    clientSockets[1].emit("player_ready");
                    clientSockets[2].emit("player_ready");
                    clientSockets[3].emit("player_ready");
                });
                clientSockets[0].once("round_started", (payload) => {
                    dealerIndex = payload.dealerIndex;
                    clientSockets[dealerIndex].emit("end_turn");
                    clientSockets[2].on(
                        "turn_started",
                        ({ currentPlayerIndex: newIndex }) => {
                            currentPlayerIndex = newIndex;
                            resolve();
                        }
                    );
                });

                clientSockets[0].emit("create_room");
            });

            const cardDrawnNotReceivedPromise = new Promise((res) => {
                clientSockets[currentPlayerIndex].on("card_drawn", () => {
                    expect.fail();
                });
                setTimeout(() => {
                    res(undefined);
                }, 10);
            });

            clientSockets[currentPlayerIndex].emit("draw_card");

            return cardDrawnNotReceivedPromise;
        });
        test("Should not draw a card successfully - dealer turn", async () => {
            await new Promise<void>((resolve) => {
                let roomCode: string;
                clientSockets[0].once(
                    "room_created",
                    (payload) => (roomCode = payload.roomCode)
                );
                clientSockets[0].once("room_updated", () => {
                    clientSockets[1].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[1].once("room_updated", () => {
                    clientSockets[2].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[2].once("room_updated", () => {
                    clientSockets[3].emit("join_room", {
                        roomCode,
                    });
                });
                clientSockets[3].once("room_updated", () => {
                    predictableDeck = reverseDealCards([
                        [
                            { rank: "6", suit: "diamonds" },
                            { rank: "Q", suit: "clubs" },
                            { rank: "10", suit: "spades" },
                            { rank: "10", suit: "hearts" },
                            { rank: "10", suit: "clubs" },
                        ],
                        [],
                        [],
                        [],
                    ]);
                    mathRandomSpy.mockReturnValue(0.1); //this makes dealerIndex 0 for testing purposes
                    clientSockets[0].emit("player_ready");
                    clientSockets[1].emit("player_ready");
                    clientSockets[2].emit("player_ready");
                    clientSockets[3].emit("player_ready");
                });
                clientSockets[0].once("round_started", (payload) => {
                    dealerIndex = payload.dealerIndex;
                    resolve();
                });

                clientSockets[0].emit("create_room");
            });

            const cardDrawnNotReceivedPromise = new Promise((res) => {
                clientSockets[dealerIndex].on("card_drawn", () => {
                    expect.fail();
                });
                setTimeout(() => {
                    res(undefined);
                }, 10);
            });

            clientSockets[dealerIndex].emit("draw_card");

            return cardDrawnNotReceivedPromise;
        });
    });
    describe("payload validation", () => {
        test("Should reject a malformed play_cards payload and stay alive", async () => {
            const errorPromise = new Promise<string>((resolve) => {
                clientSockets[0].once("error", ({ error }) => resolve(error));
            });

            clientSockets[0].emit("play_cards", {
                cardsToPlay: 5,
            } as unknown as { cardsToPlay: Card[] });

            expect(await errorPromise).toBe(
                "Validation error: invalid payload"
            );

            const roomCreatedPromise = new Promise<void>((resolve) => {
                clientSockets[0].once("room_created", () => resolve());
            });
            clientSockets[0].emit("create_room");

            await expect(roomCreatedPromise).resolves.toBeUndefined();
        });
    });

    describe("room sweeper", () => {
        afterEach(() => {
            gameServer.stopRoomSweeper();
        });

        test("Should close a room that went idle", async () => {
            const roomCode = await new Promise<string>((resolve) => {
                clientSockets[0].once("room_created", (payload) =>
                    resolve(payload.roomCode)
                );
                clientSockets[0].emit("create_room");
            });
            rooms.get(roomCode)!.lastActivityAt = Date.now() - 10_000;

            const sweptPromise = new Promise((res) => {
                clientSockets[0].once("no_active_room", () => res(undefined));
            });

            gameServer.startRoomSweeper();

            await sweptPromise;

            expect(rooms.has(roomCode)).toBe(false);
            expect(userRooms.has(insertedUsers[0].id)).toBe(false);
        });

        test("Should postpone the sweep when the room sees activity", async () => {
            const roomCode = await new Promise<string>((resolve) => {
                clientSockets[0].once("room_created", (payload) =>
                    resolve(payload.roomCode)
                );
                clientSockets[0].emit("create_room");
            });
            rooms.get(roomCode)!.lastActivityAt = Date.now() - 900;

            await new Promise((res) => {
                clientSockets[0].once("player_ready_update", () =>
                    res(undefined)
                );
                clientSockets[0].emit("player_ready");
            });

            gameServer.startRoomSweeper();
            await new Promise((res) => setTimeout(res, 300));

            expect(rooms.has(roomCode)).toBe(true);
        });
    });
});
