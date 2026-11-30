import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@/db/db";
import type { Database } from "@/db/db";
import { user } from "@/db/schemas/user";
import {
    listMyNotificationDevices,
    registerNotificationDevice,
    unregisterNotificationDevice,
} from "./notificationdevice";

beforeAll(async () => {
    const migrations = (env as typeof env & { MIGRATIONS: D1Migration[] }).MIGRATIONS;
    await applyD1Migrations(env.DB, migrations);
});

const NOW = new Date("2026-06-01T10:00:00Z");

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

describe("notificationdevices", () => {
    it("upserts on the unique pair and unregisters", async () => {
        const db = createDb(env.DB);
        const userId = await seedUser(db);
        const first = await registerNotificationDevice(db, {
            userId,
            token: "expo-token-1",
            platform: "android",
            now: NOW,
        });
        const reRegistered = await registerNotificationDevice(db, {
            userId,
            token: "expo-token-1",
            platform: "ios",
            now: NOW,
        });
        expect(reRegistered.id).toBe(first.id);
        expect((await listMyNotificationDevices(db, userId)).length).toBe(1);
        expect((await listMyNotificationDevices(db, userId))[0]?.platform).toBe("ios");

        const second = await registerNotificationDevice(db, {
            userId,
            token: "expo-token-2",
            platform: "android",
            now: NOW,
        });
        expect((await listMyNotificationDevices(db, userId)).length).toBe(2);

        expect((await unregisterNotificationDevice(db, userId, second.id, NOW))?.id).toBe(
            second.id,
        );
        expect(await unregisterNotificationDevice(db, userId, second.id, NOW)).toBeNull();
        expect((await listMyNotificationDevices(db, userId)).length).toBe(1);
    });
});
