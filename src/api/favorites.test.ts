import { beforeAll, describe, expect, it } from "vitest";
import { listMyFavorites } from "@/db/queries/favorite";
import { applyMigrations, auditBy, call, seedActor, seedPartner, testDb } from "./testing";

beforeAll(applyMigrations);

type FavoriteJson = {
    id: string;
    userId: string;
    partnerId: string;
    createdAt: string;
    deletedAt: string | null;
};

type FavoriteItemJson = FavoriteJson & {
    partnerName: string;
    partnerImage: string | null;
    locationLat: number;
    locationLng: number;
    locationAddress: string;
};

type Page = { items: FavoriteItemJson[]; total: number; page: number; limit: number };

describe("favorites", () => {
    it("marks, lists, unmarks and restores a partner with one audit row each", async () => {
        const fan = await seedActor();
        const partner = await seedPartner();

        const created = await call("POST", "/favorites", {
            token: fan.token,
            body: { partnerId: partner.userId },
        });
        expect(created.status).toBe(201);
        const createdJson = await created.json<FavoriteJson>();
        expect(createdJson).toMatchObject({
            userId: fan.userId,
            partnerId: partner.userId,
            deletedAt: null,
        });
        expect(new Date(createdJson.createdAt).toISOString()).toBe(createdJson.createdAt);

        const listed = await call("GET", "/favorites", { token: fan.token });
        expect(listed.status).toBe(200);
        const page = await listed.json<Page>();
        expect(page).toMatchObject({ total: 1, page: 1, limit: 20 });
        expect(page.items[0]).toMatchObject({ partnerId: partner.userId });
        expect(typeof page.items[0]?.partnerName).toBe("string");
        expect(typeof page.items[0]?.locationLat).toBe("number");

        const deleted = await call("DELETE", `/favorites/${partner.userId}`, { token: fan.token });
        expect(deleted.status).toBe(200);
        expect((await deleted.json<FavoriteJson>()).deletedAt).not.toBeNull();
        expect((await listMyFavorites(testDb(), fan.userId)).total).toBe(0);

        const restored = await call("POST", "/favorites", {
            token: fan.token,
            body: { partnerId: partner.userId },
        });
        expect((await restored.json<FavoriteJson>()).id).toBe(createdJson.id);
        expect((await listMyFavorites(testDb(), fan.userId)).total).toBe(1);

        const audit = await auditBy(fan.userId);
        expect(audit.map((row) => [row.action, row.resource, row.resourceId])).toEqual([
            ["favorite.create", "favorite", createdJson.id],
            ["favorite.delete", "favorite", createdJson.id],
            ["favorite.create", "favorite", createdJson.id],
        ]);
    });

    it("returns 409 when the target is not a donor partner", async () => {
        const fan = await seedActor();
        const recipient = await seedActor("verifiedRecipient");
        for (const partnerId of [recipient.userId, "missing"]) {
            const response = await call("POST", "/favorites", {
                token: fan.token,
                body: { partnerId },
            });
            expect(response.status).toBe(409);
        }
        expect(await auditBy(fan.userId)).toEqual([]);
    });

    it("returns 404 when unmarking a partner that is not marked", async () => {
        const fan = await seedActor();
        const partner = await seedPartner();
        expect(
            (await call("DELETE", `/favorites/${partner.userId}`, { token: fan.token })).status,
        ).toBe(404);
        expect(await auditBy(fan.userId)).toEqual([]);
    });

    it("returns 400 and 401 on bad input or no session", async () => {
        const fan = await seedActor();
        expect((await call("GET", "/favorites")).status).toBe(401);
        expect((await call("POST", "/favorites", { body: { partnerId: "x" } })).status).toBe(401);
        expect((await call("DELETE", "/favorites/x")).status).toBe(401);
        expect(
            (await call("POST", "/favorites", { token: fan.token, body: { partnerId: "" } }))
                .status,
        ).toBe(400);
        expect((await call("GET", "/favorites?limit=0", { token: fan.token })).status).toBe(400);
    });
});
