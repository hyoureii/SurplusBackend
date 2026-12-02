import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { admin } from "better-auth/plugins/admin";
import { bearer } from "better-auth/plugins/bearer";
import { createDb } from "@/db/db";
import { readUserById } from "@/db/queries/user";
import { account } from "@/db/schemas/account";
import { session } from "@/db/schemas/session";
import { user } from "@/db/schemas/user";
import { verification } from "@/db/schemas/verification";
import { accessControl, roles } from "@/lib/access-control";
import { parseEnv, type Env } from "@/lib/env";

export function createAuth(env: Env, db: ReturnType<typeof createDb>) {
    return betterAuth({
        secret: env.BETTER_AUTH_SECRET,
        baseURL: env.BETTER_AUTH_URL,
        database: drizzleAdapter(db, {
            provider: "sqlite",
            schema: { user, session, account, verification },
        }),
        socialProviders: {
            google: {
                clientId: env.GOOGLE_CLIENT_ID,
                clientSecret: env.GOOGLE_CLIENT_SECRET,
            },
        },
        user: {
            additionalFields: {
                lastKnownLat: {
                    type: "number",
                    required: false,
                },
                lastKnownLng: {
                    type: "number",
                    required: false,
                },
                lastKnownAt: {
                    type: "date",
                    required: false,
                },
                halalCertNumber: {
                    type: "string",
                    required: false,
                },
            },
        },
        rateLimit: {
            enabled: false,
        },
        databaseHooks: {
            session: {
                create: {
                    before: async (newSession) => {
                        const owner = await readUserById(db, newSession.userId);
                        return owner !== null;
                    },
                },
            },
        },
        plugins: [bearer(), admin({ ac: accessControl, roles })],
    });
}

export function createAuthFromBindings(bindings: CloudflareBindings) {
    return createAuth(parseEnv(bindings), createDb(bindings.DB));
}

export type Auth = ReturnType<typeof createAuth>;
