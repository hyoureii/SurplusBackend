import { Hono } from "hono";
import { auditRoutes } from "@/api/audit";
import { authRoutes } from "@/api/auth";
import { csrRoutes } from "@/api/csr";
import { distributionRoutes } from "@/api/distributions";
import { donationQuotaRoutes } from "@/api/donationquota";
import { favoriteRoutes } from "@/api/favorites";
import { kycRoutes } from "@/api/kyc";
import { listingRoutes } from "@/api/listings";
import { locationRoutes } from "@/api/locations";
import { notificationRoutes } from "@/api/notifications";
import { paymentRoutes } from "@/api/payments";
import { receiptRoutes } from "@/api/receipts";
import { reservationRoutes } from "@/api/reservations";

const app = new Hono<{ Bindings: CloudflareBindings }>();

app.get("/", (c) => {
    return c.text("Hello Hono!");
});

app.route("/api/v1", authRoutes);
app.route("/api/v1", listingRoutes);
app.route("/api/v1", reservationRoutes);
app.route("/api/v1", paymentRoutes);
app.route("/api/v1", receiptRoutes);
app.route("/api/v1", locationRoutes);
app.route("/api/v1", distributionRoutes);
app.route("/api/v1", kycRoutes);
app.route("/api/v1", donationQuotaRoutes);
app.route("/api/v1", favoriteRoutes);
app.route("/api/v1", notificationRoutes);
app.route("/api/v1", csrRoutes);
app.route("/api/v1", auditRoutes);

export default app;
