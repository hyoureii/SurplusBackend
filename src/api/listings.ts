import { Hono } from "hono";
import { describeRoute, validator } from "hono-openapi";
import { z } from "zod";
import { errorResponses, jsonResponse, paginated } from "@/api/openapi";
import { averageRating, pageQuerySchema, serializeRow, validationHook } from "@/api/shared";
import { createDb } from "@/db/db";
import { createAuditLogEntry } from "@/db/queries/auditlog";
import { listPartnerFavoriters } from "@/db/queries/favorite";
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
    listingStatus,
} from "@/db/schemas/listing";
import { parseEnv, type Env } from "@/lib/env";
import { notifyUsers } from "@/lib/push";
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

const listingSchema = listingInsertSchema
    .extend({
        promoFormat: listingPromoFormat.nullable(),
        originalPrice: z.number().int().nullable(),
        discountedPrice: z.number().int().nullable(),
        status: listingStatus,
        allergens: z.array(listingAllergen),
        note: z.string().nullable(),
        imageUrl: z.string().nullable(),
        ratingAvg: z.number().nullable(),
        safeUntil: z.iso.datetime(),
        convertedAt: z.iso.datetime().nullable(),
        createdAt: z.iso.datetime(),
        updatedAt: z.iso.datetime(),
        deletedAt: z.iso.datetime().nullable(),
    })
    .meta({ ref: "Listing" });

const browseListingSchema = listingSchema
    .omit({ updatedAt: true, deletedAt: true })
    .extend({
        partner: z.object({ id: z.string(), name: z.string(), image: z.string().nullable() }),
        location: z.object({ lat: z.number(), lng: z.number(), address: z.string() }),
    })
    .meta({ ref: "BrowseListing" });

const presignResponseSchema = z.object({ key: z.string(), uploadUrl: z.string() });

function listingBody(env: Env, row: Listing) {
    return {
        ...serializeRow(row),
        allergens: JSON.parse(row.allergens) as string[],
        imageUrl: publicUrl(env, row.imageKey),
        ratingAvg: averageRating(row.ratingSum, row.reviewCount),
    };
}

function browseListingBody(env: Env, row: BrowseListing) {
    const { partnerName, partnerImage, locationLat, locationLng, locationAddress, ...rest } = row;
    return {
        ...serializeRow(rest),
        allergens: JSON.parse(rest.allergens) as string[],
        imageUrl: publicUrl(env, rest.imageKey),
        ratingAvg: averageRating(rest.ratingSum, rest.reviewCount),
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

listingRoutes.get(
    "/listings",
    describeRoute({
        tags: ["listings"],
        summary: "Browse active listings",
        description:
            "Needs `discountlisting:browse` and `donationlisting:browse`. Returns only active listings that are still safe to eat, each with its partner and location.",
        responses: {
            200: jsonResponse("Active listings", paginated(browseListingSchema)),
            ...errorResponses(400, 401, 403),
        },
    }),
    requireSession,
    browsePermission,
    validator("query", browseQuerySchema, validationHook),
    async (c) => {
        const query = c.req.valid("query");
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        const now = new Date();
        const page = await browseListings(
            db,
            {
                channel: query.channel,
                category: query.category,
                halal: query.halal,
                allergens: query.allergens,
                hygienist: query.hygienist ? query.hygienist === "true" : undefined,
                q: query.q,
                sort: query.sort,
            },
            query.page,
            query.limit,
            now,
        );
        return c.json({ ...page, items: page.items.map((item) => browseListingBody(env, item)) });
    },
);

listingRoutes.get(
    "/listings/mine",
    describeRoute({
        tags: ["listings"],
        summary: "List the partner's own listings in any status",
        description:
            "Needs the partner listing actions `create`, `update`, `close` and `convert`. Returns only listings the caller owns.",
        responses: {
            200: jsonResponse("The caller's listings, newest first", paginated(listingSchema)),
            ...errorResponses(400, 401, 403),
        },
    }),
    requireSession,
    partnerPermission,
    validator("query", pageQuerySchema, validationHook),
    async (c) => {
        const query = c.req.valid("query");
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        await expireStaleListings(db, new Date(), { partnerId: c.var.user.id });
        const page = await listMyListings(db, c.var.user.id, query.page, query.limit);
        return c.json({ ...page, items: page.items.map((item) => listingBody(env, item)) });
    },
);

listingRoutes.get(
    "/listings/:id",
    describeRoute({
        tags: ["listings"],
        summary: "Read one listing",
        description:
            "Needs `discountlisting:browse` and `donationlisting:browse`. Active listings are visible to everyone; only the owner sees a non-active one, anyone else gets `404`.",
        responses: {
            200: jsonResponse("The listing", browseListingSchema),
            ...errorResponses(401, 403, 404),
        },
    }),
    requireSession,
    browsePermission,
    async (c) => {
        const id = c.req.param("id");
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        await expireStaleListings(db, new Date(), { id });
        const row = await readListingDetailById(db, id);
        if (!row || (row.status !== "active" && row.partnerId !== c.var.user.id)) {
            return c.json({ error: "Not found" }, 404);
        }
        return c.json(browseListingBody(env, row));
    },
);

listingRoutes.post(
    "/listings/images/presign",
    describeRoute({
        tags: ["listings"],
        summary: "Presign a listing image upload",
        description:
            "Needs the partner listing actions `create`, `update`, `close` and `convert`. Uploading is two steps: this route returns `key` and `uploadUrl`, then the client sends a `PUT` with the image straight to R2 at `uploadUrl`. Pass `key` as `imageKey` when creating or updating a listing. Supported types are `image/jpeg`, `image/png` and `image/webp`.",
        responses: {
            200: jsonResponse("The object key and presigned PUT URL", presignResponseSchema),
            ...errorResponses(400, 401, 403),
        },
    }),
    requireSession,
    partnerPermission,
    validator("json", presignSchema, validationHook),
    async (c) => {
        const { mimeType } = c.req.valid("json");
        const extension = LISTING_IMAGE_MIME_TYPES[mimeType];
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
            metadata: JSON.stringify({ key, mimeType }),
            createdAt: new Date(),
        });
        return c.json({ key, uploadUrl });
    },
);

listingRoutes.post(
    "/listings",
    describeRoute({
        tags: ["listings"],
        summary: "Create a listing",
        description:
            "Needs the partner listing actions `create`, `update`, `close` and `convert`. The partner must already have a location registered.",
        responses: {
            201: jsonResponse("The created listing", listingSchema),
            ...errorResponses(400, 401, 403, 409),
        },
    }),
    requireSession,
    partnerPermission,
    validator("json", createListingSchema, validationHook),
    async (c) => {
        const body = c.req.valid("json");
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        if (!(await readMyLocation(db, c.var.user.id))) {
            return c.json({ error: "No location registered" }, 409);
        }
        const now = new Date();
        const values = listingInsertSchema.parse({
            ...body,
            id: crypto.randomUUID(),
            partnerId: c.var.user.id,
            safeUntil: new Date(body.safeUntil),
            createdAt: now,
            updatedAt: now,
        });
        const created = await createListing(
            db,
            values,
            listingAudit(body.channel, "listing.create", c.var.user.id),
        );
        const favouriters = () => listPartnerFavoriters(db, created.partnerId);
        await notifyUsers(db, c.executionCtx, env, favouriters, {
            type: "listing.created",
            listingId: created.id,
        });
        return c.json(listingBody(env, created), 201);
    },
);

listingRoutes.patch(
    "/listings/:id",
    describeRoute({
        tags: ["listings"],
        summary: "Update a listing",
        description:
            "Needs the partner listing actions `create`, `update`, `close` and `convert`. Only the owning partner can update; a missing listing is `404` before the ownership check.",
        responses: {
            200: jsonResponse("The updated listing", listingSchema),
            ...errorResponses(400, 401, 403, 404),
        },
    }),
    requireSession,
    partnerPermission,
    validator("json", updateListingSchema, validationHook),
    async (c) => {
        const body = c.req.valid("json");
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
            (body.promoFormat ||
                (body.discountedPrice !== undefined && body.discountedPrice !== null))
        ) {
            return c.json({ error: "Discount fields are not allowed on a donation listing" }, 400);
        }
        const { safeUntil, allergens, ...rest } = body;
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
    },
);

listingRoutes.post(
    "/listings/:id/convert",
    describeRoute({
        tags: ["listings"],
        summary: "Convert a discount listing to a donation",
        description:
            "Needs the partner listing actions `create`, `update`, `close` and `convert`. Only the owning partner can convert; a missing listing is `404` before the ownership check. Sets `channel` to `donation`, nulls `promoFormat` and `discountedPrice` and stamps `convertedAt`. `409` unless the listing is an active discount listing.",
        responses: {
            200: jsonResponse("The converted listing", listingSchema),
            ...errorResponses(401, 403, 404, 409),
        },
    }),
    requireSession,
    partnerPermission,
    async (c) => {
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
    },
);

listingRoutes.post(
    "/listings/:id/close",
    describeRoute({
        tags: ["listings"],
        summary: "Close a listing",
        description:
            "Needs the partner listing actions `create`, `update`, `close` and `convert`. Only the owning partner can close; a missing listing is `404` before the ownership check. `409` unless the listing is `active` or `soldout`.",
        responses: {
            200: jsonResponse("The closed listing", listingSchema),
            ...errorResponses(401, 403, 404, 409),
        },
    }),
    requireSession,
    partnerPermission,
    async (c) => {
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
    },
);
