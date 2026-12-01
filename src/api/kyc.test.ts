import { env } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { readKycById } from "@/db/queries/kyc";
import { listKycDocumentsByKyc } from "@/db/queries/kycdocument";
import { readUserById } from "@/db/queries/user";
import { kyc } from "@/db/schemas/kyc";
import {
    applyMigrations,
    auditBy,
    auditFor,
    call,
    seedActor,
    seedNotificationDevice,
    stubFcm,
    testDb,
} from "./testing";
import type { Actor } from "./testing";

beforeAll(applyMigrations);

afterEach(() => {
    vi.unstubAllGlobals();
});

type KycJson = {
    id: string;
    userId: string;
    requestedRole: string;
    status: string;
    rejectionReason: string | null;
    reviewedAt: string | null;
    reviewedBy: string | null;
    createdAt: string;
};

type DocumentJson = {
    id: string;
    kycId: string;
    docType: string;
    r2Key: string;
    url: string;
};

type Page<T> = { items: T[]; total: number; page: number; limit: number };

async function submit(actor: Actor, requestedRole: string) {
    const response = await call("POST", "/kyc", { token: actor.token, body: { requestedRole } });
    expect(response.status).toBe(201);
    return response.json<KycJson>();
}

async function upload(actor: Actor, kycId: string, docType: string) {
    const r2Key = `kyc/${actor.userId}/${crypto.randomUUID()}`;
    await env.KYC_STORAGE.put(r2Key, "document");
    return call("POST", `/kyc/${kycId}/documents`, {
        token: actor.token,
        body: { docType, r2Key, mimeType: "image/png", sizeBytes: 8 },
    });
}

describe("POST /kyc", () => {
    it("submits a pending application with an audit row", async () => {
        const applicant = await seedActor();
        const created = await submit(applicant, "volunteer");
        expect(created).toMatchObject({
            userId: applicant.userId,
            requestedRole: "volunteer",
            status: "pending",
            reviewedAt: null,
        });
        expect(new Date(created.createdAt).toISOString()).toBe(created.createdAt);
        expect(
            (await auditFor(created.id)).map((row) => [row.action, row.resource, row.actorId]),
        ).toEqual([["kyc.submit", "kyc", applicant.userId]]);
    });

    it("returns 409 when an application is pending or the caller is not a user", async () => {
        const applicant = await seedActor();
        await submit(applicant, "volunteer");
        const duplicate = await call("POST", "/kyc", {
            token: applicant.token,
            body: { requestedRole: "donorPartner" },
        });
        expect(duplicate.status).toBe(409);
        expect(await auditBy(applicant.userId)).toHaveLength(1);

        const partner = await seedActor("donorPartner");
        const wrongRole = await call("POST", "/kyc", {
            token: partner.token,
            body: { requestedRole: "volunteer" },
        });
        expect(wrongRole.status).toBe(409);
        expect(await auditBy(partner.userId)).toEqual([]);
    });

    it("returns 400 and 401 on a bad body or no session", async () => {
        expect((await call("POST", "/kyc", { body: { requestedRole: "volunteer" } })).status).toBe(
            401,
        );
        const applicant = await seedActor();
        for (const body of [{ requestedRole: "admin" }, {}, { requestedRole: "volunteer", x: 1 }]) {
            expect((await call("POST", "/kyc", { token: applicant.token, body })).status).toBe(400);
        }
    });
});

describe("GET /kyc/mine and GET /kyc", () => {
    it("lists the caller's own applications", async () => {
        const applicant = await seedActor();
        const created = await submit(applicant, "volunteer");
        const response = await call("GET", "/kyc/mine", { token: applicant.token });
        expect(response.status).toBe(200);
        const json = await response.json<Page<KycJson>>();
        expect(json).toMatchObject({ total: 1, page: 1, limit: 20 });
        expect(json.items[0]?.id).toBe(created.id);
    });

    it("lets an admin list by status, pending by default", async () => {
        const admin = await seedActor("admin");
        const applicant = await seedActor();
        const pending = await submit(applicant, "volunteer");
        const other = await seedActor();
        const rejected = await submit(other, "volunteer");
        await call("POST", `/kyc/${rejected.id}/reject`, {
            token: admin.token,
            body: { reason: "blurry" },
        });

        const defaults = await (
            await call("GET", "/kyc?limit=50", { token: admin.token })
        ).json<Page<KycJson>>();
        expect(defaults.items.map((item) => item.id)).toContain(pending.id);
        expect(defaults.items.map((item) => item.id)).not.toContain(rejected.id);

        const filtered = await (
            await call("GET", "/kyc?status=rejected&limit=50", { token: admin.token })
        ).json<Page<KycJson>>();
        expect(filtered.items.map((item) => item.id)).toContain(rejected.id);
    });

    it("returns 403 to a non-admin and 400 on a bad status", async () => {
        const applicant = await seedActor();
        expect((await call("GET", "/kyc", { token: applicant.token })).status).toBe(403);
        const admin = await seedActor("admin");
        expect((await call("GET", "/kyc?status=bogus", { token: admin.token })).status).toBe(400);
        expect((await call("GET", "/kyc/mine")).status).toBe(401);
    });
});

describe("POST /kyc/documents/presign", () => {
    it("returns a presigned PUT under the caller's prefix with an audit row", async () => {
        const applicant = await seedActor();
        const response = await call("POST", "/kyc/documents/presign", {
            token: applicant.token,
            body: { mimeType: "application/pdf" },
        });
        expect(response.status).toBe(200);
        const json = await response.json<{ key: string; uploadUrl: string }>();
        expect(json.key).toMatch(new RegExp(`^kyc/${applicant.userId}/[0-9a-f-]{36}$`));
        const url = new URL(json.uploadUrl);
        expect(url.pathname).toBe(`/surplus-kyc/${json.key}`);
        expect(url.searchParams.get("X-Amz-Signature")).toBeTruthy();
        const audit = await auditBy(applicant.userId);
        expect(audit.map((row) => [row.action, row.resource])).toEqual([
            ["kycdocument.presign", "kycdocument"],
        ]);
    });

    it("returns 400 on an unsupported type and 401 without a session", async () => {
        const applicant = await seedActor();
        const response = await call("POST", "/kyc/documents/presign", {
            token: applicant.token,
            body: { mimeType: "text/plain" },
        });
        expect(response.status).toBe(400);
        expect(await auditBy(applicant.userId)).toEqual([]);
        expect(
            (await call("POST", "/kyc/documents/presign", { body: { mimeType: "image/png" } }))
                .status,
        ).toBe(401);
    });
});

describe("POST /kyc/:id/documents", () => {
    it("registers an uploaded document with an audit row", async () => {
        const applicant = await seedActor();
        const application = await submit(applicant, "volunteer");
        const response = await upload(applicant, application.id, "holderId");
        expect(response.status).toBe(201);
        const json = await response.json<DocumentJson>();
        expect(json).toMatchObject({ kycId: application.id, docType: "holderId" });
        expect(new URL(json.url).searchParams.get("X-Amz-Expires")).toBe("900");
        expect(
            (await listKycDocumentsByKyc(testDb(), application.id)).map((row) => row.id),
        ).toEqual([json.id]);
        expect(
            (await auditFor(json.id)).map((row) => [row.action, row.resource, row.actorId]),
        ).toEqual([["kycdocument.upload", "kycdocument", applicant.userId]]);
    });

    it("returns 403 on a key minted for another user or another owner's application", async () => {
        const applicant = await seedActor();
        const intruder = await seedActor();
        const application = await submit(applicant, "volunteer");
        const foreignKey = `kyc/${intruder.userId}/${crypto.randomUUID()}`;
        await env.KYC_STORAGE.put(foreignKey, "x");
        const foreign = await call("POST", `/kyc/${application.id}/documents`, {
            token: applicant.token,
            body: { docType: "holderId", r2Key: foreignKey, mimeType: "image/png", sizeBytes: 1 },
        });
        expect(foreign.status).toBe(403);
        expect((await upload(intruder, application.id, "holderId")).status).toBe(403);
        expect(await listKycDocumentsByKyc(testDb(), application.id)).toEqual([]);
    });

    it("returns 409 when the object is missing or the application is not pending", async () => {
        const applicant = await seedActor();
        const application = await submit(applicant, "volunteer");
        const missing = await call("POST", `/kyc/${application.id}/documents`, {
            token: applicant.token,
            body: {
                docType: "holderId",
                r2Key: `kyc/${applicant.userId}/${crypto.randomUUID()}`,
                mimeType: "image/png",
                sizeBytes: 1,
            },
        });
        expect(missing.status).toBe(409);

        await testDb().update(kyc).set({ status: "rejected" }).where(eq(kyc.id, application.id));
        expect((await upload(applicant, application.id, "holderId")).status).toBe(409);
        expect(await listKycDocumentsByKyc(testDb(), application.id)).toEqual([]);
    });

    it("returns 400 on a bad body and 404 on a missing application", async () => {
        const applicant = await seedActor();
        const application = await submit(applicant, "volunteer");
        const bad = await call("POST", `/kyc/${application.id}/documents`, {
            token: applicant.token,
            body: { docType: "passport", r2Key: "x", mimeType: "image/png", sizeBytes: 1 },
        });
        expect(bad.status).toBe(400);
        expect((await upload(applicant, "missing", "holderId")).status).toBe(404);
    });
});

describe("GET /kyc/:id/documents", () => {
    it("shows documents with presigned URLs to the owner and an admin only", async () => {
        const applicant = await seedActor();
        const admin = await seedActor("admin");
        const stranger = await seedActor();
        const application = await submit(applicant, "volunteer");
        const document = await (
            await upload(applicant, application.id, "holderId")
        ).json<DocumentJson>();

        for (const viewer of [applicant, admin]) {
            const response = await call("GET", `/kyc/${application.id}/documents`, {
                token: viewer.token,
            });
            expect(response.status).toBe(200);
            const json = await response.json<{ items: DocumentJson[] }>();
            expect(json.items.map((item) => item.id)).toEqual([document.id]);
            const url = new URL(json.items[0]?.url ?? "");
            expect(url.pathname).toBe(`/surplus-kyc/${document.r2Key}`);
            expect(url.searchParams.get("X-Amz-Signature")).toBeTruthy();
        }
        expect(
            (await call("GET", `/kyc/${application.id}/documents`, { token: stranger.token }))
                .status,
        ).toBe(403);
        expect((await call("GET", "/kyc/missing/documents", { token: admin.token })).status).toBe(
            404,
        );
    });
});

describe("POST /kyc/:id/approve", () => {
    it("grants the role, stamps the review and audits", async () => {
        const applicant = await seedActor();
        const admin = await seedActor("admin");
        const application = await submit(applicant, "donorPartner");
        await upload(applicant, application.id, "holderId");
        await upload(applicant, application.id, "businessLegality");

        const response = await call("POST", `/kyc/${application.id}/approve`, {
            token: admin.token,
        });
        expect(response.status).toBe(200);
        const json = await response.json<KycJson>();
        expect(json).toMatchObject({ status: "approved", reviewedBy: admin.userId });
        expect(json.reviewedAt).not.toBeNull();
        expect((await readUserById(testDb(), applicant.userId))?.role).toBe("donorPartner");
        expect((await auditFor(application.id)).map((row) => row.action)).toEqual([
            "kyc.submit",
            "kyc.approve",
        ]);
    });

    it("pushes the approval and rejection to the applicant", async () => {
        const applicant = await seedActor();
        const admin = await seedActor("admin");
        await seedNotificationDevice(applicant.userId, "applicant-device");
        const sends = stubFcm();

        const application = await submit(applicant, "volunteer");
        await upload(applicant, application.id, "holderId");
        expect(
            (await call("POST", `/kyc/${application.id}/approve`, { token: admin.token })).status,
        ).toBe(200);
        await vi.waitFor(() => expect(sends).toHaveLength(1));
        expect(sends[0]).toMatchObject({
            token: "applicant-device",
            title: "Verification approved",
            data: { type: "kyc.approved", kycId: application.id },
        });

        const other = await seedActor();
        await seedNotificationDevice(other.userId, "other-device");
        const rejected = await submit(other, "volunteer");
        expect(
            (
                await call("POST", `/kyc/${rejected.id}/reject`, {
                    token: admin.token,
                    body: { reason: "Blurry document" },
                })
            ).status,
        ).toBe(200);
        await vi.waitFor(() => expect(sends).toHaveLength(2));
        expect(sends[1]).toMatchObject({
            token: "other-device",
            title: "Verification rejected",
            data: { type: "kyc.rejected", kycId: rejected.id },
        });
    });

    it("returns 409 on incomplete documents or a non-pending application", async () => {
        const applicant = await seedActor();
        const admin = await seedActor("admin");
        const application = await submit(applicant, "donorPartner");
        await upload(applicant, application.id, "holderId");
        const incomplete = await call("POST", `/kyc/${application.id}/approve`, {
            token: admin.token,
        });
        expect(incomplete.status).toBe(409);
        expect((await readUserById(testDb(), applicant.userId))?.role).toBe("user");
        expect((await readKycById(testDb(), application.id))?.status).toBe("pending");

        const volunteer = await seedActor();
        const volunteerApp = await submit(volunteer, "volunteer");
        await upload(volunteer, volunteerApp.id, "holderId");
        expect(
            (await call("POST", `/kyc/${volunteerApp.id}/approve`, { token: admin.token })).status,
        ).toBe(200);
        expect(
            (await call("POST", `/kyc/${volunteerApp.id}/approve`, { token: admin.token })).status,
        ).toBe(409);
        expect(await auditBy(admin.userId)).toHaveLength(1);
    });

    it("returns 403 to a non-admin and 404 on a missing application", async () => {
        const applicant = await seedActor();
        const application = await submit(applicant, "volunteer");
        expect(
            (await call("POST", `/kyc/${application.id}/approve`, { token: applicant.token }))
                .status,
        ).toBe(403);
        const admin = await seedActor("admin");
        expect((await call("POST", "/kyc/missing/approve", { token: admin.token })).status).toBe(
            404,
        );
    });
});

describe("POST /kyc/:id/reject", () => {
    it("rejects with a reason and audits", async () => {
        const applicant = await seedActor();
        const admin = await seedActor("admin");
        const application = await submit(applicant, "volunteer");
        const response = await call("POST", `/kyc/${application.id}/reject`, {
            token: admin.token,
            body: { reason: "blurry" },
        });
        expect(response.status).toBe(200);
        expect(await response.json<KycJson>()).toMatchObject({
            status: "rejected",
            rejectionReason: "blurry",
            reviewedBy: admin.userId,
        });
        expect((await auditFor(application.id)).map((row) => row.action)).toEqual([
            "kyc.submit",
            "kyc.reject",
        ]);
        expect(
            (
                await call("POST", `/kyc/${application.id}/reject`, {
                    token: admin.token,
                    body: { reason: "again" },
                })
            ).status,
        ).toBe(409);
    });

    it("returns 400, 403 and 404", async () => {
        const applicant = await seedActor();
        const admin = await seedActor("admin");
        const application = await submit(applicant, "volunteer");
        expect(
            (
                await call("POST", `/kyc/${application.id}/reject`, {
                    token: admin.token,
                    body: { reason: "" },
                })
            ).status,
        ).toBe(400);
        expect(
            (
                await call("POST", `/kyc/${application.id}/reject`, {
                    token: applicant.token,
                    body: { reason: "x" },
                })
            ).status,
        ).toBe(403);
        expect(
            (
                await call("POST", "/kyc/missing/reject", {
                    token: admin.token,
                    body: { reason: "x" },
                })
            ).status,
        ).toBe(404);
    });
});
