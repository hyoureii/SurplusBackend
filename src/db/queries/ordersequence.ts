import { eq, sql } from "drizzle-orm";
import type { z } from "zod";
import type { Database } from "@/db/db";
import { ordersequence, orderSequenceScope } from "@/db/schemas/ordersequence";

export type OrderSequenceScope = z.infer<typeof orderSequenceScope>;

export function formatOrderCode(scope: OrderSequenceScope, nextNumber: number): string {
    const prefix = scope === "discount" ? "DS" : "DN";
    return `${prefix}-${String(nextNumber).padStart(4, "0")}`;
}

export function sequenceUpsertStatement(db: Database, scope: OrderSequenceScope) {
    return db
        .insert(ordersequence)
        .values({ scope, nextNumber: 0 })
        .onConflictDoNothing({ target: ordersequence.scope });
}

export function sequenceIncrementStatement(db: Database, scope: OrderSequenceScope) {
    return db
        .update(ordersequence)
        .set({ nextNumber: sql`${ordersequence.nextNumber} + 1` })
        .where(eq(ordersequence.scope, scope))
        .returning({ nextNumber: ordersequence.nextNumber });
}

export function orderCodeStatement(scope: OrderSequenceScope) {
    return sql`(SELECT ${scope === "discount" ? "DS-" : "DN-"} || printf('%04d', ${ordersequence.nextNumber}) FROM ${ordersequence} WHERE ${ordersequence.scope} = ${scope})`;
}

export async function nextOrderCode(db: Database, scope: OrderSequenceScope): Promise<string> {
    const [, rows] = await db.batch([
        sequenceUpsertStatement(db, scope),
        sequenceIncrementStatement(db, scope),
    ]);
    const incremented = (rows as { nextNumber: number }[])[0];
    return formatOrderCode(scope, incremented?.nextNumber ?? 1);
}
