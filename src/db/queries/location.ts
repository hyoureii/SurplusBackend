import { and, eq, isNull } from "drizzle-orm";
import { runBatch } from "@/db/db";
import type { Database } from "@/db/db";
import { auditStatement } from "@/db/queries/auditlog";
import type { AuditEntry } from "@/db/queries/auditlog";
import { location } from "@/db/schemas/location";
import { user } from "@/db/schemas/user";

export type Location = typeof location.$inferSelect;

export type LocationUpsertValues = {
    label?: string | null;
    address: string;
    lat: number;
    lng: number;
};

export async function readMyLocation(db: Database, userId: string): Promise<Location | null> {
    const [row] = await db
        .select()
        .from(location)
        .where(and(eq(location.userId, userId), isNull(location.deletedAt)))
        .limit(1);
    return (row as Location | undefined) ?? null;
}

export async function upsertMyLocation(
    db: Database,
    userId: string,
    values: LocationUpsertValues,
    now: Date,
    audit: AuditEntry,
): Promise<Location> {
    const id = (await readMyLocation(db, userId))?.id ?? crypto.randomUUID();
    const results = await runBatch(db, [
        db
            .insert(location)
            .values({
                id,
                userId,
                label: values.label ?? null,
                address: values.address,
                lat: values.lat,
                lng: values.lng,
                createdAt: now,
            })
            .onConflictDoUpdate({
                target: location.userId,
                targetWhere: isNull(location.deletedAt),
                set: {
                    label: values.label ?? null,
                    address: values.address,
                    lat: values.lat,
                    lng: values.lng,
                    deletedAt: null,
                },
            })
            .returning(),
        auditStatement(db, { ...audit, resourceId: id }, now),
    ]);
    return (results[0] as Location[])[0] as Location;
}

export type PartnerLocationRow = {
    id: string;
    userId: string;
    label: string | null;
    address: string;
    lat: number;
    lng: number;
};

const listSelection = {
    id: location.id,
    userId: location.userId,
    label: location.label,
    address: location.address,
    lat: location.lat,
    lng: location.lng,
};

export async function listPartnerLocations(db: Database): Promise<PartnerLocationRow[]> {
    return (await db
        .select(listSelection)
        .from(location)
        .innerJoin(user, eq(location.userId, user.id))
        .where(
            and(isNull(location.deletedAt), eq(user.role, "donorPartner"), isNull(user.deletedAt)),
        )) as PartnerLocationRow[];
}

export async function listRecipientLocations(db: Database): Promise<PartnerLocationRow[]> {
    return (await db
        .select(listSelection)
        .from(location)
        .innerJoin(user, eq(location.userId, user.id))
        .where(
            and(
                isNull(location.deletedAt),
                eq(user.role, "verifiedRecipient"),
                isNull(user.deletedAt),
            ),
        )) as PartnerLocationRow[];
}
