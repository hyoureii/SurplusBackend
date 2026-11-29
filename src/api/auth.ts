import { APIError } from "better-auth/api";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { createDb } from "@/db/db";
import { createAuth } from "@/lib/auth";
import { parseEnv } from "@/lib/env";

export const authRoutes = new Hono<{ Bindings: CloudflareBindings }>();

const signInGoogleSchema = z.object({
    idToken: z.string().min(1),
});

export function apiErrorStatus(error: APIError): ContentfulStatusCode {
    return error.statusCode as ContentfulStatusCode;
}

authRoutes.post("/auth/google", async (c) => {
    const env = parseEnv(c.env);
    const db = createDb(c.env.DB);
    const auth = createAuth(env, db);

    const body = await c.req.json().catch(() => null);
    const parsed = signInGoogleSchema.safeParse(body);
    if (!parsed.success) {
        return c.json(
            {
                error: "Invalid request body",
                details: parsed.error.issues.map((issue) => ({
                    path: issue.path.map(String).join("."),
                    message: issue.message,
                })),
            },
            400,
        );
    }

    try {
        const result = await auth.api.signInSocial({
            body: {
                provider: "google",
                idToken: { token: parsed.data.idToken },
            },
        });
        if (!("token" in result)) {
            return c.json({ error: "Sign in failed" }, 401);
        }
        const session = await auth.api.getSession({
            headers: new Headers({ authorization: `Bearer ${result.token}` }),
        });
        if (!session) {
            return c.json({ error: "Sign in failed" }, 401);
        }
        return c.json({
            token: result.token,
            session: session.session,
            user: session.user,
        });
    } catch (error) {
        if (error instanceof APIError) {
            return c.json({ error: error.message }, apiErrorStatus(error));
        }
        throw error;
    }
});
