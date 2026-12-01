import { z } from "zod";
import type { Database } from "@/db/db";
import {
    listMyNotificationDevices,
    softDeleteNotificationDeviceByToken,
} from "@/db/queries/notificationdevice";
import { readMyNotificationPreference } from "@/db/queries/notificationpreference";
import type { Env } from "@/lib/env";

export type PushEvent =
    | { type: "payment.confirmed"; reservationId: string }
    | {
          type: "reservation.created";
          reservationId: string;
          listingId: string;
          channel: "discount" | "donation";
      }
    | { type: "reservation.cancelled"; reservationId: string }
    | { type: "reservation.completed"; reservationId: string }
    | { type: "distribution.created"; distributionId: string }
    | { type: "distribution.accepted"; distributionId: string }
    | { type: "distribution.pickedup"; distributionId: string }
    | { type: "distribution.delivered"; distributionId: string }
    | { type: "kyc.approved"; kycId: string }
    | { type: "kyc.rejected"; kycId: string }
    | { type: "listing.created"; listingId: string };

export type PushMessage = { title: string; body: string; data: Record<string, string> };

export type PushResult = "sent" | "unregistered" | "failed";

export const FCM_TOKEN_URL = "https://oauth2.googleapis.com/token";

const FCM_SEND_URL_BASE = "https://fcm.googleapis.com/v1/projects/";

const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";

const TOKEN_MARGIN_MS = 5 * 60 * 1000;

const eventCopy: Record<PushEvent["type"], { title: string; body: string }> = {
    "payment.confirmed": {
        title: "Payment confirmed",
        body: "Your order is confirmed. Open the order to show your pickup pin.",
    },
    "reservation.created": {
        title: "New order",
        body: "A new order was placed on one of your listings.",
    },
    "reservation.cancelled": {
        title: "Reservation cancelled",
        body: "A reservation was cancelled.",
    },
    "reservation.completed": {
        title: "Order completed",
        body: "Pickup pin validated. Enjoy your food.",
    },
    "distribution.created": {
        title: "New delivery",
        body: "A donation delivery was arranged for you.",
    },
    "distribution.accepted": {
        title: "Delivery accepted",
        body: "A volunteer accepted the delivery.",
    },
    "distribution.pickedup": {
        title: "Food picked up",
        body: "The volunteer picked up the donation.",
    },
    "distribution.delivered": {
        title: "Delivery completed",
        body: "The donation was delivered. Thank you for sharing.",
    },
    "kyc.approved": {
        title: "Verification approved",
        body: "Your verification was approved.",
    },
    "kyc.rejected": {
        title: "Verification rejected",
        body: "Your verification was rejected. Check the app for the reason.",
    },
    "listing.created": {
        title: "New from a favourite",
        body: "A partner you favourited just posted a new listing.",
    },
};

const tokenResponseSchema = z.object({
    access_token: z.string().min(1),
    expires_in: z.number(),
});

const fcmErrorSchema = z.object({
    error: z.object({
        status: z.string(),
        message: z.string().optional(),
        details: z
            .array(
                z.object({
                    "@type": z.string().optional(),
                    errorCode: z.string().optional(),
                }),
            )
            .optional(),
    }),
});

type CachedToken = { token: string; expiresAt: number };

let cachedToken: CachedToken | null = null;

export function resetPushTokenCache(): void {
    cachedToken = null;
}

export function fcmSendUrl(env: Env): string {
    return `${FCM_SEND_URL_BASE}${env.FCM_PROJECT_ID}/messages:send`;
}

function base64url(bytes: Uint8Array): string {
    let binary = "";
    for (const byte of bytes) {
        binary += String.fromCharCode(byte);
    }
    return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function base64urlJson(value: unknown): string {
    return base64url(new TextEncoder().encode(JSON.stringify(value)));
}

function pemBytes(pem: string): Uint8Array {
    const body = pem
        .replace("-----BEGIN PRIVATE KEY-----", "")
        .replace("-----END PRIVATE KEY-----", "")
        .replace(/\s+/g, "");
    const binary = atob(body);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
}

async function exchangeAccessToken(env: Env, nowMs: number): Promise<CachedToken> {
    const iat = Math.floor(nowMs / 1000);
    const header = base64urlJson({ alg: "RS256", typ: "JWT" });
    const claims = base64urlJson({
        iss: env.FCM_CLIENT_EMAIL,
        scope: FCM_SCOPE,
        aud: FCM_TOKEN_URL,
        iat,
        exp: iat + 3600,
    });
    const key = await crypto.subtle.importKey(
        "pkcs8",
        pemBytes(env.FCM_PRIVATE_KEY),
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["sign"],
    );
    const signature = await crypto.subtle.sign(
        "RSASSA-PKCS1-v1_5",
        key,
        new TextEncoder().encode(`${header}.${claims}`),
    );
    const assertion = `${header}.${claims}.${base64url(new Uint8Array(signature))}`;
    const response = await fetch(FCM_TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
            grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
            assertion,
        }),
    });
    const parsed = tokenResponseSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) {
        throw new Error("FCM token exchange failed");
    }
    return {
        token: parsed.data.access_token,
        expiresAt: nowMs + parsed.data.expires_in * 1000,
    };
}

async function accessToken(env: Env): Promise<string> {
    const now = Date.now();
    if (!cachedToken || cachedToken.expiresAt <= now + TOKEN_MARGIN_MS) {
        cachedToken = await exchangeAccessToken(env, now);
    }
    return cachedToken.token;
}

function mapsToUnregistered(
    status: string,
    message: string | undefined,
    details: { errorCode?: string }[] | undefined,
): boolean {
    if (details?.some((detail) => detail.errorCode === "UNREGISTERED")) {
        return true;
    }
    if (status === "UNREGISTERED" || status === "NOT_FOUND") {
        return true;
    }
    return status === "INVALID_ARGUMENT" && (message ?? "").toLowerCase().includes("token");
}

export async function sendPush(env: Env, token: string, message: PushMessage): Promise<PushResult> {
    const access = await accessToken(env);
    const response = await fetch(fcmSendUrl(env), {
        method: "POST",
        headers: {
            authorization: `Bearer ${access}`,
            "content-type": "application/json",
        },
        body: JSON.stringify({
            message: {
                token,
                notification: { title: message.title, body: message.body },
                data: message.data,
            },
        }),
    });
    if (response.ok) {
        return "sent";
    }
    const parsed = fcmErrorSchema.safeParse(await response.json().catch(() => null));
    if (!parsed.success) {
        return "failed";
    }
    if (
        mapsToUnregistered(
            parsed.data.error.status,
            parsed.data.error.message,
            parsed.data.error.details,
        )
    ) {
        return "unregistered";
    }
    return "failed";
}

function eventData(event: PushEvent): Record<string, string> {
    switch (event.type) {
        case "payment.confirmed":
        case "reservation.cancelled":
        case "reservation.completed":
            return { type: event.type, reservationId: event.reservationId };
        case "reservation.created":
            return {
                type: event.type,
                reservationId: event.reservationId,
                listingId: event.listingId,
            };
        case "distribution.created":
        case "distribution.accepted":
        case "distribution.pickedup":
        case "distribution.delivered":
            return { type: event.type, distributionId: event.distributionId };
        case "kyc.approved":
        case "kyc.rejected":
            return { type: event.type, kycId: event.kycId };
        case "listing.created":
            return { type: event.type, listingId: event.listingId };
    }
}

type WaitUntilContext = { waitUntil(promise: Promise<unknown>): void };

function messageFor(event: PushEvent): { title: string; body: string } {
    if (event.type === "reservation.created" && event.channel === "donation") {
        return { title: "Donation claimed", body: "A donation from your listing was claimed." };
    }
    return eventCopy[event.type];
}

export async function notifyUser(
    db: Database,
    ctx: WaitUntilContext,
    env: Env,
    userId: string,
    event: PushEvent,
): Promise<void> {
    await notifyUsers(db, ctx, env, [userId], event);
}

type PushAudience = readonly string[] | (() => Promise<string[]>);

export async function notifyUsers(
    db: Database,
    ctx: WaitUntilContext,
    env: Env,
    userIds: PushAudience,
    event: PushEvent,
): Promise<void> {
    const message = { ...messageFor(event), data: eventData(event) };
    ctx.waitUntil(
        (async () => {
            let audience: readonly string[];
            try {
                audience = typeof userIds === "function" ? await userIds() : userIds;
            } catch (error) {
                console.error(`push ${event.type} audience failed`, error);
                return;
            }
            for (const userId of new Set(audience)) {
                try {
                    const preference = await readMyNotificationPreference(db, userId);
                    if (preference && !preference.enabled) {
                        continue;
                    }
                    const devices = await listMyNotificationDevices(db, userId);
                    for (const device of devices) {
                        try {
                            const result = await sendPush(env, device.token, message);
                            if (result === "unregistered") {
                                await softDeleteNotificationDeviceByToken(
                                    db,
                                    device.token,
                                    new Date(),
                                );
                            } else if (result === "failed") {
                                console.error(`push ${event.type} to user ${userId} failed`);
                            }
                        } catch (error) {
                            console.error(`push ${event.type} to user ${userId} failed`, error);
                        }
                    }
                } catch (error) {
                    console.error(`push ${event.type} to user ${userId} failed`, error);
                }
            }
        })(),
    );
}
