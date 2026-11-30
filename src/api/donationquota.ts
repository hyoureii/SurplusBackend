import { Hono } from "hono";
import { createDb } from "@/db/db";
import { readDonationQuotaForDay, utcDay } from "@/db/queries/donationquota";
import { DAILY_DONATION_QUOTA } from "@/db/schemas/donationquota";
import { requirePermission } from "@/middleware/permission";
import { requireSession, type AuthEnv } from "@/middleware/session";

export const donationQuotaRoutes = new Hono<AuthEnv>();

donationQuotaRoutes.get(
    "/me/donation-quota",
    requireSession,
    requirePermission({ donationquota: ["read:me"] }),
    async (c) => {
        const day = utcDay(new Date());
        const row = await readDonationQuotaForDay(createDb(c.env.DB), c.var.user.id, day);
        const used = row?.used ?? 0;
        return c.json({ day, used, remaining: Math.max(DAILY_DONATION_QUOTA - used, 0) });
    },
);
