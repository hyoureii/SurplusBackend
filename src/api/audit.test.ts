import { beforeAll, describe, expect, it } from "vitest";
import { applyMigrations, call, seedActor } from "./testing";

beforeAll(applyMigrations);

type AuditJson = {
    id: string;
    actorId: string;
    action: string;
    resource: string;
    resourceId: string | null;
    metadata: unknown;
    createdAt: string;
};

type Page = { items: AuditJson[]; total: number; page: number; limit: number };

async function readAudit(token: string, query: string) {
    const response = await call("GET", `/audit${query}`, { token });
    expect(response.status).toBe(200);
    return response.json<Page>();
}

describe("GET /audit", () => {
    it("filters by actor, action and resource, newest first", async () => {
        const admin = await seedActor("admin");
        const actor = await seedActor();
        const created = await (
            await call("POST", "/kyc", { token: actor.token, body: { requestedRole: "volunteer" } })
        ).json<{ id: string }>();
        await call("POST", "/kyc/documents/presign", {
            token: actor.token,
            body: { mimeType: "image/png" },
        });

        const byActor = await readAudit(admin.token, `?actorId=${actor.userId}`);
        expect(byActor).toMatchObject({ total: 2, page: 1, limit: 20 });
        expect(byActor.items.map((row) => row.action)).toEqual([
            "kycdocument.presign",
            "kyc.submit",
        ]);
        const [presign, submit] = byActor.items;
        expect(new Date(submit?.createdAt ?? "").toISOString()).toBe(submit?.createdAt);
        expect(submit).toMatchObject({ resource: "kyc", resourceId: created.id, metadata: null });
        expect(presign?.metadata).toMatchObject({ mimeType: "image/png" });

        const byAction = await readAudit(
            admin.token,
            `?actorId=${actor.userId}&action=kyc.submit&resource=kyc`,
        );
        expect(byAction.items.map((row) => row.resourceId)).toEqual([created.id]);

        const paged = await readAudit(admin.token, `?actorId=${actor.userId}&limit=1&page=2`);
        expect(paged).toMatchObject({ total: 2, page: 2, limit: 1 });
        expect(paged.items.map((row) => row.action)).toEqual(["kyc.submit"]);

        const none = await readAudit(admin.token, `?actorId=${actor.userId}&resource=listing`);
        expect(none.total).toBe(0);
    });

    it("returns 400, 401 and 403", async () => {
        expect((await call("GET", "/audit")).status).toBe(401);
        for (const role of ["user", "donorPartner", "verifiedRecipient", "volunteer"] as const) {
            const actor = await seedActor(role);
            expect((await call("GET", "/audit", { token: actor.token })).status).toBe(403);
        }
        const admin = await seedActor("admin");
        expect((await call("GET", "/audit?limit=0", { token: admin.token })).status).toBe(400);
        expect((await call("GET", "/audit?action=", { token: admin.token })).status).toBe(400);
    });
});
