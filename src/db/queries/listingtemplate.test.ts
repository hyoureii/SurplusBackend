import { eq } from "drizzle-orm";
import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@/db/db";
import type { Database } from "@/db/db";
import { auditlog } from "@/db/schemas/auditlog";
import { listingtemplateInsertSchema } from "@/db/schemas/listingtemplate";
import { user } from "@/db/schemas/user";
import {
    createTemplate,
    deleteMyTemplate,
    listMyTemplates,
    readTemplateById,
    updateTemplate,
} from "./listingtemplate";

beforeAll(async () => {
    const migrations = (env as typeof env & { MIGRATIONS: D1Migration[] }).MIGRATIONS;
    await applyD1Migrations(env.DB, migrations);
});

const NOW = new Date("2026-06-01T10:00:00Z");

function audit(actorId: string, action: string) {
    return { actorId, action, resource: "listingtemplate", metadata: { channel: "discount" } };
}

async function seedUser(db: Database): Promise<string> {
    const userId = crypto.randomUUID();
    await db.insert(user).values({
        id: userId,
        name: "partner",
        email: `${userId}@example.com`,
        emailVerified: true,
        role: "donorPartner",
        createdAt: NOW,
        updatedAt: NOW,
    });
    return userId;
}

function templateValues(partnerId: string, overrides: Record<string, unknown> = {}) {
    return listingtemplateInsertSchema.parse({
        id: crypto.randomUUID(),
        partnerId,
        name: "Nasi box",
        title: "Nasi box template",
        description: "Fresh nasi box",
        channel: "discount",
        promoFormat: "flashsale",
        originalPrice: 50000,
        discountedPrice: 20000,
        halal: "certified",
        category: "prepared",
        allergens: [],
        hygienist: true,
        imageKey: "listings/img.jpg",
        createdAt: NOW,
        updatedAt: NOW,
        ...overrides,
    });
}

describe("listingtemplate queries", () => {
    it("creates, reads, lists newest first with channel filter, updates and soft deletes", async () => {
        const db = createDb(env.DB);
        const partnerId = await seedUser(db);

        const created = await createTemplate(
            db,
            templateValues(partnerId),
            audit(partnerId, "listingtemplate.create"),
        );
        expect(created.deletedAt).toBeNull();
        expect(created.allergens).toBe("[]");

        const later = new Date(NOW.getTime() + 1000);
        await createTemplate(
            db,
            templateValues(partnerId, {
                id: crypto.randomUUID(),
                channel: "donation",
                promoFormat: null,
                originalPrice: null,
                discountedPrice: null,
                createdAt: later,
                updatedAt: later,
            }),
            { ...audit(partnerId, "listingtemplate.create"), metadata: { channel: "donation" } },
        );

        const listed = await listMyTemplates(db, partnerId);
        expect(listed.total).toBe(2);
        expect(listed.items[0]?.createdAt.getTime()).toBe(later.getTime());

        const discounts = await listMyTemplates(db, partnerId, { channel: "discount" });
        expect(discounts.total).toBe(1);
        expect(discounts.items[0]?.id).toBe(created.id);

        const read = await readTemplateById(db, created.id);
        expect(read?.id).toBe(created.id);

        const updated = await updateTemplate(
            db,
            created.id,
            { title: "Nasi box edited", note: "less rice" },
            later,
            audit(partnerId, "listingtemplate.update"),
        );
        expect(updated?.title).toBe("Nasi box edited");
        expect(updated?.updatedAt.getTime()).toBe(later.getTime());

        const deleted = await deleteMyTemplate(
            db,
            created.id,
            later,
            audit(partnerId, "listingtemplate.delete"),
        );
        expect(deleted?.deletedAt).toEqual(later);
        expect(await readTemplateById(db, created.id)).toBeNull();
        expect((await listMyTemplates(db, partnerId, { channel: "discount" })).total).toBe(0);
        expect(
            await deleteMyTemplate(
                db,
                created.id,
                later,
                audit(partnerId, "listingtemplate.delete"),
            ),
        ).toBeNull();

        const trail = await db.select().from(auditlog).where(eq(auditlog.resourceId, created.id));
        expect(trail.map((row) => row.action)).toEqual([
            "listingtemplate.create",
            "listingtemplate.update",
            "listingtemplate.delete",
        ]);
    });

    it("keeps templates private to their owner and tolerates duplicate titles", async () => {
        const db = createDb(env.DB);
        const ownerA = await seedUser(db);
        const ownerB = await seedUser(db);

        await createTemplate(db, templateValues(ownerA), audit(ownerA, "listingtemplate.create"));
        await createTemplate(
            db,
            templateValues(ownerB, { title: "Nasi box template" }),
            audit(ownerB, "listingtemplate.create"),
        );

        expect((await listMyTemplates(db, ownerA)).total).toBe(1);
        expect((await listMyTemplates(db, ownerB)).total).toBe(1);
    });
});
