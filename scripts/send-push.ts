import { parseArgs } from "node:util";
import { envSchema } from "@/lib/env";
import {
    composePushMessage,
    exchangeAccessToken,
    fcmSendUrl,
    pushResultFromResponse,
    type PushEvent,
} from "@/lib/push";

const sampleEvents: Record<PushEvent["type"], PushEvent> = {
    "payment.confirmed": { type: "payment.confirmed", reservationId: "sample-reservation" },
    "reservation.created": {
        type: "reservation.created",
        reservationId: "sample-reservation",
        listingId: "sample-listing",
        channel: "discount",
    },
    "reservation.cancelled": {
        type: "reservation.cancelled",
        reservationId: "sample-reservation",
    },
    "reservation.completed": {
        type: "reservation.completed",
        reservationId: "sample-reservation",
    },
    "review.created": {
        type: "review.created",
        reviewId: "sample-review",
        listingId: "sample-listing",
        reservationId: "sample-reservation",
    },
    "distribution.created": {
        type: "distribution.created",
        distributionId: "sample-distribution",
    },
    "distribution.accepted": {
        type: "distribution.accepted",
        distributionId: "sample-distribution",
    },
    "distribution.pickedup": {
        type: "distribution.pickedup",
        distributionId: "sample-distribution",
    },
    "distribution.delivered": {
        type: "distribution.delivered",
        distributionId: "sample-distribution",
    },
    "kyc.approved": { type: "kyc.approved", kycId: "sample-kyc" },
    "kyc.rejected": { type: "kyc.rejected", kycId: "sample-kyc" },
    "listing.created": { type: "listing.created", listingId: "sample-listing" },
};

function isEventType(value: string): value is PushEvent["type"] {
    return Object.hasOwn(sampleEvents, value);
}

const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
        event: { type: "string", default: "payment.confirmed" },
        channel: { type: "string", default: "discount" },
    },
});

const token = positionals[0];
if (!token) {
    console.error(
        "usage: bun run push:send <device-token> [--event <type>] [--channel discount|donation]",
    );
    process.exit(1);
}

const eventType = values.event ?? "payment.confirmed";
if (!isEventType(eventType)) {
    console.error(
        `Unknown event "${eventType}", expected one of: ${Object.keys(sampleEvents).join(", ")}`,
    );
    process.exit(1);
}

const channel = values.channel ?? "discount";
if (channel !== "discount" && channel !== "donation") {
    console.error(`Unknown channel "${channel}", expected discount or donation`);
    process.exit(1);
}

const base = sampleEvents[eventType];
const event: PushEvent = base.type === "reservation.created" ? { ...base, channel } : base;

const credentials = envSchema
    .pick({ FCM_PROJECT_ID: true, FCM_CLIENT_EMAIL: true, FCM_PRIVATE_KEY: true })
    .safeParse({
        FCM_PROJECT_ID: process.env.FCM_PROJECT_ID,
        FCM_CLIENT_EMAIL: process.env.FCM_CLIENT_EMAIL,
        FCM_PRIVATE_KEY: process.env.FCM_PRIVATE_KEY,
    });
if (!credentials.success) {
    console.error("Missing or invalid FCM credentials in .env:");
    for (const issue of credentials.error.issues) {
        console.error(`- ${issue.path.join(".")}: ${issue.message}`);
    }
    process.exit(1);
}

const message = composePushMessage(event);
const url = fcmSendUrl(credentials.data);

try {
    const access = await exchangeAccessToken(credentials.data, Date.now());
    console.log(`project ${credentials.data.FCM_PROJECT_ID}, event ${event.type}`);
    console.log(`POST ${url}`);
    const response = await fetch(url, {
        method: "POST",
        headers: {
            authorization: `Bearer ${access.token}`,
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
    const body = await response.text();
    console.log(`HTTP ${response.status}`);
    console.log(body || "<empty response body>");
    console.log(`sendPush would return ${pushResultFromResponse(response.ok, body)}`);
    process.exit(response.ok ? 0 : 1);
} catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
}
