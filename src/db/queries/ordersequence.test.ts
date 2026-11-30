import { applyD1Migrations, env } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@/db/db";
import { formatOrderCode, nextOrderCode } from "./ordersequence";

beforeAll(async () => {
    const migrations = (env as typeof env & { MIGRATIONS: D1Migration[] }).MIGRATIONS;
    await applyD1Migrations(env.DB, migrations);
});

describe("nextOrderCode", () => {
    it("hands out incrementing codes per scope with zero padding", async () => {
        const db = createDb(env.DB);
        const first = await nextOrderCode(db, "discount");
        const second = await nextOrderCode(db, "discount");
        const donation = await nextOrderCode(db, "donation");

        expect(first).toMatch(/^DS-\d{4}$/);
        expect(second).toMatch(/^DS-\d{4}$/);
        expect(Number(second.slice(3))).toBe(Number(first.slice(3)) + 1);
        expect(donation).toMatch(/^DN-\d{4}$/);
    });

    it("formats codes from a raw counter", () => {
        expect(formatOrderCode("donation", 1)).toBe("DN-0001");
        expect(formatOrderCode("donation", 42)).toBe("DN-0042");
        expect(formatOrderCode("discount", 1234)).toBe("DS-1234");
        expect(formatOrderCode("discount", 12345)).toBe("DS-12345");
    });
});
