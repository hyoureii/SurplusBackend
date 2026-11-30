import { eq } from "drizzle-orm";
import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@/db/db";
import type { Database } from "@/db/db";
import {
    approveKycApplication,
    createKycApplication,
    hasCompleteKycDocuments,
    listKycApplicationsByStatus,
    readKycById,
    readMyKycApplications,
    readPendingKycByUser,
    rejectKycApplication,
} from "./kyc";
import { createKycDocument } from "./kycdocument";
import { auditlog } from "@/db/schemas/auditlog";
import { user } from "@/db/schemas/user";

beforeAll(async () => {
    const migrations = (env as typeof env & { MIGRATIONS: D1Migration[] }).MIGRATIONS;
    await applyD1Migrations(env.DB, migrations);
});

const NOW = new Date("2026-06-01T10:00:00Z");

function audit(actorId: string, action: string, resource = "kyc") {
    return { actorId, action, resource };
}

async function seedUser(db: Database, role?: string) {
    const userId = crypto.randomUUID();
    await db.insert(user).values({
        id: userId,
        name: userId,
        email: `${userId}@example.com`,
        emailVerified: true,
        role: role ?? null,
        createdAt: NOW,
        updatedAt: NOW,
    });
    return userId;
}

describe("kyc", () => {
    it("creates, lists and rejects a duplicate pending application", async () => {
        const db = createDb(env.DB);
        const userId = await seedUser(db);
        const created = await createKycApplication(
            db,
            {
                userId,
                requestedRole: "volunteer",
                now: NOW,
            },
            audit(userId, "kyc.submit"),
        );
        expect(created.status).toBe("pending");
        expect((await readPendingKycByUser(db, userId))?.id).toBe(created.id);

        const mine = await readMyKycApplications(db, userId);
        expect(mine.total).toBe(1);

        const pending = await listKycApplicationsByStatus(db, "pending");
        expect(pending.items.some((row) => row.id === created.id)).toBe(true);
        const approved = await listKycApplicationsByStatus(db, "approved");
        expect(approved.items.some((row) => row.id === created.id)).toBe(false);
    });

    it("approves and rejects with stamps, only from pending", async () => {
        const db = createDb(env.DB);
        const adminId = await seedUser(db, "admin");
        const applicantId = await seedUser(db);
        const approved = await createKycApplication(
            db,
            {
                userId: applicantId,
                requestedRole: "donorPartner",
                now: NOW,
            },
            audit(applicantId, "kyc.submit"),
        );
        const stamped = await approveKycApplication(
            db,
            approved.id,
            adminId,
            NOW,
            audit(adminId, "kyc.approve"),
        );
        expect(stamped).toMatchObject({
            status: "approved",
            reviewedBy: adminId,
        });
        expect(stamped?.reviewedAt).toEqual(NOW);
        const trail = await db.select().from(auditlog).where(eq(auditlog.resourceId, approved.id));
        expect(trail.map((row) => row.action)).toEqual(["kyc.submit", "kyc.approve"]);
        expect(
            await approveKycApplication(
                db,
                approved.id,
                adminId,
                NOW,
                audit(adminId, "kyc.approve"),
            ),
        ).toBeNull();
        expect(
            await rejectKycApplication(
                db,
                approved.id,
                "late",
                adminId,
                NOW,
                audit(adminId, "kyc.reject"),
            ),
        ).toBeNull();

        const rejectedApp = await createKycApplication(
            db,
            {
                userId: applicantId,
                requestedRole: "volunteer",
                now: NOW,
            },
            audit(applicantId, "kyc.submit"),
        );
        const rejected = await rejectKycApplication(
            db,
            rejectedApp.id,
            "documents blurry",
            adminId,
            NOW,
            audit(adminId, "kyc.reject"),
        );
        expect(rejected).toMatchObject({
            status: "rejected",
            rejectionReason: "documents blurry",
            reviewedBy: adminId,
        });
        expect((await readKycById(db, rejectedApp.id))?.rejectionReason).toBe("documents blurry");
    });

    it("checks document completeness per requested role", async () => {
        const db = createDb(env.DB);
        const applicantId = await seedUser(db);
        const application = await createKycApplication(
            db,
            {
                userId: applicantId,
                requestedRole: "donorPartner",
                now: NOW,
            },
            audit(applicantId, "kyc.submit"),
        );
        expect(await hasCompleteKycDocuments(db, application.id)).toBe(false);

        await createKycDocument(
            db,
            {
                id: crypto.randomUUID(),
                kycId: application.id,
                docType: "holderId",
                r2Key: "kyc/holder.png",
                mimeType: "image/png",
                sizeBytes: 10,
                createdAt: NOW,
            },
            audit(applicantId, "kycdocument.upload", "kycdocument"),
        );
        expect(await hasCompleteKycDocuments(db, application.id)).toBe(false);

        await createKycDocument(
            db,
            {
                id: crypto.randomUUID(),
                kycId: application.id,
                docType: "businessLegality",
                r2Key: "kyc/legal.pdf",
                mimeType: "application/pdf",
                sizeBytes: 20,
                createdAt: NOW,
            },
            audit(applicantId, "kycdocument.upload", "kycdocument"),
        );
        expect(await hasCompleteKycDocuments(db, application.id)).toBe(true);
        expect(await hasCompleteKycDocuments(db, "missing")).toBe(false);

        const volunteerApp = await createKycApplication(
            db,
            {
                userId: applicantId,
                requestedRole: "volunteer",
                now: NOW,
            },
            audit(applicantId, "kyc.submit"),
        );
        await createKycDocument(
            db,
            {
                id: crypto.randomUUID(),
                kycId: volunteerApp.id,
                docType: "holderId",
                r2Key: "kyc/holder2.png",
                mimeType: "image/png",
                sizeBytes: 10,
                createdAt: NOW,
            },
            audit(applicantId, "kycdocument.upload", "kycdocument"),
        );
        expect(await hasCompleteKycDocuments(db, volunteerApp.id)).toBe(true);
    });
});
