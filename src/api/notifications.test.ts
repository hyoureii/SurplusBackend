import { beforeAll, describe, expect, it } from "vitest";
import { listMyNotificationDevices } from "@/db/queries/notificationdevice";
import { readMyNotificationPreference } from "@/db/queries/notificationpreference";
import { readUserById } from "@/db/queries/user";
import { applyMigrations, auditBy, call, seedActor, testDb } from "./testing";

beforeAll(applyMigrations);

type DeviceJson = {
    id: string;
    userId: string;
    token: string;
    platform: string;
    createdAt: string;
    deletedAt: string | null;
};

describe("notification devices", () => {
    it("registers, upserts on the token, lists and unregisters with audit rows", async () => {
        const actor = await seedActor();
        const first = await call("POST", "/me/notification-devices", {
            token: actor.token,
            body: { token: "expo-1", platform: "android" },
        });
        expect(first.status).toBe(200);
        const firstJson = await first.json<DeviceJson>();
        expect(firstJson).toMatchObject({ userId: actor.userId, token: "expo-1" });
        expect(new Date(firstJson.createdAt).toISOString()).toBe(firstJson.createdAt);

        const again = await call("POST", "/me/notification-devices", {
            token: actor.token,
            body: { token: "expo-1", platform: "ios" },
        });
        expect(await again.json<DeviceJson>()).toMatchObject({ id: firstJson.id, platform: "ios" });

        const listed = await call("GET", "/me/notification-devices", { token: actor.token });
        expect(listed.status).toBe(200);
        expect((await listed.json<{ items: DeviceJson[] }>()).items.map((row) => row.id)).toEqual([
            firstJson.id,
        ]);

        const removed = await call("DELETE", `/me/notification-devices/${firstJson.id}`, {
            token: actor.token,
        });
        expect(removed.status).toBe(200);
        expect((await removed.json<DeviceJson>()).deletedAt).not.toBeNull();
        expect(await listMyNotificationDevices(testDb(), actor.userId)).toEqual([]);
        expect(
            (
                await call("DELETE", `/me/notification-devices/${firstJson.id}`, {
                    token: actor.token,
                })
            ).status,
        ).toBe(404);

        const audit = await auditBy(actor.userId);
        expect(audit.map((row) => [row.action, row.resource, row.resourceId])).toEqual([
            ["notification.register", "notificationdevice", firstJson.id],
            ["notification.register", "notificationdevice", firstJson.id],
            ["notification.unregister", "notificationdevice", firstJson.id],
        ]);
    });

    it("returns 403 when unregistering another user's device", async () => {
        const owner = await seedActor();
        const intruder = await seedActor();
        const device = await (
            await call("POST", "/me/notification-devices", {
                token: owner.token,
                body: { token: "expo-2", platform: "android" },
            })
        ).json<DeviceJson>();
        expect(
            (
                await call("DELETE", `/me/notification-devices/${device.id}`, {
                    token: intruder.token,
                })
            ).status,
        ).toBe(403);
        expect(await listMyNotificationDevices(testDb(), owner.userId)).toHaveLength(1);
        expect(await auditBy(intruder.userId)).toEqual([]);
    });

    it("returns 400 and 401 on a bad body or no session", async () => {
        const actor = await seedActor();
        for (const body of [
            { token: "", platform: "android" },
            { token: "x", platform: "web" },
        ]) {
            expect(
                (await call("POST", "/me/notification-devices", { token: actor.token, body }))
                    .status,
            ).toBe(400);
        }
        expect((await call("GET", "/me/notification-devices")).status).toBe(401);
        expect((await call("DELETE", "/me/notification-devices/x")).status).toBe(401);
    });
});

describe("notification preference", () => {
    it("defaults to enabled, then upserts one row with an audit row per write", async () => {
        const actor = await seedActor("volunteer");
        const initial = await call("GET", "/me/notification-preference", { token: actor.token });
        expect(initial.status).toBe(200);
        expect(await initial.json()).toEqual({ enabled: true });

        for (const enabled of [false, true, false]) {
            const response = await call("PUT", "/me/notification-preference", {
                token: actor.token,
                body: { enabled },
            });
            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({ enabled });
        }
        const row = await readMyNotificationPreference(testDb(), actor.userId);
        expect(row?.enabled).toBe(false);
        expect(
            await (await call("GET", "/me/notification-preference", { token: actor.token })).json(),
        ).toEqual({ enabled: false });
        const audit = await auditBy(actor.userId);
        expect(audit.map((entry) => [entry.action, entry.resourceId])).toEqual([
            ["notification.preference.update", row?.id],
            ["notification.preference.update", row?.id],
            ["notification.preference.update", row?.id],
        ]);
    });

    it("returns 400 and 401", async () => {
        const actor = await seedActor();
        expect(
            (
                await call("PUT", "/me/notification-preference", {
                    token: actor.token,
                    body: { enabled: "yes" },
                })
            ).status,
        ).toBe(400);
        expect((await call("GET", "/me/notification-preference")).status).toBe(401);
    });
});

describe("PUT /me/last-known-location", () => {
    it("writes the user columns with an audit row", async () => {
        const actor = await seedActor("donorPartner");
        const response = await call("PUT", "/me/last-known-location", {
            token: actor.token,
            body: { lat: -6.2, lng: 106.8 },
        });
        expect(response.status).toBe(200);
        const json = await response.json<{
            lastKnownLat: number;
            lastKnownLng: number;
            lastKnownAt: string;
        }>();
        expect(json).toMatchObject({ lastKnownLat: -6.2, lastKnownLng: 106.8 });
        expect(new Date(json.lastKnownAt).toISOString()).toBe(json.lastKnownAt);
        expect(await readUserById(testDb(), actor.userId)).toMatchObject({
            lastKnownLat: -6.2,
            lastKnownLng: 106.8,
        });
        expect(
            (await auditBy(actor.userId)).map((row) => [row.action, row.resource, row.resourceId]),
        ).toEqual([["notification.location.update", "user", actor.userId]]);
    });

    it("returns 400 and 401", async () => {
        const actor = await seedActor();
        expect(
            (
                await call("PUT", "/me/last-known-location", {
                    token: actor.token,
                    body: { lat: 91, lng: 0 },
                })
            ).status,
        ).toBe(400);
        expect(await auditBy(actor.userId)).toEqual([]);
        expect(
            (await call("PUT", "/me/last-known-location", { body: { lat: 0, lng: 0 } })).status,
        ).toBe(401);
    });
});
