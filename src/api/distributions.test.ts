import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { distribution } from "@/db/schemas/distribution";
import {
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

type DistributionJson = {
    id: string;
    listingId: string;
    partnerId: string;
    recipientId: string;
    volunteerId: string | null;
    qty: number;
    status: string;
    acceptedAt: string | null;
    pickedUpAt: string | null;
    deliveredAt: string | null;
    createdAt: string;
};

type Page = { items: DistributionJson[]; total: number; page: number; limit: number };

const donationListing = { channel: "donation", promoFormat: null, discountedPrice: null };

async function readDistributionRow(id: string) {
    const [row] = await testDb().select().from(distribution).where(eq(distribution.id, id));
    return row;
}

async function seedOpenDistribution(qty = 1) {
    const partner = await seedPartner();
    const recipient = await seedActor("verifiedRecipient");
    const volunteer = await seedActor("volunteer");
    const listingId = await seedListing(partner.userId, donationListing);
    const response = await call("POST", "/distributions", {
        token: partner.token,
        body: { listingId, recipientId: recipient.userId, qty },
    });
    expect(response.status).toBe(201);
    return {
        partner,
        recipient,
        volunteer,
        listingId,
        opened: await response.json<DistributionJson>(),
    };
}

describe("POST /distributions", () => {
    it("opens a distribution, holding stock and auditing", async () => {
        const { partner, recipient, listingId, opened } = await seedOpenDistribution(2);
        expect(opened).toMatchObject({
            listingId,
            partnerId: partner.userId,
            recipientId: recipient.userId,
            qty: 2,
            status: "open",
            volunteerId: null,
        });
        expect(new Date(opened.createdAt).toISOString()).toBe(opened.createdAt);
        expect((await readListingRow(listingId))?.remainingQty).toBe(3);
        expect(
            (await auditFor(opened.id)).map((row) => [row.action, row.resource, row.actorId]),
        ).toEqual([["distribution.create", "distribution", partner.userId]]);
    });

    it("returns 409 on stock out, a discount listing or a non-recipient target", async () => {
        const partner = await seedPartner();
        const recipient = await seedActor("verifiedRecipient");
        const outsider = await seedActor();
        const listingId = await seedListing(partner.userId, donationListing);
        const discountId = await seedListing(partner.userId);

        const tooMany = await call("POST", "/distributions", {
            token: partner.token,
            body: { listingId, recipientId: recipient.userId, qty: 99 },
        });
        expect(tooMany.status).toBe(409);
        expect((await readListingRow(listingId))?.remainingQty).toBe(5);

        expect(
            (
                await call("POST", "/distributions", {
                    token: partner.token,
                    body: { listingId: discountId, recipientId: recipient.userId, qty: 1 },
                })
            ).status,
        ).toBe(409);
        expect(
            (
                await call("POST", "/distributions", {
                    token: partner.token,
                    body: { listingId, recipientId: outsider.userId, qty: 1 },
                })
            ).status,
        ).toBe(409);
        expect(await auditBy(partner.userId)).toEqual([]);
    });

    it("returns 400, 401, 403 and 404 on bad callers and targets", async () => {
        const partner = await seedPartner();
        const other = await seedPartner();
        const recipient = await seedActor("verifiedRecipient");
        const listingId = await seedListing(partner.userId, donationListing);

        expect((await call("POST", "/distributions", { body: {} })).status).toBe(401);
        expect(
            (
                await call("POST", "/distributions", {
                    token: recipient.token,
                    body: { listingId, recipientId: recipient.userId, qty: 1 },
                })
            ).status,
        ).toBe(403);
        expect(
            (
                await call("POST", "/distributions", {
                    token: partner.token,
                    body: { listingId, recipientId: recipient.userId, qty: 0 },
                })
            ).status,
        ).toBe(400);
        expect(
            (
                await call("POST", "/distributions", {
                    token: partner.token,
                    body: { listingId: "missing", recipientId: recipient.userId },
                })
            ).status,
        ).toBe(404);
        expect(
            (
                await call("POST", "/distributions", {
                    token: other.token,
                    body: { listingId, recipientId: recipient.userId, qty: 1 },
                })
            ).status,
        ).toBe(403);
    });
});

describe("GET /distributions lists", () => {
    it("returns each viewer's own slice", async () => {
        const { partner, recipient, volunteer, opened } = await seedOpenDistribution();
        await call("POST", `/distributions/${opened.id}/accept`, { token: volunteer.token });

        const own = await call("GET", "/distributions/own", { token: partner.token });
        expect(own.status).toBe(200);
        const ownJson = await own.json<Page>();
        expect(ownJson).toMatchObject({ total: 1, page: 1, limit: 20 });
        expect(ownJson.items[0]?.id).toBe(opened.id);

        const incoming = await call("GET", "/distributions/incoming", { token: recipient.token });
        expect((await incoming.json<Page>()).items.map((item) => item.id)).toEqual([opened.id]);

        const mine = await call("GET", "/distributions/mine", { token: volunteer.token });
        expect((await mine.json<Page>()).items.map((item) => item.id)).toEqual([opened.id]);

        const otherVolunteer = await seedActor("volunteer");
        const empty = await call("GET", "/distributions/mine", { token: otherVolunteer.token });
        expect((await empty.json<Page>()).total).toBe(0);
    });

    it("returns 401, 403 and 400 on bad callers and queries", async () => {
        const { partner, recipient, volunteer } = await seedOpenDistribution();
        expect((await call("GET", "/distributions/own")).status).toBe(401);
        expect((await call("GET", "/distributions/own", { token: volunteer.token })).status).toBe(
            403,
        );
        expect((await call("GET", "/distributions/mine", { token: partner.token })).status).toBe(
            403,
        );
        expect(
            (await call("GET", "/distributions/incoming", { token: volunteer.token })).status,
        ).toBe(403);
        expect(
            (await call("GET", "/distributions/own?limit=0", { token: partner.token })).status,
        ).toBe(400);
        expect(
            (await call("GET", "/distributions/incoming?page=x", { token: recipient.token }))
                .status,
        ).toBe(400);
    });
});

describe("distribution transitions", () => {
    it("walks accept, pickup and deliver with one audit row each", async () => {
        const { volunteer, opened } = await seedOpenDistribution();

        const accepted = await call("POST", `/distributions/${opened.id}/accept`, {
            token: volunteer.token,
        });
        expect(accepted.status).toBe(200);
        const acceptedJson = await accepted.json<DistributionJson>();
        expect(acceptedJson).toMatchObject({ status: "accepted", volunteerId: volunteer.userId });
        expect(acceptedJson.acceptedAt).not.toBeNull();

        const pickedUp = await call("POST", `/distributions/${opened.id}/pickup`, {
            token: volunteer.token,
        });
        expect((await pickedUp.json<DistributionJson>()).status).toBe("pickedup");

        const delivered = await call("POST", `/distributions/${opened.id}/deliver`, {
            token: volunteer.token,
        });
        const deliveredJson = await delivered.json<DistributionJson>();
        expect(deliveredJson.status).toBe("delivered");
        expect(deliveredJson.deliveredAt).not.toBeNull();
        expect((await readDistributionRow(opened.id))?.status).toBe("delivered");
        expect((await auditFor(opened.id)).map((row) => row.action)).toEqual([
            "distribution.create",
            "distribution.accept",
            "distribution.pickup",
            "distribution.deliver",
        ]);
    });

    it("pushes accept, pickup and deliver to the partner and the recipient", async () => {
        const { partner, recipient, volunteer, opened } = await seedOpenDistribution();
        await seedNotificationDevice(partner.userId, "partner-device");
        await seedNotificationDevice(recipient.userId, "recipient-device");
        const sends = stubFcm();

        expect(
            (await call("POST", `/distributions/${opened.id}/accept`, { token: volunteer.token }))
                .status,
        ).toBe(200);
        await vi.waitFor(() => expect(sends).toHaveLength(2));
        expect(sends.map((send) => send.token).sort()).toEqual([
            "partner-device",
            "recipient-device",
        ]);
        expect(sends[0]).toMatchObject({
            title: "Distribusi Diterima",
            data: { type: "distribution.accepted", distributionId: opened.id },
        });

        expect(
            (await call("POST", `/distributions/${opened.id}/pickup`, { token: volunteer.token }))
                .status,
        ).toBe(200);
        await vi.waitFor(() =>
            expect(sends.filter((send) => send.data.type === "distribution.pickedup")).toHaveLength(
                2,
            ),
        );

        expect(
            (await call("POST", `/distributions/${opened.id}/deliver`, { token: volunteer.token }))
                .status,
        ).toBe(200);
        await vi.waitFor(() =>
            expect(
                sends.filter((send) => send.data.type === "distribution.delivered"),
            ).toHaveLength(2),
        );
        expect(sends).toHaveLength(6);
    });

    it("returns 409 on a transition the status does not allow", async () => {
        const { volunteer, opened } = await seedOpenDistribution();
        await call("POST", `/distributions/${opened.id}/accept`, { token: volunteer.token });
        expect(
            (await call("POST", `/distributions/${opened.id}/accept`, { token: volunteer.token }))
                .status,
        ).toBe(409);
        expect(
            (await call("POST", `/distributions/${opened.id}/deliver`, { token: volunteer.token }))
                .status,
        ).toBe(409);
        await call("POST", `/distributions/${opened.id}/pickup`, { token: volunteer.token });
        expect(
            (await call("POST", `/distributions/${opened.id}/pickup`, { token: volunteer.token }))
                .status,
        ).toBe(409);
        expect((await auditFor(opened.id)).map((row) => row.action)).toEqual([
            "distribution.create",
            "distribution.accept",
            "distribution.pickup",
        ]);
    });

    it("returns 403 to a volunteer who is not the assigned one", async () => {
        const { volunteer, opened } = await seedOpenDistribution();
        await call("POST", `/distributions/${opened.id}/accept`, { token: volunteer.token });
        const other = await seedActor("volunteer");
        expect(
            (await call("POST", `/distributions/${opened.id}/pickup`, { token: other.token }))
                .status,
        ).toBe(403);
        expect(
            (await call("POST", `/distributions/${opened.id}/deliver`, { token: other.token }))
                .status,
        ).toBe(403);
    });

    it("returns 401, 403 and 404 on the transition routes", async () => {
        const { partner, opened } = await seedOpenDistribution();
        expect((await call("POST", `/distributions/${opened.id}/accept`)).status).toBe(401);
        expect(
            (await call("POST", `/distributions/${opened.id}/accept`, { token: partner.token }))
                .status,
        ).toBe(403);
        const volunteer = await seedActor("volunteer");
        expect(
            (await call("POST", "/distributions/missing/accept", { token: volunteer.token }))
                .status,
        ).toBe(404);
    });
});

describe("POST /distributions/:id/cancel", () => {
    it("cancels from open and from accepted, restoring stock once", async () => {
        const fromOpen = await seedOpenDistribution(2);
        const cancelled = await call("POST", `/distributions/${fromOpen.opened.id}/cancel`, {
            token: fromOpen.partner.token,
        });
        expect(cancelled.status).toBe(200);
        expect((await cancelled.json<DistributionJson>()).status).toBe("cancelled");
        expect((await readListingRow(fromOpen.listingId))?.remainingQty).toBe(5);
        expect(
            (
                await call("POST", `/distributions/${fromOpen.opened.id}/cancel`, {
                    token: fromOpen.partner.token,
                })
            ).status,
        ).toBe(409);
        expect((await readListingRow(fromOpen.listingId))?.remainingQty).toBe(5);
        expect((await auditFor(fromOpen.opened.id)).map((row) => row.action)).toEqual([
            "distribution.create",
            "distribution.cancel",
        ]);

        const fromAccepted = await seedOpenDistribution(1);
        await call("POST", `/distributions/${fromAccepted.opened.id}/accept`, {
            token: fromAccepted.volunteer.token,
        });
        expect(
            (
                await call("POST", `/distributions/${fromAccepted.opened.id}/cancel`, {
                    token: fromAccepted.partner.token,
                })
            ).status,
        ).toBe(200);
        expect((await readListingRow(fromAccepted.listingId))?.remainingQty).toBe(5);
    });

    it("returns 401, 403 and 404 before cancelling", async () => {
        const { opened, volunteer } = await seedOpenDistribution();
        expect((await call("POST", `/distributions/${opened.id}/cancel`)).status).toBe(401);
        expect(
            (await call("POST", `/distributions/${opened.id}/cancel`, { token: volunteer.token }))
                .status,
        ).toBe(403);
        const otherPartner = await seedPartner();
        expect(
            (
                await call("POST", `/distributions/${opened.id}/cancel`, {
                    token: otherPartner.token,
                })
            ).status,
        ).toBe(403);
        expect(
            (await call("POST", "/distributions/missing/cancel", { token: otherPartner.token }))
                .status,
        ).toBe(404);
    });
});
