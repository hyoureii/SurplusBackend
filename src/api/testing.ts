import { applyD1Migrations, env, SELF } from "cloudflare:test";
import type { D1Migration } from "cloudflare:test";
import { eq } from "drizzle-orm";
import { createDb } from "@/db/db";
import { auditlog } from "@/db/schemas/auditlog";
import { listing, listingInsertSchema } from "@/db/schemas/listing";
import { location } from "@/db/schemas/location";
import { session } from "@/db/schemas/session";
import { user } from "@/db/schemas/user";
import type { RoleName } from "@/lib/access-control";

export const testDb = () => createDb(env.DB);

export async function applyMigrations() {
    const migrations = (env as typeof env & { MIGRATIONS: D1Migration[] }).MIGRATIONS;
    await applyD1Migrations(env.DB, migrations);
}

export type Actor = { token: string; userId: string };

export async function seedActor(role: RoleName = "user"): Promise<Actor> {
    const db = testDb();
    const now = new Date();
    const token = crypto.randomUUID();
    const userId = crypto.randomUUID();
    await db.insert(user).values({
        id: userId,
        name: `${role}-${userId.slice(0, 6)}`,
        email: `${userId}@example.com`,
        emailVerified: true,
        role,
        createdAt: now,
        updatedAt: now,
    });
    await db.insert(session).values({
        id: crypto.randomUUID(),
        token,
        userId,
        expiresAt: new Date(now.getTime() + 60 * 60 * 1000),
        createdAt: now,
        updatedAt: now,
    });
    return { token, userId };
}

export async function seedLocation(userId: string) {
    const id = crypto.randomUUID();
    await testDb().insert(location).values({
        id,
        userId,
        address: "Jl. Mitra No. 1",
        lat: -6.2,
        lng: 106.8,
        createdAt: new Date(),
    });
    return id;
}

export async function seedPartner(): Promise<Actor & { locationId: string }> {
    const actor = await seedActor("donorPartner");
    return { ...actor, locationId: await seedLocation(actor.userId) };
}

export const HOUR = 60 * 60 * 1000;

export async function seedListing(partnerId: string, overrides: Record<string, unknown> = {}) {
    const now = new Date();
    const values = listingInsertSchema.parse({
        id: crypto.randomUUID(),
        partnerId,
        name: "Nasi box",
        title: `Nasi box ${crypto.randomUUID().slice(0, 6)}`,
        description: "Fresh nasi box",
        channel: "discount",
        promoFormat: "flashsale",
        originalPrice: 50000,
        discountedPrice: 20000,
        remainingQty: 5,
        safeUntil: new Date(now.getTime() + 24 * HOUR),
        halal: "certified",
        category: "prepared",
        allergens: [],
        hygienist: true,
        imageKey: "listings/img.jpg",
        createdAt: now,
        updatedAt: now,
        ...overrides,
    });
    await testDb().insert(listing).values(values);
    return values.id;
}

export async function readListingRow(id: string) {
    const [row] = await testDb().select().from(listing).where(eq(listing.id, id));
    return row;
}

export async function auditFor(resourceId: string) {
    return testDb().select().from(auditlog).where(eq(auditlog.resourceId, resourceId));
}

export async function auditBy(actorId: string) {
    return testDb().select().from(auditlog).where(eq(auditlog.actorId, actorId));
}

export function call(
    method: string,
    path: string,
    options: { token?: string; body?: unknown; headers?: Record<string, string> } = {},
): Promise<Response> {
    const headers: Record<string, string> = { ...options.headers };
    if (options.token) {
        headers.authorization = `Bearer ${options.token}`;
    }
    if (options.body !== undefined) {
        headers["content-type"] = "application/json";
    }
    return SELF.fetch(`http://localhost/api/v1${path}`, {
        method,
        headers,
        body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
}
