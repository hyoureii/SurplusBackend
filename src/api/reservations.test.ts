import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readDonationQuotaForDay, utcDay } from "@/db/queries/donationquota";
import { readPinByReservationId } from "@/db/queries/pin";
import { donationquota } from "@/db/schemas/donationquota";
import { pin as pinTable } from "@/db/schemas/pin";
import { receipt } from "@/db/schemas/receipt";
import { reservation } from "@/db/schemas/reservation";
import { hashPin } from "@/lib/pin";
import {
    HOUR,
    applyMigrations,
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

type ReservationJson = {
    id: string;
    orderCode: string;
    status: string;
    qty: number;
    totalPrice: number;
    pickupBy: string;
    consumerId: string;
    pinAttempts: number;
    receiptId: string | null;
    pin?: string;
    listingImageUrl?: string | null;
};

const donationListing = { channel: "donation", promoFormat: null, discountedPrice: null };

async function reserve(token: string, body: Record<string, unknown>) {
    return call("POST", "/reservations", { token, body });
}

async function readReservationRow(id: string) {
    const [row] = await testDb().select().from(reservation).where(eq(reservation.id, id));
    return row;
}

async function seedDonationClaim(qty = 1) {
    const partner = await seedPartner();
    const recipient = await seedActor("verifiedRecipient");
    const listingId = await seedListing(partner.userId, donationListing);
    const response = await reserve(recipient.token, { listingId, qty });
    const json = await response.json<ReservationJson>();
    return { partner, recipient, listingId, claim: json };
}

describe("POST /reservations", () => {
    it("creates a pending discount order, holding stock and auditing", async () => {
        const partner = await seedPartner();
        const buyer = await seedActor();
        const listingId = await seedListing(partner.userId);
        const response = await reserve(buyer.token, { listingId, qty: 2 });
        expect(response.status).toBe(201);
        const json = await response.json<ReservationJson>();
        expect(json).toMatchObject({ status: "pending", qty: 2, totalPrice: 40000 });
        expect(json.orderCode).toMatch(/^DS-\d{4}$/);
        expect(json.pin).toBeUndefined();
        expect((await readListingRow(listingId))?.remainingQty).toBe(3);
        const audit = await auditFor(json.id);
        expect(audit.map((row) => [row.action, row.actorId])).toEqual([
            ["reservation.create", buyer.userId],
        ]);
    });

    it("auto-confirms a donation claim with a one-time pin and consumes quota", async () => {
        const { recipient, listingId, claim } = await seedDonationClaim(2);
        expect(claim.status).toBe("confirmed");
        expect(claim.orderCode).toMatch(/^DN-\d{4}$/);
        expect(claim.pin).toMatch(/^\d{6}$/);
        expect((await readListingRow(listingId))?.remainingQty).toBe(3);
        const pinRow = await readPinByReservationId(testDb(), claim.id);
        expect(pinRow?.pinHash).toBe(await hashPin("test-pin-secret", claim.pin ?? ""));
        const quota = await readDonationQuotaForDay(testDb(), recipient.userId, utcDay(new Date()));
        expect(quota?.used).toBe(1);
        expect((await auditFor(claim.id)).map((row) => row.action)).toEqual(["reservation.create"]);
    });

    it("pushes a donation claim to the partner with donation copy", async () => {
        const partner = await seedPartner();
        const recipient = await seedActor("verifiedRecipient");
        const listingId = await seedListing(partner.userId, donationListing);
        await seedNotificationDevice(partner.userId, "partner-device");
        const sends = stubFcm();

        expect((await reserve(recipient.token, { listingId, qty: 1 })).status).toBe(201);
        await vi.waitFor(() => expect(sends).toHaveLength(1));
        expect(sends[0]).toMatchObject({
            token: "partner-device",
            title: "Donation claimed",
            body: "A donation from your listing was claimed.",
            data: { type: "reservation.created", listingId },
        });
    });

    it("clamps pickupBy to safeUntil", async () => {
        const partner = await seedPartner();
        const buyer = await seedActor();
        const safeUntil = new Date(Date.now() + 2 * HOUR);
        const listingId = await seedListing(partner.userId, { safeUntil });
        const response = await reserve(buyer.token, {
            listingId,
            qty: 1,
            pickupBy: new Date(Date.now() + 10 * HOUR).toISOString(),
        });
        expect((await response.json<ReservationJson>()).pickupBy).toBe(safeUntil.toISOString());
    });

    it("returns 400 on an invalid body", async () => {
        const buyer = await seedActor();
        expect((await reserve(buyer.token, { listingId: "x", qty: 0 })).status).toBe(400);
        expect(
            (
                await reserve(buyer.token, {
                    listingId: "x",
                    qty: 1,
                    pickupBy: new Date(Date.now() - HOUR).toISOString(),
                })
            ).status,
        ).toBe(400);
    });

    it("returns 401 without a session and 404 on a missing listing", async () => {
        expect((await call("POST", "/reservations", { body: {} })).status).toBe(401);
        const buyer = await seedActor();
        expect((await reserve(buyer.token, { listingId: "missing", qty: 1 })).status).toBe(404);
    });

    it("returns 403 when a plain user claims a donation", async () => {
        const partner = await seedPartner();
        const buyer = await seedActor();
        const listingId = await seedListing(partner.userId, donationListing);
        expect((await reserve(buyer.token, { listingId, qty: 1 })).status).toBe(403);
        expect((await readListingRow(listingId))?.remainingQty).toBe(5);
    });

    it("returns 409 on stock out with no side effects", async () => {
        const partner = await seedPartner();
        const buyer = await seedActor();
        const listingId = await seedListing(partner.userId, { remainingQty: 1 });
        expect((await reserve(buyer.token, { listingId, qty: 2 })).status).toBe(409);
        expect((await readListingRow(listingId))?.remainingQty).toBe(1);
        const closed = await seedListing(partner.userId, { status: "closed" });
        expect((await reserve(buyer.token, { listingId: closed, qty: 1 })).status).toBe(409);
    });

    it("returns 409 when the daily quota is exhausted", async () => {
        const partner = await seedPartner();
        const recipient = await seedActor("verifiedRecipient");
        const listingId = await seedListing(partner.userId, donationListing);
        const now = new Date();
        await testDb()
            .insert(donationquota)
            .values({
                id: crypto.randomUUID(),
                userId: recipient.userId,
                day: utcDay(now),
                used: 30,
                createdAt: now,
                updatedAt: now,
            });
        expect((await reserve(recipient.token, { listingId, qty: 1 })).status).toBe(409);
        expect((await readListingRow(listingId))?.remainingQty).toBe(5);
    });
});

describe("reservation reads", () => {
    it("lists own and partner reservations and reads one for either party", async () => {
        const partner = await seedPartner();
        const buyer = await seedActor();
        const outsider = await seedActor();
        const listingId = await seedListing(partner.userId);
        const created = await (
            await reserve(buyer.token, { listingId, qty: 1 })
        ).json<ReservationJson>();

        const mine = await call("GET", "/reservations", { token: buyer.token });
        expect(mine.status).toBe(200);
        const mineJson = await mine.json<{ items: ReservationJson[]; total: number }>();
        expect(mineJson.total).toBe(1);
        expect(mineJson.items[0]?.listingImageUrl).toBe(
            "https://storage.example.com/listings/img.jpg",
        );

        const incoming = await call("GET", "/reservations/partner", { token: partner.token });
        expect((await incoming.json<{ total: number }>()).total).toBe(1);
        expect((await call("GET", "/reservations/partner", { token: buyer.token })).status).toBe(
            403,
        );

        for (const actor of [buyer, partner]) {
            const one = await call("GET", `/reservations/${created.id}`, { token: actor.token });
            expect(one.status).toBe(200);
        }
        expect(
            (await call("GET", `/reservations/${created.id}`, { token: outsider.token })).status,
        ).toBe(404);
        expect((await call("GET", "/reservations/missing", { token: buyer.token })).status).toBe(
            404,
        );
    });

    it("lazily expires a confirmed reservation past pickupBy on read", async () => {
        const { recipient, listingId, claim } = await seedDonationClaim(2);
        await testDb()
            .update(reservation)
            .set({ pickupBy: new Date(Date.now() - HOUR) })
            .where(eq(reservation.id, claim.id));
        const response = await call("GET", `/reservations/${claim.id}`, {
            token: recipient.token,
        });
        expect((await response.json<ReservationJson>()).status).toBe("expired");
        expect((await readListingRow(listingId))?.remainingQty).toBe(5);
        expect(await readPinByReservationId(testDb(), claim.id)).toBeNull();
    });
});

describe("POST /reservations/:id/cancel", () => {
    it("lets the consumer cancel a donation claim, restoring stock and quota", async () => {
        const { recipient, listingId, claim } = await seedDonationClaim(2);
        const response = await call("POST", `/reservations/${claim.id}/cancel`, {
            token: recipient.token,
        });
        expect(response.status).toBe(200);
        expect((await response.json<ReservationJson>()).status).toBe("cancelled");
        expect((await readListingRow(listingId))?.remainingQty).toBe(5);
        const quota = await readDonationQuotaForDay(testDb(), recipient.userId, utcDay(new Date()));
        expect(quota?.used).toBe(0);
        expect(await readPinByReservationId(testDb(), claim.id)).toBeNull();
        expect((await auditFor(claim.id)).map((row) => row.action).sort()).toEqual([
            "reservation.cancel",
            "reservation.create",
        ]);

        const again = await call("POST", `/reservations/${claim.id}/cancel`, {
            token: recipient.token,
        });
        expect(again.status).toBe(409);
        expect(await auditFor(claim.id)).toHaveLength(2);
    });

    it("lets the owning partner cancel and forbids outsiders", async () => {
        const partner = await seedPartner();
        const buyer = await seedActor();
        const outsider = await seedActor();
        const listingId = await seedListing(partner.userId);
        const created = await (
            await reserve(buyer.token, { listingId, qty: 1 })
        ).json<ReservationJson>();
        expect(
            (await call("POST", `/reservations/${created.id}/cancel`, { token: outsider.token }))
                .status,
        ).toBe(403);
        expect(
            (await call("POST", `/reservations/${created.id}/cancel`, { token: partner.token }))
                .status,
        ).toBe(200);
        expect((await readListingRow(listingId))?.remainingQty).toBe(5);
        expect(
            (await call("POST", "/reservations/missing/cancel", { token: partner.token })).status,
        ).toBe(404);
    });
});

describe("POST /reservations/:id/pin", () => {
    it("rotates the pin for the consumer on a confirmed reservation", async () => {
        const { recipient, claim } = await seedDonationClaim();
        const response = await call("POST", `/reservations/${claim.id}/pin`, {
            token: recipient.token,
        });
        expect(response.status).toBe(200);
        const { pin } = await response.json<{ pin: string }>();
        expect(pin).toMatch(/^\d{6}$/);
        const row = await readPinByReservationId(testDb(), claim.id);
        expect(row?.pinHash).toBe(await hashPin("test-pin-secret", pin));
        expect((await auditFor(claim.id)).map((entry) => entry.action).sort()).toEqual([
            "reservation.create",
            "reservation.pin",
        ]);
    });

    it("returns 403 for a non-consumer, 409 when not confirmed, 423 when locked", async () => {
        const { partner, recipient, claim } = await seedDonationClaim();
        expect(
            (await call("POST", `/reservations/${claim.id}/pin`, { token: partner.token })).status,
        ).toBe(403);

        await testDb()
            .update(pinTable)
            .set({ locked: true })
            .where(eq(pinTable.reservationId, claim.id));
        expect(
            (await call("POST", `/reservations/${claim.id}/pin`, { token: recipient.token }))
                .status,
        ).toBe(423);

        const buyer = await seedActor();
        const listingId = await seedListing(partner.userId);
        const pending = await (
            await reserve(buyer.token, { listingId, qty: 1 })
        ).json<ReservationJson>();
        expect(
            (await call("POST", `/reservations/${pending.id}/pin`, { token: buyer.token })).status,
        ).toBe(409);
    });
});

describe("POST /reservations/:id/validate", () => {
    it("completes on the correct pin, issuing a receipt and clearing the pin", async () => {
        const { partner, claim } = await seedDonationClaim();
        const response = await call("POST", `/reservations/${claim.id}/validate`, {
            token: partner.token,
            body: { pin: claim.pin },
        });
        expect(response.status).toBe(200);
        const json = await response.json<ReservationJson>();
        expect(json.status).toBe("completed");
        expect(json.receiptId).not.toBeNull();
        const [issued] = await testDb()
            .select()
            .from(receipt)
            .where(eq(receipt.reservationId, claim.id));
        expect(issued?.orderCode).toBe(claim.orderCode);
        expect(await readPinByReservationId(testDb(), claim.id)).toBeNull();

        const again = await call("POST", `/reservations/${claim.id}/validate`, {
            token: partner.token,
            body: { pin: claim.pin },
        });
        expect(again.status).toBe(409);
    });

    it("counts wrong pins with 409, locks at the cap with 423, and stays locked", async () => {
        const { partner, claim } = await seedDonationClaim();
        const wrong = claim.pin === "000000" ? "111111" : "000000";
        for (let attempt = 1; attempt <= 4; attempt += 1) {
            const response = await call("POST", `/reservations/${claim.id}/validate`, {
                token: partner.token,
                body: { pin: wrong },
            });
            expect(response.status).toBe(409);
            expect((await response.json<{ attempts: number }>()).attempts).toBe(attempt);
        }
        const fifth = await call("POST", `/reservations/${claim.id}/validate`, {
            token: partner.token,
            body: { pin: wrong },
        });
        expect(fifth.status).toBe(423);
        const correct = await call("POST", `/reservations/${claim.id}/validate`, {
            token: partner.token,
            body: { pin: claim.pin },
        });
        expect(correct.status).toBe(423);
        expect((await readReservationRow(claim.id))?.status).toBe("confirmed");
        expect((await readPinByReservationId(testDb(), claim.id))?.locked).toBe(true);
        expect(await auditFor(claim.id)).toHaveLength(6);
    });

    it("returns 400 on a bad body, 403 for a non-owner, 409 when not confirmed", async () => {
        const { recipient, claim } = await seedDonationClaim();
        const other = await seedPartner();
        expect(
            (
                await call("POST", `/reservations/${claim.id}/validate`, {
                    token: other.token,
                    body: { pin: "12" },
                })
            ).status,
        ).toBe(400);
        expect(
            (
                await call("POST", `/reservations/${claim.id}/validate`, {
                    token: other.token,
                    body: { pin: claim.pin },
                })
            ).status,
        ).toBe(403);
        expect(
            (
                await call("POST", `/reservations/${claim.id}/validate`, {
                    token: recipient.token,
                    body: { pin: claim.pin },
                })
            ).status,
        ).toBe(403);

        const partner = await seedPartner();
        const buyer = await seedActor();
        const listingId = await seedListing(partner.userId);
        const pending = await (
            await reserve(buyer.token, { listingId, qty: 1 })
        ).json<ReservationJson>();
        expect(
            (
                await call("POST", `/reservations/${pending.id}/validate`, {
                    token: partner.token,
                    body: { pin: "123456" },
                })
            ).status,
        ).toBe(409);
    });

    it("returns 409 on a confirmed claim that expired past pickupBy", async () => {
        const { partner, claim } = await seedDonationClaim();
        await testDb()
            .update(reservation)
            .set({ pickupBy: new Date(Date.now() - HOUR) })
            .where(eq(reservation.id, claim.id));
        const response = await call("POST", `/reservations/${claim.id}/validate`, {
            token: partner.token,
            body: { pin: claim.pin },
        });
        expect(response.status).toBe(409);
        expect((await readReservationRow(claim.id))?.status).toBe("expired");
    });
});

describe("POST /reservations/:id/unlock", () => {
    it("lets an admin reset attempts and unlock the pin", async () => {
        const { partner, claim } = await seedDonationClaim();
        const admin = await seedActor("admin");
        await testDb()
            .update(reservation)
            .set({ pinAttempts: 5 })
            .where(eq(reservation.id, claim.id));
        await testDb()
            .update(pinTable)
            .set({ locked: true })
            .where(eq(pinTable.reservationId, claim.id));

        expect(
            (await call("POST", `/reservations/${claim.id}/unlock`, { token: partner.token }))
                .status,
        ).toBe(403);
        const response = await call("POST", `/reservations/${claim.id}/unlock`, {
            token: admin.token,
        });
        expect(response.status).toBe(200);
        expect((await response.json<ReservationJson>()).pinAttempts).toBe(0);
        expect((await readPinByReservationId(testDb(), claim.id))?.locked).toBe(false);
        const audit = await auditFor(claim.id);
        expect(audit.filter((row) => row.action === "reservation.unlock")).toHaveLength(1);
        expect(
            (await call("POST", "/reservations/missing/unlock", { token: admin.token })).status,
        ).toBe(404);
    });
});
