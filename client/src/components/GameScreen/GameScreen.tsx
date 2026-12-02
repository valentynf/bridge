import styles from "./GameScreen.module.css";
import {
    type CardSuit,
    type Card,
    type DrawPileSize,
    type StateSnapshotPayload,
} from "../../../../shared/types";
import { useEffect, useRef, useState } from "react";
import { useSocket } from "../../hooks/useSocket";
import PlayingCard from "../PlayingCard/PlayingCard";
import { START_HAND_SIZE } from "../../../../shared/consts";
import {
    type RoundEndData,
    type ClientPlayer,
    type PromptType,
    type AuthUser,
} from "../../types";
import PlayerInfoCard from "../PlayerInfoCard/PlayerInfoCard";
import { useToast } from "../../hooks/useToast";
import PlayerHand from "../PlayerHand/PlayerHand";
import GamePrompt from "../GamePrompt/GamePrompt";
import BridgePrompt from "../GamePrompt/prompts/BridgePrompt";
import JackBonusPrompt from "../GamePrompt/prompts/JackBonusPrompt";
import SuitPrompt from "../GamePrompt/prompts/SuitPrompt";
import RoundEndPopup from "../RoundEndPopup/RoundEndPopup";
import GameAnnouncement from "../GameAnnouncement/GameAnnouncement";
import { buildEffectsMessage, getSuitSymbol } from "../../utils";

type GameScreenProps = {
    currentUser: AuthUser;
    initialRoundData: StateSnapshotPayload;
};

function GameScreen({ currentUser, initialRoundData }: GameScreenProps) {
    const [hand, setHand] = useState<Card[]>(initialRoundData.hand);
    const [activePileTopCard, setActivePileTopCard] = useState<Card | null>(
        initialRoundData.activePileTopCard
    );
    const [dealerIndex, setDealerIndex] = useState<number>(
        initialRoundData.dealerIndex
    );
    const [currentPlayerIndex, setCurrentPlayerIndex] = useState<number>(
        initialRoundData.currentPlayerIndex
    );
    const [players, setPlayers] = useState<ClientPlayer[]>(
        initialRoundData.players
    );
    const [cardsToPlay, setCardsToPlay] = useState<Card[]>([]);
    const [activePrompt, setActivePrompt] = useState<PromptType>(
        initialRoundData.pendingPrompt
    );
    const [jackSuit, setJackSuit] = useState<CardSuit | null>(
        initialRoundData.jackSuit
    );
    const [announcements, setAnnouncements] = useState<
        { id: number; text: string; cards?: Card[] }[]
    >([]);
    const [drawPileSize, setDrawPileSize] = useState<DrawPileSize>(
        initialRoundData.drawPileSize
    );
    const [roundEndData, setRoundEndData] = useState<RoundEndData | null>(null);
    const [isReconnecting, setIsReconnecting] = useState<boolean>(false);
    const socket = useSocket();

    const showAnnouncement = (text: string, cards?: Card[]) => {
        const id = Date.now();
        setAnnouncements((prev) => [...prev, { id, text, cards }]);
        setTimeout(() => {
            setAnnouncements((prev) => prev.filter((a) => a.id !== id));
        }, 2600);
    };
    const myIndex = players.findIndex((player) => player.id === currentUser.id);
    const seatMap = {
        left: (myIndex + 1) % players.length,
        top: (myIndex + 2) % players.length,
        right: (myIndex + 3) % players.length,
    };
    const showToast = useToast();
    const playersRef = useRef<ClientPlayer[]>(players);

    useEffect(() => {
        playersRef.current = players;
    }, [players]);

    useEffect(() => {
        socket.on("round_started", (data) => {
            setHand(data.hand);
            setActivePileTopCard(data.activePileTopCard);
            setDealerIndex(data.dealerIndex);
            setCurrentPlayerIndex(data.currentPlayerIndex);
            setPlayers(
                data.players.map((player) => ({
                    ...player,
                    handCount: START_HAND_SIZE,
                    isConnected: true,
                }))
            );
            setDrawPileSize(data.drawPileSize);
        });
        socket.on("state_snapshot", (data) => {
            setHand(data.hand);
            setActivePileTopCard(data.activePileTopCard);
            setDealerIndex(data.dealerIndex);
            setCurrentPlayerIndex(data.currentPlayerIndex);
            setPlayers(data.players);
            setDrawPileSize(data.drawPileSize);
            setJackSuit(data.jackSuit);
            setActivePrompt(data.pendingPrompt);
            setIsReconnecting(false);
        });
        socket.on("disconnect", () => {
            setIsReconnecting(true);
        });
        socket.on("turn_started", (data) => {
            setCurrentPlayerIndex(data.currentPlayerIndex);
        });
        socket.on("hand_update", (data) => {
            setHand(data.updatedHand);
        });
        socket.on("cards_played", (data) => {
            setActivePileTopCard(data.activePileTopCard);
            setPlayers((prev) =>
                prev.map((player) =>
                    player.id === data.playerId
                        ? { ...player, handCount: data.handCount }
                        : player
                )
            );
            setJackSuit(null);
            const player = playersRef.current.find(
                (p) => p.id === data.playerId
            );
            if (!player) return;
            showAnnouncement(
                `${player.nickname} played:`,
                [...data.cardsPlayed].reverse()
            );
        });
        socket.on("card_drawn", (data) => {
            setPlayers((prev) =>
                prev.map((player) =>
                    player.id === data.playerId
                        ? { ...player, handCount: data.handCount }
                        : player
                )
            );
            setDrawPileSize(data.drawPileSize);
        });
        socket.on(
            "effects_applied",
            ({ specialEffects, affectedPlayerIndex }) => {
                const message = buildEffectsMessage(
                    playersRef.current[affectedPlayerIndex].nickname,
                    specialEffects
                );
                showToast({ level: "warning", message });
            }
        );
        socket.on("set_jack_suit", () => {
            setActivePrompt("suit_pick");
        });
        socket.on("can_bridge", () => {
            setActivePrompt("bridge");
        });
        socket.on("choose_jack_bonus", () => {
            setActivePrompt("jack_bonus");
        });
        socket.on("suit_declared", ({ suit }) => {
            setJackSuit(suit);
        });
        socket.on("bridge_declared", () => {
            showAnnouncement(`Bridge declared!`);
        });
        socket.on("score_reset", ({ playerId }) => {
            const name = playersRef.current.find(
                (p) => p.id === playerId
            )!.nickname;
            showAnnouncement(`${name} score got reset!`);
        });
        socket.on("player_disconnected", ({ playerId }) => {
            setPlayers((prev) =>
                prev.map((player) =>
                    player.id === playerId
                        ? { ...player, isConnected: false }
                        : player
                )
            );
            const name = playersRef.current.find(
                (p) => p.id === playerId
            )!.nickname;
            showToast({
                level: "error",
                message: `${name} disconnected`,
            });
        });
        socket.on("player_reconnected", ({ playerId }) => {
            setPlayers((prev) =>
                prev.map((player) =>
                    player.id === playerId
                        ? { ...player, isConnected: true }
                        : player
                )
            );
            const name = playersRef.current.find(
                (p) => p.id === playerId
            )!.nickname;
            showToast({
                level: "success",
                message: `${name} is back`,
            });
        });
        socket.on("player_forfeited", ({ playerId }) => {
            const name = playersRef.current.find(
                (p) => p.id === playerId
            )!.nickname;
            showToast({
                level: "error",
                message: `${name} left the game`,
            });
        });
        socket.on("error", ({ error }) => {
            showToast({ level: "error", message: error });
        });
        socket.on(
            "pile_reshuffled",
            ({ drawPileSize, reshuffleMultiplier }) => {
                showAnnouncement(
                    `Draw pile reshuffled - X${reshuffleMultiplier}`
                );
                setDrawPileSize(drawPileSize);
            }
        );
        socket.on(
            "round_ended",
            ({ winnerId, scores, eliminatedIds, reshuffleMultiplier }) => {
                const getNickname = (playerId: string): string =>
                    playersRef.current.find((p) => p.id === playerId)!.nickname;
                const winnerName = getNickname(winnerId);
                const eliminatedNames = eliminatedIds.map(getNickname);
                const playerScores = scores.map(({ playerId, score }) => ({
                    nickname: getNickname(playerId),
                    score,
                }));
                setRoundEndData({
                    winnerName,
                    eliminatedNames,
                    playerScores,
                    reshuffleMultiplier,
                });
            }
        );

        return () => {
            socket.off("round_started");
            socket.off("state_snapshot");
            socket.off("disconnect");
            socket.off("turn_started");
            socket.off("hand_update");
            socket.off("cards_played");
            socket.off("card_drawn");
            socket.off("effects_applied");
            socket.off("set_jack_suit");
            socket.off("can_bridge");
            socket.off("choose_jack_bonus");
            socket.off("suit_declared");
            socket.off("bridge_declared");
            socket.off("score_reset");
            socket.off("error");
            socket.off("pile_reshuffled");
            socket.off("round_ended");
            socket.off("player_disconnected");
            socket.off("player_reconnected");
            socket.off("player_forfeited");
        };
    }, [socket, showToast]);

    const handleEndTurnClick = () => {
        socket.emit("end_turn");
    };

    const handleDrawCardClick = () => {
        socket.emit("draw_card");
    };

    const handlePlayCardsClick = () => {
        socket.emit("play_cards", { cardsToPlay });
        setCardsToPlay([]);
    };

    const handleCardClick = (card: Card) => {
        const cardToPlayIndex = cardsToPlay.findIndex(
            (cardToPlay) =>
                cardToPlay.rank === card.rank && cardToPlay.suit === card.suit
        );
        if (cardToPlayIndex === -1) {
            setCardsToPlay((prev) => [card, ...prev]);
        } else {
            setCardsToPlay((prev) =>
                prev.filter((_, index) => index !== cardToPlayIndex)
            );
        }
    };

    return (
        <div className={styles["gamescreen-root"]}>
            {isReconnecting && (
                <GamePrompt>
                    <h1>reconnecting...</h1>
                </GamePrompt>
            )}
            {roundEndData !== null && (
                <RoundEndPopup
                    onContinueClick={() => {
                        setRoundEndData(null);
                    }}
                    {...roundEndData}
                />
            )}
            <GameAnnouncement announcements={announcements} />
            {activePrompt === "bridge" && (
                <GamePrompt>
                    <BridgePrompt
                        onClickSkipBridge={() => {
                            setActivePrompt(null);
                        }}
                        onClickDeclareBridge={() => {
                            socket.emit("declare_bridge");
                            setActivePrompt(null);
                        }}
                    />
                </GamePrompt>
            )}
            {activePrompt === "jack_bonus" && (
                <GamePrompt>
                    <JackBonusPrompt
                        onClickDouble={() => {
                            socket.emit("declare_jack_bonus", {
                                option: "DOUBLE_ALL",
                            });
                            setActivePrompt(null);
                        }}
                        onClickMinus20={() => {
                            socket.emit("declare_jack_bonus", {
                                option: "MINUS_20",
                            });
                            setActivePrompt(null);
                        }}
                    />
                </GamePrompt>
            )}
            {activePrompt === "suit_pick" && (
                <GamePrompt>
                    <SuitPrompt
                        onClickClubs={() => {
                            socket.emit("declare_suit", { suit: "clubs" });
                            setActivePrompt(null);
                        }}
                        onClickDiamonds={() => {
                            socket.emit("declare_suit", { suit: "diamonds" });
                            setActivePrompt(null);
                        }}
                        onClickHearts={() => {
                            socket.emit("declare_suit", { suit: "hearts" });
                            setActivePrompt(null);
                        }}
                        onClickSpades={() => {
                            socket.emit("declare_suit", { suit: "spades" });
                            setActivePrompt(null);
                        }}
                    />
                </GamePrompt>
            )}
            <div className={styles["gamescreen-top"]}>
                <div className={styles["opponent-container-top"]}>
                    {players.length >= 3 && (
                        <PlayerInfoCard
                            isDealer={dealerIndex === seatMap.top}
                            isCurrentPlayer={currentPlayerIndex === seatMap.top}
                            {...players[seatMap.top]}
                        />
                    )}
                </div>
            </div>
            <div className={styles["gamescreen-center"]}>
                <div className={styles["opponent-container-left"]}>
                    {players.length >= 2 && (
                        <PlayerInfoCard
                            isDealer={dealerIndex === seatMap.left}
                            isCurrentPlayer={
                                currentPlayerIndex === seatMap.left
                            }
                            {...players[seatMap.left]}
                        />
                    )}
                </div>
                <div className={styles["deck-container"]}>
                    {jackSuit !== null && (
                        <p
                            className={styles["jack-suit"]}
                            style={{
                                color:
                                    jackSuit === "hearts" ||
                                    jackSuit === "diamonds"
                                        ? "var(--color-card-red)"
                                        : "var(--color-card-black)",
                            }}
                        >
                            {getSuitSymbol(jackSuit)}
                        </p>
                    )}
                    <div className={styles["active-pile"]}>
                        {activePileTopCard === null ? (
                            <PlayingCard faceUp={false} />
                        ) : (
                            <PlayingCard
                                faceUp={true}
                                rank={activePileTopCard.rank}
                                suit={activePileTopCard.suit}
                            />
                        )}
                    </div>
                    <div
                        className={[
                            styles["draw-pile"],
                            drawPileSize === "large" &&
                                styles["draw-pile-large"],
                            drawPileSize === "medium" &&
                                styles["draw-pile-medium"],
                            drawPileSize === "small" &&
                                styles["draw-pile-small"],
                        ]
                            .filter(Boolean)
                            .join(" ")}
                    >
                        <PlayingCard faceUp={false} />
                    </div>
                </div>
                <div className={styles["opponent-container-right"]}>
                    {players.length >= 4 && (
                        <PlayerInfoCard
                            isDealer={dealerIndex === seatMap.right}
                            isCurrentPlayer={
                                currentPlayerIndex === seatMap.right
                            }
                            {...players[seatMap.right]}
                        />
                    )}
                </div>
            </div>
            <div className={styles["gamescreen-bottom"]}>
                <PlayerHand
                    hand={hand}
                    cardsToPlay={cardsToPlay}
                    onCardClick={handleCardClick}
                />
                <div
                    className={[
                        styles["game-actions"],
                        dealerIndex === myIndex && styles["player-dealer"],
                    ]
                        .filter(Boolean)
                        .join(" ")}
                >
                    <button
                        className={styles["button-play-cards"]}
                        disabled={currentPlayerIndex !== myIndex}
                        onClick={handlePlayCardsClick}
                    >
                        Play
                    </button>
                    <button
                        className={styles["button-draw-card"]}
                        disabled={currentPlayerIndex !== myIndex}
                        onClick={handleDrawCardClick}
                    >
                        Draw
                    </button>
                    <button
                        className={styles["button-end-turn"]}
                        disabled={currentPlayerIndex !== myIndex}
                        onClick={handleEndTurnClick}
                    >
                        End Turn
                    </button>
                </div>
            </div>
        </div>
    );
}

export default GameScreen;
