import { env, SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import app from "@/index";

const productionEnv = { ...env, ENVIRONMENT: "production" } as unknown as CloudflareBindings;

type Route = { method: string; path: string; handler: { name?: string } };

const apiRoutes = (app.routes as Route[]).filter(
    (route) => route.path.startsWith("/api/v1") && route.method !== "ALL",
);

const routeKeys = [...new Set(apiRoutes.map((route) => `${route.method} ${route.path}`))];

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

describe("API documentation coverage", () => {
    it("describes every route under /api/v1", () => {
        const described = new Set(
            apiRoutes
                .filter((route) => route.handler.name === "describeRoute")
                .map((route) => `${route.method} ${route.path}`),
        );
        expect(routeKeys.filter((key) => !described.has(key))).toEqual([]);
    });

    it("holds one operation per route in the document", async () => {
        const response = await SELF.fetch("http://localhost/openapi.json");
        const document = await response.json<{
            paths: Record<string, Record<string, unknown>>;
        }>();
        const operations = Object.entries(document.paths)
            .filter(([path]) => path.startsWith("/api/v1"))
            .flatMap(([path, item]) =>
                Object.keys(item).map((method) => `${method.toUpperCase()} ${path}`),
            )
            .sort();
        const expected = routeKeys.map((key) => key.replace(/:([^/]+)/g, "{$1}")).sort();
        expect(operations).toEqual(expected);
    });
});
