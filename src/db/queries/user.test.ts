import { eq } from "drizzle-orm";
import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@/db/db";
import { readUserById, softDeleteUser, updateLastKnownLocation } from "./user";
import { auditlog } from "@/db/schemas/auditlog";
import { session } from "@/db/schemas/session";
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

        const updated = await updateLastKnownLocation(
            db,
            userId,
            {
                lat: -6.2,
                lng: 106.8,
                now: NOW,
            },
            { actorId: userId, action: "notification.location.update", resource: "user" },
        );
        expect(updated).toMatchObject({ lastKnownLat: -6.2, lastKnownLng: 106.8 });
        expect(updated?.lastKnownAt).toEqual(NOW);
        expect((await readUserById(db, userId))?.lastKnownLat).toBe(-6.2);
        expect(await readUserById(db, "missing")).toBeNull();
        const trail = await db.select().from(auditlog).where(eq(auditlog.actorId, userId));
        expect(trail.map((row) => [row.action, row.resourceId])).toEqual([
            ["notification.location.update", userId],
        ]);
    });

    it("soft deletes a user, hides it from reads and drops its sessions", async () => {
        const db = createDb(env.DB);
        const userId = crypto.randomUUID();
        await db.insert(user).values({
            id: userId,
            name: "leaver",
            email: "leaver@example.com",
            emailVerified: true,
            createdAt: NOW,
            updatedAt: NOW,
        });
        await db.insert(session).values({
            id: crypto.randomUUID(),
            token: crypto.randomUUID(),
            userId,
            expiresAt: new Date(NOW.getTime() + 3_600_000),
            createdAt: NOW,
            updatedAt: NOW,
        });

        expect((await softDeleteUser(db, userId, NOW))?.deletedAt).toEqual(NOW);
        expect(await readUserById(db, userId)).toBeNull();
        expect(
            await updateLastKnownLocation(
                db,
                userId,
                { lat: 1, lng: 2, now: NOW },
                { actorId: userId, action: "notification.location.update", resource: "user" },
            ),
        ).toBeNull();
        expect(await db.select().from(auditlog).where(eq(auditlog.actorId, userId))).toEqual([]);
        expect(await db.select().from(session).where(eq(session.userId, userId))).toEqual([]);
        expect(await softDeleteUser(db, userId, NOW)).toBeNull();
    });
});
