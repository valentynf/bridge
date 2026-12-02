import { cleanup, render, screen, act, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import GameScreen from "./GameScreen";
import type { Socket } from "socket.io-client";
import { SocketContext } from "../../context/SocketContext";
import { ToastContext } from "../../context/ToastContext";

describe("GameScreen", () => {
    let container: HTMLElement;
    const mockSocket = {
        emit: vi.fn(),
        on: vi.fn(),
        off: vi.fn(),
    } as unknown as Socket;
    const mockShowToast = vi.fn();
    const mockCurrentUser = {
        id: "socket01abc",
        email: "x@y.com",
        nickname: "valentyn",
    };

    const renderGameScreen = (initialRoundData: unknown): HTMLElement => {
        const { container } = render(
            <ToastContext.Provider value={mockShowToast}>
                <SocketContext.Provider value={mockSocket}>
                    <GameScreen
                        currentUser={mockCurrentUser}
                        initialRoundData={initialRoundData as never}
                    />
                </SocketContext.Provider>
            </ToastContext.Provider>
        );
        return container;
    };

    const emitEvent = (eventName: string, payload?: unknown): void => {
        const emitCallback = vi
            .mocked(mockSocket.on)
            .mock.calls.find((array) => array[0] === eventName)![1];
        emitCallback(payload);
    };

    afterEach(() => {
        cleanup();
        vi.mocked(mockSocket.emit).mockClear();
        vi.mocked(mockSocket.on).mockClear();
        vi.mocked(mockSocket.off).mockClear();
        vi.mocked(mockShowToast).mockClear();
    });

    describe("4 opponents, players turn", () => {
        const initialRoundData = {
            hand: [
                { rank: "7", suit: "hearts" },
                { rank: "Q", suit: "spades" },
                { rank: "A", suit: "clubs" },
                { rank: "10", suit: "diamonds" },
                { rank: "8", suit: "hearts" },
            ],
            activePileTopCard: { rank: "J", suit: "clubs" },
            dealerIndex: 3,
            currentPlayerIndex: 0,
            players: [
                {
                    id: "socket01abc",
                    nickname: "valentyn",
                    score: 0,
                    handCount: 5,
                    isConnected: true,
                },
                {
                    id: "socket02def",
                    nickname: "player2nd",
                    score: 15,
                    handCount: 5,
                    isConnected: true,
                },
                {
                    id: "socket03ghi",
                    nickname: "player3rd",
                    score: 40,
                    handCount: 5,
                    isConnected: true,
                },
                {
                    id: "socket04jkl",
                    nickname: "player4th",
                    score: 80,
                    handCount: 5,
                    isConnected: true,
                },
            ],
            drawPileSize: "medium",
            jackSuit: null,
            pendingPrompt: null,
        };

        const snapshotData = {
            hand: [
                { rank: "6", suit: "spades" },
                { rank: "K", suit: "clubs" },
            ],
            activePileTopCard: { rank: "K", suit: "hearts" },
            dealerIndex: 1,
            currentPlayerIndex: 0,
            players: [
                {
                    id: "socket01abc",
                    nickname: "valentyn",
                    score: 5,
                    handCount: 2,
                    isConnected: true,
                },
                {
                    id: "socket02def",
                    nickname: "player2nd",
                    score: 15,
                    handCount: 3,
                    isConnected: false,
                },
                {
                    id: "socket03ghi",
                    nickname: "player3rd",
                    score: 40,
                    handCount: 2,
                    isConnected: true,
                },
                {
                    id: "socket04jkl",
                    nickname: "player4th",
                    score: 80,
                    handCount: 4,
                    isConnected: true,
                },
            ],
            drawPileSize: "small",
            jackSuit: "hearts",
            pendingPrompt: null,
        };

        beforeEach(() => {
            container = renderGameScreen(initialRoundData);
        });

        test("Should show active pile card face up", () => {
            const activePileContainer: HTMLElement = container.querySelector(
                '[class*="active-pile"]'
            )!;
            expect(
                activePileContainer.querySelectorAll('[class*="card-front"]')
                    .length
            ).toBe(1);
        });

        test("Should show three player info cards with info", () => {
            expect(
                container.querySelectorAll('[class*="opponent-infocard-root"]')
                    .length
            ).toBe(3);
        });

        test("Should render three enabled buttons if players turn", () => {
            expect(screen.getByRole("button", { name: "Play" })).toBeEnabled();
            expect(screen.getByRole("button", { name: "Draw" })).toBeEnabled();
            expect(
                screen.getByRole("button", { name: "End Turn" })
            ).toBeEnabled();
        });

        test("Draw card button should emit draw_card", () => {
            screen.getByRole("button", { name: "Draw" }).click();
            expect(mockSocket.emit).toHaveBeenCalledWith("draw_card");
        });

        test("End turn button should emit end_turn", () => {
            screen.getByRole("button", { name: "End Turn" }).click();
            expect(mockSocket.emit).toHaveBeenCalledWith("end_turn");
        });

        test("Should switch turn to next player on turn_started", () => {
            act(() => {
                emitEvent("turn_started", { currentPlayerIndex: 1 });
            });
            expect(screen.getByRole("button", { name: "Play" })).toBeDisabled();
            expect(screen.getByRole("button", { name: "Draw" })).toBeDisabled();
            expect(
                screen.getByRole("button", { name: "End Turn" })
            ).toBeDisabled();
        });

        test("Should update hand on hand_update", () => {
            const handContainer: HTMLElement = container.querySelector(
                '[class*="player-hand"]'
            )!;
            const updatedHand = [
                { rank: "7", suit: "hearts" },
                { rank: "Q", suit: "spades" },
                { rank: "A", suit: "clubs" },
                { rank: "10", suit: "diamonds" },
                { rank: "8", suit: "hearts" },
                { rank: "Q", suit: "clubs" },
            ];

            act(() => {
                emitEvent("hand_update", {
                    updatedHand,
                });
            });

            expect(
                handContainer.querySelectorAll('[class*="card-front"]').length
            ).toBe(updatedHand.length);
        });

        test("Should show a toast on effects_applied", () => {
            act(() => {
                emitEvent("effects_applied", {
                    specialEffects: ["SKIP_TURN"],
                    affectedPlayerIndex: 1,
                });
            });
            expect(mockShowToast).toHaveBeenCalledWith({
                level: "warning",
                message: "player2nd has to skip a turn",
            });
        });

        test("Clicking a card in hand should add selected class", () => {
            const handContainer: HTMLElement = container.querySelector(
                '[class*="player-hand-root"]'
            )!;
            const cardWrapper: HTMLElement = handContainer.querySelector(
                '[class*="card-wrapper"]'
            )!;
            act(() => cardWrapper.click());
            expect(cardWrapper.className).toContain("selected-card");
        });

        test("Clicking a selected card in hand should remove selected class", () => {
            const handContainer: HTMLElement = container.querySelector(
                '[class*="player-hand-root"]'
            )!;
            const cardWrapper: HTMLElement = handContainer.querySelector(
                '[class*="card-wrapper"]'
            )!;
            act(() => cardWrapper.click());
            act(() => cardWrapper.click());
            expect(cardWrapper.className).not.toContain("selected-card");
        });

        test("Play cards button emits play_cards with selected cards", () => {
            const handContainer: HTMLElement = container.querySelector(
                '[class*="player-hand-root"]'
            )!;
            const cardWrapper: HTMLElement = handContainer.querySelector(
                '[class*="card-wrapper"]'
            )!;
            act(() => cardWrapper.click());
            screen.getByText("Play").click();
            expect(mockSocket.emit).toHaveBeenCalledWith("play_cards", {
                cardsToPlay: [{ rank: "7", suit: "hearts" }],
            });
        });

        test("No selected cards should remain after play_cards", () => {
            const handContainer: HTMLElement = container.querySelector(
                '[class*="player-hand-root"]'
            )!;
            const cardWrapper: HTMLElement = handContainer.querySelector(
                '[class*="card-wrapper"]'
            )!;
            act(() => cardWrapper.click());
            act(() => screen.getByText("Play").click());
            expect(
                handContainer.querySelectorAll('[class*="selected-card"]')
                    .length
            ).toBe(0);
        });

        test("Jack suit prompt with 4 suit buttons should appear on set_jack_suit", () => {
            act(() => {
                emitEvent("set_jack_suit");
            });

            screen.getByRole("button", { name: "♣" });
            screen.getByRole("button", { name: "♦" });
            screen.getByRole("button", { name: "♥" });
            screen.getByRole("button", { name: "♠" });
        });

        test("Jack suit prompt clubs button should emit declare_suit with proper payload", () => {
            act(() => {
                emitEvent("set_jack_suit");
            });

            screen.getByRole("button", { name: "♣" }).click();
            expect(mockSocket.emit).toHaveBeenCalledWith("declare_suit", {
                suit: "clubs",
            });
        });

        test("Jack suit prompt clubs button should emit declare_suit with proper payload", () => {
            act(() => {
                emitEvent("set_jack_suit");
            });

            screen.getByRole("button", { name: "♦" }).click();
            expect(mockSocket.emit).toHaveBeenCalledWith("declare_suit", {
                suit: "diamonds",
            });
        });

        test("Bridge prompt with 2 buttons should appear on can_bridge", () => {
            act(() => {
                emitEvent("can_bridge");
            });

            screen.getByRole("button", { name: "Declare Bridge" });
            screen.getByRole("button", { name: "Skip" });
        });

        test("Bridge prompt declare bridge button should emit declare_bridge", () => {
            act(() => {
                emitEvent("can_bridge");
            });

            screen.getByRole("button", { name: "Declare Bridge" }).click();
            expect(mockSocket.emit).toHaveBeenCalledWith("declare_bridge");
        });

        test("Clicking any button inside prompt should close the prompt", () => {
            act(() => {
                emitEvent("can_bridge");
            });

            act(() => {
                screen.getByRole("button", { name: "Skip" }).click();
            });

            //prompt only appears with buttons, no buttons no prompt
            expect(screen.queryByRole("button", { name: "Skip" })).toBeNull();
        });

        test("Jack bonus prompt with 2 buttons should appear on choose_jack_bonus", () => {
            act(() => {
                emitEvent("choose_jack_bonus");
            });

            screen.getByRole("button", { name: "Double all" });
            screen.getByRole("button", { name: "Minus 20" });
        });

        test("Jack bonus prompt Double all button should emit declare_jack_bonus with proper option", () => {
            act(() => {
                emitEvent("choose_jack_bonus");
            });

            screen.getByRole("button", { name: "Double all" }).click();
            expect(mockSocket.emit).toHaveBeenCalledWith("declare_jack_bonus", {
                option: "DOUBLE_ALL",
            });
        });

        test("Jack bonus prompt Minus 20 button should emit declare_jack_bonus with proper option", () => {
            act(() => {
                emitEvent("choose_jack_bonus");
            });

            screen.getByRole("button", { name: "Minus 20" }).click();
            expect(mockSocket.emit).toHaveBeenCalledWith("declare_jack_bonus", {
                option: "MINUS_20",
            });
        });

        test("suit_declared should update Jack suit text", () => {
            act(() => {
                emitEvent("suit_declared", { suit: "diamonds" });
            });
            screen.getByText("♦");
        });

        test("bridge_declared should show an announcement", () => {
            act(() => {
                emitEvent("bridge_declared");
            });
            screen.getByText("Bridge declared!");
        });

        test("score_reset should show an announcement", () => {
            act(() => {
                emitEvent("score_reset", { playerId: "socket03ghi" });
            });
            screen.getByText("player3rd score got reset!");
        });

        test("error event should trigger a toast", () => {
            act(() => {
                emitEvent("error", { error: "something is wrong!" });
            });
            expect(mockShowToast).toHaveBeenCalledWith({
                level: "error",
                message: "something is wrong!",
            });
        });

        test("player_disconnected should trigger a toast", () => {
            act(() => {
                emitEvent("player_disconnected", {
                    playerId: "socket02def",
                    graceMs: 30000,
                });
            });
            expect(mockShowToast).toHaveBeenCalledWith({
                level: "error",
                message: "player2nd disconnected",
            });
        });

        test("player_disconnected should mark the player card offline", () => {
            act(() => {
                emitEvent("player_disconnected", {
                    playerId: "socket02def",
                    graceMs: 30000,
                });
            });
            const offlineCard: HTMLElement =
                container.querySelector('[class*="offline"]')!;
            within(offlineCard).getByText("player2nd");
        });

        test("player_forfeited should trigger a toast", () => {
            act(() => {
                emitEvent("player_forfeited", { playerId: "socket03ghi" });
            });
            expect(mockShowToast).toHaveBeenCalledWith({
                level: "error",
                message: "player3rd left the game",
            });
        });

        test("state_snapshot should rehydrate the board", () => {
            act(() => {
                emitEvent("state_snapshot", snapshotData);
            });

            const handContainer: HTMLElement = container.querySelector(
                '[class*="player-hand"]'
            )!;
            expect(
                handContainer.querySelectorAll('[class*="card-front"]').length
            ).toBe(2);

            const drawPileContainer: HTMLElement = container.querySelector(
                '[class*="draw-pile"]'
            )!;
            expect(drawPileContainer.className).toContain("small");

            screen.getByText("\u2665");

            const offlineCard: HTMLElement =
                container.querySelector('[class*="offline"]')!;
            within(offlineCard).getByText("player2nd");
            expect(
                offlineCard.querySelectorAll('[class*="card-back"]').length
            ).toBe(3);
        });

        test("state_snapshot should restore a pending prompt", () => {
            act(() => {
                emitEvent("state_snapshot", {
                    ...snapshotData,
                    pendingPrompt: "bridge",
                });
            });
            screen.getByText("Would you like to bridge?");
            screen.getByRole("button", { name: "Declare Bridge" });
        });

        test("player_reconnected should trigger a toast", () => {
            act(() => {
                emitEvent("player_reconnected", { playerId: "socket02def" });
            });
            expect(mockShowToast).toHaveBeenCalledWith({
                level: "success",
                message: "player2nd is back",
            });
        });

        test("player_reconnected should clear the offline overlay", () => {
            act(() => {
                emitEvent("player_disconnected", {
                    playerId: "socket02def",
                    graceMs: 30000,
                });
            });
            expect(
                container.querySelector('[class*="offline"]')
            ).not.toBeNull();

            act(() => {
                emitEvent("player_reconnected", { playerId: "socket02def" });
            });
            expect(container.querySelector('[class*="offline"]')).toBeNull();
        });

        test("Should show the reconnecting prompt while the socket is down", () => {
            act(() => {
                emitEvent("disconnect");
            });
            screen.getByText("reconnecting...");

            act(() => {
                emitEvent("state_snapshot", snapshotData);
            });
            expect(screen.queryByText("reconnecting...")).toBeNull();
        });

        test("round_ended event triggers a popup with winner name and scores", () => {
            const roundEndedData = {
                winnerId: "socket03ghi",
                scores: [
                    { playerId: "socket01abc", score: 15 },
                    { playerId: "socket02def", score: 30 },
                    { playerId: "socket03ghi", score: 0 },
                    { playerId: "socket04jkl", score: 125 },
                ],
                eliminatedIds: ["socket04jkl"],
                reshuffleMultiplier: 1,
            };
            act(() => {
                emitEvent("round_ended", roundEndedData);
            });
            const popupWrapper: HTMLElement = container.querySelector(
                '[class*="roundend-popup-root"]'
            )!;
            const popup = within(popupWrapper);
            popup.getByText("player3rd won the round!");
            popup.getByText("player4th has been eliminated!");
            popup.getByText("15");
            popup.getByText("30");
            popup.getByText("0");
            popup.getByText("125");
        });

        test("End round popup disappears on continue click", () => {
            const roundEndedData = {
                winnerId: "socket03ghi",
                scores: [
                    { playerId: "socket01abc", score: 15 },
                    { playerId: "socket02def", score: 30 },
                    { playerId: "socket03ghi", score: 0 },
                    { playerId: "socket04jkl", score: 125 },
                ],
                eliminatedIds: ["socket04jkl"],
                reshuffleMultiplier: 1,
            };
            act(() => {
                emitEvent("round_ended", roundEndedData);
            });
            act(() => {
                screen.getByRole("button", { name: "Continue" }).click();
            });
            expect(
                container.querySelector('[class*="roundend-popup-root"]')
            ).toBeNull();
        });

        test("Draw pile container should have medium class on round_start", () => {
            const drawPileContainer: HTMLElement = container.querySelector(
                '[class*="draw-pile"]'
            )!;
            expect(drawPileContainer.className).toContain("medium");
        });

        test("Draw pile size updated and reshuffle announced on pile_reshuffled", () => {
            act(() => {
                emitEvent("pile_reshuffled", {
                    drawPileSize: "large",
                    reshuffleMultiplier: 2,
                });
            });
            const drawPileContainer: HTMLElement = container.querySelector(
                '[class*="draw-pile"]'
            )!;
            screen.getByText("Draw pile reshuffled - X2");
            expect(drawPileContainer.className).toContain("large");
        });
    });

    describe("3 opponents, not players turn", () => {
        const initialRoundData = {
            hand: [
                { rank: "7", suit: "hearts" },
                { rank: "Q", suit: "spades" },
                { rank: "A", suit: "clubs" },
                { rank: "10", suit: "diamonds" },
                { rank: "8", suit: "hearts" },
            ],
            activePileTopCard: { rank: "J", suit: "clubs" },
            dealerIndex: 2,
            currentPlayerIndex: 1,
            players: [
                {
                    id: "socket01abc",
                    nickname: "valentyn",
                    score: 0,
                    handCount: 5,
                    isConnected: true,
                },
                {
                    id: "socket02def",
                    nickname: "player2nd",
                    score: 15,
                    handCount: 5,
                    isConnected: true,
                },
                {
                    id: "socket03ghi",
                    nickname: "player3rd",
                    score: 40,
                    handCount: 5,
                    isConnected: true,
                },
            ],
            jackSuit: null,
            pendingPrompt: null,
        };

        beforeEach(() => {
            container = renderGameScreen(initialRoundData);
        });

        test("Should show two player info cards with info", () => {
            expect(
                container.querySelectorAll('[class*="opponent-infocard-root"]')
                    .length
            ).toBe(2);
        });

        test("Should render three disabled buttons if not players turn", () => {
            expect(screen.getByRole("button", { name: "Play" })).toBeDisabled();
            expect(screen.getByRole("button", { name: "Draw" })).toBeDisabled();
            expect(
                screen.getByRole("button", { name: "End Turn" })
            ).toBeDisabled();
        });

        test("Should render new top active pile card and update handCount on cards_played + announcement", () => {
            act(() => {
                emitEvent("cards_played", {
                    playerId: "socket02def",
                    handCount: 4,
                    cardsPlayed: [{ rank: "7", suit: "clubs" }],
                    activePileTopCard: { rank: "7", suit: "clubs" },
                });
            });
            const leftPlayerInfoContainer: HTMLElement =
                container.querySelector('[class*="-left"]')!;
            expect(
                leftPlayerInfoContainer.querySelectorAll('[class*="card-back"]')
                    .length
            ).toBe(4);
            const activePileContainer: HTMLElement = container.querySelector(
                '[class*="active-pile"]'
            )!;
            expect(activePileContainer.textContent.includes("7 ♣")).toBe(true);
            screen.getByText("player2nd played:");
        });

        test("Should render played cards in the announcement", () => {
            act(() => {
                emitEvent("cards_played", {
                    playerId: "socket02def",
                    handCount: 2,
                    cardsPlayed: [
                        { rank: "K", suit: "clubs" },
                        { rank: "K", suit: "hearts" },
                        { rank: "K", suit: "spades" },
                    ],
                    activePileTopCard: { rank: "K", suit: "clubs" },
                });
            });
            const announcementContainer: HTMLElement = container.querySelector(
                '[class*="announcement-cards"]'
            )!;
            const cards: NodeListOf<Element> =
                announcementContainer.querySelectorAll('[class*="card-front"]');
            expect(cards.length).toBe(3);
            expect(cards[0].textContent.includes("K \u2660")).toBe(true);
            expect(cards[2].textContent.includes("K \u2663")).toBe(true);
        });

        test("Should not render cards in a text only announcement", () => {
            act(() => {
                emitEvent("bridge_declared");
            });
            screen.getByText("Bridge declared!");
            expect(
                container.querySelector('[class*="announcement-cards"]')
            ).toBeNull();
        });

        test("Should update opponents hand count", () => {
            act(() => {
                emitEvent("card_drawn", {
                    playerId: "socket02def",
                    handCount: 6,
                });
            });
            const leftPlayerInfoContainer: HTMLElement =
                container.querySelector('[class*="-left"]')!;
            expect(
                leftPlayerInfoContainer.querySelectorAll('[class*="card-back"]')
                    .length
            ).toBe(6);
        });
    });

    describe("2 opponents, not players turn", () => {
        const initialRoundData = {
            hand: [
                { rank: "7", suit: "hearts" },
                { rank: "Q", suit: "spades" },
                { rank: "A", suit: "clubs" },
                { rank: "10", suit: "diamonds" },
                { rank: "8", suit: "hearts" },
            ],
            activePileTopCard: { rank: "J", suit: "clubs" },
            dealerIndex: 1,
            currentPlayerIndex: 1,
            players: [
                {
                    id: "socket01abc",
                    nickname: "valentyn",
                    score: 0,
                    handCount: 5,
                    isConnected: true,
                },
                {
                    id: "socket02def",
                    nickname: "player2nd",
                    score: 15,
                    handCount: 5,
                    isConnected: true,
                },
            ],
            jackSuit: null,
            pendingPrompt: null,
        };

        beforeEach(() => {
            container = renderGameScreen(initialRoundData);
        });

        test("Should show one player info card with info", () => {
            expect(
                container.querySelectorAll('[class*="opponent-infocard-root"]')
                    .length
            ).toBe(1);
        });
    });
});
