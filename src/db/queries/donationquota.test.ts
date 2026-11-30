import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@/db/db";
import type { Database } from "@/db/db";
import {
    consumeDonationQuota,
    readDonationQuotaForDay,
    refundDonationQuota,
    utcDay,
} from "./donationquota";
import { user } from "@/db/schemas/user";

beforeAll(async () => {
    const migrations = (env as typeof env & { MIGRATIONS: D1Migration[] }).MIGRATIONS;
    await applyD1Migrations(env.DB, migrations);
});

const NOW = new Date("2026-06-01T10:00:00Z");

async function seedRecipient(db: Database) {
    const userId = crypto.randomUUID();
    await db.insert(user).values({
        id: userId,
        name: userId,
        email: `${userId}@example.com`,
        emailVerified: true,
        role: "verifiedRecipient",
        createdAt: NOW,
        updatedAt: NOW,
    });
    return userId;
}

describe("donationquota", () => {
    it("stops consumption at the daily cap and reports the row", async () => {
        const db = createDb(env.DB);
        const userId = await seedRecipient(db);
        const day = utcDay(NOW);

        expect(await readDonationQuotaForDay(db, userId, day)).toBeNull();
        expect(await consumeDonationQuota(db, userId, day, NOW)).toBe(1);
        const row = await readDonationQuotaForDay(db, userId, day);
        expect(row?.used).toBe(1);

        for (let used = 2; used <= 30; used += 1) {
            expect(await consumeDonationQuota(db, userId, day, NOW)).toBe(used);
        }
        expect(await consumeDonationQuota(db, userId, day, NOW)).toBeNull();
        expect((await readDonationQuotaForDay(db, userId, day))?.used).toBe(30);
    });

    it("refunds with a floor at zero", async () => {
        const db = createDb(env.DB);
        const userId = await seedRecipient(db);
        const day = utcDay(NOW);

        expect(await refundDonationQuota(db, userId, day, NOW)).toBeNull();
        await consumeDonationQuota(db, userId, day, NOW);
        expect(await refundDonationQuota(db, userId, day, NOW)).toBe(0);
        expect(await refundDonationQuota(db, userId, day, NOW)).toBeNull();
    });
});
