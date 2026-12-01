import { env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyMigrations, seedActor, testDb } from "@/api/testing";
import { notificationdevice } from "@/db/schemas/notificationdevice";
import { notificationpreference } from "@/db/schemas/notificationpreference";
import { parseEnv } from "@/lib/env";
import {
    FCM_TOKEN_URL,
    fcmSendUrl,
    notifyUser,
    notifyUsers,
    resetPushTokenCache,
    sendPush,
} from "./push";

beforeAll(applyMigrations);

beforeEach(() => {
    resetPushTokenCache();
});

afterEach(() => {
    vi.unstubAllGlobals();
});

const parsed = parseEnv(env);

const realFetch = globalThis.fetch;

type FetchCall = { url: string; init?: RequestInit };

function stubFcm(sendResponse: () => Response) {
    const tokenCalls: FetchCall[] = [];
    const sendCalls: FetchCall[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        if (url === FCM_TOKEN_URL) {
            tokenCalls.push({ url, init });
            return Response.json({ access_token: "access-token", expires_in: 3600 });
        }
        if (url === fcmSendUrl(parsed)) {
            sendCalls.push({ url, init });
            return sendResponse();
        }
        return realFetch(input, init);
    });
    return { tokenCalls, sendCalls };
}

const unregistered = () =>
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
    );

function sent() {
    return Response.json({ name: "projects/test-project/messages/1" });
}

function decodeSegment(segment: string): Record<string, unknown> {
    let padded = segment.replaceAll("-", "+").replaceAll("_", "/");
    while (padded.length % 4 !== 0) {
        padded += "=";
    }
    return JSON.parse(atob(padded)) as Record<string, unknown>;
}

async function generateTestKey() {
    const pair = (await crypto.subtle.generateKey(
        {
            name: "RSASSA-PKCS1-v1_5",
            modulusLength: 2048,
            publicExponent: new Uint8Array([1, 0, 1]),
            hash: "SHA-256",
        },
        true,
        ["sign", "verify"],
    )) as CryptoKeyPair;
    const pkcs8 = new Uint8Array(
        (await crypto.subtle.exportKey("pkcs8", pair.privateKey)) as ArrayBuffer,
    );
    let binary = "";
    for (const byte of pkcs8) {
        binary += String.fromCharCode(byte);
    }
    const lines = btoa(binary).match(/.{1,64}/g) ?? [];
    return {
        publicKey: pair.publicKey,
        pem: `-----BEGIN PRIVATE KEY-----\n${lines.join("\n")}\n-----END PRIVATE KEY-----`,
    };
}

function captureContext() {
    let pending: Promise<unknown> = Promise.resolve();
    return {
        ctx: {
            waitUntil(promise: Promise<unknown>) {
                pending = promise;
            },
        },
        drain: () => pending,
    };
}

async function seedDevice(userId: string, token: string) {
    await testDb().insert(notificationdevice).values({
        id: crypto.randomUUID(),
        userId,
        token,
        platform: "android",
        createdAt: new Date(),
    });
}

async function seedPreference(userId: string, enabled: boolean) {
    const now = new Date();
    await testDb().insert(notificationpreference).values({
        id: crypto.randomUUID(),
        userId,
        enabled,
        createdAt: now,
        updatedAt: now,
    });
}

async function readDevice(token: string) {
    const [row] = await testDb()
        .select()
        .from(notificationdevice)
        .where(eq(notificationdevice.token, token));
    return row;
}

describe("sendPush", () => {
    it("signs a JWT, exchanges it for an access token and posts the message", async () => {
        const { publicKey, pem } = await generateTestKey();
        const pushEnv = { ...parsed, FCM_PRIVATE_KEY: pem };
        const { tokenCalls, sendCalls } = stubFcm(sent);
        const result = await sendPush(pushEnv, "device-token", {
            title: "Payment confirmed",
            body: "Your order is confirmed.",
            data: { type: "payment.confirmed", reservationId: "res-1" },
        });

        expect(result).toBe("sent");
        expect(fcmSendUrl(pushEnv)).toBe(
            "https://fcm.googleapis.com/v1/projects/test-project/messages:send",
        );
        expect(tokenCalls).toHaveLength(1);
        const assertion = String(
            new URLSearchParams(String(tokenCalls[0]?.init?.body)).get("assertion"),
        );
        expect(assertion).toBeTruthy();
        const [header, claims, signature] = assertion.split(".");
        expect(decodeSegment(String(header))).toEqual({ alg: "RS256", typ: "JWT" });
        const payload = decodeSegment(String(claims));
        expect(payload.iss).toBe(parsed.FCM_CLIENT_EMAIL);
        expect(payload.scope).toBe("https://www.googleapis.com/auth/firebase.messaging");
        expect(payload.aud).toBe(FCM_TOKEN_URL);
        expect(Number(payload.exp) - Number(payload.iat)).toBe(3600);
        let signatureB64 = String(signature).replaceAll("-", "+").replaceAll("_", "/");
        while (signatureB64.length % 4 !== 0) {
            signatureB64 += "=";
        }
        const signatureBytes = Uint8Array.from(atob(signatureB64), (char) => char.charCodeAt(0));
        await expect(
            crypto.subtle.verify(
                "RSASSA-PKCS1-v1_5",
                publicKey,
                signatureBytes,
                new TextEncoder().encode(`${header}.${claims}`),
            ),
        ).resolves.toBe(true);

        expect(sendCalls).toHaveLength(1);
        const headers = new Headers(sendCalls[0]?.init?.headers);
        expect(headers.get("authorization")).toBe("Bearer access-token");
        expect(JSON.parse(String(sendCalls[0]?.init?.body))).toEqual({
            message: {
                token: "device-token",
                notification: { title: "Payment confirmed", body: "Your order is confirmed." },
                data: { type: "payment.confirmed", reservationId: "res-1" },
            },
        });
    });

    it("reuses the cached access token on later sends", async () => {
        const { tokenCalls, sendCalls } = stubFcm(sent);
        await sendPush(parsed, "device-1", { title: "T", body: "B", data: { type: "x" } });
        await sendPush(parsed, "device-2", { title: "T", body: "B", data: { type: "x" } });
        expect(tokenCalls).toHaveLength(1);
        expect(sendCalls).toHaveLength(2);
    });

    it("maps FCM errors to unregistered and failed", async () => {
        stubFcm(unregistered);
        await expect(sendPush(parsed, "device", { title: "T", body: "B", data: {} })).resolves.toBe(
            "unregistered",
        );

        stubFcm(() =>
            Response.json(
                {
                    error: {
                        status: "INVALID_ARGUMENT",
                        message: "The registration token is not a valid FCM registration token",
                    },
                },
                { status: 400 },
            ),
        );
        await expect(sendPush(parsed, "device", { title: "T", body: "B", data: {} })).resolves.toBe(
            "unregistered",
        );

        stubFcm(() =>
            Response.json(
                { error: { status: "UNAVAILABLE", message: "Backend unavailable" } },
                {
                    status: 503,
                },
            ),
        );
        await expect(sendPush(parsed, "device", { title: "T", body: "B", data: {} })).resolves.toBe(
            "failed",
        );

        stubFcm(() => new Response("boom", { status: 500 }));
        await expect(sendPush(parsed, "device", { title: "T", body: "B", data: {} })).resolves.toBe(
            "failed",
        );
    });
});

describe("notifyUser", () => {
    it("sends to every live device of the user", async () => {
        const actor = await seedActor();
        await seedDevice(actor.userId, "device-a");
        await seedDevice(actor.userId, "device-b");
        const { sendCalls } = stubFcm(sent);
        const { ctx, drain } = captureContext();

        await notifyUser(testDb(), ctx, parsed, actor.userId, {
            type: "listing.created",
            listingId: "listing-1",
        });
        await drain();

        expect(sendCalls).toHaveLength(2);
        const body = JSON.parse(String(sendCalls[0]?.init?.body));
        expect(body.message.notification).toEqual({
            title: "New from a favourite",
            body: "A partner you favourited just posted a new listing.",
        });
        expect(body.message.data).toEqual({ type: "listing.created", listingId: "listing-1" });
    });

    it("skips a user whose preference is disabled and a user with no devices", async () => {
        const disabled = await seedActor();
        await seedDevice(disabled.userId, "device-disabled");
        await seedPreference(disabled.userId, false);
        const empty = await seedActor();
        const { sendCalls } = stubFcm(sent);
        const { ctx, drain } = captureContext();

        await notifyUsers(testDb(), ctx, parsed, [disabled.userId, empty.userId], {
            type: "payment.confirmed",
            reservationId: "res-1",
        });
        await drain();

        expect(sendCalls).toHaveLength(0);
    });

    it("keeps a device live and logs when the send fails", async () => {
        const actor = await seedActor();
        await seedDevice(actor.userId, "device-flaky");
        stubFcm(() =>
            Response.json(
                { error: { status: "UNAVAILABLE", message: "Backend unavailable" } },
                { status: 503 },
            ),
        );
        const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
        const { ctx, drain } = captureContext();

        await notifyUser(testDb(), ctx, parsed, actor.userId, {
            type: "payment.confirmed",
            reservationId: "res-1",
        });
        await drain();

        expect(errorSpy).toHaveBeenCalled();
        expect((await readDevice("device-flaky"))?.deletedAt).toBeNull();
        errorSpy.mockRestore();
    });

    it("soft deletes a device FCM reports as unregistered", async () => {
        const actor = await seedActor();
        await seedDevice(actor.userId, "device-stale");
        stubFcm(unregistered);
        const { ctx, drain } = captureContext();

        await notifyUser(testDb(), ctx, parsed, actor.userId, {
            type: "payment.confirmed",
            reservationId: "res-1",
        });
        await drain();

        const row = await readDevice("device-stale");
        expect(row?.deletedAt).toBeInstanceOf(Date);
    });
});
