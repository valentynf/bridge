import express, { type Application } from "express";
import helmet from "helmet";
import authRouter from "./routes/authRoutes.js";
import cookieParser from "cookie-parser";
import cors from "cors";
import { sql } from "drizzle-orm";
import { db } from "./db/index.js";

const app: Application = express();

app.set("trust proxy", 1);

app.use(helmet());
app.use(
    cors({
        origin: "https://bridge-game-client.netlify.app",
        credentials: true,
    })
);
app.use(express.json());
app.use(cookieParser());
app.get("/health", async (_req, res) => {
    try {
        await db.execute(sql`select 1`);
        res.status(200).json({ status: "ok" });
    } catch {
        res.status(503).json({ status: "unavailable" });
    }
});
app.use("/api/auth", authRouter);

export default app;
