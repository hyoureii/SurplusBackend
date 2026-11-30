import { beforeAll, describe, expect, it } from "vitest";
import { utcDay } from "@/db/queries/donationquota";
import { DAILY_DONATION_QUOTA, donationquota } from "@/db/schemas/donationquota";
import { applyMigrations, call, seedActor, testDb } from "./testing";

beforeAll(applyMigrations);

type QuotaJson = { day: string; used: number; remaining: number };

describe("GET /me/donation-quota", () => {
    it("returns a full quota before any claim", async () => {
        const recipient = await seedActor("verifiedRecipient");
        const response = await call("GET", "/me/donation-quota", { token: recipient.token });
        expect(response.status).toBe(200);
        expect(await response.json<QuotaJson>()).toEqual({
            day: utcDay(new Date()),
            used: 0,
            remaining: DAILY_DONATION_QUOTA,
        });
    });

    it("reports today's usage and ignores other days", async () => {
        const recipient = await seedActor("verifiedRecipient");
        const now = new Date();
        await testDb()
            .insert(donationquota)
            .values([
                {
                    id: crypto.randomUUID(),
                    userId: recipient.userId,
                    day: utcDay(now),
                    used: 4,
                    createdAt: now,
                    updatedAt: now,
                },
                {
                    id: crypto.randomUUID(),
                    userId: recipient.userId,
                    day: "2000-01-01",
                    used: 9,
                    createdAt: now,
                    updatedAt: now,
                },
            ]);
        const response = await call("GET", "/me/donation-quota", { token: recipient.token });
        expect(await response.json<QuotaJson>()).toEqual({
            day: utcDay(now),
            used: 4,
            remaining: DAILY_DONATION_QUOTA - 4,
        });
    });

    it("returns 401 without a session and 403 for other roles", async () => {
        expect((await call("GET", "/me/donation-quota")).status).toBe(401);
        for (const role of ["user", "donorPartner", "volunteer"] as const) {
            const actor = await seedActor(role);
            expect((await call("GET", "/me/donation-quota", { token: actor.token })).status).toBe(
                403,
            );
        }
    });
});
