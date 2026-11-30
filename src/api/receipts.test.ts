import { beforeAll, describe, expect, it } from "vitest";
import { applyMigrations, call, seedActor, seedListing, seedPartner } from "./testing";

beforeAll(applyMigrations);

type ReceiptJson = {
    id: string;
    reservationId: string;
    orderCode: string;
    qty: number;
    totalAmount: number;
    issuedAt: string;
};

type Page = { items: ReceiptJson[]; total: number; page: number; limit: number };

async function completedClaim() {
    const partner = await seedPartner();
    const recipient = await seedActor("verifiedRecipient");
    const listingId = await seedListing(partner.userId, {
        channel: "donation",
        promoFormat: null,
        discountedPrice: null,
    });
    const claim = await (
        await call("POST", "/reservations", {
            token: recipient.token,
            body: { listingId, qty: 2 },
        })
    ).json<{ id: string; orderCode: string; pin: string }>();
    const validated = await call("POST", `/reservations/${claim.id}/validate`, {
        token: partner.token,
        body: { pin: claim.pin },
    });
    expect(validated.status).toBe(200);
    return { partner, recipient, claim };
}

describe("GET /receipts", () => {
    it("returns the caller's own receipts", async () => {
        const { recipient, claim } = await completedClaim();
        const response = await call("GET", "/receipts", { token: recipient.token });
        expect(response.status).toBe(200);
        const json = await response.json<Page>();
        expect(json).toMatchObject({ total: 1, page: 1, limit: 20 });
        expect(json.items[0]).toMatchObject({
            reservationId: claim.id,
            orderCode: claim.orderCode,
            qty: 2,
            totalAmount: 0,
        });
        expect(new Date(json.items[0]?.issuedAt ?? "").toISOString()).toBe(json.items[0]?.issuedAt);

        const other = await seedActor();
        const empty = await call("GET", "/receipts", { token: other.token });
        expect((await empty.json<Page>()).total).toBe(0);
    });

    it("returns 401 without a session and 400 on a bad page", async () => {
        expect((await call("GET", "/receipts")).status).toBe(401);
        const viewer = await seedActor();
        expect((await call("GET", "/receipts?page=0", { token: viewer.token })).status).toBe(400);
    });
});

describe("GET /receipts/partner", () => {
    it("returns receipts for the partner's listings", async () => {
        const { partner, claim } = await completedClaim();
        const response = await call("GET", "/receipts/partner", { token: partner.token });
        expect(response.status).toBe(200);
        const json = await response.json<Page>();
        expect(json.items.map((item) => item.reservationId)).toEqual([claim.id]);
    });

    it("returns 403 for a non-partner", async () => {
        const { recipient } = await completedClaim();
        expect((await call("GET", "/receipts/partner", { token: recipient.token })).status).toBe(
            403,
        );
    });
});
