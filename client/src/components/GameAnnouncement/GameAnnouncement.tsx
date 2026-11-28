import styles from "./GameAnnouncement.module.css";

function GameAnnouncement({
    announcements,
}: {
    announcements: { id: number; text: string }[];
}) {
    return (
        <div className={styles["game-announcement-root"]}>
            {announcements.map(({ id, text }) => (
                <div key={id} className={styles["announcement"]}>
                    <p className={styles["announcement-text"]}>{text}</p>
                </div>
            ))}
        </div>
    );
}

export default GameAnnouncement;
