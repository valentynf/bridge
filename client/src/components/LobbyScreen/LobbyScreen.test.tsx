import { afterEach, describe, expect, test, vi } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import LobbyScreen from "./LobbyScreen";
import type { LobbyMember } from "../../../../shared/types";
import type { Socket } from "socket.io-client";
import { SocketContext } from "../../context/SocketContext";
import { ToastContextProvider, ToastContext } from "../../context/ToastContext";

describe("LobbyScreen", () => {
    const mockSocket = { emit: vi.fn() } as unknown as Socket;
    const mockShowToast = vi.fn();
    const mockNavigator = Object.assign(navigator, {
        clipboard: { writeText: vi.fn() },
    });

    const testMembers: LobbyMember[] = [
        { id: "id1", nickname: "player1", isReady: false, isConnected: true },
        { id: "id2", nickname: "player2", isReady: false, isConnected: true },
        { id: "id3", nickname: "player3", isReady: false, isConnected: true },
    ];

    afterEach(() => {
        cleanup();
        vi.mocked(mockSocket.emit).mockClear();
        vi.mocked(mockShowToast).mockClear();
    });

    test("Two buttons and list of players should render", () => {
        render(
            <ToastContextProvider>
                <SocketContext.Provider value={mockSocket}>
                    <LobbyScreen
                        roomCode="roomCode"
                        currentUserId="id1"
                        roomMembers={testMembers}
                    />
                </SocketContext.Provider>
            </ToastContextProvider>
        );
        screen.getByRole("button", { name: "roomCode" });
        screen.getByRole("button", { name: "Ready" });
        for (const member of testMembers) screen.getByText(member.nickname);
    });

    test("Ready button should emit player_ready", () => {
        render(
            <ToastContextProvider>
                <SocketContext.Provider value={mockSocket}>
                    <LobbyScreen
                        roomCode="roomCode"
                        currentUserId="id1"
                        roomMembers={testMembers}
                    />
                </SocketContext.Provider>
            </ToastContextProvider>
        );
        screen.getByRole("button", { name: "Ready" }).click();
        expect(mockSocket.emit).toHaveBeenCalledWith("player_ready");
    });

    test("Ready button should be enabled when the player is not ready", () => {
        render(
            <ToastContextProvider>
                <SocketContext.Provider value={mockSocket}>
                    <LobbyScreen
                        roomCode="roomCode"
                        currentUserId="id1"
                        roomMembers={testMembers}
                    />
                </SocketContext.Provider>
            </ToastContextProvider>
        );
        expect(screen.getByRole("button", { name: "Ready" })).toBeEnabled();
    });

    test("Ready button should be disabled when the player is ready", () => {
        render(
            <ToastContextProvider>
                <SocketContext.Provider value={mockSocket}>
                    <LobbyScreen
                        roomCode="roomCode"
                        currentUserId="id1"
                        roomMembers={[
                            { ...testMembers[0], isReady: true },
                            ...testMembers.slice(1),
                        ]}
                    />
                </SocketContext.Provider>
            </ToastContextProvider>
        );
        expect(screen.getByRole("button", { name: "Ready" })).toBeDisabled();
    });

    test("Copy room code should add room code to clipboard and show a toast", () => {
        render(
            <ToastContext.Provider value={mockShowToast}>
                <SocketContext.Provider value={mockSocket}>
                    <LobbyScreen
                        roomCode="roomCode"
                        currentUserId="id1"
                        roomMembers={testMembers}
                    />
                </SocketContext.Provider>
            </ToastContext.Provider>
        );
        screen.getByRole("button", { name: "roomCode" }).click();
        expect(mockNavigator.clipboard.writeText).toHaveBeenCalledWith(
            "ROOMCODE"
        );
        expect(mockShowToast).toHaveBeenCalledWith({
            message: "Copied to clipboard!",
            level: "success",
        });
    });
});
