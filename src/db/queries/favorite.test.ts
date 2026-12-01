import { eq } from "drizzle-orm";
import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@/db/db";
import type { Database } from "@/db/db";
import {
    createFavorite,
    deleteMyFavorite,
    listMyFavorites,
    listPartnerFavoriters,
} from "./favorite";
import { auditlog } from "@/db/schemas/auditlog";
import { location } from "@/db/schemas/location";
import { user } from "@/db/schemas/user";

beforeAll(async () => {
    const migrations = (env as typeof env & { MIGRATIONS: D1Migration[] }).MIGRATIONS;
    await applyD1Migrations(env.DB, migrations);
});

const NOW = new Date("2026-06-01T10:00:00Z");

function audit(actorId: string, action: string) {
    return { actorId, action, resource: "favorite" };
}

async function seedPartner(db: Database, token: string) {
    const partnerId = crypto.randomUUID();
    await db.insert(user).values({
        id: partnerId,
        name: token,
        email: `${token}@example.com`,
        emailVerified: true,
        role: "donorPartner",
        image: `https://img.example/${token}.png`,
        createdAt: NOW,
        updatedAt: NOW,
    });
    await db.insert(location).values({
        id: crypto.randomUUID(),
        userId: partnerId,
        address: "Jl. Favorit No. 2",
        lat: -6.1,
        lng: 106.7,
        createdAt: NOW,
    });
    return partnerId;
}

describe("favorites", () => {
    it("creates, lists with partner info, deletes and restores a soft-deleted pair", async () => {
        const db = createDb(env.DB);
        const userId = crypto.randomUUID();
        await db.insert(user).values({
            id: userId,
            name: "fan",
            email: "fan@example.com",
            emailVerified: true,
            createdAt: NOW,
            updatedAt: NOW,
        });
        const partnerId = await seedPartner(db, "fav-partner");

        const created = await createFavorite(
            db,
            { userId, partnerId, now: NOW },
            audit(userId, "favorite.create"),
        );
        expect(created.deletedAt).toBeNull();

        const listed = await listMyFavorites(db, userId);
        expect(listed.total).toBe(1);
        expect(listed.items[0]).toMatchObject({
            partnerId,
            partnerName: "fav-partner",
            partnerImage: "https://img.example/fav-partner.png",
            locationAddress: "Jl. Favorit No. 2",
            locationLat: -6.1,
        });

        const deleted = await deleteMyFavorite(
            db,
            userId,
            partnerId,
            NOW,
            audit(userId, "favorite.delete"),
        );
        expect(deleted?.deletedAt).toEqual(NOW);
        expect((await listMyFavorites(db, userId)).total).toBe(0);
        expect(
            await deleteMyFavorite(db, userId, partnerId, NOW, audit(userId, "favorite.delete")),
        ).toBeNull();

        const restored = await createFavorite(
            db,
            { userId, partnerId, now: NOW },
            audit(userId, "favorite.create"),
        );
        expect(restored.id).toBe(created.id);
        expect(restored.deletedAt).toBeNull();
        expect((await listMyFavorites(db, userId)).total).toBe(1);
        const trail = await db.select().from(auditlog).where(eq(auditlog.actorId, userId));
        expect(trail.map((row) => [row.action, row.resourceId])).toEqual([
            ["favorite.create", created.id],
            ["favorite.delete", created.id],
            ["favorite.create", created.id],
        ]);
    });

    it("lists only live favouriters of a partner", async () => {
        const db = createDb(env.DB);
        const partnerId = await seedPartner(db, "fav-partner-fanout");
        const fan = crypto.randomUUID();
        const removedFan = crypto.randomUUID();
        const deletedFan = crypto.randomUUID();
        for (const [id, deletedAt] of [
            [fan, null],
            [removedFan, null],
            [deletedFan, NOW],
        ] as const) {
            await db.insert(user).values({
                id,
                name: `fan-${id.slice(0, 6)}`,
                email: `${id}@example.com`,
                emailVerified: true,
                deletedAt,
                createdAt: NOW,
                updatedAt: NOW,
            });
            await createFavorite(
                db,
                { userId: id, partnerId, now: NOW },
                audit(id, "favorite.create"),
            );
        }
        await deleteMyFavorite(
            db,
            removedFan,
            partnerId,
            NOW,
            audit(removedFan, "favorite.delete"),
        );

        expect(await listPartnerFavoriters(db, partnerId)).toEqual([fan]);
    });
});
