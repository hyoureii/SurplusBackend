import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@/db/db";
import { readUserById, updateLastKnownLocation } from "./user";
import { user } from "@/db/schemas/user";

beforeAll(async () => {
    const migrations = (env as typeof env & { MIGRATIONS: D1Migration[] }).MIGRATIONS;
    await applyD1Migrations(env.DB, migrations);
});

const NOW = new Date("2026-06-01T10:00:00Z");

describe("user", () => {
    it("updates the last known location columns", async () => {
        const db = createDb(env.DB);
        const userId = crypto.randomUUID();
        await db.insert(user).values({
            id: userId,
            name: "mover",
            email: "mover@example.com",
            emailVerified: true,
            createdAt: NOW,
            updatedAt: NOW,
        });

        const updated = await updateLastKnownLocation(db, userId, {
            lat: -6.2,
            lng: 106.8,
            now: NOW,
        });
        expect(updated).toMatchObject({ lastKnownLat: -6.2, lastKnownLng: 106.8 });
        expect(updated?.lastKnownAt).toEqual(NOW);
        expect((await readUserById(db, userId))?.lastKnownLat).toBe(-6.2);
        expect(await readUserById(db, "missing")).toBeNull();
    });
});
