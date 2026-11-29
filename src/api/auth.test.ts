import { APIError } from "better-auth/api";
import { applyD1Migrations, env, SELF } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { apiErrorStatus } from "./auth";

beforeAll(async () => {
    const migrations = (env as typeof env & { MIGRATIONS: D1Migration[] }).MIGRATIONS;
    await applyD1Migrations(env.DB, migrations);
});

function postGoogle(body?: unknown): Promise<Response> {
    return SELF.fetch("http://localhost/api/v1/auth/google", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
}

describe("POST /api/v1/auth/google", () => {
    it("returns 400 when the body is missing", async () => {
        const response = await postGoogle();
        expect(response.status).toBe(400);
        const json = await response.json<{ error: string; details: unknown[] }>();
        expect(json.error).toBe("Invalid request body");
        expect(json.details.length).toBeGreaterThan(0);
    });

    it("returns 400 when idToken is missing", async () => {
        const response = await postGoogle({});
        expect(response.status).toBe(400);
        const json = await response.json<{
            error: string;
            details: { path: string; message: string }[];
        }>();
        expect(json.details.some((issue) => issue.path === "idToken")).toBe(true);
    });

    it("returns 400 when idToken is not a non-empty string", async () => {
        for (const idToken of [123, "", null]) {
            const response = await postGoogle({ idToken });
            expect(response.status).toBe(400);
        }
    });

    it("maps APIError statuses to HTTP statuses", () => {
        expect(apiErrorStatus(new APIError("UNAUTHORIZED", { message: "Invalid ID token" }))).toBe(
            401,
        );
        expect(apiErrorStatus(new APIError("BAD_REQUEST"))).toBe(400);
        expect(apiErrorStatus(new APIError("INTERNAL_SERVER_ERROR"))).toBe(500);
    });
});
