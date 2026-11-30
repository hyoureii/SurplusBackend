import { beforeAll, describe, expect, it } from "vitest";
import { utcDay } from "@/db/queries/donationquota";
import { applyMigrations, call, seedActor, seedListing, seedPartner } from "./testing";
import type { Actor } from "./testing";

beforeAll(applyMigrations);

type ReportJson = {
    from: string | null;
    to: string | null;
    donatedItems: number;
    completedDistributions: number;
};

const donationListing = { channel: "donation", promoFormat: null, discountedPrice: null };

const DAY_MS = 24 * 60 * 60 * 1000;

function dayOffset(days: number) {
    return utcDay(new Date(Date.now() + days * DAY_MS));
}

async function claimAndComplete(partner: Actor, recipient: Actor, qty: number) {
    const listingId = await seedListing(partner.userId, donationListing);
    const claim = await (
        await call("POST", "/reservations", { token: recipient.token, body: { listingId, qty } })
    ).json<{ id: string; pin: string }>();
    const validated = await call("POST", `/reservations/${claim.id}/validate`, {
        token: partner.token,
        body: { pin: claim.pin },
    });
    expect(validated.status).toBe(200);
}

async function deliverDistribution(partner: Actor, recipient: Actor, qty: number) {
    const volunteer = await seedActor("volunteer");
    const listingId = await seedListing(partner.userId, donationListing);
    const created = await call("POST", "/distributions", {
        token: partner.token,
        body: { listingId, recipientId: recipient.userId, qty },
    });
    expect(created.status).toBe(201);
    const { id } = await created.json<{ id: string }>();
    for (const step of ["accept", "pickup", "deliver"]) {
        const response = await call("POST", `/distributions/${id}/${step}`, {
            token: volunteer.token,
        });
        expect(response.status).toBe(200);
    }
}

async function report(partner: Actor, query = "") {
    const response = await call("GET", `/csr/report${query}`, { token: partner.token });
    expect(response.status).toBe(200);
    return response.json<ReportJson>();
}

describe("GET /csr/report", () => {
    it("counts donation receipts and delivered distributions only", async () => {
        const partner = await seedPartner();
        const recipient = await seedActor("verifiedRecipient");
        await claimAndComplete(partner, recipient, 2);
        await deliverDistribution(partner, recipient, 3);

        const discountListing = await seedListing(partner.userId);
        const consumer = await seedActor();
        const sale = await call("POST", "/reservations", {
            token: consumer.token,
            body: { listingId: discountListing, qty: 1 },
        });
        expect(sale.status).toBe(201);

        const open = await call("POST", "/distributions", {
            token: partner.token,
            body: {
                listingId: await seedListing(partner.userId, donationListing),
                recipientId: recipient.userId,
                qty: 4,
            },
        });
        expect(open.status).toBe(201);

        expect(await report(partner)).toEqual({
            from: null,
            to: null,
            donatedItems: 5,
            completedDistributions: 1,
        });

        const otherPartner = await seedPartner();
        expect(await report(otherPartner)).toEqual({
            from: null,
            to: null,
            donatedItems: 0,
            completedDistributions: 0,
        });
    });

    it("applies inclusive from and to day bounds", async () => {
        const partner = await seedPartner();
        const recipient = await seedActor("verifiedRecipient");
        await claimAndComplete(partner, recipient, 2);
        await deliverDistribution(partner, recipient, 3);
        const today = utcDay(new Date());

        expect(await report(partner, `?from=${today}&to=${today}`)).toEqual({
            from: today,
            to: today,
            donatedItems: 5,
            completedDistributions: 1,
        });
        expect(await report(partner, `?from=${dayOffset(1)}`)).toMatchObject({
            donatedItems: 0,
            completedDistributions: 0,
        });
        expect(await report(partner, `?to=${dayOffset(-1)}`)).toMatchObject({
            donatedItems: 0,
            completedDistributions: 0,
        });
    });

    it("returns 400, 401 and 403", async () => {
        const partner = await seedPartner();
        expect((await call("GET", "/csr/report")).status).toBe(401);
        const recipient = await seedActor("verifiedRecipient");
        expect((await call("GET", "/csr/report", { token: recipient.token })).status).toBe(403);
        for (const query of [
            "?from=2026-13-01",
            "?to=yesterday",
            "?from=2026-06-02&to=2026-06-01",
        ]) {
            expect(
                (await call("GET", `/csr/report${query}`, { token: partner.token })).status,
            ).toBe(400);
        }
    });
});

describe("GET /csr/report/export", () => {
    it("renders the same aggregates as a PDF", async () => {
        const partner = await seedPartner();
        const recipient = await seedActor("verifiedRecipient");
        await claimAndComplete(partner, recipient, 2);

        const response = await call("GET", "/csr/report/export", { token: partner.token });
        expect(response.status).toBe(200);
        expect(response.headers.get("Content-Type")).toBe("application/pdf");
        expect(response.headers.get("Content-Disposition")).toContain("csr-report.pdf");
        const bytes = new Uint8Array(await response.arrayBuffer());
        expect(new TextDecoder().decode(bytes.slice(0, 5))).toBe("%PDF-");
        expect(bytes.byteLength).toBeGreaterThan(500);
    });

    it("returns 400, 401 and 403", async () => {
        expect((await call("GET", "/csr/report/export")).status).toBe(401);
        const volunteer = await seedActor("volunteer");
        expect((await call("GET", "/csr/report/export", { token: volunteer.token })).status).toBe(
            403,
        );
        const partner = await seedPartner();
        expect(
            (await call("GET", "/csr/report/export?from=nope", { token: partner.token })).status,
        ).toBe(400);
    });
});
