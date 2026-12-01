import { env } from "cloudflare:test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseEnv } from "@/lib/env";
import { XENDIT_SESSIONS_URL, XenditError, createPaymentSession } from "./xendit";

const parsed = parseEnv(env);

afterEach(() => {
    vi.unstubAllGlobals();
});

describe("createPaymentSession", () => {
    it("posts a PAY payment link session and parses the response", async () => {
        const fetchMock = vi.fn(async () =>
            Response.json(
                {
                    payment_session_id: "ps-123",
                    payment_link_url: "https://xen.to/abc",
                    expires_at: "2026-06-01T10:30:00Z",
                    status: "ACTIVE",
                },
                { status: 201 },
            ),
        );
        vi.stubGlobal("fetch", fetchMock);

        const session = await createPaymentSession(parsed, {
            referenceId: "DS-0001",
            reservationId: "res-1",
            amount: 20000,
        });
        expect(session).toEqual({
            sessionId: "ps-123",
            paymentUrl: "https://xen.to/abc",
            expiresAt: new Date("2026-06-01T10:30:00Z"),
        });

        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe(XENDIT_SESSIONS_URL);
        expect(new Headers(init.headers).get("authorization")).toBe(
            `Basic ${btoa("xnd_development_test:")}`,
        );
        expect(JSON.parse(init.body as string)).toEqual({
            reference_id: "DS-0001",
            session_type: "PAY",
            mode: "PAYMENT_LINK",
            capture_method: "AUTOMATIC",
            currency: "IDR",
            country: "ID",
            amount: 20000,
            success_return_url: "https://app.example.com/payments/success?reservationId=res-1",
            cancel_return_url: "https://app.example.com/payments/cancel?reservationId=res-1",
        });
    });

    it("throws XenditError on a non-2xx or malformed response", async () => {
        vi.stubGlobal("fetch", async () => Response.json({ error_code: "X" }, { status: 400 }));
        await expect(
            createPaymentSession(parsed, { referenceId: "r", reservationId: "res-1", amount: 1 }),
        ).rejects.toBeInstanceOf(XenditError);

        vi.stubGlobal("fetch", async () => Response.json({ payment_session_id: "ps" }));
        await expect(
            createPaymentSession(parsed, { referenceId: "r", reservationId: "res-1", amount: 1 }),
        ).rejects.toBeInstanceOf(XenditError);
    });
});
