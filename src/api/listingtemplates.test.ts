import { beforeAll, describe, expect, it } from "vitest";
import { listMyTemplates } from "@/db/queries/listingtemplate";
import { applyMigrations, auditBy, call, seedActor, seedPartner, testDb } from "./testing";

beforeAll(applyMigrations);

type TemplateJson = {
    id: string;
    partnerId: string;
    name: string;
    title: string;
    description: string;
    channel: "discount" | "donation";
    promoFormat: string | null;
    originalPrice: number | null;
    discountedPrice: number | null;
    halal: string;
    category: string;
    allergens: string[];
    hygienist: boolean;
    note: string | null;
    imageKey: string;
    imageUrl: string | null;
    createdAt: string;
    updatedAt: string;
    deletedAt: string | null;
};

type Page = { items: TemplateJson[]; total: number; page: number; limit: number };

const discountBody = {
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
};

const donationBody = {
    ...discountBody,
    channel: "donation",
    promoFormat: undefined,
    originalPrice: undefined,
    discountedPrice: undefined,
};

describe("listing templates", () => {
    it("creates, lists, updates and soft deletes a template with one audit row each", async () => {
        const partner = await seedPartner();

        const created = await call("POST", "/listing-templates", {
            token: partner.token,
            body: { ...discountBody, note: "extra sambal" },
        });
        expect(created.status).toBe(201);
        const createdJson = await created.json<TemplateJson>();
        expect(createdJson).toMatchObject({
            partnerId: partner.userId,
            channel: "discount",
            promoFormat: "flashsale",
            originalPrice: 50000,
            discountedPrice: 20000,
            allergens: [],
            note: "extra sambal",
            deletedAt: null,
        });
        expect(new Date(createdJson.createdAt).toISOString()).toBe(createdJson.createdAt);
        expect(typeof createdJson.imageUrl === "string" || createdJson.imageUrl === null).toBe(
            true,
        );

        const donation = await call("POST", "/listing-templates", {
            token: partner.token,
            body: donationBody,
        });
        expect(donation.status).toBe(201);
        const donationJson = await donation.json<TemplateJson>();
        expect(donationJson).toMatchObject({
            channel: "donation",
            promoFormat: null,
            discountedPrice: null,
        });

        const listed = await call("GET", "/listing-templates", { token: partner.token });
        expect(listed.status).toBe(200);
        const page = await listed.json<Page>();
        expect(page).toMatchObject({ total: 2, page: 1, limit: 20 });
        expect(page.items[0]?.id).toBe(donationJson.id);

        const filtered = await call("GET", "/listing-templates?channel=discount", {
            token: partner.token,
        });
        const filteredPage = await filtered.json<Page>();
        expect(filteredPage.total).toBe(1);
        expect(filteredPage.items[0]?.id).toBe(createdJson.id);

        const updated = await call("PATCH", `/listing-templates/${createdJson.id}`, {
            token: partner.token,
            body: { title: "Nasi box edited", allergens: ["dairy"] },
        });
        expect(updated.status).toBe(200);
        expect(await updated.json<TemplateJson>()).toMatchObject({
            title: "Nasi box edited",
            allergens: ["dairy"],
            channel: "discount",
        });

        const deleted = await call("DELETE", `/listing-templates/${createdJson.id}`, {
            token: partner.token,
        });
        expect(deleted.status).toBe(200);
        expect((await deleted.json<TemplateJson>()).deletedAt).not.toBeNull();
        expect((await listMyTemplates(testDb(), partner.userId)).total).toBe(1);

        const audit = await auditBy(partner.userId);
        expect(audit.map((row) => [row.action, row.resource, row.resourceId])).toEqual([
            ["listingtemplate.create", "listingtemplate", createdJson.id],
            ["listingtemplate.create", "listingtemplate", donationJson.id],
            ["listingtemplate.update", "listingtemplate", createdJson.id],
            ["listingtemplate.delete", "listingtemplate", createdJson.id],
        ]);
    });

    it("returns 400 when discount fields are missing or sent on a donation template", async () => {
        const partner = await seedPartner();
        for (const body of [
            { ...discountBody, discountedPrice: undefined },
            { ...discountBody, promoFormat: undefined },
            { ...discountBody, originalPrice: undefined },
            { ...donationBody, promoFormat: "flashsale" },
            { ...donationBody, discountedPrice: 20000 },
        ]) {
            expect(
                (await call("POST", "/listing-templates", { token: partner.token, body })).status,
            ).toBe(400);
        }
        expect((await listMyTemplates(testDb(), partner.userId)).total).toBe(0);
        expect(await auditBy(partner.userId)).toEqual([]);
    });

    it("rejects unknown fields, an empty patch body and a channel change with 400", async () => {
        const partner = await seedPartner();
        const created = await call("POST", "/listing-templates", {
            token: partner.token,
            body: discountBody,
        });
        const template = await created.json<TemplateJson>();

        expect(
            (
                await call("POST", "/listing-templates", {
                    token: partner.token,
                    body: { ...discountBody, remainingQty: 5 },
                })
            ).status,
        ).toBe(400);
        expect(
            (
                await call("PATCH", `/listing-templates/${template.id}`, {
                    token: partner.token,
                    body: {},
                })
            ).status,
        ).toBe(400);
        expect(
            (
                await call("PATCH", `/listing-templates/${template.id}`, {
                    token: partner.token,
                    body: { channel: "donation" },
                })
            ).status,
        ).toBe(400);
        expect(
            (
                await call("PATCH", `/listing-templates/${template.id}`, {
                    token: partner.token,
                    body: { remainingQty: 5 },
                })
            ).status,
        ).toBe(400);

        const ok = await call("PATCH", `/listing-templates/${template.id}`, {
            token: partner.token,
            body: { title: "kept" },
        });
        expect(ok.status).toBe(200);
        expect((await ok.json<TemplateJson>()).channel).toBe("discount");
    });

    it("keeps discount fields intact on a discount template and rejects nulling them", async () => {
        const partner = await seedPartner();
        const created = await call("POST", "/listing-templates", {
            token: partner.token,
            body: discountBody,
        });
        const template = await created.json<TemplateJson>();

        for (const body of [
            { promoFormat: null },
            { discountedPrice: null },
            { originalPrice: null },
        ]) {
            const response = await call("PATCH", `/listing-templates/${template.id}`, {
                token: partner.token,
                body,
            });
            expect(response.status).toBe(400);
        }

        const ok = await call("PATCH", `/listing-templates/${template.id}`, {
            token: partner.token,
            body: { note: null },
        });
        expect(ok.status).toBe(200);
        expect((await ok.json<TemplateJson>()).promoFormat).toBe("flashsale");
    });

    it("rejects discount fields on a donation template patch but keeps prices", async () => {
        const partner = await seedPartner();
        const created = await call("POST", "/listing-templates", {
            token: partner.token,
            body: donationBody,
        });
        const template = await created.json<TemplateJson>();

        expect(
            (
                await call("PATCH", `/listing-templates/${template.id}`, {
                    token: partner.token,
                    body: { promoFormat: "flashsale" },
                })
            ).status,
        ).toBe(400);
        expect(
            (
                await call("PATCH", `/listing-templates/${template.id}`, {
                    token: partner.token,
                    body: { discountedPrice: 20000 },
                })
            ).status,
        ).toBe(400);

        const ok = await call("PATCH", `/listing-templates/${template.id}`, {
            token: partner.token,
            body: { originalPrice: 40000 },
        });
        expect(ok.status).toBe(200);
        expect((await ok.json<TemplateJson>()).originalPrice).toBe(40000);
    });

    it("returns 404 on missing or deleted templates before the ownership check, then 403", async () => {
        const partner = await seedPartner();
        const other = await seedPartner();

        expect(
            (
                await call("PATCH", "/listing-templates/missing", {
                    token: partner.token,
                    body: { title: "x" },
                })
            ).status,
        ).toBe(404);
        expect(
            (await call("DELETE", "/listing-templates/missing", { token: partner.token })).status,
        ).toBe(404);

        const created = await call("POST", "/listing-templates", {
            token: other.token,
            body: discountBody,
        });
        const template = await created.json<TemplateJson>();

        expect(
            (
                await call("PATCH", `/listing-templates/${template.id}`, {
                    token: partner.token,
                    body: { title: "stolen" },
                })
            ).status,
        ).toBe(403);
        expect(
            (await call("DELETE", `/listing-templates/${template.id}`, { token: partner.token }))
                .status,
        ).toBe(403);

        await call("DELETE", `/listing-templates/${template.id}`, { token: other.token });
        expect(
            (await call("DELETE", `/listing-templates/${template.id}`, { token: other.token }))
                .status,
        ).toBe(404);
        expect(
            (
                await call("PATCH", `/listing-templates/${template.id}`, {
                    token: other.token,
                    body: { title: "again" },
                })
            ).status,
        ).toBe(404);
    });

    it("returns 403 for non partners and 401 without a session", async () => {
        const consumer = await seedActor();
        expect((await call("GET", "/listing-templates", { token: consumer.token })).status).toBe(
            403,
        );
        expect(
            (
                await call("POST", "/listing-templates", {
                    token: consumer.token,
                    body: discountBody,
                })
            ).status,
        ).toBe(403);
        expect((await call("GET", "/listing-templates")).status).toBe(401);
        expect((await call("POST", "/listing-templates", { body: discountBody })).status).toBe(401);
    });
});
