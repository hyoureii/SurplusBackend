import { z } from "zod";

const httpsUrl = z.url({ protocol: /^https$/ });

export const envSchema = z.object({
    BETTER_AUTH_SECRET: z.string().min(1),
    GOOGLE_CLIENT_ID: z.string().min(1),
    GOOGLE_CLIENT_SECRET: z.string().min(1),
    BETTER_AUTH_URL: z.url(),
    PIN_HASH_SECRET: z.string().min(1),
    R2_ACCESS_KEY_ID: z.string().min(1),
    R2_SECRET_ACCESS_KEY: z.string().min(1),
    R2_ACCOUNT_ID: z.string().min(1),
    STORAGE_BUCKET_NAME: z.string().min(1),
    KYC_STORAGE_BUCKET_NAME: z.string().min(1),
    STORAGE_PUBLIC_BASE_URL: z.url().optional(),
    XENDIT_SECRET_KEY: z.string().min(1),
    XENDIT_WEBHOOK_TOKEN: z.string().min(1),
    PAYMENT_RETURN_URL_BASE: httpsUrl,
    FCM_PROJECT_ID: z.string().min(1),
    FCM_CLIENT_EMAIL: z.email(),
    FCM_PRIVATE_KEY: z
        .string()
        .refine(
            (value) =>
                value.trim().startsWith("-----BEGIN PRIVATE KEY-----") &&
                value.trim().endsWith("-----END PRIVATE KEY-----"),
        ),
    ENVIRONMENT: z.enum(["development", "staging", "production"]),
});

export type Env = z.infer<typeof envSchema>;

export function parseEnv(bindings: CloudflareBindings): Env {
    const vars = bindings as unknown as Record<string, string | undefined>;
    return envSchema.parse({
        BETTER_AUTH_SECRET: vars.BETTER_AUTH_SECRET,
        GOOGLE_CLIENT_ID: vars.GOOGLE_CLIENT_ID,
        GOOGLE_CLIENT_SECRET: vars.GOOGLE_CLIENT_SECRET,
        BETTER_AUTH_URL: vars.BETTER_AUTH_URL,
        PIN_HASH_SECRET: vars.PIN_HASH_SECRET,
        R2_ACCESS_KEY_ID: vars.R2_ACCESS_KEY_ID,
        R2_SECRET_ACCESS_KEY: vars.R2_SECRET_ACCESS_KEY,
        R2_ACCOUNT_ID: vars.R2_ACCOUNT_ID,
        STORAGE_BUCKET_NAME: vars.STORAGE_BUCKET_NAME,
        KYC_STORAGE_BUCKET_NAME: vars.KYC_STORAGE_BUCKET_NAME,
        STORAGE_PUBLIC_BASE_URL: vars.STORAGE_PUBLIC_BASE_URL || undefined,
        XENDIT_SECRET_KEY: vars.XENDIT_SECRET_KEY,
        XENDIT_WEBHOOK_TOKEN: vars.XENDIT_WEBHOOK_TOKEN,
        PAYMENT_RETURN_URL_BASE: vars.PAYMENT_RETURN_URL_BASE,
        FCM_PROJECT_ID: vars.FCM_PROJECT_ID,
        FCM_CLIENT_EMAIL: vars.FCM_CLIENT_EMAIL,
        FCM_PRIVATE_KEY: vars.FCM_PRIVATE_KEY,
        ENVIRONMENT: vars.ENVIRONMENT,
    });
}
