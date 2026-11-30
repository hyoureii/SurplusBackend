import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { parseEnv } from "@/lib/env";
import { presignGet, presignPut, publicUrl } from "./storage";

const parsed = parseEnv(env);

describe("presignPut", () => {
    it("signs a PUT into the storage bucket endpoint with an expiry", async () => {
        const url = new URL(await presignPut(parsed, "storage", "listings/a.jpg"));
        expect(url.origin).toBe("https://test-account.r2.cloudflarestorage.com");
        expect(url.pathname).toBe("/surplus-storage/listings/a.jpg");
        expect(url.searchParams.get("X-Amz-Expires")).toBe("900");
        expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
        expect(url.searchParams.get("X-Amz-Credential")).toContain("test-r2-access-key");
    });

    it("targets the kyc bucket", async () => {
        const url = new URL(await presignPut(parsed, "kyc", "kyc/u/1"));
        expect(url.pathname).toBe("/surplus-kyc/kyc/u/1");
    });
});

describe("presignGet", () => {
    it("signs with the given ttl", async () => {
        const url = new URL(await presignGet(parsed, "kyc", "kyc/u/1", 60));
        expect(url.searchParams.get("X-Amz-Expires")).toBe("60");
    });
});

describe("publicUrl", () => {
    it("prefixes the public base", () => {
        expect(publicUrl(parsed, "listings/a.jpg")).toBe(
            "https://storage.example.com/listings/a.jpg",
        );
    });

    it("returns null without a public base", () => {
        expect(publicUrl({ ...parsed, STORAGE_PUBLIC_BASE_URL: undefined }, "k")).toBeNull();
    });
});
