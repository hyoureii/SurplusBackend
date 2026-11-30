import { Hono } from "hono";
import { authRoutes } from "@/api/auth";
import { listingRoutes } from "@/api/listings";

const app = new Hono<{ Bindings: CloudflareBindings }>();

app.get("/", (c) => {
    return c.text("Hello Hono!");
});

app.route("/api/v1", authRoutes);
app.route("/api/v1", listingRoutes);

export default app;
