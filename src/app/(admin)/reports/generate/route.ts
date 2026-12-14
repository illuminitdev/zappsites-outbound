import { londonDay } from "@/lib/mailboxHistory";
import { reportFromForm } from "@/lib/report";
import { reportToExcel } from "@/lib/reportExcel";
import { reportToPdf } from "@/lib/reportPdf";

// POST /reports/generate (form data): mode=dates&from&to, or mode=upload&upload=<key from listUploads>.
// format=xlsx / format=pdf downloads the report as Excel / PDF; otherwise it comes back as JSON for the Reports page.
// Admin-only: the proxy requires a session for everything outside the public paths.

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(req: Request) {
  try {
    const f = await req.formData();
    const report = await reportFromForm(f);
    const format = f.get("format");
    if (format !== "xlsx" && format !== "pdf") return Response.json(report, { headers: { "Cache-Control": "no-store" } });
    const slug = report.subject.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 50) || "leads";
    const pdf = format === "pdf";
    const buffer = pdf ? await reportToPdf(report) : await reportToExcel(report);
    return new Response(new Uint8Array(buffer), {
      headers: {
        "Content-Type": pdf ? "application/pdf" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="zappsites-report-${slug}-${londonDay(0)}.${pdf ? "pdf" : "xlsx"}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    return Response.json({ error: (e as Error).message || "Couldn't build the report" }, { status: 400 });
  }
}
