import { Server } from "socket.io";
import type {
    BridgeGameState,
    Card,
    ClientToServerEvents,
    GamePlayer,
    JackEndEffect,
    LobbyMember,
    LobbyRoom,
    RoundPlayer,
    ServerToClientEvents,
    StateSnapshotPayload,
} from "../../shared/types.js";
import { generateRoomCode, getDrawPileSize } from "./functions/utility.js";
import {
    DISCONNECT_GRACE_MS,
    LOBBY_GRACE_MS,
    ROOM_IDLE_MS,
    SWEEP_INTERVAL_MS,
    MAX_ROOM_SIZE,
    MIN_ROOM_SIZE,
} from "../../shared/consts.js";
import {
    applyPendingEffects,
    checkCanPlay,
    countPoints,
    countSpecialEffects,
    generateInitialState,
    playCards,
} from "./functions/game.js";
import type { Socket } from "socket.io";
import { reshuffleDeck } from "./functions/deck.js";
import { createEventsRateLimiter } from "./functions/eventsRateLimiter.js";
import { safeHandler } from "./functions/safeHandler.js";
import {
    declareJackBonusSchema,
    declareSuitSchema,
    joinRoomSchema,
    playCardsSchema,
} from "./functions/eventSchemas.js";
import type { SocketData } from "./types/socketio.js";

export class GameServer {
    private rooms: Map<string, LobbyRoom>;
    private userRooms: Map<string, string>;
    private graceTimers: Map<string, NodeJS.Timeout>;
    private graceMs: number;
    private lobbyGraceMs: number;
    private sweeper: NodeJS.Timeout | undefined;
    private roomIdleMs: number;
    private sweepIntervalMs: number;
    private customShuffle: ((unshuffledDeck: Card[]) => Card[]) | undefined;
    private rateLimiter: ReturnType<typeof createEventsRateLimiter>;

    constructor(
        private io: Server<
            ClientToServerEvents,
            ServerToClientEvents,
            Record<string, never>,
            SocketData
        >,
        options?: {
            customShuffle?: (unshuffledDeck: Card[]) => Card[];
            rooms?: Map<string, LobbyRoom>;
            userRooms?: Map<string, string>;
            graceMs?: number;
            lobbyGraceMs?: number;
            roomIdleMs?: number;
            sweepIntervalMs?: number;
            rateLimiter?: ReturnType<typeof createEventsRateLimiter>;
        }
    ) {
        this.rooms = options?.rooms ?? new Map();
        this.userRooms = options?.userRooms ?? new Map();
        this.graceTimers = new Map();
        this.graceMs = options?.graceMs ?? DISCONNECT_GRACE_MS;
        this.lobbyGraceMs = options?.lobbyGraceMs ?? LOBBY_GRACE_MS;
        this.roomIdleMs = options?.roomIdleMs ?? ROOM_IDLE_MS;
        this.sweepIntervalMs = options?.sweepIntervalMs ?? SWEEP_INTERVAL_MS;
        this.customShuffle = options?.customShuffle;
        this.rateLimiter =
            options?.rateLimiter ?? createEventsRateLimiter(10, 1000);
    }

    startRoomSweeper() {
        this.sweeper = setInterval(() => {
            const deadline = Date.now() - this.roomIdleMs;
            this.rooms.forEach((room, roomCode) => {
                if (room.lastActivityAt > deadline) return;
                this.io.to(roomCode).emit("no_active_room");
                this.closeRoom(roomCode);
            });
        }, this.sweepIntervalMs);
        this.sweeper.unref();
    }

    stopRoomSweeper() {
        if (this.sweeper) {
            clearInterval(this.sweeper);
            this.sweeper = undefined;
        }
    }

    registerSocketEvents() {
        this.io.on("connection", (socket) => {
            socket.join(socket.data.userId);
            this.rejoinRoom(socket);
            socket.on(
                "create_room",
                this.safe(socket, () => {
                    if (
                        !this.rateLimiter.check(
                            socket.data.userId,
                            "create_room"
                        )
                    ) {
                        socket.emit("error", {
                            error: "Event sending rate limit reached, wait for a moment",
                        });
                        return;
                    }

                    const existingRoomCode = this.userRooms.get(
                        socket.data.userId
                    );
                    if (existingRoomCode) {
                        socket.emit("error", {
                            error: `You are already in the room: ${existingRoomCode}`,
                        });
                        return;
                    }
                    const roomId = generateRoomCode();
                    const roomMembers: LobbyMember[] = [
                        {
                            nickname: socket.data.nickname,
                            id: socket.data.userId,
                            isReady: false,
                            isConnected: true,
                        },
                    ];
                    const newRoom: LobbyRoom = {
                        id: roomId,
                        status: "waiting",
                        members: roomMembers,
                        gameState: undefined,
                        lastActivityAt: Date.now(),
                    };
                    this.rooms.set(roomId, newRoom);
                    socket.data.roomCode = roomId;
                    this.userRooms.set(socket.data.userId, roomId);
                    socket.emit("room_created", { roomCode: roomId });
                    socket.join(roomId);
                    this.io.to(roomId).emit("room_updated", { roomMembers });
                })
            );
            socket.on(
                "join_room",
                this.safe(socket, (payload) => {
                    if (
                        !this.rateLimiter.check(socket.data.userId, "join_room")
                    ) {
                        socket.emit("error", {
                            error: "Event sending rate limit reached, wait for a moment",
                        });
                        return;
                    }
                    const existingRoomCode = this.userRooms.get(
                        socket.data.userId
                    );
                    if (existingRoomCode) {
                        socket.emit("error", {
                            error: `You are already in the room: ${existingRoomCode}`,
                        });
                        return;
                    }
                    const parseResult = joinRoomSchema.safeParse(payload);
                    if (!parseResult.success) {
                        socket.emit("error", {
                            error: "Validation error: invalid payload",
                        });
                        return;
                    }
                    const { roomCode } = parseResult.data;
                    const roomToJoin: LobbyRoom | undefined =
                        this.rooms.get(roomCode);
                    if (!roomToJoin) {
                        socket.emit("error", {
                            error: `The room id: ${roomCode} doesn't exist`,
                        });
                        return;
                    }
                    const numberOfPlayersInRoom = roomToJoin.members.length;
                    if (roomToJoin.status === "in_progress") {
                        socket.emit("error", {
                            error: `The room id: ${roomCode} game is in progress`,
                        });
                        return;
                    }
                    if (numberOfPlayersInRoom === MAX_ROOM_SIZE) {
                        socket.emit("error", {
                            error: `The room id: ${roomCode} is full`,
                        });
                        return;
                    }
                    const newLobbyMember: LobbyMember = {
                        nickname: socket.data.nickname,
                        id: socket.data.userId,
                        isReady: false,
                        isConnected: true,
                    };
                    roomToJoin.members.push(newLobbyMember);
                    socket.data.roomCode = roomCode;
                    this.userRooms.set(socket.data.userId, roomCode);
                    socket.join(roomCode);
                    this.io.to(roomCode).emit("room_updated", {
                        roomMembers: roomToJoin.members,
                    });
                })
            );
            socket.on(
                "player_ready",
                this.safe(socket, () => {
                    if (
                        !this.rateLimiter.check(
                            socket.data.userId,
                            "player_ready"
                        )
                    ) {
                        socket.emit("error", {
                            error: "Event sending rate limit reached, wait for a moment",
                        });
                        return;
                    }
                    const currentRoomCode = socket.data.roomCode;
                    if (!currentRoomCode) {
                        socket.emit("error", {
                            error: `BUG: The player hasn't joined a room`,
                        });
                        return;
                    }
                    const currentRoom = this.rooms.get(currentRoomCode);
                    if (!currentRoom) {
                        socket.emit("error", {
                            error: `Room id: ${currentRoomCode} does not exist`,
                        });
                        return;
                    }
                    const currentRoomMember = currentRoom.members.find(
                        (roomMember) => roomMember.id === socket.data.userId
                    );
                    if (!currentRoomMember) {
                        socket.emit("error", {
                            error: `Player is not a member of the room (BUG: socket.data.roomCode and rooms inconsistency!)`,
                        });
                        return;
                    }
                    if (currentRoomMember.isReady) {
                        socket.emit("error", {
                            error: "Player is already ready!",
                        });
                        return;
                    }
                    currentRoomMember.isReady = true;
                    const readyPlayers = currentRoom.members.filter(
                        (member) => member.isReady
                    );
                    this.io.to(currentRoomCode).emit("player_ready_update", {
                        readyPlayerId: socket.data.userId,
                        readyPlayers,
                    });
                    const areAllReady: boolean = currentRoom.members.every(
                        (member) => member.isReady
                    );
                    const isEnoughPlayers =
                        currentRoom.members.length >= MIN_ROOM_SIZE;
                    if (areAllReady && isEnoughPlayers) {
                        const dealerIndex = Math.floor(
                            Math.random() * currentRoom.members.length
                        );
                        currentRoom.gameState = generateInitialState(
                            currentRoom.members,
                            dealerIndex,
                            this.customShuffle
                        );
                        if (currentRoom.gameState.activePile[0].rank === "6")
                            currentRoom.gameState.isCoveringRequired = true;

                        const faceUpEffects = countSpecialEffects(
                            currentRoom.gameState.activePile
                        );
                        const affectedPlayerIndex =
                            (dealerIndex + 1) %
                            currentRoom.gameState.players.length;
                        if (faceUpEffects.length > 0) {
                            const {
                                updatedDrawPile,
                                updatedHand,
                                updatedActivePile,
                                skipTurn,
                            } = applyPendingEffects(
                                currentRoom.gameState.drawPile,
                                currentRoom.gameState.activePile,
                                currentRoom.gameState.players[
                                    affectedPlayerIndex
                                ].hand,
                                faceUpEffects
                            );
                            currentRoom.gameState.drawPile = updatedDrawPile;
                            currentRoom.gameState.activePile =
                                updatedActivePile;
                            currentRoom.gameState.players[
                                affectedPlayerIndex
                            ].hand = updatedHand;
                            if (skipTurn)
                                currentRoom.gameState.shouldSkipNextPlayer = true;
                        }
                        currentRoom.status = "in_progress";
                        const { players, activePile, drawPile } =
                            currentRoom.gameState;

                        const roundPlayers: RoundPlayer[] = players.map(
                            (player) => ({
                                nickname: player.nickname,
                                id: player.id,
                                score: player.score,
                            })
                        );

                        this.io.to(currentRoomCode).emit("game_started");

                        players.forEach(({ id, hand }) => {
                            this.io.to(id).emit("round_started", {
                                hand,
                                activePileTopCard: activePile[0],
                                drawPileSize: getDrawPileSize(drawPile.length),
                                dealerIndex,
                                currentPlayerIndex: dealerIndex,
                                players: roundPlayers,
                            });
                        });

                        if (faceUpEffects.length > 0)
                            this.io
                                .to(currentRoomCode)
                                .emit("effects_applied", {
                                    specialEffects: faceUpEffects,
                                    affectedPlayerIndex,
                                });
                    }
                })
            );
            socket.on(
                "play_cards",
                this.safe(socket, (payload) => {
                    if (
                        !this.rateLimiter.check(
                            socket.data.userId,
                            "play_cards"
                        )
                    ) {
                        socket.emit("error", {
                            error: "Event sending rate limit reached, wait for a moment",
                        });
                        return;
                    }
                    const parseResult = playCardsSchema.safeParse(payload);
                    if (!parseResult.success) {
                        socket.emit("error", {
                            error: "Validation error: invalid payload",
                        });
                        return;
                    }
                    const { cardsToPlay } = parseResult.data;
                    const gameContext = this.getGameContext(socket);
                    if (!gameContext) {
                        return;
                    }
                    const { gameState, currentRoomCode } = gameContext;
                    const {
                        activePile,
                        drawPile,
                        currentPlayerIndex,
                        players,
                        jackSuit,
                        isCoveringRequired,
                        hasActedThisTurn,
                        isDealerOpening,
                        isPendingSuitDeclaration,
                    } = gameState;
                    if (socket.data.userId !== players[currentPlayerIndex].id) {
                        socket.emit("error", {
                            error: "Illegal play - different player turn",
                        });
                        return;
                    }
                    const currentPlayer: GamePlayer =
                        players[currentPlayerIndex];
                    const cardsWithoutSixes: Card[] = cardsToPlay.filter(
                        (card) => card.rank !== "6"
                    );
                    const onlyPlayedJacks: boolean =
                        cardsWithoutSixes.length > 0 &&
                        cardsWithoutSixes.every((card) => card.rank === "J");

                    if (isDealerOpening && isPendingSuitDeclaration) {
                        socket.emit("error", {
                            error: "Must declare suit before playing",
                        });
                        return;
                    }
                    if (
                        !isDealerOpening &&
                        hasActedThisTurn &&
                        !isCoveringRequired &&
                        !cardsToPlay.every(
                            (card) => card.rank === activePile[0].rank
                        )
                    ) {
                        socket.emit("error", {
                            error: "You have already acted during this turn",
                        });
                        return;
                    }
                    if (cardsToPlay.length === 0) {
                        socket.emit("error", {
                            error: `Cannot play empty hand`,
                        });
                        return;
                    }
                    const playResults = playCards(
                        currentPlayer.hand,
                        cardsToPlay,
                        activePile,
                        drawPile,
                        jackSuit,
                        isDealerOpening && !isCoveringRequired
                    );

                    if (!playResults) {
                        socket.emit("error", { error: "Illegal play" });
                        return;
                    }

                    const {
                        updatedHand,
                        updatedActivePile,
                        updatedDrawPile,
                        specialEffects,
                        needsCover,
                    } = playResults;

                    gameState.activePile = updatedActivePile;
                    gameState.drawPile = updatedDrawPile;
                    gameState.players[currentPlayerIndex].hand = updatedHand;

                    if (needsCover) {
                        gameState.isCoveringRequired = true;
                    } else if (gameState.isCoveringRequired) {
                        gameState.isCoveringRequired = false;
                        gameState.hasActedThisTurn = true;
                    } else {
                        gameState.hasActedThisTurn = true;
                    }

                    this.io.to(currentRoomCode).emit("cards_played", {
                        playerId: currentPlayer.id,
                        cardsPlayed: cardsToPlay,
                        activePileTopCard: updatedActivePile[0],
                        handCount: updatedHand.length,
                    });

                    socket.emit("hand_update", { updatedHand });

                    if (specialEffects.length > 0) {
                        const affectedPlayerIndex =
                            (currentPlayerIndex + 1) % players.length;
                        const {
                            updatedDrawPile: drawPileAfterEffects,
                            updatedHand: affectedPlayerHand,
                            updatedActivePile: activePileAfterEffects,
                            skipTurn,
                            reshuffled,
                        } = applyPendingEffects(
                            gameState.drawPile,
                            gameState.activePile,
                            gameState.players[affectedPlayerIndex].hand,
                            specialEffects
                        );

                        if (reshuffled) {
                            gameState.reshuffleCount++;
                            this.io
                                .to(currentRoomCode)
                                .emit("pile_reshuffled", {
                                    drawPileSize: getDrawPileSize(
                                        drawPileAfterEffects.length
                                    ),
                                    reshuffleMultiplier:
                                        gameState.reshuffleCount,
                                });
                        }
                        if (skipTurn) gameState.shouldSkipNextPlayer = true;
                        if (
                            !(
                                affectedPlayerHand.length ===
                                players[affectedPlayerIndex].hand.length
                            )
                        ) {
                            gameState.players[affectedPlayerIndex].hand =
                                affectedPlayerHand;
                            this.io
                                .to(players[affectedPlayerIndex].id)
                                .emit("hand_update", {
                                    updatedHand: affectedPlayerHand,
                                });
                        }
                        gameState.drawPile = drawPileAfterEffects;
                        gameState.activePile = activePileAfterEffects;
                        this.io.to(currentRoomCode).emit("effects_applied", {
                            specialEffects,
                            affectedPlayerIndex,
                        });
                    }

                    if (updatedHand.length === 0 && !needsCover) {
                        if (onlyPlayedJacks) {
                            gameState.pendingJackBonusCount =
                                cardsWithoutSixes.length;
                            socket.emit("choose_jack_bonus", {
                                jackCount: cardsWithoutSixes.length,
                            });
                            return;
                        }
                        this.handleRoundEnd(
                            gameState,
                            currentRoomCode,
                            currentPlayerIndex
                        );
                        return;
                    }

                    if (gameState.activePile.length > 3) {
                        const canBridge =
                            new Set(
                                gameState.activePile
                                    .slice(0, 4)
                                    .map((card) => card.rank)
                            ).size === 1;
                        if (canBridge) socket.emit("can_bridge");
                    }
                    if (onlyPlayedJacks) {
                        socket.emit("set_jack_suit");
                        gameState.isPendingSuitDeclaration = true;
                    }
                })
            );
            socket.on(
                "end_turn",
                this.safe(socket, () => {
                    if (
                        !this.rateLimiter.check(socket.data.userId, "end_turn")
                    ) {
                        socket.emit("error", {
                            error: "Event sending rate limit reached, wait for a moment",
                        });
                        return;
                    }
                    const gameContext = this.getGameContext(socket);
                    if (!gameContext) {
                        return;
                    }
                    const { gameState, currentRoomCode } = gameContext;
                    const {
                        currentPlayerIndex,
                        players,
                        shouldSkipNextPlayer,
                        isPendingSuitDeclaration,
                        isCoveringRequired,
                        hasActedThisTurn,
                        isDealerOpening,
                    } = gameState;

                    if (socket.data.userId !== players[currentPlayerIndex].id) {
                        socket.emit("error", {
                            error: "Illegal play - different player turn",
                        });
                        return;
                    }
                    if (!hasActedThisTurn && !isDealerOpening) {
                        socket.emit("error", {
                            error: "Player has not acted this turn",
                        });
                        return;
                    }
                    if (
                        isDealerOpening &&
                        !hasActedThisTurn &&
                        gameState.activePile[0].rank === "J"
                    ) {
                        gameState.hasActedThisTurn = true;
                        gameState.isPendingSuitDeclaration = true;
                        socket.emit("set_jack_suit");
                        return;
                    }
                    if (isCoveringRequired) {
                        socket.emit("error", {
                            error: "Must cover six before ending turn",
                        });
                        return;
                    }
                    if (isPendingSuitDeclaration) {
                        socket.emit("error", {
                            error: "Must declare suit before ending the turn",
                        });
                        return;
                    }
                    const numberOfPlayers = players.length;
                    const nextPlayerIndex =
                        (currentPlayerIndex + (shouldSkipNextPlayer ? 2 : 1)) %
                        numberOfPlayers;

                    gameState.currentPlayerIndex = nextPlayerIndex;
                    gameState.shouldSkipNextPlayer = false;
                    gameState.hasActedThisTurn = false;
                    gameState.isDealerOpening = false;

                    this.io.to(currentRoomCode).emit("turn_started", {
                        currentPlayerIndex: gameState.currentPlayerIndex,
                    });
                })
            );
            socket.on(
                "declare_suit",
                this.safe(socket, (payload) => {
                    if (
                        !this.rateLimiter.check(
                            socket.data.userId,
                            "declare_suit"
                        )
                    ) {
                        socket.emit("error", {
                            error: "Event sending rate limit reached, wait for a moment",
                        });
                        return;
                    }
                    const parseResult = declareSuitSchema.safeParse(payload);
                    if (!parseResult.success) {
                        socket.emit("error", {
                            error: "Validation error: invalid payload",
                        });
                        return;
                    }
                    const { suit } = parseResult.data;
                    const gameContext = this.getGameContext(socket);
                    if (!gameContext) {
                        return;
                    }
                    const { gameState, currentRoomCode } = gameContext;
                    const {
                        players,
                        currentPlayerIndex,
                        isPendingSuitDeclaration,
                    } = gameState;
                    if (!isPendingSuitDeclaration) {
                        socket.emit("error", {
                            error: "No pending suit declaration",
                        });
                        return;
                    }
                    if (socket.data.userId !== players[currentPlayerIndex].id) {
                        socket.emit("error", {
                            error: "Illegal play - different player turn",
                        });
                        return;
                    }
                    gameState.jackSuit = suit;
                    gameState.isPendingSuitDeclaration = false;
                    this.io.to(currentRoomCode).emit("suit_declared", { suit });
                })
            );
            socket.on(
                "declare_bridge",
                this.safe(socket, () => {
                    if (
                        !this.rateLimiter.check(
                            socket.data.userId,
                            "declare_bridge"
                        )
                    ) {
                        socket.emit("error", {
                            error: "Event sending rate limit reached, wait for a moment",
                        });
                        return;
                    }
                    const gameContext = this.getGameContext(socket);
                    if (!gameContext) {
                        return;
                    }
                    const { gameState, currentRoomCode } = gameContext;
                    const { currentPlayerIndex, activePile, players } =
                        gameState;
                    if (socket.data.userId !== players[currentPlayerIndex].id) {
                        socket.emit("error", {
                            error: "Illegal play - different player turn",
                        });
                        return;
                    }
                    const canBridge =
                        activePile.length >= 4 &&
                        new Set(activePile.slice(0, 4).map((card) => card.rank))
                            .size === 1;
                    if (!canBridge) {
                        socket.emit("error", {
                            error: "Not eligible to bridge",
                        });
                        return;
                    }

                    this.io.to(currentRoomCode).emit("bridge_declared");
                    this.handleRoundEnd(
                        gameState,
                        currentRoomCode,
                        currentPlayerIndex
                    );
                })
            );
            socket.on(
                "draw_card",
                this.safe(socket, () => {
                    if (
                        !this.rateLimiter.check(socket.data.userId, "draw_card")
                    ) {
                        socket.emit("error", {
                            error: "Event sending rate limit reached, wait for a moment",
                        });
                        return;
                    }
                    const gameContext = this.getGameContext(socket);
                    if (!gameContext) {
                        return;
                    }
                    const { gameState, currentRoomCode } = gameContext;
                    const {
                        currentPlayerIndex,
                        hasActedThisTurn,
                        activePile,
                        players,
                        jackSuit,
                        isCoveringRequired,
                        isDealerOpening,
                    } = gameState;

                    if (socket.data.userId !== players[currentPlayerIndex].id) {
                        socket.emit("error", {
                            error: "Illegal play - different player turn",
                        });
                        return;
                    }

                    if (isDealerOpening && !isCoveringRequired) {
                        socket.emit("error", {
                            error: "You cannot draw cards during first dealer turn",
                        });
                        return;
                    }
                    if (hasActedThisTurn && !isCoveringRequired) {
                        socket.emit("error", {
                            error: "You have already acted during this turn",
                        });
                        return;
                    }
                    const hasPlayableCards = checkCanPlay(
                        activePile[0],
                        players[currentPlayerIndex].hand,
                        jackSuit
                    );
                    if (hasPlayableCards) {
                        socket.emit("error", {
                            error: "You can already play cards",
                        });
                        return;
                    }
                    let topDrawPileCard = gameState.drawPile.shift();
                    if (!topDrawPileCard) {
                        const { updatedActivePile, updatedDrawPile } =
                            reshuffleDeck(gameState.activePile);
                        gameState.reshuffleCount++;
                        this.io.to(currentRoomCode).emit("pile_reshuffled", {
                            drawPileSize: getDrawPileSize(
                                updatedDrawPile.length
                            ),
                            reshuffleMultiplier: gameState.reshuffleCount,
                        });

                        gameState.activePile = updatedActivePile;
                        gameState.drawPile = updatedDrawPile;
                        topDrawPileCard = gameState.drawPile.shift();
                        if (!topDrawPileCard) return;
                    }
                    gameState.players[currentPlayerIndex].hand.push(
                        topDrawPileCard
                    );

                    const updatedHand: Card[] =
                        gameState.players[currentPlayerIndex].hand;
                    if (
                        !isCoveringRequired &&
                        !checkCanPlay(
                            gameState.activePile[0],
                            updatedHand,
                            jackSuit
                        )
                    )
                        gameState.hasActedThisTurn = true;

                    this.io.to(currentRoomCode).emit("card_drawn", {
                        playerId: socket.data.userId,
                        drawPileSize: getDrawPileSize(
                            gameState.drawPile.length
                        ),
                        handCount: updatedHand.length,
                    });
                    socket.emit("hand_update", { updatedHand });
                })
            );
            socket.on(
                "declare_jack_bonus",
                this.safe(socket, (payload) => {
                    if (
                        !this.rateLimiter.check(
                            socket.data.userId,
                            "declare_jack_bonus"
                        )
                    ) {
                        socket.emit("error", {
                            error: "Event sending rate limit reached, wait for a moment",
                        });
                        return;
                    }
                    const parseResult =
                        declareJackBonusSchema.safeParse(payload);
                    if (!parseResult.success) {
                        socket.emit("error", {
                            error: "Validation error: invalid payload",
                        });
                        return;
                    }
                    const { option } = parseResult.data;
                    const gameContext = this.getGameContext(socket);
                    if (!gameContext) {
                        return;
                    }
                    const { gameState, currentRoomCode } = gameContext;
                    const {
                        currentPlayerIndex,
                        pendingJackBonusCount,
                        players,
                    } = gameState;
                    if (socket.data.userId !== players[currentPlayerIndex].id) {
                        socket.emit("error", {
                            error: "Illegal play - different player turn",
                        });
                        return;
                    }
                    if (!pendingJackBonusCount) {
                        socket.emit("error", {
                            error: "Illegal play - not eligible to declare jack bonus",
                        });
                        return;
                    }
                    const jackEndEffect: JackEndEffect = {
                        option,
                        count: pendingJackBonusCount,
                    };
                    gameState.pendingJackBonusCount = undefined;
                    this.handleRoundEnd(
                        gameState,
                        currentRoomCode,
                        currentPlayerIndex,
                        jackEndEffect
                    );
                })
            );
            socket.on("disconnect", () => {
                const { roomCode, userId } = socket.data;
                if (!roomCode) return;
                if (this.io.sockets.adapter.rooms.has(userId)) return;
                const room = this.rooms.get(roomCode);
                if (!room) return;
                if (room.status === "in_progress") {
                    const member = room.members.find(({ id }) => id === userId);
                    if (!member) return;
                    member.isConnected = false;
                    this.io.to(roomCode).emit("player_disconnected", {
                        playerId: userId,
                        graceMs: this.graceMs,
                    });
                    this.graceTimers.set(
                        userId,
                        setTimeout(
                            () => this.forfeitPlayer(roomCode, userId),
                            this.graceMs
                        )
                    );
                    return;
                }
                this.graceTimers.set(
                    userId,
                    setTimeout(
                        () => this.dropLobbyMember(roomCode, userId),
                        this.lobbyGraceMs
                    )
                );
            });
        });
    }

    private safe(
        socket: Socket<ClientToServerEvents, ServerToClientEvents>,
        handler: (payload?: unknown) => void
    ) {
        return safeHandler(
            (payload) => {
                const { roomCode } = socket.data;
                if (roomCode) {
                    const room = this.rooms.get(roomCode);
                    if (room) room.lastActivityAt = Date.now();
                }
                handler(payload);
            },
            () => {
                socket.emit("error", { error: "Something went wrong" });
            }
        );
    }

    private rejoinRoom(
        socket: Socket<ClientToServerEvents, ServerToClientEvents>
    ) {
        const { userId } = socket.data;
        const roomCode = this.userRooms.get(userId);
        if (!roomCode) {
            socket.emit("no_active_room");
            return;
        }
        const room = this.rooms.get(roomCode);
        if (!room) {
            this.userRooms.delete(userId);
            socket.emit("no_active_room");
            return;
        }
        const timer = this.graceTimers.get(userId);
        if (timer) {
            clearTimeout(timer);
            this.graceTimers.delete(userId);
        }
        socket.data.roomCode = roomCode;
        socket.join(roomCode);
        if (room.status === "in_progress") {
            const member = room.members.find(({ id }) => id === userId);
            if (member && !member.isConnected) {
                member.isConnected = true;
                this.io
                    .to(roomCode)
                    .except(socket.id)
                    .emit("player_reconnected", { playerId: userId });
            }
            this.sendStateSnapshot(socket, room);
            return;
        }
        socket.emit("room_updated", { roomMembers: room.members });
    }

    private sendStateSnapshot(
        socket: Socket<ClientToServerEvents, ServerToClientEvents>,
        room: LobbyRoom
    ) {
        const { gameState } = room;
        if (!gameState) return;
        const { userId } = socket.data;
        const self = gameState.players.find(({ id }) => id === userId);
        if (!self) return;

        const connectedIds = new Set(
            room.members
                .filter(({ isConnected }) => isConnected)
                .map(({ id }) => id)
        );
        const players: StateSnapshotPayload["players"] = gameState.players.map(
            ({ nickname, id, score, hand }) => ({
                nickname,
                id,
                score,
                handCount: hand.length,
                isConnected: connectedIds.has(id),
            })
        );

        const activePileTopCard = gameState.activePile[0];
        const isMyTurn =
            gameState.players[gameState.currentPlayerIndex].id === userId;
        const canBridge =
            gameState.activePile.length >= 4 &&
            new Set(gameState.activePile.slice(0, 4).map((card) => card.rank))
                .size === 1;

        let pendingPrompt: StateSnapshotPayload["pendingPrompt"] = null;
        if (isMyTurn) {
            if (gameState.pendingJackBonusCount) pendingPrompt = "jack_bonus";
            else if (gameState.isPendingSuitDeclaration)
                pendingPrompt = "suit_pick";
            else if (canBridge) pendingPrompt = "bridge";
        }

        socket.emit("state_snapshot", {
            hand: self.hand,
            activePileTopCard,
            drawPileSize: getDrawPileSize(gameState.drawPile.length),
            dealerIndex: gameState.currentDealerIndex,
            currentPlayerIndex: gameState.currentPlayerIndex,
            players,
            jackSuit:
                activePileTopCard.rank === "J" ? gameState.jackSuit : null,
            pendingPrompt,
        });
    }

    private removeMemberFromRoom(userId: string): LobbyRoom | undefined {
        const roomCode = this.userRooms.get(userId);
        if (!roomCode) return;
        this.userRooms.delete(userId);
        const room = this.rooms.get(roomCode);
        if (!room) return;
        room.members = room.members.filter((member) => member.id !== userId);
        if (room.members.length === 0) {
            this.rooms.delete(roomCode);
            return;
        }
        return room;
    }

    private closeRoom(roomCode: string) {
        const room = this.rooms.get(roomCode);
        if (room) {
            room.members.forEach(({ id }) => {
                this.userRooms.delete(id);
                const timer = this.graceTimers.get(id);
                if (timer) {
                    clearTimeout(timer);
                    this.graceTimers.delete(id);
                }
            });
        }
        this.rooms.delete(roomCode);
        this.io.sockets.sockets.forEach((socket) => {
            if (socket.data.roomCode !== roomCode) return;
            socket.data.roomCode = undefined;
            socket.leave(roomCode);
        });
    }

    private getGameContext(
        socket: Socket<ClientToServerEvents, ServerToClientEvents>
    ): { currentRoomCode: string; gameState: BridgeGameState } | undefined {
        const currentRoomCode = socket.data.roomCode;
        if (!currentRoomCode) {
            socket.emit("error", {
                error: `The player hasn't joined any room`,
            });
            return;
        }
        const currentRoom = this.rooms.get(currentRoomCode);
        if (!currentRoom) {
            socket.emit("error", {
                error: `Invalid room id`,
            });
            return;
        }
        const { gameState } = currentRoom;
        if (!gameState) {
            socket.emit("error", {
                error: `The game has not started yet`,
            });
            return;
        }

        return { currentRoomCode, gameState };
    }

    private handleRoundEnd(
        gameState: BridgeGameState,
        currentRoomCode: string,
        winnerIndex: number,
        jackEndEffect?: JackEndEffect
    ) {
        const { players, reshuffleCount } = gameState;

        let scores: number[] = countPoints(
            players.map((player) => player.hand),
            winnerIndex,
            reshuffleCount,
            players.map((player) => player.score),
            jackEndEffect
        );
        const eliminatedIndexes: number[] = scores.reduce(
            (acc, score, index) => {
                if (score > 120) acc.push(index);
                return acc;
            },
            [] as number[]
        );
        scores = scores.map((score, index) => {
            if (score === 120) {
                this.io
                    .to(currentRoomCode)
                    .emit("score_reset", { playerId: players[index].id });
                return 0;
            }
            return score;
        });
        gameState.players.forEach((player, index) => {
            player.score = scores[index];
            if (eliminatedIndexes.includes(index)) {
                player.isEliminated = true;
            }
        });

        this.io.to(currentRoomCode).emit("round_ended", {
            scores: players.map((player, index) => ({
                playerId: player.id,
                score: scores[index],
            })),
            winnerId: players[winnerIndex].id,
            eliminatedIds: eliminatedIndexes.map((index) => players[index].id),
            reshuffleMultiplier: reshuffleCount,
        });

        const nextRoundPlayers = gameState.players.filter(
            (player) => player.isEliminated === false
        );

        gameState.players = nextRoundPlayers;

        if (nextRoundPlayers.length === 1) {
            this.io.to(currentRoomCode).emit("game_over", {
                finalScores: players.map((player, index) => ({
                    playerId: player.id,
                    score: scores[index],
                })),
                winnerId: nextRoundPlayers[0].id,
            });
            this.closeRoom(currentRoomCode);
        } else {
            this.startNextRound(gameState);
        }
    }

    private startNextRound(gameState: BridgeGameState) {
        const nextRoundPlayers = gameState.players;
        let highestScore: number = -1;
        let nextDealerIndex: number = 0;
        for (let i = 0; i < nextRoundPlayers.length; i++) {
            if (nextRoundPlayers[i].score > highestScore) {
                highestScore = nextRoundPlayers[i].score;
                nextDealerIndex = i;
            } else if (nextRoundPlayers[i].score === highestScore) {
                nextDealerIndex = Math.random() > 0.5 ? nextDealerIndex : i;
            }
        }

        Object.assign(
            gameState,
            generateInitialState(
                nextRoundPlayers.map((player) => ({
                    nickname: player.nickname,
                    id: player.id,
                    isReady: true,
                    isConnected: true,
                })),
                nextDealerIndex,
                this.customShuffle
            )
        );

        for (let i = 0; i < nextRoundPlayers.length; i++) {
            gameState.players[i].score = nextRoundPlayers[i].score;
        }

        if (gameState.activePile[0].rank === "6")
            gameState.isCoveringRequired = true;

        const roundPlayers: RoundPlayer[] = gameState.players.map((player) => ({
            nickname: player.nickname,
            id: player.id,
            score: player.score,
        }));

        gameState.players.forEach(({ id, hand }) => {
            this.io.to(id).emit("round_started", {
                hand,
                activePileTopCard: gameState.activePile[0],
                drawPileSize: getDrawPileSize(gameState.drawPile.length),
                dealerIndex: gameState.currentDealerIndex,
                currentPlayerIndex: gameState.currentDealerIndex,
                players: roundPlayers,
            });
        });
    }

    private dropLobbyMember(roomCode: string, userId: string) {
        this.graceTimers.delete(userId);
        const updatedRoom = this.removeMemberFromRoom(userId);
        if (!updatedRoom) return;
        updatedRoom.members.forEach((member) => {
            member.isReady = false;
        });
        this.io.to(roomCode).emit("room_updated", {
            roomMembers: updatedRoom.members,
        });
    }

    private forfeitPlayer(roomCode: string, userId: string) {
        this.graceTimers.delete(userId);
        const room = this.rooms.get(roomCode);
        if (!room || !room.gameState) return;

        this.io.to(roomCode).emit("player_forfeited", { playerId: userId });

        const { gameState } = room;
        gameState.players = gameState.players.filter(({ id }) => id !== userId);
        this.removeMemberFromRoom(userId);

        if (gameState.players.length === 1) {
            this.io.to(roomCode).emit("game_over", {
                finalScores: gameState.players.map(({ id, score }) => ({
                    playerId: id,
                    score,
                })),
                winnerId: gameState.players[0].id,
            });
            this.closeRoom(roomCode);
            return;
        }
        this.startNextRound(gameState);
    }
}
