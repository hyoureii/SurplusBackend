import { and, count, desc, eq, isNull, like, or } from "drizzle-orm";
import { runBatch } from "@/db/db";
import type { Database } from "@/db/db";
import { auditStatement } from "@/db/queries/auditlog";
import type { AuditEntry } from "@/db/queries/auditlog";
import type { Paged } from "./pagination";
import { pageParams, paginate } from "./pagination";
import { session } from "@/db/schemas/session";
import { user } from "@/db/schemas/user";

export type User = typeof user.$inferSelect;

export async function readUserById(db: Database, id: string): Promise<User | null> {
    const [row] = await db
        .select()
        .from(user)
        .where(and(eq(user.id, id), isNull(user.deletedAt)))
        .limit(1);
    return (row as User | undefined) ?? null;
}

export async function updateLastKnownLocation(
    db: Database,
    userId: string,
    input: { lat: number; lng: number; now: Date },
    audit: AuditEntry,
): Promise<User | null> {
    const results = await runBatch(db, [
        db
            .update(user)
            .set({
                lastKnownLat: input.lat,
                lastKnownLng: input.lng,
                lastKnownAt: input.now,
                updatedAt: input.now,
            })
            .where(and(eq(user.id, userId), isNull(user.deletedAt)))
            .returning(),
        auditStatement(db, { ...audit, resourceId: userId }, input.now),
    ]);
    return (results[0] as User[])[0] ?? null;
}

export async function updateHalalCertNumber(
    db: Database,
    userId: string,
    halalCertNumber: string | null,
    now: Date,
    audit: AuditEntry,
): Promise<User | null> {
    const results = await runBatch(db, [
        db
            .update(user)
            .set({ halalCertNumber, updatedAt: now })
            .where(and(eq(user.id, userId), isNull(user.deletedAt)))
            .returning(),
        auditStatement(db, { ...audit, resourceId: userId }, now),
    ]);
    return (results[0] as User[])[0] ?? null;
}

export async function softDeleteUser(
    db: Database,
    userId: string,
    now: Date,
): Promise<User | null> {
    const [deleted] = await db.batch([
        db
            .update(user)
            .set({ deletedAt: now, updatedAt: now })
            .where(and(eq(user.id, userId), isNull(user.deletedAt)))
            .returning(),
        db.delete(session).where(eq(session.userId, userId)),
    ]);
    return (deleted[0] as User | undefined) ?? null;
}

export type UserListFilters = {
    role?: string;
    q?: string;
};

export async function listUsers(
    db: Database,
    filters: UserListFilters = {},
    page?: number,
    limit?: number,
): Promise<Paged<User>> {
    const params = pageParams(page, limit);
    const conditions = [isNull(user.deletedAt)];
    if (filters.role) {
        if (filters.role === "user") {
            conditions.push(or(eq(user.role, "user"), isNull(user.role))!);
        } else {
            conditions.push(eq(user.role, filters.role));
        }
    }
    if (filters.q) {
        const qMatch = or(like(user.name, `%${filters.q}%`), like(user.email, `%${filters.q}%`));
        if (qMatch) {
            conditions.push(qMatch);
        }
    }
    const where = conditions.length > 0 ? and(...conditions) : undefined;
    const itemsQuery = db
        .select()
        .from(user)
        .where(where)
        .orderBy(desc(user.createdAt))
        .limit(params.limit)
        .offset(params.offset);
    const countQuery = db.select({ count: count() }).from(user).where(where);
    return paginate<User>(db, params, itemsQuery, countQuery);
}

export async function updateUserRole(
    db: Database,
    userId: string,
    role: string,
    now: Date,
    audit: AuditEntry,
): Promise<User | null> {
    const results = await runBatch(db, [
        db
            .update(user)
            .set({ role, updatedAt: now })
            .where(and(eq(user.id, userId), isNull(user.deletedAt)))
            .returning(),
        auditStatement(db, { ...audit, resourceId: userId }, now),
    ]);
    return (results[0] as User[])[0] ?? null;
}
