export const CARD_RANKS = [
    "6",
    "7",
    "8",
    "9",
    "10",
    "J",
    "Q",
    "K",
    "A",
] as const;
export const CARD_POINTS = {
    "6": 0,
    "7": 0,
    "8": 0,
    "9": 0,
    "10": 10,
    J: 20,
    Q: 10,
    K: 10,
    A: 15,
};
export const CARD_SUITS = ["hearts", "spades", "diamonds", "clubs"] as const;
export const DECK_SIZE = 36;
export const DEFAULT_DEALER_INDEX = 0;
export const CUSTOM_DEALER_INDEX = 2;
export const DEFAULT_PLAYERS_NUMBER = 4;
export const DEALER_CARD_NUMBER = 4;
export const START_HAND_SIZE = 5;
export const START_ACTIVE_PILE_SIZE = 1;
export const MAX_ROOM_SIZE = 4;
export const MIN_ROOM_SIZE = 2;
export const DISCONNECT_GRACE_MS = 30_000;
export const LOBBY_GRACE_MS = 5_000;
export const AUTH_ERROR_CODE = "NOT_AUTHENTICATED";
export const ROOM_IDLE_MS = 60 * 60 * 1000;
export const SWEEP_INTERVAL_MS = 5 * 60 * 1000;
