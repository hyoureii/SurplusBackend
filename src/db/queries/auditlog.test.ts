import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@/db/db";
import { createAuditLogEntry, readAuditLogs } from "./auditlog";
import { user } from "@/db/schemas/user";

beforeAll(async () => {
    const migrations = (env as typeof env & { MIGRATIONS: D1Migration[] }).MIGRATIONS;
    await applyD1Migrations(env.DB, migrations);
});

const NOW = new Date("2026-06-01T10:00:00Z");

describe("auditlog", () => {
    it("inserts and reads back with filters and pagination", async () => {
        const db = createDb(env.DB);
        const actorId = crypto.randomUUID();
        await db.insert(user).values({
            id: actorId,
            name: actorId,
            email: `${actorId}@example.com`,
            emailVerified: true,
            createdAt: NOW,
            updatedAt: NOW,
        });
        const marker = `kyc.approve-${crypto.randomUUID().slice(0, 8)}`;
        for (let i = 0; i < 3; i += 1) {
            await createAuditLogEntry(db, {
                id: crypto.randomUUID(),
                actorId,
                action: marker,
                resource: "kyc",
                resourceId: `kyc-${i}`,
                metadata: null,
                createdAt: new Date(NOW.getTime() + i * 1000),
            });
        }
        await createAuditLogEntry(db, {
            id: crypto.randomUUID(),
            actorId,
            action: "reservation.cancel",
            resource: "reservation",
            resourceId: null,
            metadata: null,
            createdAt: NOW,
        });

        const filtered = await readAuditLogs(db, { action: marker }, 1, 2);
        expect(filtered).toMatchObject({ total: 3, page: 1, limit: 2 });
        expect(filtered.items).toHaveLength(2);
        expect(filtered.items[0]?.resourceId).toBe("kyc-2");

        const byActor = await readAuditLogs(db, { actorId, resource: "kyc" });
        expect(byActor.total).toBe(3);

        expect(
            (await readAuditLogs(db, { actorId, action: marker, resource: "reservation" })).total,
        ).toBe(0);
    });
});
