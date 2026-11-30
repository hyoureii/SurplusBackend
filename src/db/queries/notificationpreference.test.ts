import { eq } from "drizzle-orm";
import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@/db/db";
import type { Database } from "@/db/db";
import { auditlog } from "@/db/schemas/auditlog";
import { user } from "@/db/schemas/user";
import {
    readMyNotificationPreference,
    upsertMyNotificationPreference,
} from "./notificationpreference";

beforeAll(async () => {
    const migrations = (env as typeof env & { MIGRATIONS: D1Migration[] }).MIGRATIONS;
    await applyD1Migrations(env.DB, migrations);
});

const NOW = new Date("2026-06-01T10:00:00Z");

function audit(actorId: string) {
    return {
        actorId,
        action: "notification.preference.update",
        resource: "notificationpreference",
    };
}

async function seedUser(db: Database) {
    const userId = crypto.randomUUID();
    await db.insert(user).values({
        id: userId,
        name: userId,
        email: `${userId}@example.com`,
        emailVerified: true,
        createdAt: NOW,
        updatedAt: NOW,
    });
    return userId;
}

describe("notificationpreference", () => {
    it("creates on first upsert and updates in place", async () => {
        const db = createDb(env.DB);
        const userId = await seedUser(db);
        expect(await readMyNotificationPreference(db, userId)).toBeNull();

        const created = await upsertMyNotificationPreference(
            db,
            {
                userId,
                enabled: false,
                now: NOW,
            },
            audit(userId),
        );
        expect(created.enabled).toBe(false);

        const updated = await upsertMyNotificationPreference(
            db,
            {
                userId,
                enabled: true,
                now: NOW,
            },
            audit(userId),
        );
        expect(updated.id).toBe(created.id);
        expect(updated.enabled).toBe(true);
        expect((await readMyNotificationPreference(db, userId))?.enabled).toBe(true);
        const trail = await db.select().from(auditlog).where(eq(auditlog.actorId, userId));
        expect(trail.map((row) => [row.action, row.resourceId])).toEqual([
            ["notification.preference.update", created.id],
            ["notification.preference.update", created.id],
        ]);
    });
});
