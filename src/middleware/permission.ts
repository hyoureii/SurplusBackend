import { createMiddleware } from "hono/factory";
import { parseRole, type Permissions } from "@/lib/access-control";
import type { AuthEnv } from "@/middleware/session";

export function requirePermission(permissions: Permissions) {
    return createMiddleware<AuthEnv>(async (c, next) => {
        const user = c.var.user;
        const role = parseRole(user.role);
        if (role === null) {
            return c.json({ error: "Forbidden" }, 403);
        }
        const result = await c.var.auth.api.userHasPermission({
            body: { userId: user.id, role, permissions },
        });
        if (!result.success) {
            return c.json({ error: "Forbidden" }, 403);
        }
        await next();
    });
}
