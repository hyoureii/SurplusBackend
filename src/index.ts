import { Hono } from "hono";
import { authRoutes } from "@/api/auth";
import { listingRoutes } from "@/api/listings";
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

export default app;
