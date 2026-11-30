import { APIError } from "better-auth/api";
import { Hono } from "hono";
import { describeRoute, validator } from "hono-openapi";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import { errorResponses, jsonResponse } from "@/api/openapi";
import { validationHook } from "@/api/shared";
import { sessionInsertSchema } from "@/db/schemas/session";
import { userInsertSchema } from "@/db/schemas/user";
import { createAuthFromBindings } from "@/lib/auth";
import { requireSession, type AuthEnv } from "@/middleware/session";

export const authRoutes = new Hono<AuthEnv>();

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

const userSchema = userInsertSchema
    .omit({ deletedAt: true })
    .extend({
        image: z.string().nullable(),
        lastKnownAt: z.iso.datetime().nullable(),
        banExpires: z.iso.datetime().nullable(),
        createdAt: z.iso.datetime(),
        updatedAt: z.iso.datetime(),
    })
    .meta({ ref: "User" });

const sessionSchema = sessionInsertSchema
    .extend({
        expiresAt: z.iso.datetime(),
        createdAt: z.iso.datetime(),
        updatedAt: z.iso.datetime(),
    })
    .meta({ ref: "Session" });

const meResponseSchema = z
    .object({ session: sessionSchema, user: userSchema })
    .meta({ ref: "SessionWithUser" });

const signInResponseSchema = meResponseSchema.extend({ token: z.string() });

const signOutResponseSchema = z.object({ success: z.boolean() });

export function apiErrorStatus(error: APIError): ContentfulStatusCode {
    return error.statusCode as ContentfulStatusCode;
}

authRoutes.post(
    "/auth/google",
    describeRoute({
        tags: ["auth"],
        summary: "Sign in with a Google ID token",
        description:
            "Public. Verifies the Google ID token through Better Auth, creates the user on first sign-in and returns a Bearer session token.",
        security: [],
        responses: {
            200: jsonResponse("Signed in", signInResponseSchema),
            ...errorResponses(400, 401),
        },
    }),
    validator("json", signInGoogleSchema, validationHook),
    async (c) => {
        const auth = createAuthFromBindings(c.env);
        const { idToken } = c.req.valid("json");

        try {
            const result = await auth.api.signInSocial({
                body: {
                    provider: "google",
                    idToken: { token: idToken },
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
    },
);

authRoutes.post(
    "/auth/logout",
    describeRoute({
        tags: ["auth"],
        summary: "Sign out and revoke the session token",
        description: "Requires a valid session only.",
        responses: {
            200: jsonResponse("Signed out", signOutResponseSchema),
            ...errorResponses(401),
        },
    }),
    requireSession,
    async (c) => {
        const result = await c.var.auth.api.signOut({ headers: c.req.raw.headers });
        return c.json(result);
    },
);

authRoutes.get(
    "/me",
    describeRoute({
        tags: ["auth"],
        summary: "Read the current session and user",
        description: "Requires a valid session only.",
        responses: {
            200: jsonResponse("The current session and user", meResponseSchema),
            ...errorResponses(401),
        },
    }),
    requireSession,
    (c) => {
        return c.json({ session: c.var.session, user: c.var.user });
    },
);

authRoutes.patch(
    "/me",
    describeRoute({
        tags: ["auth"],
        summary: "Update the current user's name or image",
        description: "Requires a valid session only. Only `name` and `image` can change.",
        responses: {
            200: jsonResponse("The updated session and user", meResponseSchema),
            ...errorResponses(400, 401),
        },
    }),
    requireSession,
    validator("json", updateMeSchema, validationHook),
    async (c) => {
        const auth = c.var.auth;
        const body = c.req.valid("json");

        const updates: { name?: string; image?: string | null } = {};
        if (body.name !== undefined) {
            updates.name = body.name;
        }
        if (body.image !== undefined) {
            updates.image = body.image;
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
    },
);
