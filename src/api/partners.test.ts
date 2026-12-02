import { beforeAll, describe, expect, it } from "vitest";
import { readUserById } from "@/db/queries/user";
import { applyMigrations, auditBy, call, seedActor, testDb } from "./testing";

beforeAll(applyMigrations);

const path = "/me/halal-certificate";

describe("PUT /me/halal-certificate", () => {
    it("sets then clears the number on a donorPartner and audits each write", async () => {
        const partner = await seedActor("donorPartner");
        const set = await call("PUT", path, {
            token: partner.token,
            body: { number: "ID-123-456" },
        });
        expect(set.status).toBe(200);
        expect(await set.json()).toEqual({ halalCertNumber: "ID-123-456" });
        expect((await readUserById(testDb(), partner.userId))?.halalCertNumber).toBe("ID-123-456");

        const cleared = await call("PUT", path, {
            token: partner.token,
            body: { number: null },
        });
        expect(cleared.status).toBe(200);
        expect(await cleared.json()).toEqual({ halalCertNumber: null });
        expect((await readUserById(testDb(), partner.userId))?.halalCertNumber).toBeNull();

        const audit = await auditBy(partner.userId);
        expect(
            audit.map((row) => [
                row.action,
                row.resource,
                row.resourceId,
                JSON.parse(row.metadata ?? "{}"),
            ]),
        ).toEqual([
            ["user.halalCertificate.update", "user", partner.userId, { previous: null }],
            ["user.halalCertificate.update", "user", partner.userId, { previous: "ID-123-456" }],
        ]);
    });

    it("carries the previous value into the audit metadata", async () => {
        const partner = await seedActor("donorPartner");
        await call("PUT", path, { token: partner.token, body: { number: "CERT-1" } });
        await call("PUT", path, { token: partner.token, body: { number: "CERT-2" } });
        const audit = await auditBy(partner.userId);
        expect(JSON.parse(audit[1]?.metadata ?? "{}")).toEqual({ previous: "CERT-1" });
    });

    it("returns 400 on an invalid body and writes nothing", async () => {
        const partner = await seedActor("donorPartner");
        for (const body of [
            {},
            { number: "" },
            { number: "   " },
            { number: "x".repeat(65) },
            { number: "ok", extra: 1 },
        ]) {
            expect((await call("PUT", path, { token: partner.token, body })).status).toBe(400);
        }
        expect(await auditBy(partner.userId)).toEqual([]);
    });

    it("returns 403 for a non-partner and 401 without a session", async () => {
        const viewer = await seedActor();
        expect(
            (await call("PUT", path, { token: viewer.token, body: { number: "CERT-1" } })).status,
        ).toBe(403);
        expect((await call("PUT", path, { body: { number: "CERT-1" } })).status).toBe(401);
    });

    it("trims the stored number", async () => {
        const partner = await seedActor("donorPartner");
        const response = await call("PUT", path, {
            token: partner.token,
            body: { number: "  ID-999  " },
        });
        expect(await response.json()).toEqual({ halalCertNumber: "ID-999" });
    });
});

describe("GET /me", () => {
    it("exposes halalCertNumber to the partner", async () => {
        const partner = await seedActor("donorPartner");
        await call("PUT", path, { token: partner.token, body: { number: "ID-123-456" } });
        const response = await call("GET", "/me", { token: partner.token });
        expect(response.status).toBe(200);
        const json = await response.json<{ user: { halalCertNumber: string | null } }>();
        expect(json.user.halalCertNumber).toBe("ID-123-456");
    });
});
