import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import app from "@/index";

const productionEnv = { ...env, ENVIRONMENT: "production" } as unknown as CloudflareBindings;

describe("API docs", () => {
    it("serves the OpenAPI document outside production", async () => {
        const response = await SELF.fetch("http://localhost/openapi.json");
        expect(response.status).toBe(200);
        const document = await response.json<{ openapi: string; info: { title: string } }>();
        expect(document.openapi).toMatch(/^3\.1/);
        expect(document.info.title).toBe("SurplusShare API");
    });

    it("serves Scalar outside production", async () => {
        const response = await SELF.fetch("http://localhost/docs");
        expect(response.status).toBe(200);
        expect(response.headers.get("content-type")).toContain("text/html");
    });

    it.each(["/openapi.json", "/docs"])("returns 404 for %s in production", async (path) => {
        const response = await app.fetch(new Request(`http://localhost${path}`), productionEnv);
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ error: "Not found" });
    });
});
