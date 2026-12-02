import { Hono } from "hono";
import { describeRoute, validator } from "hono-openapi";
import { z } from "zod";
import { errorResponses, jsonResponse, paginated } from "@/api/openapi";
import { pageQuerySchema, serializeRow, validationHook } from "@/api/shared";
import { createDb } from "@/db/db";
import type { AuditEntry } from "@/db/queries/auditlog";
import {
    createTemplate,
    deleteMyTemplate,
    listMyTemplates,
    readTemplateById,
    updateTemplate,
} from "@/db/queries/listingtemplate";
import type { Listingtemplate } from "@/db/queries/listingtemplate";
import {
    listingAllergen,
    listingCategory,
    listingChannel,
    listingHalal,
    listingPromoFormat,
} from "@/db/schemas/listing";
import { listingtemplateInsertSchema } from "@/db/schemas/listingtemplate";
import { parseEnv, type Env } from "@/lib/env";
import { publicUrl } from "@/lib/storage";
import { requirePermission } from "@/middleware/permission";
import { requireSession, type AuthEnv } from "@/middleware/session";

export const listingtemplateRoutes = new Hono<AuthEnv>();

const templatePermission = requirePermission({
    listingtemplate: ["list:me", "create", "update", "delete:me"],
});

const listQuerySchema = pageQuerySchema.extend({
    channel: listingChannel.optional(),
});

const createTemplateSchema = z
    .strictObject({
        name: z.string().min(1),
        title: z.string().min(1),
        description: z.string().min(1),
        channel: listingChannel,
        promoFormat: listingPromoFormat.optional(),
        originalPrice: z.number().int().min(0).optional(),
        discountedPrice: z.number().int().min(0).optional(),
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
                        message: "Required for a discount template",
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
                    message: "Not allowed on a donation template",
                });
            }
        }
    });

const updateTemplateSchema = z
    .strictObject({
        name: z.string().min(1),
        title: z.string().min(1),
        description: z.string().min(1),
        promoFormat: z.union([listingPromoFormat, z.null()]),
        originalPrice: z.union([z.number().int().min(0), z.null()]),
        discountedPrice: z.union([z.number().int().min(0), z.null()]),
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

const templateSchema = listingtemplateInsertSchema
    .extend({
        promoFormat: listingPromoFormat.nullable(),
        originalPrice: z.number().int().nullable(),
        discountedPrice: z.number().int().nullable(),
        allergens: z.array(listingAllergen),
        note: z.string().nullable(),
        imageUrl: z.string().nullable(),
        createdAt: z.iso.datetime(),
        updatedAt: z.iso.datetime(),
        deletedAt: z.iso.datetime().nullable(),
    })
    .meta({ ref: "ListingTemplate" });

function templateBody(env: Env, row: Listingtemplate) {
    return {
        ...serializeRow(row),
        allergens: JSON.parse(row.allergens) as string[],
        imageUrl: publicUrl(env, row.imageKey),
    };
}

function templateAudit(channel: string, action: string, actorId: string): AuditEntry {
    return {
        actorId,
        action,
        resource: "listingtemplate",
        metadata: { channel },
    };
}

listingtemplateRoutes.get(
    "/listing-templates",
    describeRoute({
        tags: ["listingtemplates"],
        summary: "List the partner's own templates",
        description:
            "Needs `listingtemplate:list:me`. Lists only the caller's templates, newest first, with an optional channel filter.",
        responses: {
            200: jsonResponse("A page of templates", paginated(templateSchema)),
            ...errorResponses(400, 401, 403),
        },
    }),
    requireSession,
    templatePermission,
    validator("query", listQuerySchema, validationHook),
    async (c) => {
        const query = c.req.valid("query");
        const env = parseEnv(c.env);
        const page = await listMyTemplates(
            createDb(c.env.DB),
            c.var.user.id,
            { channel: query.channel },
            query.page,
            query.limit,
        );
        return c.json({ ...page, items: page.items.map((item) => templateBody(env, item)) });
    },
);

listingtemplateRoutes.post(
    "/listing-templates",
    describeRoute({
        tags: ["listingtemplates"],
        summary: "Save a listing template",
        description:
            "Needs `listingtemplate:create`. Saves the reusable fields of a listing as a private draft. A discount template requires `promoFormat`, `originalPrice` and `discountedPrice`; a donation template rejects `promoFormat` and `discountedPrice`. No location is required.",
        responses: {
            201: jsonResponse("The created template", templateSchema),
            ...errorResponses(400, 401, 403),
        },
    }),
    requireSession,
    templatePermission,
    validator("json", createTemplateSchema, validationHook),
    async (c) => {
        const body = c.req.valid("json");
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        const now = new Date();
        const values = listingtemplateInsertSchema.parse({
            ...body,
            id: crypto.randomUUID(),
            partnerId: c.var.user.id,
            createdAt: now,
            updatedAt: now,
        });
        const created = await createTemplate(
            db,
            values,
            templateAudit(body.channel, "listingtemplate.create", c.var.user.id),
        );
        return c.json(templateBody(env, created), 201);
    },
);

listingtemplateRoutes.patch(
    "/listing-templates/:id",
    describeRoute({
        tags: ["listingtemplates"],
        summary: "Update a listing template",
        description:
            "Needs `listingtemplate:update`. Only the owning partner can update. `channel` is not editable. A missing or deleted template is `404` before the ownership check.",
        responses: {
            200: jsonResponse("The updated template", templateSchema),
            ...errorResponses(400, 401, 403, 404),
        },
    }),
    requireSession,
    templatePermission,
    validator("json", updateTemplateSchema, validationHook),
    async (c) => {
        const body = c.req.valid("json");
        const id = c.req.param("id");
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        const existing = await readTemplateById(db, id);
        if (!existing) {
            return c.json({ error: "Not found" }, 404);
        }
        if (existing.partnerId !== c.var.user.id) {
            return c.json({ error: "Forbidden" }, 403);
        }
        if (existing.channel === "donation") {
            if (
                body.promoFormat ||
                (body.discountedPrice !== undefined && body.discountedPrice !== null)
            ) {
                return c.json(
                    { error: "Discount fields are not allowed on a donation template" },
                    400,
                );
            }
        } else if (
            body.promoFormat === null ||
            body.originalPrice === null ||
            body.discountedPrice === null
        ) {
            return c.json({ error: "Discount fields are required on a discount template" }, 400);
        }
        const { allergens, ...rest } = body;
        const updated = await updateTemplate(
            db,
            id,
            {
                ...rest,
                ...(allergens ? { allergens: JSON.stringify(allergens) } : {}),
            },
            new Date(),
            templateAudit(existing.channel, "listingtemplate.update", c.var.user.id),
        );
        if (!updated) {
            return c.json({ error: "Not found" }, 404);
        }
        return c.json(templateBody(env, updated));
    },
);

listingtemplateRoutes.delete(
    "/listing-templates/:id",
    describeRoute({
        tags: ["listingtemplates"],
        summary: "Delete a listing template",
        description:
            "Needs `listingtemplate:delete:me`. Soft deletes the caller's own template. A missing or already deleted template is `404` before the ownership check. Listings already posted from it are untouched.",
        responses: {
            200: jsonResponse("The soft-deleted template", templateSchema),
            ...errorResponses(401, 403, 404),
        },
    }),
    requireSession,
    templatePermission,
    async (c) => {
        const id = c.req.param("id");
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        const existing = await readTemplateById(db, id);
        if (!existing) {
            return c.json({ error: "Not found" }, 404);
        }
        if (existing.partnerId !== c.var.user.id) {
            return c.json({ error: "Forbidden" }, 403);
        }
        const deleted = await deleteMyTemplate(
            db,
            id,
            new Date(),
            templateAudit(existing.channel, "listingtemplate.delete", c.var.user.id),
        );
        if (!deleted) {
            return c.json({ error: "Not found" }, 404);
        }
        return c.json(templateBody(env, deleted));
    },
);
