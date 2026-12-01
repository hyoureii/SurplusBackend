import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { favorite } from "@/db/schemas/favorite";
import {
    HOUR,
    applyMigrations,
    auditBy,
    auditFor,
    call,
    readListingRow,
    seedActor,
    seedListing,
    seedNotificationDevice,
    seedPartner,
    stubFcm,
    testDb,
} from "./testing";

beforeAll(applyMigrations);

afterEach(() => {
    vi.unstubAllGlobals();
});

type ListingJson = {
    id: string;
    status: string;
    channel: string;
    allergens: string[];
    imageUrl: string | null;
    safeUntil: string;
    promoFormat: string | null;
    discountedPrice: number | null;
    convertedAt: string | null;
    remainingQty: number;
    partner?: { id: string; name: string };
    location?: { lat: number; lng: number; address: string };
};

function createBody(overrides: Record<string, unknown> = {}) {
    return {
        name: "Roti",
        title: "Roti sore",
        description: "Roti manis",
        channel: "discount",
        promoFormat: "surprisebag",
        originalPrice: 30000,
        discountedPrice: 10000,
        remainingQty: 3,
        safeUntil: new Date(Date.now() + 6 * HOUR).toISOString(),
        halal: "friendly",
        category: "bakery",
        allergens: ["gluten", "egg"],
        hygienist: false,
        imageKey: "listings/roti.jpg",
        ...overrides,
    };
}

describe("GET /listings", () => {
    it("returns 401 without a session", async () => {
        expect((await call("GET", "/listings")).status).toBe(401);
    });

    it("browses active listings with partner and location, filtered and paginated", async () => {
        const viewer = await seedActor();
        const partner = await seedPartner();
        const marker = `marker${crypto.randomUUID().slice(0, 6)}`;
        const first = await seedListing(partner.userId, {
            title: `${marker} one`,
            allergens: ["peanut", "dairy"],
            createdAt: new Date(Date.now() - 1000),
        });
        const second = await seedListing(partner.userId, {
            title: `${marker} two`,
            allergens: ["peanut"],
        });
        await seedListing(partner.userId, { title: `${marker} closed`, status: "closed" });
        await seedListing(partner.userId, { title: `${marker} empty`, remainingQty: 0 });

        const response = await call("GET", `/listings?q=${marker}&limit=1`, {
            token: viewer.token,
        });
        expect(response.status).toBe(200);
        const json = await response.json<{
            items: ListingJson[];
            total: number;
            page: number;
            limit: number;
        }>();
        expect(json).toMatchObject({ total: 2, page: 1, limit: 1 });
        expect(json.items[0]?.id).toBe(second);
        expect(json.items[0]?.allergens).toEqual(["peanut"]);
        expect(json.items[0]?.imageUrl).toBe("https://storage.example.com/listings/img.jpg");
        expect(json.items[0]?.partner?.id).toBe(partner.userId);
        expect(json.items[0]?.location).toEqual({
            lat: -6.2,
            lng: 106.8,
            address: "Jl. Mitra No. 1",
        });

        const filtered = await call("GET", `/listings?q=${marker}&allergens=peanut,dairy`, {
            token: viewer.token,
        });
        const filteredJson = await filtered.json<{ items: ListingJson[] }>();
        expect(filteredJson.items.map((item) => item.id)).toEqual([first]);
    });

    it("returns 400 on an invalid query", async () => {
        const viewer = await seedActor();
        const response = await call("GET", "/listings?channel=bogus", { token: viewer.token });
        expect(response.status).toBe(400);
        expect((await response.json<{ error: string }>()).error).toBe("Invalid query");
    });
});

describe("GET /listings/:id", () => {
    it("shows active listings to everyone and inactive ones only to the owner", async () => {
        const viewer = await seedActor();
        const partner = await seedPartner();
        const active = await seedListing(partner.userId);
        const closed = await seedListing(partner.userId, { status: "closed" });

        const ok = await call("GET", `/listings/${active}`, { token: viewer.token });
        expect(ok.status).toBe(200);
        expect((await ok.json<ListingJson>()).partner?.id).toBe(partner.userId);

        expect((await call("GET", `/listings/${closed}`, { token: viewer.token })).status).toBe(
            404,
        );
        expect((await call("GET", `/listings/${closed}`, { token: partner.token })).status).toBe(
            200,
        );
        expect((await call("GET", "/listings/missing", { token: viewer.token })).status).toBe(404);
    });

    it("lazily expires a listing past safeUntil", async () => {
        const partner = await seedPartner();
        const stale = await seedListing(partner.userId, {
            safeUntil: new Date(Date.now() - HOUR),
        });
        const response = await call("GET", `/listings/${stale}`, { token: partner.token });
        expect((await response.json<ListingJson>()).status).toBe("expired");
        expect((await readListingRow(stale))?.status).toBe("expired");
    });
});

describe("GET /listings/mine", () => {
    it("returns the partner's own listings in any status", async () => {
        const partner = await seedPartner();
        await seedListing(partner.userId);
        await seedListing(partner.userId, { status: "closed" });
        const response = await call("GET", "/listings/mine", { token: partner.token });
        expect(response.status).toBe(200);
        expect((await response.json<{ total: number }>()).total).toBe(2);
    });

    it("returns 403 for a non-partner", async () => {
        const viewer = await seedActor();
        expect((await call("GET", "/listings/mine", { token: viewer.token })).status).toBe(403);
    });
});

describe("POST /listings", () => {
    it("creates a listing with an audit row", async () => {
        const partner = await seedPartner();
        const response = await call("POST", "/listings", {
            token: partner.token,
            body: createBody(),
        });
        expect(response.status).toBe(201);
        const json = await response.json<ListingJson>();
        expect(json).toMatchObject({
            status: "active",
            channel: "discount",
            allergens: ["gluten", "egg"],
            imageUrl: "https://storage.example.com/listings/roti.jpg",
        });
        expect((await readListingRow(json.id))?.remainingQty).toBe(3);
        const audit = await auditFor(json.id);
        expect(audit.map((row) => [row.action, row.resource, row.actorId])).toEqual([
            ["listing.create", "discountlisting", partner.userId],
        ]);
    });

    it("creates a donation listing without discount fields", async () => {
        const partner = await seedPartner();
        const response = await call("POST", "/listings", {
            token: partner.token,
            body: createBody({
                channel: "donation",
                promoFormat: undefined,
                discountedPrice: undefined,
            }),
        });
        expect(response.status).toBe(201);
        const json = await response.json<ListingJson>();
        expect(json.promoFormat).toBeNull();
        expect((await auditFor(json.id))[0]?.resource).toBe("donationlisting");
    });

    it("pushes a new listing to every live favouriter of the partner", async () => {
        const partner = await seedPartner();
        const fan = await seedActor();
        const removedFan = await seedActor();
        const now = new Date();
        for (const [actor, deletedAt] of [
            [fan, null],
            [removedFan, now],
        ] as const) {
            await testDb().insert(favorite).values({
                id: crypto.randomUUID(),
                userId: actor.userId,
                partnerId: partner.userId,
                createdAt: now,
                deletedAt,
            });
            await seedNotificationDevice(actor.userId, `device-${actor.userId}`);
        }
        const sends = stubFcm();

        const response = await call("POST", "/listings", {
            token: partner.token,
            body: createBody(),
        });
        expect(response.status).toBe(201);
        const json = await response.json<ListingJson>();
        await vi.waitFor(() => expect(sends).toHaveLength(1));
        expect(sends[0]).toMatchObject({
            token: `device-${fan.userId}`,
            title: "Baru Dari Favorit Anda",
            data: { type: "listing.created", listingId: json.id },
        });
    });

    it("returns 400 on validation failures", async () => {
        const partner = await seedPartner();
        const missing = await call("POST", "/listings", {
            token: partner.token,
            body: createBody({ promoFormat: undefined }),
        });
        expect(missing.status).toBe(400);
        const donation = await call("POST", "/listings", {
            token: partner.token,
            body: createBody({ channel: "donation" }),
        });
        expect(donation.status).toBe(400);
        expect(
            (await call("POST", "/listings", { token: partner.token, body: { name: "x" } })).status,
        ).toBe(400);
        expect(await auditBy(partner.userId)).toEqual([]);
    });

    it("returns 403 for a non-partner", async () => {
        const viewer = await seedActor("verifiedRecipient");
        const response = await call("POST", "/listings", {
            token: viewer.token,
            body: createBody(),
        });
        expect(response.status).toBe(403);
    });

    it("returns 409 when the partner has no location", async () => {
        const partner = await seedActor("donorPartner");
        const response = await call("POST", "/listings", {
            token: partner.token,
            body: createBody(),
        });
        expect(response.status).toBe(409);
        expect(await auditBy(partner.userId)).toEqual([]);
    });
});

describe("PATCH /listings/:id", () => {
    it("updates editable fields and audits", async () => {
        const partner = await seedPartner();
        const id = await seedListing(partner.userId);
        const response = await call("PATCH", `/listings/${id}`, {
            token: partner.token,
            body: { remainingQty: 0, allergens: ["soy"], note: "Ambil sebelum jam 9" },
        });
        expect(response.status).toBe(200);
        const json = await response.json<ListingJson>();
        expect(json.remainingQty).toBe(0);
        expect(json.allergens).toEqual(["soy"]);
        const row = await readListingRow(id);
        expect(row?.allergens).toBe('["soy"]');
        expect((await auditFor(id)).map((entry) => entry.action)).toEqual(["listing.update"]);
    });

    it("returns 400 on a negative qty, an unknown field, or discount fields on a donation", async () => {
        const partner = await seedPartner();
        const id = await seedListing(partner.userId);
        const donation = await seedListing(partner.userId, {
            channel: "donation",
            promoFormat: null,
            discountedPrice: null,
        });
        for (const [target, body] of [
            [id, { remainingQty: -1 }],
            [id, { channel: "donation" }],
            [id, {}],
            [donation, { discountedPrice: 5000 }],
        ] as const) {
            const response = await call("PATCH", `/listings/${target}`, {
                token: partner.token,
                body,
            });
            expect(response.status).toBe(400);
        }
        expect(await auditFor(id)).toEqual([]);
    });

    it("returns 403 for a non-owner and 404 for a missing listing", async () => {
        const owner = await seedPartner();
        const other = await seedPartner();
        const id = await seedListing(owner.userId);
        const forbidden = await call("PATCH", `/listings/${id}`, {
            token: other.token,
            body: { title: "hijack" },
        });
        expect(forbidden.status).toBe(403);
        expect((await readListingRow(id))?.title).not.toBe("hijack");
        const missing = await call("PATCH", "/listings/missing", {
            token: other.token,
            body: { title: "x" },
        });
        expect(missing.status).toBe(404);
    });
});

describe("POST /listings/:id/convert", () => {
    it("converts an active discount listing to donation", async () => {
        const partner = await seedPartner();
        const id = await seedListing(partner.userId);
        const response = await call("POST", `/listings/${id}/convert`, { token: partner.token });
        expect(response.status).toBe(200);
        const json = await response.json<ListingJson>();
        expect(json).toMatchObject({
            channel: "donation",
            promoFormat: null,
            discountedPrice: null,
        });
        expect(json.convertedAt).not.toBeNull();
        expect((await auditFor(id)).map((entry) => entry.action)).toEqual(["listing.convert"]);
    });

    it("returns 409 on a donation or inactive listing and 403 for a non-owner", async () => {
        const partner = await seedPartner();
        const other = await seedPartner();
        const donation = await seedListing(partner.userId, {
            channel: "donation",
            promoFormat: null,
            discountedPrice: null,
        });
        const closed = await seedListing(partner.userId, { status: "closed" });
        expect(
            (await call("POST", `/listings/${donation}/convert`, { token: partner.token })).status,
        ).toBe(409);
        expect(
            (await call("POST", `/listings/${closed}/convert`, { token: partner.token })).status,
        ).toBe(409);
        const active = await seedListing(partner.userId);
        expect(
            (await call("POST", `/listings/${active}/convert`, { token: other.token })).status,
        ).toBe(403);
        expect(await auditBy(partner.userId)).toEqual([]);
    });
});

describe("POST /listings/:id/close", () => {
    it("closes an active listing once, 409 after", async () => {
        const partner = await seedPartner();
        const id = await seedListing(partner.userId, { status: "soldout" });
        const response = await call("POST", `/listings/${id}/close`, { token: partner.token });
        expect(response.status).toBe(200);
        expect((await response.json<ListingJson>()).status).toBe("closed");
        expect((await call("POST", `/listings/${id}/close`, { token: partner.token })).status).toBe(
            409,
        );
        expect((await auditFor(id)).map((entry) => entry.action)).toEqual(["listing.close"]);
    });

    it("returns 403 for a non-owner", async () => {
        const owner = await seedPartner();
        const other = await seedPartner();
        const id = await seedListing(owner.userId);
        expect((await call("POST", `/listings/${id}/close`, { token: other.token })).status).toBe(
            403,
        );
        expect((await readListingRow(id))?.status).toBe("active");
    });
});

describe("POST /listings/images/presign", () => {
    it("returns a key and a presigned PUT url into STORAGE", async () => {
        const partner = await seedPartner();
        const response = await call("POST", "/listings/images/presign", {
            token: partner.token,
            body: { mimeType: "image/png" },
        });
        expect(response.status).toBe(200);
        const json = await response.json<{ key: string; uploadUrl: string }>();
        expect(json.key).toMatch(new RegExp(`^listings/${partner.userId}/[0-9a-f-]+\\.png$`));
        const url = new URL(json.uploadUrl);
        expect(url.pathname).toBe(`/surplus-storage/${json.key}`);
        expect(url.searchParams.get("X-Amz-Signature")).toBeTruthy();
        expect((await auditBy(partner.userId)).map((entry) => entry.action)).toEqual([
            "listing.image.presign",
        ]);
    });

    it("returns 400 on an unsupported mime type and 403 for a non-partner", async () => {
        const partner = await seedPartner();
        const bad = await call("POST", "/listings/images/presign", {
            token: partner.token,
            body: { mimeType: "application/pdf" },
        });
        expect(bad.status).toBe(400);
        const viewer = await seedActor();
        const forbidden = await call("POST", "/listings/images/presign", {
            token: viewer.token,
            body: { mimeType: "image/png" },
        });
        expect(forbidden.status).toBe(403);
    });
});
