import z from "zod";
import { CARD_RANKS, CARD_SUITS, DECK_SIZE } from "../../../shared/consts.js";
import { ROOM_CODE_REGEX } from "../../../shared/validations.js";

const cardSchema = z.object({
    rank: z.enum(CARD_RANKS),
    suit: z.enum(CARD_SUITS),
});

export const joinRoomSchema = z.object({
    roomCode: z.string().regex(ROOM_CODE_REGEX),
});

export const playCardsSchema = z.object({
    cardsToPlay: z
        .array(cardSchema)
        .min(1)
        .max(DECK_SIZE)
        .refine(
            (cards) =>
                new Set(cards.map((card) => `${card.rank}${card.suit}`))
                    .size === cards.length,
            "Duplicate cards"
        ),
});

export const declareSuitSchema = z.object({
    suit: z.enum(CARD_SUITS),
});

export const declareJackBonusSchema = z.object({
    option: z.enum(["DOUBLE_ALL", "MINUS_20"]),
});
