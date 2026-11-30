import { Hono } from "hono";
import type { Context } from "hono";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { z } from "zod";
import { invalidQuery } from "@/api/shared";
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

type CsrReport = {
    from: string | null;
    to: string | null;
    donatedItems: number;
    completedDistributions: number;
};

async function readReport(c: Context<AuthEnv>): Promise<CsrReport | z.ZodError> {
    const parsed = csrQuerySchema.safeParse(c.req.query());
    if (!parsed.success) {
        return parsed.error;
    }
    const { from, to } = parsed.data;
    const summary = await summarizePartnerCsr(createDb(c.env.DB), c.var.user.id, {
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
    requireSession,
    requirePermission({ csrreport: ["read:me"] }),
    async (c) => {
        const report = await readReport(c);
        if (report instanceof z.ZodError) {
            return c.json(invalidQuery(report), 400);
        }
        return c.json(report);
    },
);

csrRoutes.get(
    "/csr/report/export",
    requireSession,
    requirePermission({ csrreport: ["export"] }),
    async (c) => {
        const report = await readReport(c);
        if (report instanceof z.ZodError) {
            return c.json(invalidQuery(report), 400);
        }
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
