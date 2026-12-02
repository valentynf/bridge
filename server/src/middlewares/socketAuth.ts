import type { ExtendedError, Socket } from "socket.io";
import { parse } from "cookie";
import { verifyToken } from "../functions/jwt.js";
import { db } from "../db/index.js";
import { users } from "../db/schema.js";
import { eq } from "drizzle-orm";
import type { SocketData } from "../types/socketio.js";
import type {
    ClientToServerEvents,
    ServerToClientEvents,
} from "../../../shared/types.js";
import { AUTH_ERROR_CODE } from "../../../shared/consts.js";

type NextFunction = (err?: ExtendedError) => void;

const authError = (message: string): ExtendedError => {
    const error: ExtendedError = new Error(message);
    error.data = { code: AUTH_ERROR_CODE };
    return error;
};

export const socketAuth = async (
    socket: Socket<
        ClientToServerEvents,
        ServerToClientEvents,
        Record<string, never>,
        SocketData
    >,
    next: NextFunction
): Promise<void> => {
    const rawCookies = socket.handshake.headers.cookie;
    if (!rawCookies) {
        return next(authError("Not authenticated"));
    }
    const { token } = parse(rawCookies);
    if (!token) {
        return next(authError("Not authenticated"));
    }
    try {
        const { userId } = verifyToken(token);
        const [user] = await db
            .select({ id: users.id, nickname: users.nickname })
            .from(users)
            .where(eq(users.id, userId));
        if (!user) {
            return next(authError("User not found"));
        }
        socket.data.nickname = user.nickname;
        socket.data.userId = userId;
        next();
    } catch {
        return next(authError("Invalid or expired token"));
    }
};
