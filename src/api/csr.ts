import { Hono } from "hono";
import { describeRoute, validator } from "hono-openapi";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { z } from "zod";
import { errorResponses, jsonResponse } from "@/api/openapi";
import { validationHook } from "@/api/shared";
import type { Database } from "@/db/db";
import { createDb } from "@/db/db";
import { summarizePartnerCsr } from "@/db/queries/receipt";
import { requirePermission } from "@/middleware/permission";
import { requireSession, type AuthEnv } from "@/middleware/session";

export const csrRoutes = new Hono<AuthEnv>();

const DAY_MS = 24 * 60 * 60 * 1000;

const csrQuerySchema = z
    .object({ from: z.iso.date().optional(), to: z.iso.date().optional() })
    .refine((query) => !query.from || !query.to || query.from <= query.to, {
        message: "from must not be after to",
        path: ["from"],
    });

const csrReportSchema = z.object({
    from: z.iso.date().nullable(),
    to: z.iso.date().nullable(),
    donatedItems: z.number().int(),
    completedDistributions: z.number().int(),
});

type CsrReport = z.infer<typeof csrReportSchema>;

async function readReport(
    db: Database,
    partnerId: string,
    { from, to }: z.infer<typeof csrQuerySchema>,
): Promise<CsrReport> {
    const summary = await summarizePartnerCsr(db, partnerId, {
        start: from ? new Date(`${from}T00:00:00Z`) : undefined,
        end: to ? new Date(new Date(`${to}T00:00:00Z`).getTime() + DAY_MS) : undefined,
    });
    return { from: from ?? null, to: to ?? null, ...summary };
}

async function renderReportPdf(report: CsrReport, partnerName: string): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    doc.setTitle("CSR report");
    const page = doc.addPage();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);
    const { height } = page.getSize();
    page.drawText("CSR report", { x: 50, y: height - 70, size: 22, font: bold });
    const lines = [
        `Partner: ${partnerName}`,
        `Period: ${report.from ?? "all time"} to ${report.to ?? "today"}`,
        `Donated items: ${report.donatedItems}`,
        `Completed distributions: ${report.completedDistributions}`,
    ];
    lines.forEach((line, index) => {
        page.drawText(line, { x: 50, y: height - 110 - index * 22, size: 12, font });
    });
    return doc.save();
}

csrRoutes.get(
    "/csr/report",
    describeRoute({
        tags: ["csr"],
        summary: "Read the caller's CSR donation aggregates",
        description:
            "Needs `csrreport:read:me`, held by donorPartner only. Aggregates only the caller's own donations. `from` and `to` are inclusive UTC dates, omitted bounds mean all time.",
        responses: {
            200: jsonResponse("The CSR aggregates", csrReportSchema),
            ...errorResponses(400, 401, 403),
        },
    }),
    requireSession,
    requirePermission({ csrreport: ["read:me"] }),
    validator("query", csrQuerySchema, validationHook),
    async (c) => {
        return c.json(await readReport(createDb(c.env.DB), c.var.user.id, c.req.valid("query")));
    },
);

csrRoutes.get(
    "/csr/report/export",
    describeRoute({
        tags: ["csr"],
        summary: "Export the caller's CSR report as a PDF",
        description:
            "Needs `csrreport:export`, held by donorPartner only. Same query and aggregates as `GET /csr/report`, sent as an attachment named `csr-report.pdf`.",
        responses: {
            200: {
                description: "The CSR report PDF",
                content: {
                    "application/pdf": { schema: { type: "string", format: "binary" } },
                },
            },
            ...errorResponses(400, 401, 403),
        },
    }),
    requireSession,
    requirePermission({ csrreport: ["export"] }),
    validator("query", csrQuerySchema, validationHook),
    async (c) => {
        const report = await readReport(createDb(c.env.DB), c.var.user.id, c.req.valid("query"));
        const bytes = await renderReportPdf(report, c.var.user.name);
        return new Response(bytes, {
            status: 200,
            headers: {
                "Content-Type": "application/pdf",
                "Content-Disposition": 'attachment; filename="csr-report.pdf"',
            },
        });
    },
);
