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
import { kycRequestedRole, kycStatus } from "@/db/schemas/kyc";
import { KYC_DOCUMENT_URL_TTL_SECONDS, kycDocumentType } from "@/db/schemas/kycdocument";
import { parseRole } from "@/lib/access-control";
import { parseEnv, type Env } from "@/lib/env";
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

function kycAudit(actorId: string, action: string) {
    return { actorId, action, resource: "kyc" } satisfies AuditEntry;
}

async function documentBody(env: Env, row: KycDocument) {
    return {
        ...serializeRow(row),
        url: await presignGet(env, "kyc", row.r2Key, KYC_DOCUMENT_URL_TTL_SECONDS),
    };
}

kycRoutes.post("/kyc", requireSession, requirePermission({ kyc: ["submit"] }), async (c) => {
    const parsed = submitSchema.safeParse(await readJsonBody(c));
    if (!parsed.success) {
        return c.json(invalidBody(parsed.error), 400);
    }
    if (parseRole(c.var.user.role) !== "user") {
        return c.json({ error: "Only a user may submit a KYC application" }, 409);
    }
    const db = createDb(c.env.DB);
    if (await readPendingKycByUser(db, c.var.user.id)) {
        return c.json({ error: "An application is already pending" }, 409);
    }
    const created = await createKycApplication(
        db,
        { userId: c.var.user.id, requestedRole: parsed.data.requestedRole, now: new Date() },
        kycAudit(c.var.user.id, "kyc.submit"),
    );
    return c.json(serializeRow(created), 201);
});

kycRoutes.get("/kyc/mine", requireSession, requirePermission({ kyc: ["read:me"] }), async (c) => {
    const parsed = pageQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
        return c.json(invalidQuery(parsed.error), 400);
    }
    const page = await readMyKycApplications(
        createDb(c.env.DB),
        c.var.user.id,
        parsed.data.page,
        parsed.data.limit,
    );
    return c.json({ ...page, items: page.items.map(serializeRow) });
});

kycRoutes.get("/kyc", requireSession, requirePermission({ kyc: ["list"] }), async (c) => {
    const parsed = listQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
        return c.json(invalidQuery(parsed.error), 400);
    }
    const page = await listKycApplicationsByStatus(
        createDb(c.env.DB),
        parsed.data.status,
        parsed.data.page,
        parsed.data.limit,
    );
    return c.json({ ...page, items: page.items.map(serializeRow) });
});

kycRoutes.post(
    "/kyc/documents/presign",
    requireSession,
    requirePermission({ kycdocument: ["upload"] }),
    async (c) => {
        const parsed = presignSchema.safeParse(await readJsonBody(c));
        if (!parsed.success) {
            return c.json(invalidBody(parsed.error), 400);
        }
        if (!KYC_DOCUMENT_MIME_TYPES.includes(parsed.data.mimeType)) {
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
            metadata: JSON.stringify({ key, mimeType: parsed.data.mimeType }),
            createdAt: new Date(),
        });
        return c.json({ key, uploadUrl });
    },
);

kycRoutes.post(
    "/kyc/:id/approve",
    requireSession,
    requirePermission({ kyc: ["approve"] }),
    async (c) => {
        const id = c.req.param("id");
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
        return c.json(serializeRow(approved));
    },
);

kycRoutes.post(
    "/kyc/:id/reject",
    requireSession,
    requirePermission({ kyc: ["reject"] }),
    async (c) => {
        const parsed = rejectSchema.safeParse(await readJsonBody(c));
        if (!parsed.success) {
            return c.json(invalidBody(parsed.error), 400);
        }
        const id = c.req.param("id");
        const db = createDb(c.env.DB);
        if (!(await readKycById(db, id))) {
            return c.json({ error: "Not found" }, 404);
        }
        const rejected = await rejectKycApplication(
            db,
            id,
            parsed.data.reason,
            c.var.user.id,
            new Date(),
            kycAudit(c.var.user.id, "kyc.reject"),
        );
        if (!rejected) {
            return c.json({ error: "Application is not pending" }, 409);
        }
        return c.json(serializeRow(rejected));
    },
);

kycRoutes.post(
    "/kyc/:id/documents",
    requireSession,
    requirePermission({ kycdocument: ["upload"] }),
    async (c) => {
        const parsed = registerDocumentSchema.safeParse(await readJsonBody(c));
        if (!parsed.success) {
            return c.json(invalidBody(parsed.error), 400);
        }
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
        if (!parsed.data.r2Key.startsWith(`kyc/${c.var.user.id}/`)) {
            return c.json({ error: "Forbidden" }, 403);
        }
        if (application.status !== "pending") {
            return c.json({ error: "Application is not pending" }, 409);
        }
        if (!(await c.env.KYC_STORAGE.head(parsed.data.r2Key))) {
            return c.json({ error: "Uploaded object not found" }, 409);
        }
        const now = new Date();
        const created = await createKycDocument(
            db,
            { ...parsed.data, id: crypto.randomUUID(), kycId: id, createdAt: now },
            { actorId: c.var.user.id, action: "kycdocument.upload", resource: "kycdocument" },
        );
        return c.json(await documentBody(env, created), 201);
    },
);

kycRoutes.get(
    "/kyc/:id/documents",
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
