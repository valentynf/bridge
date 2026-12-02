import type { CARD_RANKS, CARD_SUITS } from "./consts.js";

export type CardSuit = (typeof CARD_SUITS)[number];
export type CardRank = (typeof CARD_RANKS)[number];
export type SpecialEffect = "TAKE_CARD" | "SKIP_TURN";

export type JackEndEffect = {
    option: "DOUBLE_ALL" | "MINUS_20";
    count: number;
};

export type Card = {
    rank: CardRank;
    suit: CardSuit;
};

export type GamePlayer = {
    nickname: string;
    id: string;
    score: number;
    hand: Card[];
    isEliminated: boolean;
};

export type RoundPlayer = Omit<GamePlayer, "hand" | "isEliminated">;

export type DrawPileSize = "small" | "medium" | "large";

export type BridgeGameState = {
    players: GamePlayer[];
    currentDealerIndex: number;
    currentPlayerIndex: number;
    drawPile: Card[];
    activePile: Card[];
    jackSuit: CardSuit;
    reshuffleCount: number;
    shouldSkipNextPlayer: boolean;
    isPendingSuitDeclaration: boolean;
    hasActedThisTurn: boolean;
    isDealerOpening: boolean;
    isCoveringRequired: boolean;
    pendingJackBonusCount: number | undefined;
};

export type LobbyMember = {
    nickname: string;
    id: string;
    isReady: boolean;
    isConnected: boolean;
};

export type LobbyRoom = {
    id: string;
    status: "waiting" | "in_progress";
    members: LobbyMember[];
    gameState: BridgeGameState | undefined;
    lastActivityAt: number;
};

export type RoundStartedPayload = {
    hand: Card[];
    activePileTopCard: Card;
    drawPileSize: DrawPileSize;
    dealerIndex: number;
    currentPlayerIndex: number;
    players: RoundPlayer[];
};

export type StateSnapshotPayload = {
    hand: Card[];
    activePileTopCard: Card;
    drawPileSize: DrawPileSize;
    dealerIndex: number;
    currentPlayerIndex: number;
    players: (RoundPlayer & { handCount: number; isConnected: boolean })[];
    jackSuit: CardSuit | null;
    pendingPrompt: "suit_pick" | "bridge" | "jack_bonus" | null;
};

export interface ServerToClientEvents {
    room_created: (payload: { roomCode: string }) => void;
    room_updated: (payload: { roomMembers: LobbyMember[] }) => void;
    player_ready_update: (payload: {
        readyPlayerId: string;
        readyPlayers: LobbyMember[];
    }) => void;
    error: (payload: { error: string }) => void;
    player_disconnected: (payload: {
        playerId: string;
        graceMs: number;
    }) => void;
    player_forfeited: (payload: { playerId: string }) => void;
    player_reconnected: (payload: { playerId: string }) => void;
    state_snapshot: (payload: StateSnapshotPayload) => void;
    no_active_room: () => void;
    round_started: (payload: RoundStartedPayload) => void;
    game_started: () => void;
    cards_played: (payload: {
        playerId: string;
        cardsPlayed: Card[];
        activePileTopCard: Card;
        handCount: number;
    }) => void;
    hand_update: (payload: { updatedHand: Card[] }) => void;
    turn_started: (payload: { currentPlayerIndex: number }) => void;
    set_jack_suit: () => void;
    suit_declared: (payload: { suit: CardSuit }) => void;
    can_bridge: () => void;
    bridge_declared: () => void;
    round_ended: (payload: {
        scores: { playerId: string; score: number }[];
        winnerId: string;
        eliminatedIds: string[];
        reshuffleMultiplier: number;
        jackBonus?: JackEndEffect;
    }) => void;
    card_drawn: (payload: {
        playerId: string;
        drawPileSize: DrawPileSize;
        handCount: number;
    }) => void;
    effects_applied: (payload: {
        specialEffects: SpecialEffect[];
        affectedPlayerIndex: number;
    }) => void;
    pile_reshuffled: (payload: {
        drawPileSize: DrawPileSize;
        reshuffleMultiplier: number;
    }) => void;
    score_reset: (payload: { playerId: string }) => void;
    choose_jack_bonus: (payload: { jackCount: number }) => void;
    game_over: (payload: {
        finalScores: { playerId: string; score: number }[];
        winnerId: string;
    }) => void;
}

export interface ClientToServerEvents {
    create_room: () => void;
    end_turn: () => void;
    join_room: (payload: { roomCode: string }) => void;
    player_ready: () => void;
    play_cards: (payload: { cardsToPlay: Card[] }) => void;
    declare_suit: (payload: { suit: CardSuit }) => void;
    declare_bridge: () => void;
    draw_card: () => void;
    declare_jack_bonus: (payload: { option: JackEndEffect["option"] }) => void;
}
