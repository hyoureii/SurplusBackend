import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

async function testFcmPrivateKey(): Promise<string> {
    const keys = (await crypto.subtle.generateKey(
        {
            name: "RSASSA-PKCS1-v1_5",
            modulusLength: 2048,
            publicExponent: new Uint8Array([1, 0, 1]),
            hash: "SHA-256"
        },
        true,
        ["sign", "verify"]
    )) as CryptoKeyPair;
    const pkcs8 = new Uint8Array(
        (await crypto.subtle.exportKey("pkcs8", keys.privateKey)) as ArrayBuffer
    );
    const lines =
        Buffer.from(pkcs8)
            .toString("base64")
            .match(/.{1,64}/g) ?? [];
    return `-----BEGIN PRIVATE KEY-----\n${lines.join("\n")}\n-----END PRIVATE KEY-----`;
}

export default defineConfig({
    plugins: [
        cloudflareTest(async () => ({
            wrangler: { configPath: "./wrangler.jsonc" },
            remoteBindings: false,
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
                    PIN_HASH_SECRET: "test-pin-secret",
                    R2_ACCESS_KEY_ID: "test-r2-access-key",
                    R2_SECRET_ACCESS_KEY: "test-r2-secret-key",
                    R2_ACCOUNT_ID: "test-account",
                    STORAGE_BUCKET_NAME: "surplus-storage",
                    KYC_STORAGE_BUCKET_NAME: "surplus-kyc",
                    STORAGE_PUBLIC_BASE_URL: "https://storage.example.com",
                    XENDIT_SECRET_KEY: "xnd_development_test",
                    XENDIT_WEBHOOK_TOKEN: "test-webhook-token",
                    PAYMENT_RETURN_URL_BASE: "https://app.example.com/payments",
                    FCM_PROJECT_ID: "test-project",
                    FCM_CLIENT_EMAIL: "push@test-project.iam.gserviceaccount.com",
                    FCM_PRIVATE_KEY: await testFcmPrivateKey()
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
