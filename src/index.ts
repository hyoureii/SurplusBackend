import { Hono } from "hono";
import { authRoutes } from "@/api/auth";

const app = new Hono<{ Bindings: CloudflareBindings }>();

app.get("/", (c) => {
    return c.text("Hello Hono!");
});

app.route("/api/v1", authRoutes);

export default app;
