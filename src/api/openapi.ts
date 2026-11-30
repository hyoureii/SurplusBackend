import type { GenerateSpecOptions } from "hono-openapi";
import { resolver } from "hono-openapi";
import { z } from "zod";

export const errorResponseSchema = z
    .object({
        error: z.string(),
        details: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
    })
    .meta({ ref: "ErrorResponse" });

const errorDescriptions = {
    400: "Validation failed",
    401: "No valid session",
    403: "Insufficient permission or ownership",
    404: "Not found",
    409: "State conflict",
    423: "Pin locked",
    502: "Payment gateway rejected the session",
} as const;

export type ErrorStatus = keyof typeof errorDescriptions;

export function jsonResponse(description: string, schema: z.ZodType) {
    return { description, content: { "application/json": { schema: resolver(schema) } } };
}

export function errorResponses(...statuses: ErrorStatus[]) {
    return Object.fromEntries(
        statuses.map((status) => [
            status,
            jsonResponse(errorDescriptions[status], errorResponseSchema),
        ]),
    );
}

export function paginated<T extends z.ZodType>(itemSchema: T) {
    return z.object({
        items: z.array(itemSchema),
        total: z.number().int(),
        page: z.number().int(),
        limit: z.number().int(),
    });
}

export const documentation: GenerateSpecOptions["documentation"] = {
    info: { title: "SurplusShare API", version: "1" },
    components: {
        securitySchemes: {
            bearerAuth: { type: "http", scheme: "bearer" },
        },
    },
    security: [{ bearerAuth: [] }],
};

export const defaultValidationErrorResponse: GenerateSpecOptions["defaultValidationErrorResponse"] =
    {
        description: errorDescriptions[400],
        content: {
            "application/json": { schema: { $ref: "#/components/schemas/ErrorResponse" } },
        },
    };
