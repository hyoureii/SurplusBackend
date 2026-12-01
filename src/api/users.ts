import { Hono } from "hono";
import { describeRoute, validator } from "hono-openapi";
import { z } from "zod";
import { errorResponses, jsonResponse, paginated } from "@/api/openapi";
import { pageQuerySchema, validationHook } from "@/api/shared";
import { createDb } from "@/db/db";
import { readUserById } from "@/db/queries/user";
import { listUsers, updateUserRole } from "@/db/queries/user";
import type { User } from "@/db/queries/user";
import { roles } from "@/lib/access-control";
import { requirePermission } from "@/middleware/permission";
import { requireSession, type AuthEnv } from "@/middleware/session";

export const userRoutes = new Hono<AuthEnv>();

const roleKeys = Object.keys(roles) as [string, ...string[]];
const roleEnum = z.enum(roleKeys);

const listQuerySchema = pageQuerySchema.extend({
    role: roleEnum.optional(),
    q: z.string().min(1).optional(),
});

const updateRoleSchema = z.strictObject({ role: roleEnum });

const userSummarySchema = z
    .object({
        id: z.string(),
        name: z.string(),
        email: z.email(),
        emailVerified: z.boolean(),
        image: z.string().nullable(),
        role: z.string(),
        createdAt: z.iso.datetime(),
        updatedAt: z.iso.datetime(),
    })
    .meta({ ref: "UserSummary" });

function userSummary(row: User) {
    return {
        id: row.id,
        name: row.name,
        email: row.email,
        emailVerified: row.emailVerified,
        image: row.image,
        role: row.role ?? "user",
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
    };
}

userRoutes.get(
    "/admin/users",
    describeRoute({
        tags: ["users"],
        summary: "List users",
        description:
            "Needs `user:list`, admin only. Newest first. `role` filters by effective role (`role=user` also matches a null `user.role`), `q` is a contains match over `name` and `email`. Soft-deleted users are never listed.",
        responses: {
            200: jsonResponse("A page of users", paginated(userSummarySchema)),
            ...errorResponses(400, 401, 403),
        },
    }),
    requireSession,
    requirePermission({ user: ["list"] }),
    validator("query", listQuerySchema, validationHook),
    async (c) => {
        const query = c.req.valid("query");
        const db = createDb(c.env.DB);
        const page = await listUsers(db, { role: query.role, q: query.q }, query.page, query.limit);
        return c.json({ ...page, items: page.items.map(userSummary) });
    },
);

userRoutes.patch(
    "/admin/users/:id/role",
    describeRoute({
        tags: ["users"],
        summary: "Set a user's role",
        description:
            "Needs `user:set-role`, admin only. Sets the role directly, bypassing KYC. The role is validated against the five keys of `roles`.",
        responses: {
            200: jsonResponse("The updated user", userSummarySchema),
            ...errorResponses(400, 401, 403, 404, 409),
        },
    }),
    requireSession,
    requirePermission({ user: ["set-role"] }),
    validator("json", updateRoleSchema, validationHook),
    async (c) => {
        const id = c.req.param("id");
        const body = c.req.valid("json");
        const db = createDb(c.env.DB);
        const existing = await readUserById(db, id);
        if (!existing) {
            return c.json({ error: "Not found" }, 404);
        }
        if (id === c.var.user.id) {
            return c.json({ error: "Cannot change your own role" }, 409);
        }
        const updated = await updateUserRole(db, id, body.role, new Date(), {
            actorId: c.var.user.id,
            action: "user.role.update",
            resource: "user",
            metadata: { role: body.role, previousRole: existing.role },
        });
        if (!updated) {
            return c.json({ error: "Not found" }, 404);
        }
        return c.json(userSummary(updated));
    },
);
