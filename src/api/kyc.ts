import { Hono } from "hono";
import { describeRoute, validator } from "hono-openapi";
import { z } from "zod";
import { errorResponses, jsonResponse, paginated } from "@/api/openapi";
import { pageQuerySchema, serializeRow, validationHook } from "@/api/shared";
import { createDb } from "@/db/db";
import { createAuditLogEntry } from "@/db/queries/auditlog";
import type { AuditEntry } from "@/db/queries/auditlog";
import {
    approveKycApplication,
    createKycApplication,
    hasCompleteKycDocuments,
    listKycApplicationsByStatus,
    readKycById,
    readMyKycApplications,
    readPendingKycByUser,
    rejectKycApplication,
} from "@/db/queries/kyc";
import { createKycDocument, listKycDocumentsByKyc } from "@/db/queries/kycdocument";
import type { KycDocument } from "@/db/queries/kycdocument";
import { kycInsertSchema, kycRequestedRole, kycStatus } from "@/db/schemas/kyc";
import {
    KYC_DOCUMENT_URL_TTL_SECONDS,
    kycDocumentType,
    kycdocumentInsertSchema,
} from "@/db/schemas/kycdocument";
import { parseRole } from "@/lib/access-control";
import { parseEnv, type Env } from "@/lib/env";
import { notifyUser } from "@/lib/push";
import { presignGet, presignPut } from "@/lib/storage";
import { hasPermission, requirePermission } from "@/middleware/permission";
import { requireSession, type AuthEnv } from "@/middleware/session";

export const kycRoutes = new Hono<AuthEnv>();

const KYC_DOCUMENT_MIME_TYPES = ["image/jpeg", "image/png", "image/webp", "application/pdf"];

const kycDocumentMimeType = z.enum(KYC_DOCUMENT_MIME_TYPES);

const submitSchema = z.strictObject({ requestedRole: kycRequestedRole });

const listQuerySchema = pageQuerySchema.extend({ status: kycStatus.default("pending") });

const rejectSchema = z.strictObject({ reason: z.string().min(1) });

const presignSchema = z.strictObject({ mimeType: z.string().min(1) });

const registerDocumentSchema = z.strictObject({
    docType: kycDocumentType,
    r2Key: z.string().min(1),
    mimeType: kycDocumentMimeType,
    sizeBytes: z.number().int().min(1),
});

const kycApplicationSchema = kycInsertSchema
    .omit({ deletedAt: true })
    .extend({
        rejectionReason: z.string().nullable(),
        reviewedAt: z.iso.datetime().nullable(),
        reviewedBy: z.string().nullable(),
        createdAt: z.iso.datetime(),
        updatedAt: z.iso.datetime(),
    })
    .meta({ ref: "KycApplication" });

const kycDocumentSchema = kycdocumentInsertSchema
    .omit({ deletedAt: true })
    .extend({ createdAt: z.iso.datetime(), url: z.string() })
    .meta({ ref: "KycDocument" });

const presignResponseSchema = z.object({ key: z.string(), uploadUrl: z.string() });

const kycDocumentListSchema = z.object({ items: z.array(kycDocumentSchema) });

function kycAudit(actorId: string, action: string) {
    return { actorId, action, resource: "kyc" } satisfies AuditEntry;
}

async function documentBody(env: Env, row: KycDocument) {
    return {
        ...serializeRow(row),
        url: await presignGet(env, "kyc", row.r2Key, KYC_DOCUMENT_URL_TTL_SECONDS),
    };
}

kycRoutes.post(
    "/kyc",
    describeRoute({
        tags: ["kyc"],
        summary: "Submit a KYC application",
        description:
            "Needs `kyc:submit`. Only a caller whose role is `user` may submit, and only one application may be pending.",
        responses: {
            201: jsonResponse("The created application", kycApplicationSchema),
            ...errorResponses(400, 401, 403, 409),
        },
    }),
    requireSession,
    requirePermission({ kyc: ["submit"] }),
    validator("json", submitSchema, validationHook),
    async (c) => {
        const body = c.req.valid("json");
        if (parseRole(c.var.user.role) !== "user") {
            return c.json({ error: "Only a user may submit a KYC application" }, 409);
        }
        const db = createDb(c.env.DB);
        if (await readPendingKycByUser(db, c.var.user.id)) {
            return c.json({ error: "An application is already pending" }, 409);
        }
        const created = await createKycApplication(
            db,
            { userId: c.var.user.id, requestedRole: body.requestedRole, now: new Date() },
            kycAudit(c.var.user.id, "kyc.submit"),
        );
        return c.json(serializeRow(created), 201);
    },
);

kycRoutes.get(
    "/kyc/mine",
    describeRoute({
        tags: ["kyc"],
        summary: "List the caller's own KYC applications",
        description: "Needs `kyc:read:me`. Returns only the caller's applications, newest first.",
        responses: {
            200: jsonResponse(
                "A page of the caller's applications",
                paginated(kycApplicationSchema),
            ),
            ...errorResponses(400, 401, 403),
        },
    }),
    requireSession,
    requirePermission({ kyc: ["read:me"] }),
    validator("query", pageQuerySchema, validationHook),
    async (c) => {
        const query = c.req.valid("query");
        const page = await readMyKycApplications(
            createDb(c.env.DB),
            c.var.user.id,
            query.page,
            query.limit,
        );
        return c.json({ ...page, items: page.items.map(serializeRow) });
    },
);

kycRoutes.get(
    "/kyc",
    describeRoute({
        tags: ["kyc"],
        summary: "List KYC applications for review",
        description:
            "Needs `kyc:list`, which only admin holds. Filters by `status`, `pending` by default, newest first.",
        responses: {
            200: jsonResponse("A page of applications", paginated(kycApplicationSchema)),
            ...errorResponses(400, 401, 403),
        },
    }),
    requireSession,
    requirePermission({ kyc: ["list"] }),
    validator("query", listQuerySchema, validationHook),
    async (c) => {
        const query = c.req.valid("query");
        const page = await listKycApplicationsByStatus(
            createDb(c.env.DB),
            query.status,
            query.page,
            query.limit,
        );
        return c.json({ ...page, items: page.items.map(serializeRow) });
    },
);

kycRoutes.post(
    "/kyc/documents/presign",
    describeRoute({
        tags: ["kyc"],
        summary: "Presign a KYC document upload",
        description:
            "Needs `kycdocument:upload`, which every authenticated role holds. First step of a two-step upload: the client sends the file with a `PUT` straight to R2 at the returned `uploadUrl`, then registers it through `POST /kyc/:id/documents`. The server picks the key as `kyc/<callerId>/<uuid>`. Supported types are `image/jpeg`, `image/png`, `image/webp` and `application/pdf`.",
        responses: {
            200: jsonResponse("The object key and the presigned PUT URL", presignResponseSchema),
            ...errorResponses(400, 401, 403),
        },
    }),
    requireSession,
    requirePermission({ kycdocument: ["upload"] }),
    validator("json", presignSchema, validationHook),
    async (c) => {
        const body = c.req.valid("json");
        if (!KYC_DOCUMENT_MIME_TYPES.includes(body.mimeType)) {
            return c.json({ error: "Unsupported document type" }, 400);
        }
        const env = parseEnv(c.env);
        const key = `kyc/${c.var.user.id}/${crypto.randomUUID()}`;
        const uploadUrl = await presignPut(env, "kyc", key);
        await createAuditLogEntry(createDb(c.env.DB), {
            id: crypto.randomUUID(),
            actorId: c.var.user.id,
            action: "kycdocument.presign",
            resource: "kycdocument",
            resourceId: null,
            metadata: JSON.stringify({ key, mimeType: body.mimeType }),
            createdAt: new Date(),
        });
        return c.json({ key, uploadUrl });
    },
);

kycRoutes.post(
    "/kyc/:id/approve",
    describeRoute({
        tags: ["kyc"],
        summary: "Approve a KYC application",
        description:
            "Needs `kyc:approve`, which only admin holds. Grants the requested role, then stamps `reviewedBy` and `reviewedAt`. The application must be `pending` and its documents complete: `donorPartner` needs both `holderId` and `businessLegality`, every other role needs `holderId`.",
        responses: {
            200: jsonResponse("The approved application", kycApplicationSchema),
            ...errorResponses(401, 403, 404, 409),
        },
    }),
    requireSession,
    requirePermission({ kyc: ["approve"] }),
    async (c) => {
        const id = c.req.param("id");
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        const existing = await readKycById(db, id);
        if (!existing) {
            return c.json({ error: "Not found" }, 404);
        }
        if (existing.status !== "pending") {
            return c.json({ error: "Application is not pending" }, 409);
        }
        if (!(await hasCompleteKycDocuments(db, id))) {
            return c.json({ error: "Documents are incomplete" }, 409);
        }
        await c.var.auth.api.setRole({
            body: {
                userId: existing.userId,
                role: kycRequestedRole.parse(existing.requestedRole),
            },
            headers: c.req.raw.headers,
        });
        const approved = await approveKycApplication(
            db,
            id,
            c.var.user.id,
            new Date(),
            kycAudit(c.var.user.id, "kyc.approve"),
        );
        if (!approved) {
            return c.json({ error: "Application is not pending" }, 409);
        }
        await notifyUser(db, c.executionCtx, env, approved.userId, {
            type: "kyc.approved",
            kycId: approved.id,
        });
        return c.json(serializeRow(approved));
    },
);

kycRoutes.post(
    "/kyc/:id/reject",
    describeRoute({
        tags: ["kyc"],
        summary: "Reject a KYC application",
        description:
            "Needs `kyc:reject`, which only admin holds. The application must be `pending`, and the `reason` is stored as `rejectionReason`.",
        responses: {
            200: jsonResponse("The rejected application", kycApplicationSchema),
            ...errorResponses(400, 401, 403, 404, 409),
        },
    }),
    requireSession,
    requirePermission({ kyc: ["reject"] }),
    validator("json", rejectSchema, validationHook),
    async (c) => {
        const body = c.req.valid("json");
        const id = c.req.param("id");
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        if (!(await readKycById(db, id))) {
            return c.json({ error: "Not found" }, 404);
        }
        const rejected = await rejectKycApplication(
            db,
            id,
            body.reason,
            c.var.user.id,
            new Date(),
            kycAudit(c.var.user.id, "kyc.reject"),
        );
        if (!rejected) {
            return c.json({ error: "Application is not pending" }, 409);
        }
        await notifyUser(db, c.executionCtx, env, rejected.userId, {
            type: "kyc.rejected",
            kycId: rejected.id,
        });
        return c.json(serializeRow(rejected));
    },
);

kycRoutes.post(
    "/kyc/:id/documents",
    describeRoute({
        tags: ["kyc"],
        summary: "Register an uploaded KYC document",
        description:
            "Needs `kycdocument:upload`, which every authenticated role holds. Second step of the two-step upload of `POST /kyc/documents/presign`. Only the applicant may register, the `r2Key` must start with `kyc/<callerId>/`, the application must be `pending` and the object must already exist in R2.",
        responses: {
            201: jsonResponse(
                "The registered document with a presigned GET URL",
                kycDocumentSchema,
            ),
            ...errorResponses(400, 401, 403, 404, 409),
        },
    }),
    requireSession,
    requirePermission({ kycdocument: ["upload"] }),
    validator("json", registerDocumentSchema, validationHook),
    async (c) => {
        const body = c.req.valid("json");
        const id = c.req.param("id");
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        const application = await readKycById(db, id);
        if (!application) {
            return c.json({ error: "Not found" }, 404);
        }
        if (application.userId !== c.var.user.id) {
            return c.json({ error: "Forbidden" }, 403);
        }
        if (!body.r2Key.startsWith(`kyc/${c.var.user.id}/`)) {
            return c.json({ error: "Forbidden" }, 403);
        }
        if (application.status !== "pending") {
            return c.json({ error: "Application is not pending" }, 409);
        }
        if (!(await c.env.KYC_STORAGE.head(body.r2Key))) {
            return c.json({ error: "Uploaded object not found" }, 409);
        }
        const now = new Date();
        const created = await createKycDocument(
            db,
            { ...body, id: crypto.randomUUID(), kycId: id, createdAt: now },
            { actorId: c.var.user.id, action: "kycdocument.upload", resource: "kycdocument" },
        );
        return c.json(await documentBody(env, created), 201);
    },
);

kycRoutes.get(
    "/kyc/:id/documents",
    describeRoute({
        tags: ["kyc"],
        summary: "List the documents of a KYC application",
        description:
            "Needs `kycdocument:read:me`. The caller must be the applicant, or hold `kycdocument:read`, which only admin does. Each `url` is a presigned GET URL that expires after 15 minutes, so the client calls this route again for a fresh one.",
        responses: {
            200: jsonResponse("Every document of the application", kycDocumentListSchema),
            ...errorResponses(401, 403, 404),
        },
    }),
    requireSession,
    requirePermission({ kycdocument: ["read:me"] }),
    async (c) => {
        const id = c.req.param("id");
        const env = parseEnv(c.env);
        const db = createDb(c.env.DB);
        const application = await readKycById(db, id);
        if (!application) {
            return c.json({ error: "Not found" }, 404);
        }
        if (
            application.userId !== c.var.user.id &&
            !(await hasPermission(c.var.auth, c.var.user, { kycdocument: ["read"] }))
        ) {
            return c.json({ error: "Forbidden" }, 403);
        }
        const documents = await listKycDocumentsByKyc(db, id);
        return c.json({ items: await Promise.all(documents.map((row) => documentBody(env, row))) });
    },
);
