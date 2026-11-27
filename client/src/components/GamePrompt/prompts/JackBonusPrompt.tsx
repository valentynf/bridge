import styles from "../GamePrompt.module.css";

type JackBonusPromptProps = {
    onClickDouble: () => void;
    onClickMinus20: () => void;
};

function JackBonusPrompt({
    onClickDouble,
    onClickMinus20,
}: JackBonusPromptProps) {
    return (
        <>
            <h1>Choose Jack finish bonus</h1>
            <div className={styles["button-row"]}>
                <button onClick={onClickDouble}>Double all</button>
                <button onClick={onClickMinus20}>Minus 20</button>
            </div>
        </>
    );
}

export default JackBonusPrompt;
