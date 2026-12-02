import { eq } from "drizzle-orm";
import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@/db/db";
import type { Database } from "@/db/db";
import {
    acceptDistribution,
    cancelDistribution,
    createDistribution,
    deliverDistribution,
    listIncomingDistributions,
    listMyDistributions,
    listOwnDistributions,
    pickupDistribution,
    summarizeVolunteerLeaderboard,
} from "./distribution";
import { auditlog } from "@/db/schemas/auditlog";
import { distribution } from "@/db/schemas/distribution";
import { listing, listingInsertSchema } from "@/db/schemas/listing";
import { user } from "@/db/schemas/user";

beforeAll(async () => {
    const migrations = (env as typeof env & { MIGRATIONS: D1Migration[] }).MIGRATIONS;
    await applyD1Migrations(env.DB, migrations);
});

const NOW = new Date("2026-06-01T10:00:00Z");

const JUNE = { start: new Date("2026-06-01T00:00:00Z"), end: new Date("2026-07-01T00:00:00Z") };

function audit(actorId: string, action: string) {
    return { actorId, action, resource: "distribution" };
}

async function seedActors(db: Database) {
    const partnerId = crypto.randomUUID();
    const recipientId = crypto.randomUUID();
    const volunteerId = crypto.randomUUID();
    const outsiderId = crypto.randomUUID();
    const actors = [
        { id: partnerId, role: "donorPartner" },
        { id: recipientId, role: "verifiedRecipient" },
        { id: volunteerId, role: "volunteer" },
        { id: outsiderId, role: "user" },
    ];
    for (const actor of actors) {
        await db.insert(user).values({
            id: actor.id,
            name: actor.id,
            email: `${actor.id}@example.com`,
            emailVerified: true,
            role: actor.role,
            createdAt: NOW,
            updatedAt: NOW,
        });
    }
    return { partnerId, recipientId, volunteerId, outsiderId };
}

async function seedDonationListing(db: Database, partnerId: string) {
    const values = listingInsertSchema.parse({
        id: crypto.randomUUID(),
        partnerId,
        name: "Beras",
        title: "Beras donasi",
        description: "Beras untuk donasi",
        channel: "donation",
        remainingQty: 3,
        safeUntil: new Date("2026-06-05T10:00:00Z"),
        halal: "certified",
        category: "raw",
        allergens: [],
        hygienist: true,
        imageKey: "listings/rice.jpg",
        createdAt: NOW,
        updatedAt: NOW,
    });
    await db.insert(listing).values(values);
    return values.id;
}

async function listingQty(db: Database, listingId: string) {
    const [row] = await db
        .select({ remainingQty: listing.remainingQty })
        .from(listing)
        .where(eq(listing.id, listingId));
    return row?.remainingQty;
}

describe("distributions", () => {
    it("creates with a stock hold and rejects invalid targets", async () => {
        const db = createDb(env.DB);
        const { partnerId, recipientId, outsiderId } = await seedActors(db);
        const listingId = await seedDonationListing(db, partnerId);

        const created = await createDistribution(
            db,
            {
                listingId,
                partnerId,
                recipientId,
                qty: 2,
                now: NOW,
            },
            audit(partnerId, "distribution.create"),
        );
        expect(created?.status).toBe("open");
        expect(created?.qty).toBe(2);
        expect(await listingQty(db, listingId)).toBe(1);
        expect(
            await createDistribution(
                db,
                {
                    listingId,
                    partnerId,
                    recipientId,
                    qty: 2,
                    now: NOW,
                },
                audit(partnerId, "distribution.create"),
            ),
        ).toBeNull();
        expect(await listingQty(db, listingId)).toBe(1);

        expect(
            await createDistribution(
                db,
                {
                    listingId,
                    partnerId,
                    recipientId: outsiderId,
                    qty: 1,
                    now: NOW,
                },
                audit(partnerId, "distribution.create"),
            ),
        ).toBeNull();
        expect(
            await createDistribution(
                db,
                {
                    listingId: "missing",
                    partnerId,
                    recipientId,
                    qty: 1,
                    now: NOW,
                },
                audit(partnerId, "distribution.create"),
            ),
        ).toBeNull();
    });

    it("rejects wrong-status transitions and completes the happy path", async () => {
        const db = createDb(env.DB);
        const { partnerId, recipientId, volunteerId, outsiderId } = await seedActors(db);
        const listingId = await seedDonationListing(db, partnerId);
        const created = await createDistribution(
            db,
            {
                listingId,
                partnerId,
                recipientId,
                qty: 1,
                now: NOW,
            },
            audit(partnerId, "distribution.create"),
        );
        if (!created) {
            throw new Error("seed failed");
        }
        const id = created.id;

        expect(
            await pickupDistribution(
                db,
                id,
                volunteerId,
                NOW,
                audit(volunteerId, "distribution.pickup"),
            ),
        ).toBeNull();
        expect(
            await deliverDistribution(
                db,
                id,
                volunteerId,
                NOW,
                audit(volunteerId, "distribution.deliver"),
            ),
        ).toBeNull();

        const accepted = await acceptDistribution(
            db,
            id,
            volunteerId,
            NOW,
            audit(volunteerId, "distribution.accept"),
        );
        expect(accepted?.status).toBe("accepted");
        expect(accepted?.volunteerId).toBe(volunteerId);
        expect(
            await acceptDistribution(
                db,
                id,
                outsiderId,
                NOW,
                audit(outsiderId, "distribution.accept"),
            ),
        ).toBeNull();
        expect(
            await pickupDistribution(
                db,
                id,
                outsiderId,
                NOW,
                audit(outsiderId, "distribution.pickup"),
            ),
        ).toBeNull();

        const pickedUp = await pickupDistribution(
            db,
            id,
            volunteerId,
            NOW,
            audit(volunteerId, "distribution.pickup"),
        );
        expect(pickedUp?.status).toBe("pickedup");
        expect(
            await pickupDistribution(
                db,
                id,
                volunteerId,
                NOW,
                audit(volunteerId, "distribution.pickup"),
            ),
        ).toBeNull();

        const delivered = await deliverDistribution(
            db,
            id,
            volunteerId,
            NOW,
            audit(volunteerId, "distribution.deliver"),
        );
        expect(delivered?.status).toBe("delivered");
        const trail = await db.select().from(auditlog).where(eq(auditlog.resourceId, id));
        expect(trail.map((row) => row.action)).toEqual([
            "distribution.create",
            "distribution.accept",
            "distribution.pickup",
            "distribution.deliver",
        ]);
        expect(
            await deliverDistribution(
                db,
                id,
                volunteerId,
                NOW,
                audit(volunteerId, "distribution.deliver"),
            ),
        ).toBeNull();
    });

    it("cancels from open or accepted, restoring stock exactly once", async () => {
        const db = createDb(env.DB);
        const { partnerId, recipientId, volunteerId, outsiderId } = await seedActors(db);
        const listingId = await seedDonationListing(db, partnerId);
        const open = await createDistribution(
            db,
            {
                listingId,
                partnerId,
                recipientId,
                qty: 2,
                now: NOW,
            },
            audit(partnerId, "distribution.create"),
        );
        if (!open) {
            throw new Error("seed failed");
        }
        expect(
            await cancelDistribution(
                db,
                open.id,
                outsiderId,
                NOW,
                audit(outsiderId, "distribution.cancel"),
            ),
        ).toBeNull();
        const cancelled = await cancelDistribution(
            db,
            open.id,
            partnerId,
            NOW,
            audit(partnerId, "distribution.cancel"),
        );
        expect(cancelled?.status).toBe("cancelled");
        expect(await listingQty(db, listingId)).toBe(3);
        expect(
            await cancelDistribution(
                db,
                open.id,
                partnerId,
                NOW,
                audit(partnerId, "distribution.cancel"),
            ),
        ).toBeNull();

        const accepted = await createDistribution(
            db,
            {
                listingId,
                partnerId,
                recipientId,
                qty: 1,
                now: NOW,
            },
            audit(partnerId, "distribution.create"),
        );
        if (!accepted) {
            throw new Error("seed failed");
        }
        expect(
            (
                await acceptDistribution(
                    db,
                    accepted.id,
                    volunteerId,
                    NOW,
                    audit(volunteerId, "distribution.accept"),
                )
            )?.status,
        ).toBe("accepted");
        expect(
            (
                await cancelDistribution(
                    db,
                    accepted.id,
                    partnerId,
                    NOW,
                    audit(partnerId, "distribution.cancel"),
                )
            )?.status,
        ).toBe("cancelled");
        expect(await listingQty(db, listingId)).toBe(3);
    });

    it("lists distributions per viewer", async () => {
        const db = createDb(env.DB);
        const { partnerId, recipientId, volunteerId } = await seedActors(db);
        const listingId = await seedDonationListing(db, partnerId);
        const created = await createDistribution(
            db,
            {
                listingId,
                partnerId,
                recipientId,
                qty: 1,
                now: NOW,
            },
            audit(partnerId, "distribution.create"),
        );
        if (!created) {
            throw new Error("seed failed");
        }
        await acceptDistribution(
            db,
            created.id,
            volunteerId,
            NOW,
            audit(volunteerId, "distribution.accept"),
        );

        expect((await listMyDistributions(db, volunteerId)).total).toBe(1);
        expect((await listIncomingDistributions(db, recipientId)).total).toBe(1);
        expect((await listOwnDistributions(db, partnerId)).total).toBe(1);
        expect((await listMyDistributions(db, recipientId)).total).toBe(0);
    });

    it("summarizes the volunteer leaderboard over the given window", async () => {
        const db = createDb(env.DB);
        const { partnerId, recipientId } = await seedActors(db);
        const listingId = await seedDonationListing(db, partnerId);
        const seedVolunteer = async (image: string | null = null) => {
            const id = crypto.randomUUID();
            await db.insert(user).values({
                id,
                name: id,
                email: `${id}@example.com`,
                emailVerified: true,
                role: "volunteer",
                image,
                createdAt: NOW,
                updatedAt: NOW,
            });
            return id;
        };
        const volunteerA = await seedVolunteer();
        const volunteerB = await seedVolunteer("https://storage.example.com/v.jpg");
        const volunteerGone = await seedVolunteer();
        const insertDist = (values: Record<string, unknown>) =>
            db.insert(distribution).values({
                id: crypto.randomUUID(),
                listingId,
                partnerId,
                recipientId,
                qty: 1,
                status: "open",
                createdAt: NOW,
                ...values,
            });
        await insertDist({
            volunteerId: volunteerA,
            qty: 2,
            status: "delivered",
            deliveredAt: new Date("2026-06-02T00:00:00Z"),
        });
        await insertDist({
            volunteerId: volunteerA,
            qty: 3,
            status: "delivered",
            deliveredAt: new Date("2026-06-03T00:00:00Z"),
        });
        await insertDist({
            volunteerId: volunteerB,
            qty: 5,
            status: "delivered",
            deliveredAt: new Date("2026-06-04T00:00:00Z"),
        });
        await insertDist({
            volunteerId: volunteerGone,
            qty: 100,
            status: "delivered",
            deliveredAt: new Date("2026-06-04T00:00:00Z"),
        });
        await insertDist({ volunteerId: volunteerA, qty: 10, status: "accepted" });
        await insertDist({
            volunteerId: null,
            qty: 10,
            status: "delivered",
            deliveredAt: new Date("2026-06-04T00:00:00Z"),
        });
        await insertDist({
            volunteerId: volunteerA,
            qty: 10,
            status: "delivered",
            deliveredAt: new Date("2026-07-01T00:00:00Z"),
        });
        await insertDist({
            volunteerId: volunteerB,
            qty: 10,
            status: "delivered",
            deliveredAt: new Date("2026-05-31T23:59:59Z"),
        });
        await db.update(user).set({ deletedAt: NOW }).where(eq(user.id, volunteerGone));

        const rows = await summarizeVolunteerLeaderboard(db, JUNE);
        const byId = new Map(rows.map((row) => [row.volunteerId, row]));
        expect(byId.get(volunteerA)).toEqual({
            volunteerId: volunteerA,
            name: volunteerA,
            imageUrl: null,
            deliveredItems: 5,
        });
        expect(byId.get(volunteerB)).toEqual({
            volunteerId: volunteerB,
            name: volunteerB,
            imageUrl: "https://storage.example.com/v.jpg",
            deliveredItems: 5,
        });
        expect(byId.has(volunteerGone)).toBe(false);
        const pair = rows.filter((row) => [volunteerA, volunteerB].includes(row.volunteerId));
        expect(pair.map((row) => row.volunteerId)).toEqual([volunteerA, volunteerB].sort());
    });
});
