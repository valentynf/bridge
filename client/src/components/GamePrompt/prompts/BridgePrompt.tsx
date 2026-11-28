import styles from "../GamePrompt.module.css";

type BridgePromptProps = {
    onClickDeclareBridge: () => void;
    onClickSkipBridge: () => void;
};

function BridgePrompt({
    onClickDeclareBridge,
    onClickSkipBridge,
}: BridgePromptProps) {
    return (
        <>
            <h1>Would you like to bridge?</h1>
            <div className={styles["button-row"]}>
                <button
                    onClick={onClickDeclareBridge}
                    className={styles["button-confirm"]}
                >
                    Declare Bridge
                </button>
                <button
                    onClick={onClickSkipBridge}
                    className={styles["button-cancel"]}
                >
                    Skip
                </button>
            </div>
        </>
    );
}

export default BridgePrompt;
