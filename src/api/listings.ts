import { Hono } from "hono";
import { z } from "zod";
import {
    invalidBody,
    invalidQuery,
    pageQuerySchema,
    readJsonBody,
    serializeRow,
} from "@/api/shared";
import { createDb } from "@/db/db";
import { createAuditLogEntry } from "@/db/queries/auditlog";
import {
    browseListings,
    closeListing,
    convertListingToDonation,
    createListing,
    expireStaleListings,
    listMyListings,
    readListingById,
    readListingDetailById,
    updateListing,
} from "@/db/queries/listing";
import type { BrowseListing, Listing } from "@/db/queries/listing";
import { readMyLocation } from "@/db/queries/location";
import {
    listingAllergen,
    listingCategory,
    listingChannel,
    listingHalal,
    listingInsertSchema,
    listingPromoFormat,
} from "@/db/schemas/listing";
import { parseEnv, type Env } from "@/lib/env";
import { presignPut, publicUrl } from "@/lib/storage";
import { requireSession, type AuthEnv } from "@/middleware/session";
import { requirePermission } from "@/middleware/permission";

export const listingRoutes = new Hono<AuthEnv>();

const browsePermission = requirePermission({
    discountlisting: ["browse"],
    donationlisting: ["browse"],
});

const partnerPermission = requirePermission({
    discountlisting: ["create", "update", "close", "convert"],
    donationlisting: ["create", "update", "close"],
});

export const LISTING_IMAGE_MIME_TYPES: Record<string, string> = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
};

const browseQuerySchema = pageQuerySchema.extend({
    channel: listingChannel.optional(),
    category: listingCategory.optional(),
    halal: listingHalal.optional(),
    allergens: z
        .string()
        .transform((value) => value.split(","))
        .pipe(z.array(listingAllergen))
        .optional(),
    hygienist: z.enum(["true", "false"]).optional(),
    q: z.string().min(1).optional(),
    sort: z.enum(["newest", "expiring"]).optional(),
});

const createListingSchema = z
    .strictObject({
        name: z.string().min(1),
        title: z.string().min(1),
        description: z.string().min(1),
        channel: listingChannel,
        promoFormat: listingPromoFormat.optional(),
        originalPrice: z.number().int().min(0).optional(),
        discountedPrice: z.number().int().min(0).optional(),
        remainingQty: z.number().int().min(1),
        safeUntil: z.iso.datetime({ offset: true }),
        halal: listingHalal,
        category: listingCategory,
        allergens: z.array(listingAllergen),
        hygienist: z.boolean(),
        note: z.string().optional(),
        imageKey: z.string().min(1),
    })
    .superRefine((value, ctx) => {
        if (value.channel === "discount") {
            for (const field of ["promoFormat", "originalPrice", "discountedPrice"] as const) {
                if (value[field] === undefined) {
                    ctx.addIssue({
                        code: "custom",
                        path: [field],
                        message: "Required for a discount listing",
                    });
                }
            }
            return;
        }
        for (const field of ["promoFormat", "discountedPrice"] as const) {
            if (value[field] !== undefined) {
                ctx.addIssue({
                    code: "custom",
                    path: [field],
                    message: "Not allowed on a donation listing",
                });
            }
        }
    });

const updateListingSchema = z
    .strictObject({
        title: z.string().min(1),
        description: z.string().min(1),
        promoFormat: z.union([listingPromoFormat, z.null()]),
        originalPrice: z.union([z.number().int().min(0), z.null()]),
        discountedPrice: z.union([z.number().int().min(0), z.null()]),
        remainingQty: z.number().int().min(0),
        safeUntil: z.iso.datetime({ offset: true }),
        halal: listingHalal,
        category: listingCategory,
        allergens: z.array(listingAllergen),
        hygienist: z.boolean(),
        note: z.union([z.string(), z.null()]),
        imageKey: z.string().min(1),
    })
    .partial()
    .refine((value) => Object.keys(value).length > 0, {
        message: "At least one field must be provided",
    });

const presignSchema = z.strictObject({ mimeType: z.string().min(1) });

function listingBody(env: Env, row: Listing) {
    return {
        ...serializeRow(row),
        allergens: JSON.parse(row.allergens) as string[],
        imageUrl: publicUrl(env, row.imageKey),
    };
}

function browseListingBody(env: Env, row: BrowseListing) {
    const { partnerName, partnerImage, locationLat, locationLng, locationAddress, ...rest } = row;
    return {
        ...serializeRow(rest),
        allergens: JSON.parse(rest.allergens) as string[],
        imageUrl: publicUrl(env, rest.imageKey),
        partner: { id: rest.partnerId, name: partnerName, image: partnerImage },
        location: { lat: locationLat, lng: locationLng, address: locationAddress },
    };
}

function listingAudit(channel: string, action: string, actorId: string) {
    return {
        actorId,
        action,
        resource: channel === "donation" ? "donationlisting" : "discountlisting",
    };
}

listingRoutes.get("/listings", requireSession, browsePermission, async (c) => {
    const parsed = browseQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
        return c.json(invalidQuery(parsed.error), 400);
    }
    const env = parseEnv(c.env);
    const db = createDb(c.env.DB);
    const now = new Date();
    const page = await browseListings(
        db,
        {
            channel: parsed.data.channel,
            category: parsed.data.category,
            halal: parsed.data.halal,
            allergens: parsed.data.allergens,
            hygienist: parsed.data.hygienist ? parsed.data.hygienist === "true" : undefined,
            q: parsed.data.q,
            sort: parsed.data.sort,
        },
        parsed.data.page,
        parsed.data.limit,
        now,
    );
    return c.json({ ...page, items: page.items.map((item) => browseListingBody(env, item)) });
});

listingRoutes.get("/listings/mine", requireSession, partnerPermission, async (c) => {
    const parsed = pageQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
        return c.json(invalidQuery(parsed.error), 400);
    }
    const env = parseEnv(c.env);
    const db = createDb(c.env.DB);
    await expireStaleListings(db, new Date(), { partnerId: c.var.user.id });
    const page = await listMyListings(db, c.var.user.id, parsed.data.page, parsed.data.limit);
    return c.json({ ...page, items: page.items.map((item) => listingBody(env, item)) });
});

listingRoutes.get("/listings/:id", requireSession, browsePermission, async (c) => {
    const id = c.req.param("id");
    const env = parseEnv(c.env);
    const db = createDb(c.env.DB);
    await expireStaleListings(db, new Date(), { id });
    const row = await readListingDetailById(db, id);
    if (!row || (row.status !== "active" && row.partnerId !== c.var.user.id)) {
        return c.json({ error: "Not found" }, 404);
    }
    return c.json(browseListingBody(env, row));
});

listingRoutes.post("/listings/images/presign", requireSession, partnerPermission, async (c) => {
    const parsed = presignSchema.safeParse(await readJsonBody(c));
    if (!parsed.success) {
        return c.json(invalidBody(parsed.error), 400);
    }
    const extension = LISTING_IMAGE_MIME_TYPES[parsed.data.mimeType];
    if (!extension) {
        return c.json({ error: "Unsupported image type" }, 400);
    }
    const env = parseEnv(c.env);
    const db = createDb(c.env.DB);
    const key = `listings/${c.var.user.id}/${crypto.randomUUID()}.${extension}`;
    const uploadUrl = await presignPut(env, "storage", key);
    await createAuditLogEntry(db, {
        id: crypto.randomUUID(),
        actorId: c.var.user.id,
        action: "listing.image.presign",
        resource: "discountlisting",
        resourceId: null,
        metadata: JSON.stringify({ key, mimeType: parsed.data.mimeType }),
        createdAt: new Date(),
    });
    return c.json({ key, uploadUrl });
});

listingRoutes.post("/listings", requireSession, partnerPermission, async (c) => {
    const parsed = createListingSchema.safeParse(await readJsonBody(c));
    if (!parsed.success) {
        return c.json(invalidBody(parsed.error), 400);
    }
    const env = parseEnv(c.env);
    const db = createDb(c.env.DB);
    if (!(await readMyLocation(db, c.var.user.id))) {
        return c.json({ error: "No location registered" }, 409);
    }
    const now = new Date();
    const values = listingInsertSchema.parse({
        ...parsed.data,
        id: crypto.randomUUID(),
        partnerId: c.var.user.id,
        safeUntil: new Date(parsed.data.safeUntil),
        createdAt: now,
        updatedAt: now,
    });
    const created = await createListing(
        db,
        values,
        listingAudit(parsed.data.channel, "listing.create", c.var.user.id),
    );
    return c.json(listingBody(env, created), 201);
});

listingRoutes.patch("/listings/:id", requireSession, partnerPermission, async (c) => {
    const parsed = updateListingSchema.safeParse(await readJsonBody(c));
    if (!parsed.success) {
        return c.json(invalidBody(parsed.error), 400);
    }
    const id = c.req.param("id");
    const env = parseEnv(c.env);
    const db = createDb(c.env.DB);
    const now = new Date();
    await expireStaleListings(db, now, { id });
    const existing = await readListingById(db, id);
    if (!existing) {
        return c.json({ error: "Not found" }, 404);
    }
    if (existing.partnerId !== c.var.user.id) {
        return c.json({ error: "Forbidden" }, 403);
    }
    if (
        existing.channel === "donation" &&
        (parsed.data.promoFormat ||
            (parsed.data.discountedPrice !== undefined && parsed.data.discountedPrice !== null))
    ) {
        return c.json({ error: "Discount fields are not allowed on a donation listing" }, 400);
    }
    const { safeUntil, allergens, ...rest } = parsed.data;
    const updated = await updateListing(
        db,
        id,
        {
            ...rest,
            ...(safeUntil ? { safeUntil: new Date(safeUntil) } : {}),
            ...(allergens ? { allergens: JSON.stringify(allergens) } : {}),
        },
        now,
        listingAudit(existing.channel, "listing.update", c.var.user.id),
    );
    if (!updated) {
        return c.json({ error: "Not found" }, 404);
    }
    return c.json(listingBody(env, updated));
});

listingRoutes.post("/listings/:id/convert", requireSession, partnerPermission, async (c) => {
    const id = c.req.param("id");
    const env = parseEnv(c.env);
    const db = createDb(c.env.DB);
    const now = new Date();
    await expireStaleListings(db, now, { id });
    const existing = await readListingById(db, id);
    if (!existing) {
        return c.json({ error: "Not found" }, 404);
    }
    if (existing.partnerId !== c.var.user.id) {
        return c.json({ error: "Forbidden" }, 403);
    }
    const converted = await convertListingToDonation(
        db,
        id,
        now,
        listingAudit("discount", "listing.convert", c.var.user.id),
    );
    if (!converted) {
        return c.json({ error: "Listing is not an active discount listing" }, 409);
    }
    return c.json(listingBody(env, converted));
});

listingRoutes.post("/listings/:id/close", requireSession, partnerPermission, async (c) => {
    const id = c.req.param("id");
    const env = parseEnv(c.env);
    const db = createDb(c.env.DB);
    const now = new Date();
    await expireStaleListings(db, now, { id });
    const existing = await readListingById(db, id);
    if (!existing) {
        return c.json({ error: "Not found" }, 404);
    }
    if (existing.partnerId !== c.var.user.id) {
        return c.json({ error: "Forbidden" }, 403);
    }
    const closed = await closeListing(
        db,
        id,
        now,
        listingAudit(existing.channel, "listing.close", c.var.user.id),
    );
    if (!closed) {
        return c.json({ error: "Listing is not active or soldout" }, 409);
    }
    return c.json(listingBody(env, closed));
});
