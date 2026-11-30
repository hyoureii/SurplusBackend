import { z } from "zod";
import type { Env } from "@/lib/env";

export const XENDIT_SESSIONS_URL = "https://api.xendit.co/sessions";

export type PaymentSessionRequest = {
    referenceId: string;
    amount: number;
};

export type PaymentSession = {
    sessionId: string;
    paymentUrl: string;
    expiresAt: Date;
};

const sessionResponseSchema = z.object({
    payment_session_id: z.string().min(1),
    payment_link_url: z.url(),
    expires_at: z.iso.datetime({ offset: true }),
});

export class XenditError extends Error {
    constructor(
        message: string,
        readonly status: number,
    ) {
        super(message);
    }
}

function basicAuth(secretKey: string): string {
    return `Basic ${btoa(`${secretKey}:`)}`;
}

export async function createPaymentSession(
    env: Env,
    request: PaymentSessionRequest,
): Promise<PaymentSession> {
    const body: Record<string, unknown> = {
        reference_id: request.referenceId,
        session_type: "PAY",
        mode: "PAYMENT_LINK",
        currency: "IDR",
        country: "ID",
        amount: request.amount,
    };
    if (env.PAYMENT_RETURN_URL_BASE) {
        const base = env.PAYMENT_RETURN_URL_BASE.replace(/\/+$/, "");
        body.success_return_url = `${base}/success`;
        body.cancel_return_url = `${base}/cancel`;
    }
    const response = await fetch(XENDIT_SESSIONS_URL, {
        method: "POST",
        headers: {
            authorization: basicAuth(env.XENDIT_SECRET_KEY),
            "content-type": "application/json",
        },
        body: JSON.stringify(body),
    });
    if (!response.ok) {
        throw new XenditError("Xendit session creation failed", response.status);
    }
    const parsed = sessionResponseSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) {
        throw new XenditError("Unexpected Xendit session response", response.status);
    }
    return {
        sessionId: parsed.data.payment_session_id,
        paymentUrl: parsed.data.payment_link_url,
        expiresAt: new Date(parsed.data.expires_at),
    };
}

export const paymentSessionWebhookSchema = z.discriminatedUnion("event", [
    z.object({
        event: z.literal("payment_session.completed"),
        data: z.object({
            payment_session_id: z.string().min(1),
            reference_id: z.string().min(1),
            amount: z.number(),
            payment_id: z.string().min(1),
        }),
    }),
    z.object({
        event: z.literal("payment_session.expired"),
        data: z.object({
            payment_session_id: z.string().min(1),
            reference_id: z.string().min(1),
            amount: z.number(),
        }),
    }),
]);

export type PaymentSessionWebhook = z.infer<typeof paymentSessionWebhookSchema>;
