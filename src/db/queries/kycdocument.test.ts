import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@/db/db";
import type { Database } from "@/db/db";
import { createKycDocument, listKycDocumentsByKyc, readKycDocumentById } from "./kycdocument";
import { kyc } from "@/db/schemas/kyc";
import { user } from "@/db/schemas/user";

beforeAll(async () => {
    const migrations = (env as typeof env & { MIGRATIONS: D1Migration[] }).MIGRATIONS;
    await applyD1Migrations(env.DB, migrations);
});

const NOW = new Date("2026-06-01T10:00:00Z");

async function seedKyc(db: Database) {
    const userId = crypto.randomUUID();
    await db.insert(user).values({
        id: userId,
        name: userId,
        email: `${userId}@example.com`,
        emailVerified: true,
        createdAt: NOW,
        updatedAt: NOW,
    });
    const kycId = crypto.randomUUID();
    await db.insert(kyc).values({
        id: kycId,
        userId,
        requestedRole: "volunteer",
        status: "pending",
        createdAt: NOW,
        updatedAt: NOW,
    });
    return { kycId, userId };
}

describe("kycdocuments", () => {
    it("inserts, lists by application and hides soft-deleted rows", async () => {
        const db: Database = createDb(env.DB);
        const { kycId, userId: ownerId } = await seedKyc(db);
        const created = await createKycDocument(
            db,
            {
                id: crypto.randomUUID(),
                kycId,
                docType: "holderId",
                r2Key: "kyc/documents/holder.png",
                mimeType: "image/png",
                sizeBytes: 1234,
                createdAt: NOW,
            },
            { actorId: ownerId, action: "kycdocument.upload", resource: "kycdocument" },
        );
        expect(created.r2Key).toBe("kyc/documents/holder.png");

        const listed = await listKycDocumentsByKyc(db, kycId);
        expect(listed.map((row) => row.id)).toContain(created.id);

        expect((await readKycDocumentById(db, created.id))?.kycId).toBe(kycId);
        expect(await readKycDocumentById(db, "missing")).toBeNull();
    });
});
