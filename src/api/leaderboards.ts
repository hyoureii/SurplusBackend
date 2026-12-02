import { Hono } from "hono";
import { describeRoute } from "hono-openapi";
import { z } from "zod";
import { errorResponses, jsonResponse } from "@/api/openapi";
import { createDb } from "@/db/db";
import { summarizeVolunteerLeaderboard } from "@/db/queries/distribution";
import { summarizeConsumerLeaderboard, summarizePartnerLeaderboard } from "@/db/queries/receipt";
import { requirePermission } from "@/middleware/permission";
import { requireSession, type AuthEnv } from "@/middleware/session";

export const leaderboardRoutes = new Hono<AuthEnv>();

function currentUtcMonth() {
    const now = new Date();
    const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    return { start, end };
}

const partnerLeaderboardItem = z
    .object({
        rank: z.number().int(),
        partnerId: z.string(),
        name: z.string(),
        imageUrl: z.string().nullable(),
        soldItems: z.number().int(),
        donatedItems: z.number().int(),
        totalItems: z.number().int(),
    })
    .meta({ ref: "PartnerLeaderboardItem" });

const volunteerLeaderboardItem = z
    .object({
        rank: z.number().int(),
        volunteerId: z.string(),
        name: z.string(),
        imageUrl: z.string().nullable(),
        deliveredItems: z.number().int(),
    })
    .meta({ ref: "VolunteerLeaderboardItem" });

const consumerLeaderboardItem = z
    .object({
        rank: z.number().int(),
        consumerId: z.string(),
        name: z.string(),
        imageUrl: z.string().nullable(),
        boughtItems: z.number().int(),
    })
    .meta({ ref: "ConsumerLeaderboardItem" });

leaderboardRoutes.get(
    "/leaderboards/partners",
    describeRoute({
        tags: ["leaderboards"],
        summary: "Rank donorPartners by items moved this month",
        description:
            "Needs `leaderboard:browse`, which every authenticated role holds. Ranks the top 50 donorPartners of the current UTC month by items moved, where sold items come from live `DS-` receipts and donated items from live `DN-` receipts plus `delivered` distributions. Ties break by `partnerId` ascending, and the board resets to empty at each month start.",
        responses: {
            200: jsonResponse(
                "The top 50 partners, highest total first",
                z.object({ items: z.array(partnerLeaderboardItem) }),
            ),
            ...errorResponses(401, 403),
        },
    }),
    requireSession,
    requirePermission({ leaderboard: ["browse"] }),
    async (c) => {
        const rows = await summarizePartnerLeaderboard(createDb(c.env.DB), currentUtcMonth());
        return c.json({ items: rows.map((row, index) => ({ rank: index + 1, ...row })) });
    },
);

leaderboardRoutes.get(
    "/leaderboards/volunteers",
    describeRoute({
        tags: ["leaderboards"],
        summary: "Rank volunteers by items distributed this month",
        description:
            "Needs `leaderboard:browse`, which every authenticated role holds. Ranks the top 50 volunteers of the current UTC month by `qty` summed over `delivered` distributions. Ties break by `volunteerId` ascending, and the board resets to empty at each month start.",
        responses: {
            200: jsonResponse(
                "The top 50 volunteers, highest total first",
                z.object({ items: z.array(volunteerLeaderboardItem) }),
            ),
            ...errorResponses(401, 403),
        },
    }),
    requireSession,
    requirePermission({ leaderboard: ["browse"] }),
    async (c) => {
        const rows = await summarizeVolunteerLeaderboard(createDb(c.env.DB), currentUtcMonth());
        return c.json({ items: rows.map((row, index) => ({ rank: index + 1, ...row })) });
    },
);

leaderboardRoutes.get(
    "/leaderboards/consumers",
    describeRoute({
        tags: ["leaderboards"],
        summary: "Rank consumers by items bought this month",
        description:
            "Needs `leaderboard:browse`, which every authenticated role holds. Ranks the top 50 consumers of the current UTC month by `qty` summed over live `DS-` receipts, so donation claims never appear. Ties break by `consumerId` ascending, and the board resets to empty at each month start.",
        responses: {
            200: jsonResponse(
                "The top 50 consumers, highest total first",
                z.object({ items: z.array(consumerLeaderboardItem) }),
            ),
            ...errorResponses(401, 403),
        },
    }),
    requireSession,
    requirePermission({ leaderboard: ["browse"] }),
    async (c) => {
        const rows = await summarizeConsumerLeaderboard(createDb(c.env.DB), currentUtcMonth());
        return c.json({ items: rows.map((row, index) => ({ rank: index + 1, ...row })) });
    },
);
