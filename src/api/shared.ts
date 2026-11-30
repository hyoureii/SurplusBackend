import type { Context } from "hono";
import { z } from "zod";

export function invalidBody(error: z.ZodError) {
    return {
        error: "Invalid request body",
        details: error.issues.map((issue) => ({
            path: issue.path.map(String).join("."),
            message: issue.message,
        })),
    };
}

export function invalidQuery(error: z.ZodError) {
    return { ...invalidBody(error), error: "Invalid query" };
}

export function readJsonBody(c: Context): Promise<unknown> {
    return c.req.json().catch(() => null);
}

export const pageQuerySchema = z.object({
    page: z.coerce.number().int().min(1).optional(),
    limit: z.coerce.number().int().min(1).optional(),
});

export type Serialized<T> = {
    [K in keyof T]: T[K] extends Date ? string : T[K] extends Date | null ? string | null : T[K];
};

export function serializeRow<T extends object>(row: T): Serialized<T> {
    return Object.fromEntries(
        Object.entries(row).map(([key, value]) => [
            key,
            value instanceof Date ? value.toISOString() : value,
        ]),
    ) as Serialized<T>;
}
