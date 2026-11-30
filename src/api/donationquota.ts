import { Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { errorResponses, jsonResponse } from "@/api/openapi";
import { createDb } from "@/db/db";
import { readDonationQuotaForDay, utcDay } from "@/db/queries/donationquota";
import { DAILY_DONATION_QUOTA } from "@/db/schemas/donationquota";
import { requirePermission } from "@/middleware/permission";
import { requireSession, type AuthEnv } from "@/middleware/session";

export const donationQuotaRoutes = new Hono<AuthEnv>();

const donationQuotaSchema = z.object({
    day: z.iso.date(),
    used: z.number().int(),
    remaining: z.number().int(),
});

donationQuotaRoutes.get(
    "/me/donation-quota",
    describeRoute({
        tags: ["donationquota"],
        summary: "Read the caller's donation quota for the current UTC day",
        description:
            "Needs `donationquota:read:me`, held by verifiedRecipient only. Reads the caller's own quota and creates nothing.",
        responses: {
            200: jsonResponse("The caller's quota for today", donationQuotaSchema),
            ...errorResponses(401, 403),
        },
    }),
    requireSession,
    requirePermission({ donationquota: ["read:me"] }),
    async (c) => {
        const day = utcDay(new Date());
        const row = await readDonationQuotaForDay(createDb(c.env.DB), c.var.user.id, day);
        const used = row?.used ?? 0;
        return c.json({ day, used, remaining: Math.max(DAILY_DONATION_QUOTA - used, 0) });
    },
);
