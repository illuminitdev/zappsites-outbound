import writeExcelFile from "write-excel-file/node";
import { displayScore } from "@/lib/audit/analyze";
import { db, must } from "@/lib/db";
import { env } from "@/lib/env";
import { friendlyError } from "@/lib/errors";
import { londonDay } from "@/lib/mailboxHistory";
import type { Lead } from "@/lib/types";
import { filterLeads } from "../query";

// GET /leads/export?<same filters as the Leads page>: every lead the list shows, as an .xlsx file.
// Admin-only: the proxy requires a session for everything outside the public paths.

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const uk = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";

export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const get = (k: string) => sp.get(k) ?? undefined;
  const { matching, emailStatus } = await filterLeads({
    status: get("status"),
    q: get("q"),
    email: get("email"),
    audit: get("audit"),
    sent: get("sent"),
    added: get("added"),
    mailbox: get("mailbox"),
  });

  // Full rows for the matching leads, a few hundred ids per request (long id lists overflow the URL).
  const ids = matching.map((l) => l.id);
  const byId = new Map<string, Lead>();
  const chunks = Array.from({ length: Math.ceil(ids.length / 200) }, (_, i) => ids.slice(i * 200, i * 200 + 200));
  const [parts, campaigns] = await Promise.all([
    Promise.all(chunks.map(async (c) => must(await db().from("leads").select("*").in("id", c)) as Lead[])),
    db()
      .from("campaigns")
      .select("id,name")
      .then((r) => must(r) as { id: string; name: string }[]),
  ]);
  for (const l of parts.flat()) byId.set(l.id, l);
  const campaignName = new Map(campaigns.map((c) => [c.id, c.name]));

  const head = [
    "Company",
    "Website",
    "City",
    "First name",
    "Last name",
    "Email",
    "Email check",
    "Company type",
    "PECR ok",
    "Lead status",
    "Emails",
    "Email detail",
    "Report viewed",
    "Audit score",
    "Audited on",
    "Audit report",
    "Uploaded on",
    "Campaign",
    "Problem",
    "Lead page",
  ];
  const widths = [32, 28, 14, 12, 12, 30, 11, 14, 8, 12, 18, 36, 12, 10, 20, 40, 20, 24, 36, 40];

  const rows = ids
    .map((id) => byId.get(id))
    .filter((l): l is Lead => !!l)
    .map((l) => {
      const s = emailStatus.get(l.id);
      const score = l.audit?.url && l.audit.reachable ? displayScore(l.audit) : l.audit_score;
      const audited = (l as Lead & { audited_at?: string | null }).audited_at;
      return [
        l.company,
        l.website ?? "",
        l.city ?? "",
        l.first_name ?? "",
        l.last_name ?? "",
        l.email ?? "",
        l.email_status,
        l.entity_type.replace(/_/g, " "),
        l.pecr_ok ? "Yes" : "No",
        l.status,
        s?.label ?? "No emails yet",
        s?.detail ?? "",
        s?.reportViewed ? "Yes" : "No",
        score ?? "",
        uk(audited),
        audited ? `${env.appUrl}/p/${l.slug}` : "",
        uk(l.created_at),
        (l.campaign_id && campaignName.get(l.campaign_id)) || "",
        l.last_error ? friendlyError(l.last_error) : "",
        `${env.appUrl}/leads/${l.id}`,
      ];
    });

  const data = [head.map((h) => ({ value: h, fontWeight: "bold" as const })), ...rows];
  const buffer = await writeExcelFile(data, { columns: widths.map((width) => ({ width })), stickyRowsCount: 1 }).toBuffer();

  return new Response(new Uint8Array(buffer), {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="leads-${londonDay(0)}.xlsx"`,
      "Cache-Control": "no-store",
    },
  });
}
