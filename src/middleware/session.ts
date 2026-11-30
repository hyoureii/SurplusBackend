import { createMiddleware } from "hono/factory";
import { createAuthFromBindings, type Auth } from "@/lib/auth";

type AuthSession = Auth["$Infer"]["Session"];

export type AuthEnv = {
    Bindings: CloudflareBindings;
    Variables: {
        auth: Auth;
        session: AuthSession["session"];
        user: AuthSession["user"];
    };
};

export const requireSession = createMiddleware<AuthEnv>(async (c, next) => {
    const auth = createAuthFromBindings(c.env);
    const result = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!result) {
        return c.json({ error: "Unauthorized" }, 401);
    }
    c.set("auth", auth);
    c.set("session", result.session);
    c.set("user", result.user);
    await next();
});
