import { describe, expect, it } from "vitest";
import { generatePin, hashPin } from "./pin";

describe("hashPin", () => {
    it("is a deterministic hex HMAC of the pin", async () => {
        expect(await hashPin("secret", "123456")).toBe(await hashPin("secret", "123456"));
        expect(await hashPin("secret", "123456")).toMatch(/^[0-9a-f]{64}$/);
        expect(await hashPin("secret", "123456")).not.toBe(await hashPin("secret", "654321"));
    });

    it("depends on the secret", async () => {
        expect(await hashPin("secret", "123456")).not.toBe(await hashPin("other", "123456"));
    });

    it("matches the HMAC-SHA256 reference vector", async () => {
        expect(await hashPin("key", "The quick brown fox jumps over the lazy dog")).toBe(
            "f7bc83f430538424b13298e6aa6fb143ef4d59a14946175997479dbc2d1a3cd8",
        );
    });
});

describe("generatePin", () => {
    it("returns six numeric digits", () => {
        for (let i = 0; i < 50; i += 1) {
            expect(generatePin()).toMatch(/^\d{6}$/);
        }
    });
});
