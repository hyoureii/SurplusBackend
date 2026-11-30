import { createMiddleware } from "hono/factory";
import { parseRole, type Permissions } from "@/lib/access-control";
import type { Auth } from "@/lib/auth";
import type { AuthEnv } from "@/middleware/session";

export async function hasPermission(
    auth: Auth,
    user: { id: string; role?: string | null },
    permissions: Permissions,
): Promise<boolean> {
    const role = parseRole(user.role);
    if (role === null) {
        return false;
    }
    const result = await auth.api.userHasPermission({
        body: { userId: user.id, role, permissions },
    });
    return result.success;
}

export function requirePermission(permissions: Permissions) {
    return createMiddleware<AuthEnv>(async (c, next) => {
        if (!(await hasPermission(c.var.auth, c.var.user, permissions))) {
            return c.json({ error: "Forbidden" }, 403);
        }
        await next();
    });
}
