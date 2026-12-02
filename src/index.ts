import { Scalar } from "@scalar/hono-api-reference";
import { env } from "cloudflare:workers";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { openAPIRouteHandler } from "hono-openapi";
import { auditRoutes } from "@/api/audit";
import { authRoutes } from "@/api/auth";
import { csrRoutes } from "@/api/csr";
import { distributionRoutes } from "@/api/distributions";
import { donationQuotaRoutes } from "@/api/donationquota";
import { favoriteRoutes } from "@/api/favorites";
import { kycRoutes } from "@/api/kyc";
import { leaderboardRoutes } from "@/api/leaderboards";
import { listingRoutes } from "@/api/listings";
import { listingtemplateRoutes } from "@/api/listingtemplates";
import { locationRoutes } from "@/api/locations";
import { notificationRoutes } from "@/api/notifications";
import { defaultValidationErrorResponse, documentation } from "@/api/openapi";
import { paymentRoutes } from "@/api/payments";
import { partnerRoutes } from "@/api/partners";
import { receiptRoutes } from "@/api/receipts";
import { reservationRoutes } from "@/api/reservations";
import { reviewRoutes } from "@/api/reviews";
import { userRoutes } from "@/api/users";
import { parseEnv } from "@/lib/env";

parseEnv(env);

const app = new Hono<{ Bindings: CloudflareBindings }>();

app.route("/api/v1", authRoutes);
app.route("/api/v1", listingRoutes);
app.route("/api/v1", listingtemplateRoutes);
app.route("/api/v1", reservationRoutes);
app.route("/api/v1", reviewRoutes);
app.route("/api/v1", userRoutes);
app.route("/api/v1", paymentRoutes);
app.route("/api/v1", receiptRoutes);
app.route("/api/v1", leaderboardRoutes);
app.route("/api/v1", locationRoutes);
app.route("/api/v1", distributionRoutes);
app.route("/api/v1", kycRoutes);
app.route("/api/v1", donationQuotaRoutes);
app.route("/api/v1", favoriteRoutes);
app.route("/api/v1", notificationRoutes);
app.route("/api/v1", csrRoutes);
app.route("/api/v1", auditRoutes);
app.route("/api/v1", partnerRoutes);

const docsEnabled = createMiddleware<{ Bindings: CloudflareBindings }>(async (c, next) => {
    if (parseEnv(c.env).ENVIRONMENT === "production") {
        return c.json({ error: "Not found" }, 404);
    }
    await next();
});

app.get(
    "/openapi.json",
    docsEnabled,
    openAPIRouteHandler(app, { documentation, defaultValidationErrorResponse }),
);
app.get("/docs", docsEnabled, Scalar({ url: "/openapi.json" }));

app.onError((error, c) => {
    if (error instanceof HTTPException && error.status === 400) {
        return c.json({ error: "Invalid request body" }, 400);
    }
    if (error instanceof HTTPException) {
        return error.getResponse();
    }
    console.error(error);
    return c.text("Internal Server Error", 500);
});

export default app;
