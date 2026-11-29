import { APIError } from "better-auth/api";
import { applyD1Migrations, env, SELF } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { beforeAll, describe, expect, it } from "vitest";
import { createDb } from "@/db/db";
import { session } from "@/db/schemas/session";
import { user } from "@/db/schemas/user";
import { apiErrorStatus } from "./auth";

beforeAll(async () => {
    const migrations = (env as typeof env & { MIGRATIONS: D1Migration[] }).MIGRATIONS;
    await applyD1Migrations(env.DB, migrations);
});

async function seedSession(email: string, name = "Test User"): Promise<string> {
    const db = createDb(env.DB);
    const now = new Date();
    const token = crypto.randomUUID();
    const userId = crypto.randomUUID();
    await db.insert(user).values({
        id: userId,
        name,
        email,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
    });
    await db.insert(session).values({
        id: crypto.randomUUID(),
        token,
        userId,
        expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
        createdAt: now,
        updatedAt: now,
    });
    return token;
}

function getMe(token?: string): Promise<Response> {
    return SELF.fetch("http://localhost/api/v1/me", {
        method: "GET",
        headers: token ? { authorization: `Bearer ${token}` } : {},
    });
}

function patchMe(body: unknown, token?: string): Promise<Response> {
    return SELF.fetch("http://localhost/api/v1/me", {
        method: "PATCH",
        headers: {
            "content-type": "application/json",
            ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(body),
    });
}

function postLogout(token?: string): Promise<Response> {
    return SELF.fetch("http://localhost/api/v1/auth/logout", {
        method: "POST",
        headers: token ? { authorization: `Bearer ${token}` } : {},
    });
}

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

describe("GET /api/v1/me", () => {
    it("returns 401 without a token", async () => {
        const response = await getMe();
        expect(response.status).toBe(401);
        const json = await response.json<{ error: string }>();
        expect(json.error).toBe("Unauthorized");
    });

    it("returns the session and user for a valid token", async () => {
        const email = "get-me@example.com";
        const token = await seedSession(email);
        const response = await getMe(token);
        expect(response.status).toBe(200);
        const json = await response.json<{
            session: { token: string };
            user: { email: string };
        }>();
        expect(json.user.email).toBe(email);
        expect(json.session.token).toBe(token);
    });

    it("returns 401 for an unknown token", async () => {
        const response = await getMe("nonexistent-session-token");
        expect(response.status).toBe(401);
    });
});

describe("PATCH /api/v1/me", () => {
    it("returns 401 without a token", async () => {
        const response = await patchMe({ name: "New Name" });
        expect(response.status).toBe(401);
    });

    it("updates the name", async () => {
        const token = await seedSession("patch-me@example.com");
        const response = await patchMe({ name: "Updated Name" }, token);
        expect(response.status).toBe(200);
        const json = await response.json<{ user: { name: string } }>();
        expect(json.user.name).toBe("Updated Name");

        const after = await getMe(token);
        const afterJson = await after.json<{ user: { name: string } }>();
        expect(afterJson.user.name).toBe("Updated Name");
    });

    it("returns 400 for an empty body", async () => {
        const token = await seedSession("patch-me-empty@example.com");
        const response = await patchMe({}, token);
        expect(response.status).toBe(400);
        const json = await response.json<{ error: string; details: unknown[] }>();
        expect(json.error).toBe("Invalid request body");
        expect(json.details.length).toBeGreaterThan(0);
    });

    it("returns 400 for a bad image url", async () => {
        const token = await seedSession("patch-me-image@example.com");
        const response = await patchMe({ image: "not-a-url" }, token);
        expect(response.status).toBe(400);
    });

    it("rejects attempts to change the email", async () => {
        const email = "patch-me-email@example.com";
        const token = await seedSession(email);
        const response = await patchMe({ name: "New Name", email: "new@example.com" }, token);
        expect(response.status).toBe(400);

        const after = await getMe(token);
        const afterJson = await after.json<{ user: { email: string; name: string } }>();
        expect(afterJson.user.email).toBe(email);
        expect(afterJson.user.name).toBe("Test User");
    });

    it("clears the image with null", async () => {
        const token = await seedSession("patch-me-null-image@example.com");
        const response = await patchMe({ image: null }, token);
        expect(response.status).toBe(200);
        const json = await response.json<{ user: { image: string | null } }>();
        expect(json.user.image).toBeNull();
    });
});

describe("POST /api/v1/auth/logout", () => {
    it("returns 401 without a token", async () => {
        const response = await postLogout();
        expect(response.status).toBe(401);
        const json = await response.json<{ error: string }>();
        expect(json.error).toBe("Unauthorized");
    });

    it("invalidates the session", async () => {
        const token = await seedSession("logout@example.com");
        const response = await postLogout(token);
        expect(response.status).toBe(200);
        const json = await response.json<{ success: boolean }>();
        expect(json.success).toBe(true);

        const after = await getMe(token);
        expect(after.status).toBe(401);
    });
});
