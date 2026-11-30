import { drizzle } from "drizzle-orm/d1";
import type { BatchItem } from "drizzle-orm/batch";
import { relations } from "@/db/schemas/relations";

export function createDb(d1: D1Database) {
    return drizzle(d1, { relations });
}

export type Database = ReturnType<typeof createDb>;

export async function runBatch(
    db: Database,
    statements: BatchItem<"sqlite">[],
): Promise<unknown[]> {
    return db.batch(statements as [BatchItem<"sqlite">, ...BatchItem<"sqlite">[]]);
}

export function isConstraintError(error: unknown): boolean {
    let current: unknown = error;
    while (current instanceof Error) {
        if (current.message.includes("SQLITE_CONSTRAINT")) {
            return true;
        }
        current = current.cause;
    }
    return false;
}
