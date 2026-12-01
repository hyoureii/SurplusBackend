import { env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readPaymentByReservation } from "@/db/queries/payment";
import { readPinByReservationId } from "@/db/queries/pin";
import { notificationdevice } from "@/db/schemas/notificationdevice";
import { reservation } from "@/db/schemas/reservation";
import { parseEnv } from "@/lib/env";
import { FCM_TOKEN_URL, fcmSendUrl } from "@/lib/push";
import { XENDIT_SESSIONS_URL } from "@/lib/xendit";
import {
    applyMigrations,
    auditFor,
    call,
    readListingRow,
    seedActor,
    seedListing,
    seedPartner,
    testDb,
} from "./testing";

beforeAll(applyMigrations);

afterEach(() => {
    vi.unstubAllGlobals();
});

type ReservationJson = { id: string; orderCode: string; totalPrice: number; status: string };

const realFetch = globalThis.fetch;

function stubXendit(sessionId: string, status = 201) {
    const calls: unknown[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url !== XENDIT_SESSIONS_URL) {
            return realFetch(input, init);
        }
        calls.push(JSON.parse(String(init?.body)));
        if (status >= 400) {
            return Response.json({ error_code: "API_VALIDATION_ERROR" }, { status });
        }
        return Response.json(
            {
                payment_session_id: sessionId,
                payment_link_url: `https://xen.to/${sessionId}`,
                expires_at: "2026-12-01T10:30:00Z",
                status: "ACTIVE",
            },
            { status },
        );
    });
    return calls;
}

async function seedPendingOrder(qty = 2) {
    const partner = await seedPartner();
    const buyer = await seedActor();
    const listingId = await seedListing(partner.userId);
    const response = await call("POST", "/reservations", {
        token: buyer.token,
        body: { listingId, qty },
    });
    const order = await response.json<ReservationJson>();
    return { partner, buyer, listingId, order };
}

async function pay(token: string, id: string) {
    return call("POST", `/reservations/${id}/pay`, { token });
}

function webhook(body: unknown, token = "test-webhook-token") {
    return call("POST", "/payments/webhook", {
        body,
        headers: { "x-callback-token": token },
    });
}

function completedEvent(sessionId: string, order: ReservationJson, amount = order.totalPrice) {
    return {
        event: "payment_session.completed",
        business_id: "biz",
        created: "2026-12-01T10:05:00Z",
        data: {
            payment_session_id: sessionId,
            reference_id: order.orderCode,
            amount,
            currency: "IDR",
            status: "COMPLETED",
            payment_id: "py-123",
            payment_request_id: "pr-123",
        },
    };
}

function expiredEvent(sessionId: string, order: ReservationJson) {
    return {
        event: "payment_session.expired",
        business_id: "biz",
        created: "2026-12-01T10:35:00Z",
        data: {
            payment_session_id: sessionId,
            reference_id: order.orderCode,
            amount: order.totalPrice,
            currency: "IDR",
            status: "EXPIRED",
        },
    };
}

async function readReservationRow(id: string) {
    const [row] = await testDb().select().from(reservation).where(eq(reservation.id, id));
    return row;
}

async function paidOrder() {
    const seeded = await seedPendingOrder();
    const sessionId = `ps-${crypto.randomUUID()}`;
    stubXendit(sessionId);
    await pay(seeded.buyer.token, seeded.order.id);
    return { ...seeded, sessionId };
}

type FcmRequestBody = {
    message: {
        token: string;
        notification: { title: string; body: string };
        data: Record<string, string>;
    };
};

function stubPaymentAndPush(sessionId: string, fcmResponse: () => Response) {
    const parsed = parseEnv(env);
    const pushes: FcmRequestBody[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url === XENDIT_SESSIONS_URL) {
            return Response.json({
                payment_session_id: sessionId,
                payment_link_url: `https://xen.to/${sessionId}`,
                expires_at: "2026-12-01T10:30:00Z",
            });
        }
        if (url === FCM_TOKEN_URL) {
            return Response.json({ access_token: "access-token", expires_in: 3600 });
        }
        if (url === fcmSendUrl(parsed)) {
            pushes.push(JSON.parse(String(init?.body)) as FcmRequestBody);
            return fcmResponse();
        }
        return realFetch(input, init);
    });
    return pushes;
}

async function seedBuyerDevice(userId: string) {
    await testDb().insert(notificationdevice).values({
        id: crypto.randomUUID(),
        userId,
        token: "buyer-device",
        platform: "android",
        createdAt: new Date(),
    });
}

async function readBuyerDevice() {
    const [row] = await testDb()
        .select()
        .from(notificationdevice)
        .where(eq(notificationdevice.token, "buyer-device"));
    return row;
}

describe("POST /reservations/:id/pay", () => {
    it("creates a Xendit session and stores one payment row", async () => {
        const { buyer, order } = await seedPendingOrder();
        const sessionId = `ps-${crypto.randomUUID()}`;
        const calls = stubXendit(sessionId);
        const response = await pay(buyer.token, order.id);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({
            paymentUrl: `https://xen.to/${sessionId}`,
            expiresAt: "2026-12-01T10:30:00.000Z",
        });
        expect(calls[0]).toMatchObject({
            reference_id: order.orderCode,
            amount: 40000,
            session_type: "PAY",
            mode: "PAYMENT_LINK",
            capture_method: "AUTOMATIC",
            success_return_url: `https://app.example.com/payments/success?reservationId=${order.id}`,
            cancel_return_url: `https://app.example.com/payments/cancel?reservationId=${order.id}`,
        });
        const payment = await readPaymentByReservation(testDb(), order.id);
        expect(payment).toMatchObject({
            xenditSessionId: sessionId,
            grossAmount: 40000,
            status: "pending",
        });
        expect((await readReservationRow(order.id))?.paymentId).toBe(payment?.id);
        expect((await auditFor(order.id)).map((row) => row.action).sort()).toEqual([
            "payment.create",
            "reservation.create",
        ]);
    });

    it("overwrites the payment row on a retry", async () => {
        const { buyer, order } = await seedPendingOrder();
        stubXendit("ps-first-" + order.id);
        await pay(buyer.token, order.id);
        const first = await readPaymentByReservation(testDb(), order.id);
        stubXendit("ps-second-" + order.id);
        expect((await pay(buyer.token, order.id)).status).toBe(200);
        const second = await readPaymentByReservation(testDb(), order.id);
        expect(second?.id).toBe(first?.id);
        expect(second?.xenditSessionId).toBe("ps-second-" + order.id);
    });

    it("returns 403 for a non-consumer, 404 when missing, 409 when not pending", async () => {
        const { partner, buyer, order } = await seedPendingOrder();
        stubXendit(`ps-${crypto.randomUUID()}`);
        expect((await pay(partner.token, order.id)).status).toBe(403);
        expect((await pay(buyer.token, "missing")).status).toBe(404);

        await call("POST", `/reservations/${order.id}/cancel`, { token: buyer.token });
        expect((await pay(buyer.token, order.id)).status).toBe(409);
        expect(await readPaymentByReservation(testDb(), order.id)).toBeNull();
    });

    it("returns 409 on a donation claim", async () => {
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
                body: { listingId, qty: 1 },
            })
        ).json<ReservationJson>();
        stubXendit(`ps-${crypto.randomUUID()}`);
        expect((await pay(recipient.token, claim.id)).status).toBe(409);
    });

    it("returns 502 when Xendit rejects the session and writes nothing", async () => {
        const { buyer, order } = await seedPendingOrder();
        stubXendit("unused", 400);
        expect((await pay(buyer.token, order.id)).status).toBe(502);
        expect(await readPaymentByReservation(testDb(), order.id)).toBeNull();
    });
});

describe("POST /payments/webhook", () => {
    it("confirms the reservation on a completed event, once", async () => {
        const { order, sessionId, buyer } = await paidOrder();
        const response = await webhook(completedEvent(sessionId, order));
        expect(response.status).toBe(200);
        const row = await readReservationRow(order.id);
        expect(row?.status).toBe("confirmed");
        const pin = await readPinByReservationId(testDb(), order.id);
        expect(pin?.id).toBe(row?.pinId);
        const payment = await readPaymentByReservation(testDb(), order.id);
        expect(payment).toMatchObject({ status: "completed", xenditPaymentId: "py-123" });
        const completeRows = (await auditFor(order.id)).filter(
            (entry) => entry.action === "payment.complete",
        );
        expect(completeRows).toHaveLength(1);
        expect(completeRows[0]?.actorId).toBe(buyer.userId);
        expect(JSON.parse(completeRows[0]?.metadata ?? "{}")).toEqual({ source: "xendit" });

        const duplicate = await webhook(completedEvent(sessionId, order));
        expect(duplicate.status).toBe(200);
        expect((await readPinByReservationId(testDb(), order.id))?.id).toBe(pin?.id);
        expect(
            (await auditFor(order.id)).filter((entry) => entry.action === "payment.complete"),
        ).toHaveLength(1);

        const late = await webhook(expiredEvent(sessionId, order));
        expect(late.status).toBe(200);
        expect((await readReservationRow(order.id))?.status).toBe("confirmed");

        const pinResponse = await call("POST", `/reservations/${order.id}/pin`, {
            token: buyer.token,
        });
        expect(pinResponse.status).toBe(200);
    });

    it("expires the reservation and restores stock on an expired event", async () => {
        const { order, sessionId, listingId } = await paidOrder();
        expect((await readListingRow(listingId))?.remainingQty).toBe(3);
        const response = await webhook(expiredEvent(sessionId, order));
        expect(response.status).toBe(200);
        expect((await readReservationRow(order.id))?.status).toBe("expired");
        expect((await readListingRow(listingId))?.remainingQty).toBe(5);
        expect((await readPaymentByReservation(testDb(), order.id))?.status).toBe("expired");
        expect(
            (await auditFor(order.id)).filter((entry) => entry.action === "payment.expire"),
        ).toHaveLength(1);

        expect((await webhook(expiredEvent(sessionId, order))).status).toBe(200);
        expect((await readListingRow(listingId))?.remainingQty).toBe(5);
        expect(
            (await auditFor(order.id)).filter((entry) => entry.action === "payment.expire"),
        ).toHaveLength(1);
    });

    it("ignores an amount mismatch", async () => {
        const { order, sessionId } = await paidOrder();
        const response = await webhook(completedEvent(sessionId, order, 1));
        expect(response.status).toBe(200);
        expect((await readReservationRow(order.id))?.status).toBe("pending");
        expect((await readPaymentByReservation(testDb(), order.id))?.status).toBe("pending");
        expect(await readPinByReservationId(testDb(), order.id)).toBeNull();
    });

    it("ignores an event for a superseded session", async () => {
        const { order, buyer } = await paidOrder();
        stubXendit(`ps-new-${order.id}`);
        await pay(buyer.token, order.id);
        expect((await webhook(completedEvent("ps-old", order))).status).toBe(200);
        expect((await readReservationRow(order.id))?.status).toBe("pending");
    });

    it("returns 403 on a bad callback token without touching state", async () => {
        const { order, sessionId } = await paidOrder();
        expect((await webhook(completedEvent(sessionId, order), "wrong")).status).toBe(403);
        expect(
            (
                await call("POST", "/payments/webhook", {
                    body: completedEvent(sessionId, order),
                })
            ).status,
        ).toBe(403);
        expect((await readReservationRow(order.id))?.status).toBe("pending");
    });

    it("returns 400 on an unparseable body and needs no session", async () => {
        expect((await webhook({ event: "payment_session.completed" })).status).toBe(400);
        const response = await call("POST", "/payments/webhook", {
            headers: { "x-callback-token": "test-webhook-token", "content-type": "text/plain" },
        });
        expect(response.status).toBe(400);
    });

    it("pushes a payment confirmation once, skipping duplicate webhooks", async () => {
        const { buyer, order } = await seedPendingOrder();
        const sessionId = `ps-${crypto.randomUUID()}`;
        const pushes = stubPaymentAndPush(sessionId, () =>
            Response.json({ name: "projects/test-project/messages/1" }),
        );
        await seedBuyerDevice(buyer.userId);

        await pay(buyer.token, order.id);
        expect((await webhook(completedEvent(sessionId, order))).status).toBe(200);

        await vi.waitFor(() => expect(pushes).toHaveLength(1));
        expect(pushes[0]?.message).toMatchObject({
            token: "buyer-device",
            notification: { title: "Pembayaran Terkonfirmasi" },
            data: { type: "payment.confirmed", reservationId: order.id },
        });

        expect((await webhook(completedEvent(sessionId, order))).status).toBe(200);
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(pushes).toHaveLength(1);
    });

    it("soft deletes an unregistered device after a pushed confirmation", async () => {
        const { buyer, order } = await seedPendingOrder();
        const sessionId = `ps-${crypto.randomUUID()}`;
        stubPaymentAndPush(sessionId, () =>
            Response.json(
                {
                    error: {
                        code: 404,
                        message: "Requested entity was not found.",
                        status: "NOT_FOUND",
                        details: [
                            {
                                "@type": "type.googleapis.com/google.firebase.fcm.v1.FcmError",
                                errorCode: "UNREGISTERED",
                            },
                        ],
                    },
                },
                { status: 404 },
            ),
        );
        await seedBuyerDevice(buyer.userId);

        await pay(buyer.token, order.id);
        expect((await webhook(completedEvent(sessionId, order))).status).toBe(200);

        await vi.waitFor(async () => {
            expect((await readBuyerDevice())?.deletedAt).toBeInstanceOf(Date);
        });
    });

    it("acknowledges an unknown reference with 200", async () => {
        const response = await webhook(
            completedEvent("ps-x", {
                id: "x",
                orderCode: "DS-9999",
                totalPrice: 1,
                status: "pending",
            }),
        );
        expect(response.status).toBe(200);
    });
});
