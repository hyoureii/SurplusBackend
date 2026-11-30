import type { Context, ValidationTargets } from "hono";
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

type ValidationIssue = {
    message: string;
    path?: ReadonlyArray<PropertyKey | { key: PropertyKey }>;
};

type ValidationResult =
    | { success: true; target: keyof ValidationTargets }
    | { success: false; error: readonly ValidationIssue[]; target: keyof ValidationTargets };

export function validationHook(result: ValidationResult, c: Context) {
    if (result.success) {
        return;
    }
    return c.json(
        {
            error: result.target === "json" ? "Invalid request body" : "Invalid query",
            details: result.error.map((issue) => ({
                path: (issue.path ?? [])
                    .map((segment) =>
                        typeof segment === "object" ? String(segment.key) : String(segment),
                    )
                    .join("."),
                message: issue.message,
            })),
        },
        400,
    );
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
