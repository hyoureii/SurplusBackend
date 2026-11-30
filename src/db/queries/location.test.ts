import { eq } from "drizzle-orm";
import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@/db/db";
import type { Database } from "@/db/db";
import {
    listPartnerLocations,
    listRecipientLocations,
    readMyLocation,
    upsertMyLocation,
} from "./location";
import { auditlog } from "@/db/schemas/auditlog";
import { user } from "@/db/schemas/user";

beforeAll(async () => {
    const migrations = (env as typeof env & { MIGRATIONS: D1Migration[] }).MIGRATIONS;
    await applyD1Migrations(env.DB, migrations);
});

const NOW = new Date("2026-06-01T10:00:00Z");

function audit(actorId: string) {
    return { actorId, action: "location.update", resource: "location" };
}

async function seedUser(db: Database, role: string) {
    const userId = crypto.randomUUID();
    await db.insert(user).values({
        id: userId,
        name: userId,
        email: `${userId}@example.com`,
        emailVerified: true,
        role,
        createdAt: NOW,
        updatedAt: NOW,
    });
    return userId;
}

describe("locations", () => {
    it("keeps exactly one live row per user across upserts", async () => {
        const db = createDb(env.DB);
        const partnerId = await seedUser(db, "donorPartner");

        expect(await readMyLocation(db, partnerId)).toBeNull();
        const created = await upsertMyLocation(
            db,
            partnerId,
            { label: "Main store", address: "Jl. Mawar 1", lat: -6.2, lng: 106.8 },
            NOW,
            audit(partnerId),
        );
        expect(created.address).toBe("Jl. Mawar 1");

        const updated = await upsertMyLocation(
            db,
            partnerId,
            { address: "Jl. Mawar 2", lat: -6.3, lng: 106.9 },
            NOW,
            audit(partnerId),
        );
        expect(updated.id).toBe(created.id);
        expect(updated.address).toBe("Jl. Mawar 2");
        expect(updated.label).toBeNull();
        const live = await readMyLocation(db, partnerId);
        expect(live?.address).toBe("Jl. Mawar 2");
        const audits = await db.select().from(auditlog).where(eq(auditlog.actorId, partnerId));
        expect(audits.map((row) => row.resourceId)).toEqual([created.id, created.id]);
    });

    it("lists partner and recipient locations separately", async () => {
        const db = createDb(env.DB);
        const partnerId = await seedUser(db, "donorPartner");
        const recipientId = await seedUser(db, "verifiedRecipient");
        await upsertMyLocation(
            db,
            partnerId,
            { address: "Toko A", lat: -6.2, lng: 106.8 },
            NOW,
            audit(partnerId),
        );
        await upsertMyLocation(
            db,
            recipientId,
            { address: "Panti B", lat: -6.4, lng: 107.0 },
            NOW,
            audit(recipientId),
        );

        const partners = await listPartnerLocations(db);
        expect(partners.some((row) => row.userId === partnerId && row.address === "Toko A")).toBe(
            true,
        );
        const recipients = await listRecipientLocations(db);
        expect(
            recipients.some((row) => row.userId === recipientId && row.address === "Panti B"),
        ).toBe(true);
    });
});
