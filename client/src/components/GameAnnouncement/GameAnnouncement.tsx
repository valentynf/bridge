import type { Card } from "../../../../shared/types";
import PlayingCard from "../PlayingCard/PlayingCard";
import styles from "./GameAnnouncement.module.css";

function GameAnnouncement({
    announcements,
}: {
    announcements: { id: number; text: string; cards?: Card[] }[];
}) {
    return (
        <div className={styles["game-announcement-root"]}>
            {announcements.map(({ id, text, cards }) => (
                <div key={id} className={styles["announcement"]}>
                    <p className={styles["announcement-text"]}>{text}</p>
                    {cards && (
                        <div className={styles["announcement-cards"]}>
                            {cards.map(({ rank, suit }) => (
                                <PlayingCard
                                    key={`${rank}-${suit}`}
                                    faceUp
                                    rank={rank}
                                    suit={suit}
                                />
                            ))}
                        </div>
                    )}
                </div>
            ))}
        </div>
    );
}

export default GameAnnouncement;
