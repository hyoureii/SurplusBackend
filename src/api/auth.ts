import { APIError } from "better-auth/api";
import { Hono } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { createAuthFromBindings } from "@/lib/auth";

export const authRoutes = new Hono<{ Bindings: CloudflareBindings }>();

const signInGoogleSchema = z.object({
    idToken: z.string().min(1),
});

const updateMeSchema = z
    .strictObject({
        name: z.string().min(1).optional(),
        image: z.union([z.url(), z.null()]).optional(),
    })
    .refine((data) => data.name !== undefined || data.image !== undefined, {
        message: "At least one of name or image must be provided",
    });

export function apiErrorStatus(error: APIError): ContentfulStatusCode {
    return error.statusCode as ContentfulStatusCode;
}

function invalidBody(error: z.ZodError) {
    return {
        error: "Invalid request body",
        details: error.issues.map((issue) => ({
            path: issue.path.map(String).join("."),
            message: issue.message,
        })),
    };
}

authRoutes.post("/auth/google", async (c) => {
    const auth = createAuthFromBindings(c.env);

    const body = await c.req.json().catch(() => null);
    const parsed = signInGoogleSchema.safeParse(body);
    if (!parsed.success) {
        return c.json(invalidBody(parsed.error), 400);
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

authRoutes.post("/auth/logout", async (c) => {
    const auth = createAuthFromBindings(c.env);

    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) {
        return c.json({ error: "Unauthorized" }, 401);
    }
    const result = await auth.api.signOut({ headers: c.req.raw.headers });
    return c.json(result);
});

authRoutes.get("/me", async (c) => {
    const auth = createAuthFromBindings(c.env);

    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) {
        return c.json({ error: "Unauthorized" }, 401);
    }
    return c.json({ session: session.session, user: session.user });
});

authRoutes.patch("/me", async (c) => {
    const auth = createAuthFromBindings(c.env);

    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) {
        return c.json({ error: "Unauthorized" }, 401);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = updateMeSchema.safeParse(body);
    if (!parsed.success) {
        return c.json(invalidBody(parsed.error), 400);
    }

    const updates: { name?: string; image?: string | null } = {};
    if (parsed.data.name !== undefined) {
        updates.name = parsed.data.name;
    }
    if (parsed.data.image !== undefined) {
        updates.image = parsed.data.image;
    }

    try {
        await auth.api.updateUser({ body: updates, headers: c.req.raw.headers });
    } catch (error) {
        if (error instanceof APIError) {
            return c.json({ error: error.message }, apiErrorStatus(error));
        }
        throw error;
    }

    const updated = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!updated) {
        return c.json({ error: "Unauthorized" }, 401);
    }
    return c.json({ session: updated.session, user: updated.user });
});
