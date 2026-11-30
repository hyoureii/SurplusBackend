import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
    plugins: [
        cloudflareTest(async () => ({
            wrangler: { configPath: "./wrangler.jsonc" },
            miniflare: {
                bindings: {
                    MIGRATIONS: await readD1Migrations({
                        migrationsDir: "src/db/migrations",
                        migrationsPattern: "src/db/migrations/*/migration.sql"
                    }),
                    BETTER_AUTH_SECRET: "test-secret",
                    GOOGLE_CLIENT_ID: "test-client-id",
                    GOOGLE_CLIENT_SECRET: "test-client-secret",
                    BETTER_AUTH_URL: "http://localhost:8787",
                    PIN_HASH_SECRET: "test-pin-secret"
                }
            }
        }))
    ],
    resolve: {
        alias: {
            "@": new URL("./src", import.meta.url).pathname
        }
    },
    test: {
        passWithNoTests: true
    }
});
