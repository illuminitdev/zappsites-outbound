import { db, must } from "@/lib/db";
import { HISTORY_DAYS, loadSendRows, londonDay, londonDayOf, type SendKind } from "@/lib/mailboxHistory";
import { emailStatuses, type LeadEmailStatus } from "./emailStatus";
import { ADDED_PRESETS } from "./filters";

// The Leads list filters, shared by the page and the Excel export so both always show the same leads.

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Email filter: how far the lead's emails have got. */
export const EMAIL_FILTERS: { value: string; label: string; match: (s: LeadEmailStatus | undefined) => boolean }[] = [
  { value: "all", label: "All", match: () => true },
  { value: "none", label: "No emails yet", match: (s) => !s },
  { value: "draft", label: "Written, not approved", match: (s) => s?.icon === "draft" },
  { value: "scheduled", label: "Scheduled", match: (s) => s?.icon === "scheduled" },
  { value: "sent", label: "Sent (any)", match: (s) => !!s && ["sent", "opened", "viewed", "clicked", "replied"].includes(s.icon) },
  { value: "not_opened", label: "Sent, not opened", match: (s) => s?.icon === "sent" },
  { value: "opened", label: "Opened", match: (s) => !!s && ["opened", "viewed", "clicked"].includes(s.icon) },
  { value: "clicked", label: "Clicked Book a call", match: (s) => s?.icon === "clicked" },
  { value: "replied", label: "Replied", match: (s) => s?.icon === "replied" },
  { value: "failed", label: "Failed to send", match: (s) => s?.icon === "failed" },
];

export type LeadLite = { id: string; created_at: string; website: string | null; audited_at: string | null; audit_url: string | null; audit_reachable: boolean | null };

/** Audit filter: has it run, did the site load, and have they read their report. */
export const AUDIT_FILTERS: { value: string; label: string; match: (l: LeadLite, s: LeadEmailStatus | undefined) => boolean }[] = [
  { value: "all", label: "All", match: () => true },
  { value: "done", label: "Audited", match: (l) => !!l.audited_at && l.audit_reachable !== false && !!l.audit_url },
  { value: "pending", label: "Not audited yet", match: (l) => !!l.website && !l.audited_at },
  { value: "unreachable", label: "Site didn't load", match: (l) => !!l.audit_url && l.audit_reachable === false },
  { value: "no_site", label: "No website", match: (l) => !l.website },
  { value: "viewed", label: "Report viewed", match: (_l, s) => !!s?.reportViewed },
  { value: "not_viewed", label: "Report sent, not viewed", match: (l, s) => !!l.audited_at && !!s && !s.reportViewed && ["sent", "opened", "clicked", "replied"].includes(s.icon) },
];

export interface LeadFilterParams {
  status?: string;
  q?: string;
  email?: string;
  audit?: string;
  sent?: string;
  added?: string;
  mailbox?: string;
}

/** Every lead matching the filters (newest first), plus the counts each filter menu shows. */
export async function filterLeads(p: LeadFilterParams) {
  const { status = "all", q, email = "all", audit = "all", sent = "all", added = "all", mailbox } = p;
  const term = q?.replace(/[%,()]/g, "");

  // Every lead matching the status and search (light columns only); the other filters run on top.
  // All three loads are independent, so they run side by side (one round trip, not three).
  const loadBase = async () => {
    const base: LeadLite[] = [];
    for (let from = 0; ; from += 1000) {
      let lq = db()
        .from("leads")
        .select("id,created_at,website,audited_at,audit_url:audit->>url,audit_reachable:audit->reachable")
        .order("created_at", { ascending: false })
        .range(from, from + 999);
      if (status !== "all") lq = lq.eq("status", status);
      if (term) lq = lq.or(`company.ilike.%${term}%,domain.ilike.%${term}%`);
      const rows = must(await lq) as LeadLite[];
      base.push(...rows);
      if (rows.length < 1000) break;
    }
    return base;
  };
  const [base, emailStatus, sendRows] = await Promise.all([
    loadBase(),
    emailStatuses(null),
    loadSendRows(DATE_RE.test(sent.split(":")[1] ?? "") ? sent.split(":")[1] : undefined),
  ]);

  // "Sent on" filter: leads emailed / failed / replied today, yesterday, in the last 30 days or on a picked date.
  // Value is "<kind>:<range>", e.g. "sent:today", "failed:30d", "replied:2026-11-18" ("all" = no filter).
  const today = londonDay(0);
  const yesterday = londonDay(1);
  const monthStart = londonDay(HISTORY_DAYS - 1);
  const [kindRaw, rangeRaw = ""] = sent.split(":");
  const sentKind: SendKind = (["sent", "failed", "replied"] as const).find((k) => k === kindRaw) ?? "sent";
  const sentRange = ["today", "yesterday", "30d"].includes(rangeRaw) || DATE_RE.test(rangeRaw) ? rangeRaw : null;
  const sentActive = sent !== "all" && !!sentRange;
  const dayOf = (range: string) => (range === "today" ? today : range === "yesterday" ? yesterday : range);
  const leadSet = (kind: SendKind, range: string) => {
    const set = new Set<string>();
    for (const r of sendRows) {
      if (r.kind !== kind || (mailbox && r.mailboxId !== mailbox)) continue;
      if (range === "30d" ? r.day < monthStart : r.day !== dayOf(range)) continue;
      set.add(r.leadId);
    }
    return set;
  };
  const activeSet = sentActive ? leadSet(sentKind, sentRange!) : null;
  const sentMatch = (id: string) => !activeSet || activeSet.has(id);

  // "Uploaded" filter: when the lead was added (UK day). Presets, or a custom "from..to" range.
  const addedRange = (v: string): [string, string] | null => {
    const [y, m] = today.split("-").map(Number);
    if (v === "today") return [today, today];
    if (v === "yesterday") return [yesterday, yesterday];
    if (v === "7d") return [londonDay(6), today];
    if (v === "30d") return [londonDay(29), today];
    if (v === "this_month") return [`${today.slice(0, 7)}-01`, today];
    if (v === "last_month") {
      const end = new Date(Date.UTC(y, m - 1, 0)).toISOString().slice(0, 10);
      return [`${end.slice(0, 7)}-01`, end];
    }
    const [a, b] = v.split("..");
    return DATE_RE.test(a ?? "") && DATE_RE.test(b ?? "") ? (a <= b ? [a, b] : [b, a]) : null;
  };
  const addedActive = addedRange(added) ? added : "all";
  const inRange = (l: LeadLite, r: [string, string] | null) => {
    if (!r) return true;
    const d = londonDayOf(l.created_at);
    return d >= r[0] && d <= r[1];
  };
  const addedR = addedRange(addedActive);
  const addedMatch = (l: LeadLite) => inRange(l, addedR);

  const emailF = EMAIL_FILTERS.find((f) => f.value === email) ?? EMAIL_FILTERS[0];
  const auditF = AUDIT_FILTERS.find((f) => f.value === audit) ?? AUDIT_FILTERS[0];
  const emailOk = (l: LeadLite) => emailF.match(emailStatus.get(l.id));
  const auditOk = (l: LeadLite) => auditF.match(l, emailStatus.get(l.id));
  const matching = base.filter((l) => emailOk(l) && auditOk(l) && sentMatch(l.id) && addedMatch(l));

  // Counts in each dropdown respect the other filters, so the numbers always add up to what you'd see.
  const emailOptions = EMAIL_FILTERS.map((f) => ({ value: f.value, label: f.label, count: base.filter((l) => auditOk(l) && sentMatch(l.id) && addedMatch(l) && f.match(emailStatus.get(l.id))).length }));
  const auditOptions = AUDIT_FILTERS.map((f) => ({ value: f.value, label: f.label, count: base.filter((l) => emailOk(l) && sentMatch(l.id) && addedMatch(l) && f.match(l, emailStatus.get(l.id))).length }));
  // "Sent on" menu: every kind x range (plus the picked date), with the other filters applied.
  const others = base.filter((l) => emailOk(l) && auditOk(l) && addedMatch(l));
  const sentRanges = ["today", "yesterday", "30d", ...(sentRange && DATE_RE.test(sentRange) ? [sentRange] : [])];
  const sentCounts: Record<string, number> = { all: others.length };
  for (const k of ["sent", "failed", "replied"] as const)
    for (const r of sentRanges) {
      const set = leadSet(k, r);
      sentCounts[`${k}:${r}`] = others.filter((l) => set.has(l.id)).length;
    }
  // "Uploaded" menu, with the other filters applied.
  const addedBase = base.filter((l) => emailOk(l) && auditOk(l) && sentMatch(l.id));
  const addedCounts: Record<string, number> = { all: addedBase.length };
  for (const v of [...ADDED_PRESETS.map((x) => x.value), ...(addedActive.includes("..") ? [addedActive] : [])]) addedCounts[v] = addedBase.filter((l) => inRange(l, addedRange(v))).length;

  return {
    matching,
    emailStatus,
    emailOptions,
    auditOptions,
    sentCounts,
    addedCounts,
    sentValue: sentActive ? `${sentKind}:${sentRange}` : "all",
    addedActive,
    today,
  };
}
