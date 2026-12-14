// Leads report: pick a set of leads (uploaded between two dates, or the rows of an uploaded Excel/CSV file)
// and count everything that has happened to them: audits, emails, bounces, opens, replies, bookings.
// The same Report object drives the on-screen page and the Excel export, so the two always agree.

import { displayScore } from "@/lib/audit/analyze";
import { db, must } from "@/lib/db";
import { shortError } from "@/lib/errors";
import { londonDayOf } from "@/lib/mailboxHistory";
import type { Lead as BaseLead } from "@/lib/types";

// audited_at is in the table (0001_init) but not on the shared Lead type.
type Lead = BaseLead & { audited_at: string | null };

export type Tone = "good" | "bad" | "warn" | "info" | "";
export interface Metric {
  label: string;
  value: number | string;
  sub?: string;
  tone?: Tone;
  /** Leads page filter that lists these leads, when there is one. */
  href?: string;
}
export interface Section {
  title: string;
  metrics: Metric[];
}
export interface LeadRow {
  id: string;
  company: string;
  email: string;
  emailCheck: string;
  uploaded: string;
  audited: string;
  score: number | null;
  pecr: string;
  status: string;
  emailsSent: number;
  firstSent: string;
  lastSent: string;
  opened: boolean;
  viewedReport: boolean;
  clickedBooking: boolean;
  reply: string;
  booking: string;
  problem: string;
}
/**
 * Chart colours: the dataviz reference categorical palette (light mode), in its validated fixed order.
 * Each lead-status group owns one slot, so a colour always means the same group in every report.
 */
export const SERIES = ["#257de0", "#f47230", "#00b894", "#f2a600", "#ee7fac", "#008a17", "#6a4ce2", "#ec4647"] as const;
const STATUS_GROUPS: { label: string; statuses: string[] }[] = [
  { label: "In sequence", statuses: ["sequencing"] },
  { label: "Bounced", statuses: ["bounced"] },
  { label: "Replied / meeting", statuses: ["replied", "interested", "meeting"] },
  { label: "Waiting for approval", statuses: ["ready"] },
  { label: "Not sent (error)", statuses: ["error"] },
  { label: "Still processing", statuses: ["new", "enriched", "audited"] },
  { label: "Stopped", statuses: ["not_interested", "unsubscribed"] },
];

export interface Report {
  title: string;
  /** What the report covers, without the "Report:" prefix: the upload's name or the date range. */
  subject: string;
  scope: string;
  /** Four headline numbers for the top of the PDF and Excel. */
  kpis: { label: string; value: number | string; sub: string }[];
  /** Funnel from all leads down to meetings, for the bar chart. */
  funnel: { label: string; value: number }[];
  /** Lead status grouped for the pie chart; only groups with leads, each with its fixed colour. */
  statusGroups: { label: string; count: number; color: string }[];
  generatedAt: string;
  sections: Section[];
  statuses: { status: string; count: number }[];
  problems: { reason: string; count: number }[];
  leads: LeadRow[];
}

type Msg = { lead_id: string; direction: "in" | "out"; step: number | null; status: string; sent_at: string | null; scheduled_for: string | null; classification: string | null };
type Ev = { lead_id: string; type: string };
type Booking = { lead_id: string | null; status: string; start_at: string };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CHUNK = 200;

/** Every row of a query, 1000 at a time (Supabase caps a single response). */
async function pageAll<T>(q: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let i = 0; ; i += 1000) {
    const rows = must(await q(i, i + 999)) as T[];
    out.push(...rows);
    if (rows.length < 1000) return out;
  }
}

const chunks = <T>(a: T[]) => Array.from({ length: Math.ceil(a.length / CHUNK) }, (_, i) => a.slice(i * CHUNK, i * CHUNK + CHUNK));
const uk = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
const niceDay = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(1)}%` : "–");
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

/** Leads uploaded on UK days `from`..`to` (inclusive). */
export async function leadsUploadedBetween(from: string, to: string): Promise<string[]> {
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) throw new Error("Pick a start and end date");
  if (from > to) [from, to] = [to, from];
  // A day either side in UTC, then exact UK days, so BST/GMT never drops a lead at midnight.
  const rows = await pageAll<{ id: string; created_at: string }>((a, b) =>
    db().from("leads").select("id,created_at").gte("created_at", `${addDays(from, -1)}T00:00:00Z`).lt("created_at", `${addDays(to, 2)}T00:00:00Z`).order("created_at").range(a, b),
  );
  return rows.filter((r) => {
    const d = londonDayOf(r.created_at);
    return d >= from && d <= to;
  }).map((r) => r.id);
}

export interface Upload {
  /** "u:<upload id>" for uploads recorded since migration 0011, "t:<first ISO>~<last ISO>" for older ones. */
  key: string;
  name: string;
  source: string;
  createdAt: string;
  leads: number;
  /** From the uploads table: rows in the file, and how many were already in the system or unusable. */
  rows?: number;
  duplicates?: number;
  skipped?: number;
}

const SOURCE_LABEL: Record<string, string> = { csv: "Excel / CSV upload", places: "Google Places import", companies_house: "Companies House import" };
const GAP_MS = 10 * 60 * 1000; // leads added more than 10 minutes apart belong to different imports
const IMPORT_SOURCES = Object.keys(SOURCE_LABEL);

/**
 * Every import, newest first. Recorded uploads (with file names) come from the uploads table; leads imported
 * before it existed are grouped by source and time, since one import adds its leads within a few minutes.
 */
export async function listUploads(): Promise<Upload[]> {
  const [recorded, leadsRes] = await Promise.all([
    db().from("uploads").select("*").order("created_at", { ascending: false }).limit(500),
    pageAll<{ created_at: string; source: string; upload_id?: string | null }>((a, b) =>
      db().from("leads").select("created_at,source,upload_id").in("source", IMPORT_SOURCES).order("created_at").range(a, b),
    ).catch(() =>
      // Before migration 0011 there is no upload_id column.
      pageAll<{ created_at: string; source: string }>((a, b) => db().from("leads").select("created_at,source").in("source", IMPORT_SOURCES).order("created_at").range(a, b)),
    ),
  ]);
  const perUpload = new Map<string, number>();
  const older: Upload[] = [];
  let prev = 0;
  let group: Upload | null = null;
  for (const l of leadsRes as { created_at: string; source: string; upload_id?: string | null }[]) {
    if (l.upload_id) {
      perUpload.set(l.upload_id, (perUpload.get(l.upload_id) ?? 0) + 1);
      continue;
    }
    const t = Date.parse(l.created_at);
    if (!group || t - prev > GAP_MS || l.source !== group.source) {
      group = { key: "", name: SOURCE_LABEL[l.source] ?? l.source, source: l.source, createdAt: l.created_at, leads: 0 };
      older.push(group);
    }
    group.leads++;
    group.key = `t:${l.source}~${group.createdAt}~${l.created_at}`;
    prev = t;
  }
  const files: Upload[] = recorded.error
    ? []
    : (recorded.data as { id: string; file_name: string; source: string; created_at: string; rows: number; duplicates: number; skipped: number }[]).map((u) => ({
        key: `u:${u.id}`,
        name: u.file_name,
        source: u.source,
        createdAt: u.created_at,
        leads: perUpload.get(u.id) ?? 0,
        rows: u.rows,
        duplicates: u.duplicates,
        skipped: u.skipped,
      }));
  return [...files, ...older].sort((x, y) => y.createdAt.localeCompare(x.createdAt));
}

/** Lead ids of one upload, from its key. */
async function leadsInUpload(key: string): Promise<string[]> {
  if (key.startsWith("u:")) {
    const rows = await pageAll<{ id: string }>((a, b) => db().from("leads").select("id").eq("upload_id", key.slice(2)).order("created_at").range(a, b));
    return rows.map((r) => r.id);
  }
  const [source, first, last] = key.slice(2).split("~");
  if (!source || !first || !last || Number.isNaN(Date.parse(first)) || Number.isNaN(Date.parse(last))) throw new Error("Unknown upload");
  const q = (withCol: boolean) =>
    pageAll<{ id: string; upload_id?: string | null }>((a, b) =>
      db().from("leads").select(withCol ? "id,upload_id" : "id").eq("source", source).gte("created_at", first).lte("created_at", last).order("created_at").range(a, b),
    );
  const rows = await q(true).catch(() => q(false));
  return rows.filter((r) => !r.upload_id).map((r) => r.id);
}

/** Count everything that has happened to these leads. */
export async function buildReport(ids: string[], title: string, scope: string): Promise<Report> {
  const parts = chunks(ids);
  const [leads, msgs, evs, bookings] = await Promise.all([
    Promise.all(parts.map(async (c) => must(await db().from("leads").select("*").in("id", c)) as Lead[])).then((r) => r.flat()),
    Promise.all(
      parts.map((c) =>
        pageAll<Msg>((a, b) => db().from("messages").select("lead_id,direction,step,status,sent_at,scheduled_for,classification").in("lead_id", c).order("created_at").range(a, b)),
      ),
    ).then((r) => r.flat()),
    Promise.all(parts.map((c) => pageAll<Ev>((a, b) => db().from("events").select("lead_id,type").in("lead_id", c).order("id").range(a, b)))).then((r) => r.flat()),
    // Bookings table may not exist yet (migration 0004): treat as none.
    Promise.all(parts.map(async (c) => ((await db().from("bookings").select("lead_id,status,start_at").in("lead_id", c)).data ?? []) as Booking[])).then((r) => r.flat()),
  ]);

  const group = <T extends { lead_id: string | null }>(rows: T[]) => {
    const m = new Map<string, T[]>();
    for (const r of rows) if (r.lead_id) m.set(r.lead_id, [...(m.get(r.lead_id) ?? []), r]);
    return m;
  };
  const msgBy = group(msgs);
  const evBy = group(evs);
  const bookBy = group(bookings);
  const now = new Date().toISOString();

  const n = leads.length;
  const count = (f: (l: Lead) => boolean) => leads.filter(f).length;
  const sentOf = (id: string) => (msgBy.get(id) ?? []).filter((m) => m.direction === "out" && m.status === "sent");
  const inOf = (id: string) => (msgBy.get(id) ?? []).filter((m) => m.direction === "in");
  const hasEv = (id: string, t: string) => (evBy.get(id) ?? []).some((e) => e.type === t);
  const humanReply = (m: Msg) => m.classification !== "bounce" && m.classification !== "out_of_office";

  const emailed = count((l) => sentOf(l.id).length > 0);
  const sentMsgs = msgs.filter((m) => m.direction === "out" && m.status === "sent");
  const bounced = count((l) => l.status === "bounced" || inOf(l.id).some((m) => m.classification === "bounce"));
  const replied = count((l) => inOf(l.id).some(humanReply));
  const replyCls = (c: string) => count((l) => inOf(l.id).some((m) => m.classification === c));
  const audited = leads.filter((l) => l.audited_at);
  const scores = audited.map((l) => (l.audit?.url && l.audit.reachable ? displayScore(l.audit) : l.audit_score)).filter((s): s is number => s != null);
  const confirmed = bookings.filter((b) => b.status === "confirmed");

  const sections: Section[] = [
    {
      title: "Leads",
      metrics: [
        { label: "Leads in report", value: n },
        { label: "Email valid", value: count((l) => l.email_status === "valid"), sub: pct(count((l) => l.email_status === "valid"), n), tone: "good" },
        { label: "Email risky", value: count((l) => l.email_status === "risky"), tone: "warn" },
        { label: "Email invalid", value: count((l) => l.email_status === "invalid"), sub: pct(count((l) => l.email_status === "invalid"), n), tone: "bad" },
        { label: "Email not checked", value: count((l) => !l.email || l.email_status === "unknown") },
        { label: "PECR OK (Ltd / LLP)", value: count((l) => l.pecr_ok), sub: "allowed to email" },
      ],
    },
    {
      title: "Audits",
      metrics: [
        { label: "Audited", value: audited.length, sub: pct(audited.length, n), tone: "good" },
        { label: "Not audited", value: n - audited.length },
        { label: "Average score", value: scores.length ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length) : "–", sub: "out of 100" },
        { label: "Score under 40", value: scores.filter((s) => s < 40).length, tone: "bad" },
      ],
    },
    {
      title: "Emails",
      metrics: [
        { label: "Leads emailed", value: emailed, sub: pct(emailed, n), tone: "good" },
        { label: "Emails sent", value: sentMsgs.length, sub: `${sentMsgs.filter((m) => (m.step ?? 0) === 0).length} first, ${sentMsgs.filter((m) => (m.step ?? 0) > 0).length} follow-ups` },
        { label: "Scheduled to send", value: msgs.filter((m) => m.direction === "out" && m.status === "scheduled" && (m.scheduled_for ?? "") >= now).length, sub: "upcoming emails" },
        { label: "Waiting for approval", value: count((l) => l.status === "ready"), tone: "warn" },
        { label: "Not sent (error)", value: count((l) => l.status === "error"), tone: "bad" },
        { label: "Failed to send", value: msgs.filter((m) => m.direction === "out" && m.status === "failed").length, tone: "bad" },
      ],
    },
    {
      title: "Results",
      metrics: [
        { label: "Bounced", value: bounced, sub: `${pct(bounced, emailed)} of emailed`, tone: emailed && bounced / emailed > 0.03 ? "bad" : "" },
        { label: "Opened", value: count((l) => hasEv(l.id, "email_open")), sub: pct(count((l) => hasEv(l.id, "email_open")), emailed) },
        { label: "Viewed audit report", value: count((l) => hasEv(l.id, "page_view")) },
        { label: "Clicked Book a call", value: count((l) => hasEv(l.id, "booking_click")) },
        { label: "Replied", value: replied, sub: `${pct(replied, emailed)} reply rate`, tone: replied ? "good" : "" },
        { label: "Interested", value: replyCls("interested"), tone: "good" },
        { label: "Not interested", value: replyCls("not_interested") },
        { label: "Unsubscribed", value: count((l) => l.status === "unsubscribed") },
        { label: "Out of office", value: replyCls("out_of_office") },
      ],
    },
    {
      title: "Bookings",
      metrics: [
        { label: "Meetings", value: count((l) => l.status === "meeting"), sub: "leads marked meeting", tone: "good" },
        { label: "Calls booked", value: confirmed.length, sub: "through the booking page" },
        { label: "Upcoming calls", value: confirmed.filter((b) => b.start_at >= now).length, tone: "info" },
        { label: "Past calls", value: confirmed.filter((b) => b.start_at < now).length },
        { label: "Cancelled", value: bookings.filter((b) => b.status === "cancelled").length },
      ],
    },
  ];

  const tally = (vals: string[]) => {
    const m = new Map<string, number>();
    for (const v of vals) m.set(v, (m.get(v) ?? 0) + 1);
    return [...m].sort((a, b) => b[1] - a[1]);
  };
  // Group error messages by their reason ("Domain doesn't exist", "No mail server"...), not the full text.
  const reason = (e: string) => (shortError(e) ?? e).split(/[:.]/)[0].trim();

  const rows: LeadRow[] = leads
    .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.company.localeCompare(b.company))
    .map((l) => {
      const sent = sentOf(l.id).map((m) => m.sent_at ?? "").sort();
      const replies = inOf(l.id);
      const bk = (bookBy.get(l.id) ?? []).sort((a, b) => b.start_at.localeCompare(a.start_at))[0];
      const score = l.audit?.url && l.audit.reachable ? displayScore(l.audit) : l.audit_score;
      return {
        id: l.id,
        company: l.company,
        email: l.email ?? "",
        emailCheck: l.email_status,
        uploaded: uk(l.created_at),
        audited: uk(l.audited_at),
        score: l.audited_at ? (score ?? null) : null,
        pecr: l.pecr_ok ? "Yes" : "No",
        status: l.status.replace(/_/g, " "),
        emailsSent: sent.length,
        firstSent: uk(sent[0]),
        lastSent: uk(sent[sent.length - 1]),
        opened: hasEv(l.id, "email_open"),
        viewedReport: hasEv(l.id, "page_view"),
        clickedBooking: hasEv(l.id, "booking_click"),
        reply: [...new Set(replies.map((m) => (m.classification ?? "reply").replace(/_/g, " ")))].join(", "),
        booking: bk ? `${bk.status === "cancelled" ? "Cancelled" : "Booked"} ${uk(bk.start_at)}` : l.status === "meeting" ? "Meeting (marked)" : "",
        problem: l.last_error ? (shortError(l.last_error) ?? "") : "",
      };
    });

  const opened = count((l) => hasEv(l.id, "email_open"));
  const meetings = count((l) => l.status === "meeting" || (bookBy.get(l.id) ?? []).some((b) => b.status === "confirmed"));
  return {
    title,
    subject: title.replace(/^Report:\s*/, ""),
    scope,
    kpis: [
      { label: "Leads", value: n, sub: `${audited.length} audited` },
      { label: "Emailed", value: emailed, sub: `${sentMsgs.length} emails sent` },
      { label: "Bounce rate", value: pct(bounced, emailed), sub: `${bounced} bounced` },
      { label: "Replies", value: replied, sub: `${meetings} ${meetings === 1 ? "meeting" : "meetings"}` },
    ],
    funnel: [
      { label: "Leads", value: n },
      { label: "Valid email", value: count((l) => l.email_status === "valid") },
      { label: "Audited", value: audited.length },
      { label: "Emailed", value: emailed },
      { label: "Opened", value: opened },
      { label: "Replied", value: replied },
      { label: "Meetings", value: meetings },
    ],
    statusGroups: STATUS_GROUPS.map((g, i) => ({ label: g.label, count: count((l) => g.statuses.includes(l.status)), color: SERIES[i] })).filter((g) => g.count > 0),
    generatedAt: uk(now),
    sections,
    statuses: tally(leads.map((l) => l.status.replace(/_/g, " "))).map(([status, c]) => ({ status, count: c })),
    problems: tally(leads.filter((l) => l.last_error && l.status !== "sequencing").map((l) => reason(l.last_error!))).map(([r, c]) => ({ reason: r, count: c })),
    leads: rows,
  };
}

/** Report for the request's form fields: mode "dates" (from, to) or "upload" (upload = an Upload key). */
export async function reportFromForm(f: FormData): Promise<Report> {
  if (f.get("mode") === "upload") {
    const key = String(f.get("upload") ?? "");
    if (!key) throw new Error("Pick an upload");
    const up = (await listUploads()).find((u) => u.key === key);
    const ids = await leadsInUpload(key);
    const when = up ? uk(up.createdAt) : "";
    const name = up ? up.name : "Upload";
    const extra = up?.rows != null ? `${up.rows} rows in the file, ${up.leads} new leads${up.duplicates ? `, ${up.duplicates} already in the system` : ""}${up.skipped ? `, ${up.skipped} skipped` : ""}` : `${ids.length} leads`;
    return buildReport(ids, `Report: ${name}`, `${name}, uploaded ${when}: ${extra}. Everything that has happened to them since`);
  }
  let from = String(f.get("from") ?? "");
  let to = String(f.get("to") ?? "") || from;
  if (!from) from = to;
  if (from > to) [from, to] = [to, from];
  const ids = await leadsUploadedBetween(from, to);
  const range = from === to ? niceDay(from) : `${niceDay(from)} – ${niceDay(to)}`;
  return buildReport(ids, `Report: ${range}`, `Leads uploaded ${from === to ? "on" : "between"} ${range}, and everything that has happened to them since`);
}
