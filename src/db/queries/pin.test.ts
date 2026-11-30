import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@/db/db";
import { readPinByReservationId, readReservationPinState } from "./pin";

beforeAll(async () => {
    const migrations = (env as typeof env & { MIGRATIONS: D1Migration[] }).MIGRATIONS;
    await applyD1Migrations(env.DB, migrations);
});

describe("pins", () => {
    it("reads null when no pin exists", async () => {
        const db = createDb(env.DB);
        expect(await readPinByReservationId(db, "missing")).toBeNull();
        expect(await readReservationPinState(db, "missing")).toBeNull();
    });
});
