import { type AuthUser, type GameEndData, type ScreenType } from "../../types";
import { useEffect, useRef, useState } from "react";
import {
    type LobbyMember,
    type RoundPlayer,
    type StateSnapshotPayload,
} from "../../../../shared/types";
import { START_HAND_SIZE } from "../../../../shared/consts";
import MenuScreen from "../MenuScreen/MenuScreen";
import LobbyScreen from "../LobbyScreen/LobbyScreen";
import GameScreen from "../GameScreen/GameScreen";
import GameOverScreen from "../GameOverScreen/GameOverScreen";
import { useSocket } from "../../hooks/useSocket";
import AuthScreen from "../AuthScreen/AuthScreen";
import apiClient from "../../api/apiClient";
import { useToast } from "../../hooks/useToast";

function BridgeGame() {
    const [currentView, setCurrentView] = useState<ScreenType>("auth");
    const [roomCode, setRoomCode] = useState<string>("");
    const [roomMembers, setRoomMembers] = useState<LobbyMember[]>([]);
    const [gameOverData, setGameOverData] = useState<GameEndData | null>(null);
    const [players, setPlayers] = useState<RoundPlayer[]>([]);
    const [currentUser, setCurrentUser] = useState<AuthUser | null>(null);
    const [initialGameData, setInitialGameData] =
        useState<StateSnapshotPayload | null>(null);
    const socket = useSocket();
    const showToast = useToast();

    const playersRef = useRef<RoundPlayer[]>(players);

    useEffect(() => {
        const checkAuth = async () => {
            try {
                const response = await apiClient.get("/auth/me");
                setCurrentUser(response.data);
                setCurrentView("menu");
                socket.connect();
            } catch {
                setCurrentView("auth");
            }
        };
        checkAuth();
    }, [socket]);

    const handleLogout = async () => {
        try {
            await apiClient.post("/auth/logout");
        } catch {
            showToast({ level: "error", message: "Logout request failed" });
        }
        socket.disconnect();
        setCurrentUser(null);
        setCurrentView("auth");
    };

    useEffect(() => {
        playersRef.current = players;
    }, [players]);

    useEffect(() => {
        socket.on("round_started", (data) => {
            setPlayers(data.players);
            setInitialGameData({
                ...data,
                players: data.players.map((player) => ({
                    ...player,
                    handCount: START_HAND_SIZE,
                    isConnected: true,
                })),
                jackSuit: null,
                pendingPrompt: null,
            });
        });
        socket.on("state_snapshot", (data) => {
            setPlayers(data.players);
            setInitialGameData(data);
            setCurrentView("game");
        });
        socket.on("room_created", ({ roomCode }) => {
            setRoomCode(roomCode);
            setCurrentView("lobby");
        });
        socket.on("room_updated", ({ roomMembers }) => {
            setRoomMembers(roomMembers);
            setCurrentView("lobby");
        });
        socket.on("player_ready_update", ({ readyPlayerId }) => {
            setRoomMembers((prev) =>
                prev.map((member) =>
                    member.id === readyPlayerId
                        ? { ...member, isReady: true }
                        : member
                )
            );
        });
        socket.on("game_started", () => {
            setCurrentView("game");
        });
        socket.on("game_over", ({ finalScores, winnerId }) => {
            const getNickname = (playerId: string): string =>
                playersRef.current.find((p) => p.id === playerId)!.nickname;
            setGameOverData({
                winnerName: getNickname(winnerId),
                finalPlayerScores: finalScores.map(({ playerId, score }) => ({
                    nickname: getNickname(playerId),
                    score,
                })),
            });
            setCurrentView("game-over");
        });
        socket.on("connect_error", (err) => {
            showToast({
                level: "error",
                message: `Connection error: ${err.message}`,
            });
        });

        return () => {
            socket.off("round_started");
            socket.off("state_snapshot");
            socket.off("room_created");
            socket.off("room_updated");
            socket.off("player_ready_update");
            socket.off("game_started");
            socket.off("game_over");
            socket.off("connect_error");
        };
    }, [socket, showToast]);

    return (
        <>
            {currentView === "auth" && (
                <AuthScreen
                    onAuthSuccess={(user) => {
                        setCurrentUser(user);
                        setCurrentView("menu");
                        socket.connect();
                    }}
                />
            )}
            {currentView === "menu" && currentUser && (
                <MenuScreen
                    nickname={currentUser.nickname}
                    onLogout={handleLogout}
                />
            )}
            {currentView === "lobby" && currentUser && (
                <LobbyScreen
                    roomMembers={roomMembers}
                    roomCode={roomCode}
                    currentUserId={currentUser.id}
                />
            )}
            {currentView === "game" && currentUser && initialGameData && (
                <GameScreen
                    initialRoundData={initialGameData}
                    currentUser={currentUser}
                />
            )}
            {currentView === "game-over" && gameOverData !== null && (
                <GameOverScreen
                    onBackToMenuClick={() => {
                        setRoomCode("");
                        setRoomMembers([]);
                        setGameOverData(null);
                        setPlayers([]);
                        setCurrentView("menu");
                    }}
                    {...gameOverData}
                />
            )}
        </>
    );
}

export default BridgeGame;
