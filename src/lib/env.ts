import { z } from "zod";

export const envSchema = z.object({
    BETTER_AUTH_SECRET: z.string().min(1),
    GOOGLE_CLIENT_ID: z.string().min(1),
    GOOGLE_CLIENT_SECRET: z.string().min(1),
    BETTER_AUTH_URL: z.url(),
    PIN_HASH_SECRET: z.string().min(1),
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
    });
}
