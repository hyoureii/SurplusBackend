import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@/db/db";
import { softDeleteUser } from "@/db/queries/user";
import { user } from "@/db/schemas/user";
import { createAuthFromBindings } from "./auth";

beforeAll(async () => {
    const migrations = (env as typeof env & { MIGRATIONS: D1Migration[] }).MIGRATIONS;
    await applyD1Migrations(env.DB, migrations);
});

async function seedUser() {
    const db = createDb(env.DB);
    const now = new Date();
    const id = crypto.randomUUID();
    await db.insert(user).values({
        id,
        name: "Someone",
        email: `${id}@example.com`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
    });
    return { db, id };
}

describe("createAuth", () => {
    it("leaves rate limiting to cloudflare", async () => {
        const context = await createAuthFromBindings(env).$context;
        expect(context.rateLimit.enabled).toBe(false);
    });

    it("creates sessions for live users", async () => {
        const { id } = await seedUser();
        const context = await createAuthFromBindings(env).$context;
        const created = await context.internalAdapter.createSession(id);
        expect(created?.userId).toBe(id);
    });

    it("refuses sessions for soft deleted users", async () => {
        const { db, id } = await seedUser();
        await softDeleteUser(db, id, new Date());
        const context = await createAuthFromBindings(env).$context;
        expect(await context.internalAdapter.createSession(id)).toBeNull();
    });
});
