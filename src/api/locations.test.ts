import { beforeAll, describe, expect, it } from "vitest";
import { readMyLocation } from "@/db/queries/location";
import { applyMigrations, auditBy, call, seedActor, seedPartner, testDb } from "./testing";

beforeAll(applyMigrations);

type LocationJson = {
    id: string;
    userId: string;
    label: string | null;
    address: string;
    lat: number;
    lng: number;
    createdAt: string;
};

const body = { label: "Main store", address: "Jl. Mawar 1", lat: -6.2, lng: 106.8 };

describe("GET /me/location", () => {
    it("returns the caller's location", async () => {
        const partner = await seedPartner();
        const response = await call("GET", "/me/location", { token: partner.token });
        expect(response.status).toBe(200);
        const json = await response.json<LocationJson>();
        expect(json).toMatchObject({ id: partner.locationId, userId: partner.userId });
        expect(new Date(json.createdAt).toISOString()).toBe(json.createdAt);
    });

    it("returns 404 when not registered yet", async () => {
        const recipient = await seedActor("verifiedRecipient");
        expect((await call("GET", "/me/location", { token: recipient.token })).status).toBe(404);
    });

    it("returns 401 without a session and 403 for a plain user", async () => {
        expect((await call("GET", "/me/location")).status).toBe(401);
        const viewer = await seedActor();
        expect((await call("GET", "/me/location", { token: viewer.token })).status).toBe(403);
    });
});

describe("PUT /me/location", () => {
    it("creates then updates the single row and audits each write", async () => {
        const recipient = await seedActor("verifiedRecipient");
        const created = await call("PUT", "/me/location", { token: recipient.token, body });
        expect(created.status).toBe(200);
        const first = await created.json<LocationJson>();
        expect(first).toMatchObject(body);

        const updated = await call("PUT", "/me/location", {
            token: recipient.token,
            body: { address: "Jl. Mawar 2", lat: -6.3, lng: 106.9 },
        });
        const second = await updated.json<LocationJson>();
        expect(second).toMatchObject({ id: first.id, address: "Jl. Mawar 2", label: null });
        expect((await readMyLocation(testDb(), recipient.userId))?.address).toBe("Jl. Mawar 2");
        const audit = await auditBy(recipient.userId);
        expect(audit.map((row) => [row.action, row.resource, row.resourceId])).toEqual([
            ["location.update", "location", first.id],
            ["location.update", "location", first.id],
        ]);
    });

    it("returns 400 on an invalid body and writes nothing", async () => {
        const partner = await seedPartner();
        for (const bad of [{ ...body, lat: 200 }, { address: "x" }, { ...body, extra: 1 }]) {
            expect(
                (await call("PUT", "/me/location", { token: partner.token, body: bad })).status,
            ).toBe(400);
        }
        expect(await auditBy(partner.userId)).toEqual([]);
    });

    it("returns 403 for a plain user", async () => {
        const viewer = await seedActor();
        expect((await call("PUT", "/me/location", { token: viewer.token, body })).status).toBe(403);
    });
});

describe("GET /partners/locations and /recipients/locations", () => {
    it("lists partner and recipient locations separately", async () => {
        const viewer = await seedActor();
        const partner = await seedPartner();
        const recipient = await seedActor("verifiedRecipient");
        await call("PUT", "/me/location", { token: recipient.token, body });

        const partners = await call("GET", "/partners/locations", { token: viewer.token });
        expect(partners.status).toBe(200);
        const partnerIds = (await partners.json<{ items: LocationJson[] }>()).items.map(
            (item) => item.userId,
        );
        expect(partnerIds).toContain(partner.userId);
        expect(partnerIds).not.toContain(recipient.userId);

        const recipients = await call("GET", "/recipients/locations", { token: viewer.token });
        const recipientIds = (await recipients.json<{ items: LocationJson[] }>()).items.map(
            (item) => item.userId,
        );
        expect(recipientIds).toContain(recipient.userId);
        expect(recipientIds).not.toContain(partner.userId);
    });

    it("returns 401 without a session", async () => {
        expect((await call("GET", "/partners/locations")).status).toBe(401);
        expect((await call("GET", "/recipients/locations")).status).toBe(401);
    });
});
