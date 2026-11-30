import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { Hono } from "hono";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@/db/db";
import { session } from "@/db/schemas/session";
import { user } from "@/db/schemas/user";
import { requirePermission } from "./permission";
import { requireSession, type AuthEnv } from "./session";

beforeAll(async () => {
    const migrations = (env as typeof env & { MIGRATIONS: D1Migration[] }).MIGRATIONS;
    await applyD1Migrations(env.DB, migrations);
});

const ok = () => new Response("ok");

const app = new Hono<AuthEnv>()
    .post("/favorites", requireSession, requirePermission({ favorite: ["create"] }), ok)
    .post(
        "/discount-listings",
        requireSession,
        requirePermission({ discountlisting: ["create"] }),
        ok,
    )
    .get("/audit", requireSession, requirePermission({ audit: ["read"] }), ok);

async function seedSession(role: string | null): Promise<string> {
    const db = createDb(env.DB);
    const now = new Date();
    const token = crypto.randomUUID();
    const userId = crypto.randomUUID();
    await db.insert(user).values({
        id: userId,
        name: "Test User",
        email: `${userId}@example.com`,
        emailVerified: true,
        role,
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
    return token;
}

async function request(method: string, path: string, token?: string): Promise<Response> {
    return app.request(
        path,
        { method, headers: token ? { authorization: `Bearer ${token}` } : {} },
        env,
    );
}

async function expectForbidden(response: Response) {
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "Forbidden" });
}

describe("requirePermission", () => {
    it("returns 401 without a token", async () => {
        const response = await request("POST", "/favorites");
        expect(response.status).toBe(401);
    });

    it("allows a user on a user permission", async () => {
        const token = await seedSession("user");
        const response = await request("POST", "/favorites", token);
        expect(response.status).toBe(200);
    });

    it("treats a null role as user", async () => {
        const token = await seedSession(null);
        expect((await request("POST", "/favorites", token)).status).toBe(200);
        await expectForbidden(await request("POST", "/discount-listings", token));
    });

    it("denies a user on a donorPartner permission", async () => {
        const token = await seedSession("user");
        await expectForbidden(await request("POST", "/discount-listings", token));
    });

    it("allows a donorPartner on a donorPartner permission", async () => {
        const token = await seedSession("donorPartner");
        const response = await request("POST", "/discount-listings", token);
        expect(response.status).toBe(200);
    });

    it("allows an admin on every gated route", async () => {
        const token = await seedSession("admin");
        expect((await request("POST", "/favorites", token)).status).toBe(200);
        expect((await request("POST", "/discount-listings", token)).status).toBe(200);
        expect((await request("GET", "/audit", token)).status).toBe(200);
    });

    it("denies an unknown role", async () => {
        const token = await seedSession("superuser");
        await expectForbidden(await request("POST", "/favorites", token));
    });

    it("denies a comma separated role", async () => {
        const token = await seedSession("user,admin");
        await expectForbidden(await request("GET", "/audit", token));
        await expectForbidden(await request("POST", "/favorites", token));
    });
});
