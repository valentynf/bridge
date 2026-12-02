import type { LobbyMember } from "../../../../shared/types";
import styles from "./LobbyScreen.module.css";
import { useSocket } from "../../hooks/useSocket";
import { useToast } from "../../hooks/useToast";
import { getColorFromString } from "../../utils";

type LobbyProps = {
    roomMembers: LobbyMember[];
    roomCode: string;
    currentUserId: string;
};

function LobbyScreen({ roomMembers, roomCode, currentUserId }: LobbyProps) {
    const socket = useSocket();
    const showToast = useToast();
    const isReady = roomMembers.some(
        ({ id, isReady }) => id === currentUserId && isReady
    );

    const readyClickHandler = () => {
        socket.emit("player_ready");
    };

    const copyCodeClickHandler = () => {
        navigator.clipboard.writeText(roomCode.toUpperCase());
        showToast({ message: "Copied to clipboard!", level: "success" });
    };

    return (
        <div className={styles["lobby-root"]}>
            {roomCode !== "" && (
                <>
                    <label className={styles["copy-label"]}>
                        Copy room code
                    </label>
                    <button
                        onClick={copyCodeClickHandler}
                        className={styles["button-copy-code"]}
                    >
                        {roomCode}
                    </button>
                </>
            )}
            <div className={styles["room-members"]}>
                {roomMembers.map(({ id, nickname, isReady }) => {
                    return (
                        <div key={id} className={styles["member"]}>
                            <div
                                style={{
                                    backgroundColor: getColorFromString(id),
                                    borderColor: isReady
                                        ? "var(--color-ready)"
                                        : "transparent",
                                }}
                                className={styles["member-avatar"]}
                            />
                            <p
                                style={{
                                    color: isReady
                                        ? "var(--color-ready)"
                                        : "var(--color-text)",
                                }}
                            >
                                {nickname}
                            </p>
                        </div>
                    );
                })}
            </div>
            <div className={styles["ready"]}>
                <button
                    onClick={readyClickHandler}
                    className={styles["button-ready"]}
                    disabled={isReady}
                >
                    Ready
                </button>
            </div>
        </div>
    );
}

export default LobbyScreen;
