import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@/db/db";
import { hashPin, readPinByReservationId, readReservationPinState } from "./pin";

beforeAll(async () => {
    const migrations = (env as typeof env & { MIGRATIONS: D1Migration[] }).MIGRATIONS;
    await applyD1Migrations(env.DB, migrations);
});

describe("pins", () => {
    it("hashes the six digit pin deterministically", async () => {
        expect(await hashPin("123456")).toBe(await hashPin("123456"));
        expect(await hashPin("123456")).toMatch(/^[0-9a-f]{64}$/);
        expect(await hashPin("123456")).not.toBe(await hashPin("654321"));
    });

    it("reads null when no pin exists", async () => {
        const db = createDb(env.DB);
        expect(await readPinByReservationId(db, "missing")).toBeNull();
        expect(await readReservationPinState(db, "missing")).toBeNull();
    });
});
