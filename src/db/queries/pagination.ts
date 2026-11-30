import type { BatchItem } from "drizzle-orm/batch";
import type { Database } from "@/db/db";

export const DEFAULT_PAGE_LIMIT = 20;
export const MAX_PAGE_LIMIT = 50;

export type PageParams = {
    page: number;
    limit: number;
    offset: number;
};

export type Paged<T> = {
    items: T[];
    total: number;
    page: number;
    limit: number;
};

export function pageParams(page?: number, limit?: number): PageParams {
    const safePage =
        typeof page === "number" && Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1;
    const safeLimit =
        typeof limit === "number" && Number.isFinite(limit) && limit >= 1
            ? Math.min(Math.floor(limit), MAX_PAGE_LIMIT)
            : DEFAULT_PAGE_LIMIT;
    return { page: safePage, limit: safeLimit, offset: (safePage - 1) * safeLimit };
}

export async function paginate<T>(
    db: Database,
    params: PageParams,
    itemsQuery: BatchItem<"sqlite">,
    countQuery: BatchItem<"sqlite">,
): Promise<Paged<T>> {
    const [items, counts] = (await db.batch([itemsQuery, countQuery])) as unknown as [
        T[],
        { count: number }[],
    ];
    return {
        items,
        total: counts[0]?.count ?? 0,
        page: params.page,
        limit: params.limit,
    };
}
