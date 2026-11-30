import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { Hono } from "hono";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@/db/db";
import { session } from "@/db/schemas/session";
import { user } from "@/db/schemas/user";
import { requireSession, type AuthEnv } from "./session";

beforeAll(async () => {
    const migrations = (env as typeof env & { MIGRATIONS: D1Migration[] }).MIGRATIONS;
    await applyD1Migrations(env.DB, migrations);
});

const app = new Hono<AuthEnv>().get("/protected", requireSession, (c) =>
    c.json({ userId: c.var.user.id, sessionUserId: c.var.session.userId }),
);

async function seedSession(email: string): Promise<{ token: string; userId: string }> {
    const db = createDb(env.DB);
    const now = new Date();
    const token = crypto.randomUUID();
    const userId = crypto.randomUUID();
    await db.insert(user).values({
        id: userId,
        name: "Test User",
        email,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
    });
    await db.insert(session).values({
        id: crypto.randomUUID(),
        token,
        userId,
        expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
        createdAt: now,
        updatedAt: now,
    });
    return { token, userId };
}

async function request(token?: string): Promise<Response> {
    return app.request(
        "/protected",
        { headers: token ? { authorization: `Bearer ${token}` } : {} },
        env,
    );
}

describe("requireSession", () => {
    it("returns 401 without a token", async () => {
        const response = await request();
        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({ error: "Unauthorized" });
    });

    it("returns 401 for an unknown token", async () => {
        const response = await request(crypto.randomUUID());
        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({ error: "Unauthorized" });
    });

    it("exposes the session and user to the handler", async () => {
        const { token, userId } = await seedSession("require-session@example.com");
        const response = await request(token);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ userId, sessionUserId: userId });
    });
});
