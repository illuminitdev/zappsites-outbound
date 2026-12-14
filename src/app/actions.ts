"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { db, must } from "@/lib/db";
import { SESSION_COOKIE, sessionUserId } from "@/lib/session";
import { createBooking } from "@/lib/booking";
import { askedForReport, createInboundCheck, runInboundAudit, sendReport, tradeById } from "@/lib/inbound";
import { runAudit } from "@/lib/audit";
import { getCampaign } from "@/lib/pipeline";
import { toDomain } from "@/lib/http";
import { parseLeadsCsv } from "@/lib/leads/csv";
import Papa from "papaparse";
import { readSheet } from "read-excel-file/node";
import { verifySmtp } from "@/lib/mail/send";
import { cleanEmail, hasMx, isValidSyntax } from "@/lib/leads/email";
import {
  approveLeads,
  importFromCompaniesHouse,
  importFromPlaces,
  importLeads,
  isSuppressed,
  markMeeting,
  requeueFailed,
  sendReply,
  tick,
  unsubscribeBySlug,
} from "@/lib/pipeline";
import type { Lead, Step } from "@/lib/types";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const back = (path: string, msg: string) => redirect(`${path}?msg=${encodeURIComponent(msg)}`);

export async function runTick() {
  const r = await tick();
  revalidatePath("/");
  back("/", `Pipeline ran: ${JSON.stringify(r)}`);
}

// ---- campaigns ----

/**
 * The form only shows the fields a campaign needs. Anything it doesn't send (sequence steps,
 * send window, tone, signature, etc.) keeps its current value, or the database default for a new campaign.
 */
export async function saveCampaign(f: FormData) {
  const row: Record<string, unknown> = {
    name: str(f, "name"),
    offer: str(f, "offer"),
    icp: str(f, "icp"),
    proof: str(f, "proof"),
    aeo_category: str(f, "aeo_category"),
  };
  if (f.has("steps")) {
    let steps: Step[];
    try {
      steps = JSON.parse(str(f, "steps") || "[]");
      if (!Array.isArray(steps) || !steps.length || steps.some((s) => typeof s.day !== "number" || !s.instructions)) throw new Error();
    } catch {
      back("/campaigns", 'Steps must be JSON like [{"day":0,"instructions":"..."}]');
      return;
    }
    row.steps = steps;
  }
  for (const k of ["tone", "booking_url", "signature"]) if (f.has(k)) row[k] = str(f, k);
  if (f.has("aeo_prompts")) row.aeo_prompts = str(f, "aeo_prompts").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const k of ["send_window_start", "send_window_end"]) if (f.has(k)) row[k] = Number(str(f, k));
  // Send days: checkboxes (ISO 1=Mon..7=Sun), only sent when ticked, so a marker says the field was shown.
  if (f.has("send_days_shown")) {
    const days = [...new Set(f.getAll("send_days").map(Number))].filter((d) => Number.isInteger(d) && d >= 1 && d <= 7).sort();
    if (!days.length) {
      back("/campaigns", "Pick at least one send day");
      return;
    }
    row.send_days = days;
  }
  // Checkbox: only sent when ticked, so the form also sends a marker to say the field was shown.
  if (f.has("auto_approve_shown")) row.auto_approve = f.get("auto_approve") === "on";

  const id = str(f, "id");
  if (id) must(await db().from("campaigns").update(row).eq("id", id));
  else must(await db().from("campaigns").insert({ ...row, active: true })); // new campaigns start running
  revalidatePath("/campaigns");
  back("/campaigns", "Campaign saved");
}

export async function setCampaignActive(f: FormData) {
  const active = str(f, "active") === "true";
  must(await db().from("campaigns").update({ active }).eq("id", str(f, "id")));
  revalidatePath("/campaigns");
  back("/campaigns", active ? "Campaign resumed" : "Campaign paused");
}

// ---- mailboxes ----

const PROVIDERS: Record<string, { smtp_host: string; smtp_port: number; imap_host: string; imap_port: number }> = {
  google: { smtp_host: "smtp.gmail.com", smtp_port: 465, imap_host: "imap.gmail.com", imap_port: 993 },
  microsoft: { smtp_host: "smtp.office365.com", smtp_port: 587, imap_host: "outlook.office365.com", imap_port: 993 },
};

export async function saveMailbox(f: FormData) {
  let msg: string;
  try {
    const email = str(f, "email").toLowerCase();
    const id = str(f, "id");
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("Enter a valid email address");
    const preset = PROVIDERS[str(f, "provider")];
    const servers = preset ?? {
      smtp_host: str(f, "smtp_host"),
      smtp_port: Number(str(f, "smtp_port") || 465),
      imap_host: str(f, "imap_host"),
      imap_port: Number(str(f, "imap_port") || 993),
    };
    if (!servers.smtp_host || !servers.imap_host) throw new Error("Enter the SMTP and IMAP hosts");

    // Editing: a blank password keeps the saved one.
    let smtp_pass = str(f, "smtp_pass").replace(/\s+/g, "");
    if (!smtp_pass && id) {
      const old = must(await db().from("mailboxes").select("smtp_pass").eq("id", id).maybeSingle()) as { smtp_pass: string } | null;
      smtp_pass = old?.smtp_pass ?? "";
    }
    if (!smtp_pass) throw new Error("Enter the app password");

    const row = {
      email,
      from_name: str(f, "from_name") || email.split("@")[0],
      ...servers,
      smtp_user: str(f, "smtp_user") || email,
      smtp_pass,
      daily_limit: Math.min(200, Math.max(1, Number(str(f, "daily_limit") || 30))),
    };
    await verifySmtp(row);
    if (id) must(await db().from("mailboxes").update(row).eq("id", id));
    else must(await db().from("mailboxes").upsert(row, { onConflict: "email" }));
    revalidatePath("/mailboxes");
    msg = id ? "Mailbox updated" : "Mailbox connected";
  } catch (e) {
    msg = `Couldn't save mailbox: ${(e as Error).message}`;
  }
  back("/mailboxes", msg);
}

export async function toggleMailbox(f: FormData) {
  must(await db().from("mailboxes").update({ active: f.get("active") === "true" }).eq("id", str(f, "id")));
  revalidatePath("/mailboxes");
}

// ---- leads ----

export async function importCsv(f: FormData) {
  const file = f.get("file") as File | null;
  if (!file || !file.size) return back("/leads", "Choose an Excel or CSV file");
  let text: string;
  if (/\.xlsx$/i.test(file.name)) {
    try {
      // First sheet of the workbook, turned into CSV so both formats share the same column matching.
      const rows = await readSheet(Buffer.from(await file.arrayBuffer()));
      text = Papa.unparse(rows.map((r) => r.map((c) => (c instanceof Date ? c.toISOString().slice(0, 10) : (c ?? "")))));
    } catch {
      return back("/leads", "Couldn't read that Excel file. Check it opens in Excel, or save it as CSV and try again.");
    }
  } else if (/\.xls$/i.test(file.name)) {
    return back("/leads", "That's an old Excel file (.xls). In Excel: File → Save As → Excel Workbook (.xlsx), then upload again.");
  } else {
    text = await file.text();
  }
  const { leads, skipped } = parseLeadsCsv(text);
  // Remember the file so Reports can show it. Before migration 0011 the table doesn't exist: import anyway.
  const up = await db().from("uploads").insert({ file_name: file.name, source: "csv", rows: leads.length + skipped, skipped }).select("id").single();
  const uploadId = up.error ? null : (up.data as { id: string }).id;
  const r = await importLeads(str(f, "campaign_id") || null, leads, uploadId);
  if (uploadId) await db().from("uploads").update({ inserted: r.inserted, duplicates: r.duplicates }).eq("id", uploadId);
  back("/leads", `Imported ${r.inserted}, ${r.duplicates} duplicates, ${skipped} rows skipped (need company + website or email)`);
}

export async function importPlaces(f: FormData) {
  let msg: string;
  try {
    const r = await importFromPlaces(str(f, "campaign_id") || null, str(f, "query"), Number(str(f, "max") || 60));
    msg = `Places: ${r.found} found, ${r.inserted} imported, ${r.duplicates} duplicates, ${r.noWebsite} had no website`;
  } catch (e) {
    msg = `Places import failed: ${(e as Error).message}`;
  }
  back("/leads", msg);
}

export async function importCompaniesHouse(f: FormData) {
  let msg: string;
  try {
    const r = await importFromCompaniesHouse(str(f, "campaign_id") || null, {
      sicCodes: str(f, "sic").split(/[,\s]+/).filter(Boolean),
      incorporatedFrom: str(f, "from"),
      location: str(f, "location") || undefined,
      size: Number(str(f, "size") || 100),
    });
    msg = `Companies House: ${r.found} found, ${r.inserted} imported`;
  } catch (e) {
    msg = `Companies House import failed: ${(e as Error).message}`;
  }
  back("/leads", msg);
}

export async function approveSelected(f: FormData) {
  const ids = f.getAll("lead").map(String);
  if (!ids.length) return back("/leads?status=ready", "Select leads to approve");
  const r = await approveLeads(ids);
  back("/leads", `Scheduled ${r.scheduled}.${r.blocked.length ? ` Blocked: ${r.blocked.join("; ")}` : ""}`);
}

/**
 * Delete the ticked leads for good. Their messages and page-view events go with them (on delete cascade);
 * bookings keep their row with lead_id cleared. Unsubscribes live in `suppression`, so they are kept.
 */
export async function deleteSelected(f: FormData) {
  const ids = [...new Set(f.getAll("lead").map(String))];
  const ret = str(f, "return").startsWith("/leads") ? str(f, "return") : "/leads";
  const go = (msg: string) => redirect(`${ret}${ret.includes("?") ? "&" : "?"}msg=${encodeURIComponent(msg)}`);
  if (!ids.length) return go("Select leads to delete");
  let deleted = 0;
  for (let i = 0; i < ids.length; i += 200) {
    const rows = must(await db().from("leads").delete().in("id", ids.slice(i, i + 200)).select("id")) as unknown[];
    deleted += rows.length;
  }
  revalidatePath("/leads");
  go(`Deleted ${deleted} lead${deleted === 1 ? "" : "s"}.`);
}

export async function confirmPecr(f: FormData) {
  const id = str(f, "id");
  must(await db().from("leads").update({ pecr_ok: true, entity_type: str(f, "entity_type") || "company" }).eq("id", id));
  revalidatePath(`/leads/${id}`);
}

export async function resetLead(f: FormData) {
  const id = str(f, "id");
  const patch: Record<string, unknown> = { status: "new", last_error: null };
  if (str(f, "website")) patch.website = str(f, "website");
  if (str(f, "email")) patch.email = str(f, "email").toLowerCase();
  must(await db().from("messages").delete().eq("lead_id", id).eq("status", "draft"));
  must(await db().from("leads").update(patch).eq("id", id));
  back(`/leads/${id}`, "Lead reset; it will be re-processed on the next run");
}

/**
 * Manual retry for leads whose emails couldn't be written (e.g. out of API credit): puts them back to
 * "audited" so the next run writes them again. One lead (id) or every such lead (id = "all").
 */
export async function retryWriting(f: FormData) {
  const id = str(f, "id");
  let q = db().from("leads").update({ status: "audited", last_error: null }).eq("status", "error").like("last_error", "Write:%");
  if (id !== "all") q = q.eq("id", id);
  const rows = must(await q.select("id")) as { id: string }[];
  const msg = rows.length
    ? `${rows.length} lead${rows.length === 1 ? "" : "s"} queued: emails will be written on the next run (within a few minutes)`
    : "Nothing to retry";
  back(id === "all" ? "/leads" : `/leads/${id}`, msg);
}

export async function saveDraft(f: FormData) {
  const id = str(f, "id");
  must(await db().from("messages").update({ subject: str(f, "subject"), body_text: str(f, "body") }).eq("id", id).in("status", ["draft", "scheduled"]));
  revalidatePath(`/leads/${str(f, "lead_id")}`);
}

export async function approveOne(f: FormData) {
  const id = str(f, "id");
  const r = await approveLeads([id]);
  back(`/leads/${id}`, r.scheduled ? "Scheduled" : `Not scheduled: ${r.blocked.join("; ") || "lead is not in 'ready' state"}`);
}

export type EmailEditState = { ok: false; error: string } | null;

/** Lead page: correct a lead's email. Emails that failed to the old address are re-scheduled to the new one. */
export async function updateLeadEmail(_prev: EmailEditState, f: FormData): Promise<EmailEditState> {
  const id = str(f, "id");
  const email = cleanEmail(str(f, "email"));
  if (!isValidSyntax(email)) return { ok: false, error: "That doesn't look like an email address (e.g. info@company.co.uk)." };
  const lead = must(await db().from("leads").select("id,email").eq("id", id).maybeSingle()) as Pick<Lead, "id" | "email"> | null;
  if (!lead) return { ok: false, error: "Lead not found." };
  if (lead.email === email) return { ok: false, error: "That's already the email on this lead." };
  if (!(await hasMx(email.split("@")[1]))) return { ok: false, error: `${email.split("@")[1]} can't receive email (no mail server found). Check the spelling.` };
  if (await isSuppressed(email)) return { ok: false, error: "That address (or its domain) is on the do-not-contact list." };
  const twin = must(
    await db().from("leads").select("company").eq("email", email).neq("id", id).not("status", "in", "(new,enriched,audited,ready,error)").limit(1),
  ) as { company: string }[];
  if (twin.length) return { ok: false, error: `That address is already being contacted as another lead (${twin[0].company}).` };

  must(await db().from("leads").update({ email, email_status: "valid", email_source: "manual" }).eq("id", id));
  const r = await requeueFailed(id);
  back(`/leads/${id}`, `Email changed to ${email}.${r.note ? ` ${r.note}` : ""}`);
  return null;
}

export async function meetingBooked(f: FormData) {
  const id = str(f, "id");
  await markMeeting(id);
  back(`/leads/${id}`, "Marked as meeting booked; sequence stopped");
}

// ---- manual audit (admin): run it, preview the email, then send ----

/** Newest lead for this website that already has an audit, so we don't pay for the same audit twice. */
async function findExistingAudit(website: string): Promise<Lead | null> {
  const domain = toDomain(website);
  if (!domain) return null;
  const rows = must(
    await db().from("leads").select("*").eq("domain", domain).not("audit", "is", null).order("audited_at", { ascending: false, nullsFirst: false }).limit(1),
  ) as Lead[];
  return rows[0] ?? null;
}

export async function createManualAudit(f: FormData) {
  let target: string;
  let reused = false;
  // Reuse an audit we already have for this website (unless "run a fresh audit" is ticked): no PageSpeed/AI costs.
  if (f.get("fresh") !== "on") {
    try {
      const existing = await findExistingAudit(str(f, "website"));
      if (existing?.audit) {
        const when = existing.audit.fetchedAt ? new Date(existing.audit.fetchedAt).toLocaleDateString("en-GB", { dateStyle: "medium" }) : "earlier";
        const msg = encodeURIComponent(`This website was already audited (${when}), so we reused that audit. Check the email below, then send it.`);
        const [first, ...rest] = str(f, "name").split(/\s+/);
        const contact = {
          ...(str(f, "email") ? { email: str(f, "email").toLowerCase(), email_status: "valid" } : {}),
          ...(first ? { first_name: first, last_name: rest.join(" ") || null } : {}),
          ...(str(f, "company") ? { company: str(f, "company") } : {}),
          ...(str(f, "town") ? { city: str(f, "town") } : {}),
        };
        if (["manual", "inbound"].includes(existing.source)) {
          // Same report lead: just update who it goes to.
          if (Object.keys(contact).length) must(await db().from("leads").update(contact).eq("id", existing.id));
          target = `/leads/${existing.id}?msg=${msg}#send-report`;
        } else {
          // A cold lead has the audit: make a report lead for this person and copy the audit across (no new audit).
          const lead = await createInboundCheck({
            website: str(f, "website"),
            company: str(f, "company") || existing.company,
            trade: str(f, "trade"),
            town: str(f, "town") || existing.city || "",
            name: str(f, "name"),
            email: str(f, "email"),
            phone: null,
            gclid: null,
          });
          must(
            await db()
              .from("leads")
              .update({
                source: "manual",
                audit: existing.audit,
                audit_score: existing.audit_score,
                audited_at: existing.audit.fetchedAt,
                aeo_mention_rate: existing.audit.aeo?.mentionRate ?? null,
                status: "audited",
              })
              .eq("id", lead.id),
          );
          target = `/leads/${lead.id}?msg=${msg}#send-report`;
        }
        reused = true;
      }
    } catch (e) {
      return back("/leads", `Couldn't start the audit: ${(e as Error).message}`);
    }
    if (reused) redirect(target!);
  }
  try {
    const lead = await createInboundCheck({
      website: str(f, "website"),
      company: str(f, "company"),
      trade: str(f, "trade"),
      town: str(f, "town"),
      name: str(f, "name"),
      email: str(f, "email"),
      phone: null,
      gclid: null,
    });
    must(await db().from("leads").update({ source: "manual" }).eq("id", lead.id));
    const trade = tradeById(str(f, "trade"));
    try {
      const audit = await runAudit(
        lead.website!,
        { company: lead.company, domain: lead.domain, city: lead.city, category: trade?.category ?? "" },
        { city: lead.city, phone: lead.phone ?? null, company: lead.company, domain: lead.domain },
      );
      must(
        await db()
          .from("leads")
          .update({ audit, audit_score: audit.score, audited_at: audit.fetchedAt, aeo_mention_rate: audit.aeo?.mentionRate ?? null, status: "audited" })
          .eq("id", lead.id),
      );
      target = `/leads/${lead.id}?msg=${encodeURIComponent("Audit ready. Check the email below, then send it.")}#send-report`;
    } catch (e) {
      await db().from("leads").update({ status: "error", last_error: `Audit: ${(e as Error).message}` }).eq("id", lead.id);
      target = `/leads/${lead.id}?msg=${encodeURIComponent("The audit failed. See the error on this page.")}`;
    }
  } catch (e) {
    return back("/leads", `Couldn't start the audit: ${(e as Error).message}`);
  }
  redirect(target);
}

/** Audit a found lead right now (instead of waiting for the cron), so its report can be emailed straight away. */
export async function auditLeadNow(f: FormData) {
  const id = str(f, "id");
  try {
    const lead = must(await db().from("leads").select("*").eq("id", id).single()) as Lead;
    if (!lead.website) throw new Error("This lead has no website. Add one with 'Fix and retry' first.");
    const campaign = await getCampaign(lead.campaign_id);
    const audit = await runAudit(lead.website, {
      company: lead.company,
      domain: lead.domain,
      city: lead.city,
      category: campaign?.aeo_category?.trim() ?? "",
      prompts: campaign?.aeo_prompts,
    }, { city: lead.city, phone: lead.phone ?? null, company: lead.company, domain: lead.domain });
    const patch: Record<string, unknown> = {
      audit,
      audit_score: audit.score,
      audited_at: audit.fetchedAt,
      aeo_mention_rate: audit.aeo?.mentionRate ?? null,
      last_error: null,
    };
    if (["new", "enriched", "error"].includes(lead.status)) patch.status = "audited";
    must(await db().from("leads").update(patch).eq("id", id));
  } catch (e) {
    return back(`/leads/${id}`, `Audit failed: ${(e as Error).message}`);
  }
  revalidatePath(`/leads/${id}`);
  redirect(`/leads/${id}?msg=${encodeURIComponent("Audit ready. Check the report email below, then send it.")}#send-report`);
}

export async function sendReportAction(f: FormData) {
  const id = str(f, "id");
  try {
    const to = str(f, "to").toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(to)) throw new Error("Enter a valid recipient email");
    if (!str(f, "subject") || !str(f, "body")) throw new Error("Subject and message can't be empty");
    const lead = must(await db().from("leads").select("*").eq("id", id).single()) as Lead;
    if (!askedForReport(lead) && !lead.pecr_ok) throw new Error("confirm this is a limited company or LLP (PECR check above) before emailing it");
    await sendReport(lead, { to, subject: str(f, "subject"), text: String(f.get("body") ?? "") });
  } catch (e) {
    return back(`/leads/${id}`, `Not sent: ${(e as Error).message}`);
  }
  revalidatePath(`/leads/${id}`);
  back(`/leads/${id}`, "Report email sent");
}

// ---- inbox ----

export async function replyAction(f: FormData) {
  // Back to the conversation the reply was sent from (only inbox paths), else the inbox.
  const from = str(f, "back");
  const path = /^\/inbox(\/[\w-]+)?$/.test(from) ? from : "/inbox";
  try {
    await sendReply(str(f, "id"), str(f, "body"));
  } catch (e) {
    return back(path, `Send failed: ${(e as Error).message}`);
  }
  revalidatePath("/inbox", "layout");
  back(path, "Reply sent");
}

export async function markHandled(f: FormData) {
  must(await db().from("messages").update({ handled: true }).eq("id", str(f, "id")));
  revalidatePath("/inbox", "layout");
}

// ---- public ----

export async function startCheck(f: FormData) {
  let slug: string;
  try {
    const lead = await createInboundCheck({
      website: str(f, "website"),
      company: str(f, "company"),
      trade: str(f, "trade"),
      town: str(f, "town"),
      name: str(f, "name"),
      email: str(f, "email"),
      phone: str(f, "phone") || null,
      gclid: str(f, "gclid") || null,
    });
    slug = lead.slug;
    // Audit runs after the response is sent; the holding page polls until it's done.
    after(() => runInboundAudit(lead, str(f, "trade")));
  } catch (e) {
    const trade = str(f, "trade");
    redirect(`/check?${new URLSearchParams({ error: (e as Error).message, ...(trade ? { trade } : {}) })}`);
  }
  redirect(`/check/${slug}`);
}

export type BookState = { ok: true; id: string; name: string; email: string } | { ok: false; error: string } | null;

/** Public booking form. Returns the result to the page, which shows a confirmation popup (no separate page). */
export async function bookCall(_prev: BookState, f: FormData): Promise<BookState> {
  try {
    const id = await createBooking({
      slot: str(f, "slot"),
      name: str(f, "name"),
      email: str(f, "email"),
      phone: str(f, "phone") || null,
      company: str(f, "company") || null,
      website: str(f, "website") || null,
      method: str(f, "method") === "video" ? "video" : "phone",
      note: str(f, "note") || null,
      leadSlug: str(f, "lead") || null,
    });
    return { ok: true, id, name: str(f, "name"), email: str(f, "email") };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** Admin: cancel a booking. Frees the slot on the booking page. */
export async function cancelBooking(f: FormData) {
  const user = await sessionUserId((await cookies()).get(SESSION_COOKIE)?.value);
  if (!user) redirect("/login");
  must(await db().from("bookings").update({ status: "cancelled" }).eq("id", str(f, "id")));
  revalidatePath("/bookings");
  back("/bookings", "Booking cancelled. That time is free again.");
}

/** Admin: delete a booking for good (e.g. test bookings). Frees the slot if it was still confirmed. */
export async function deleteBooking(f: FormData) {
  const user = await sessionUserId((await cookies()).get(SESSION_COOKIE)?.value);
  if (!user) redirect("/login");
  must(await db().from("bookings").delete().eq("id", str(f, "id")));
  revalidatePath("/bookings");
  back("/bookings", "Booking deleted.");
}

export async function confirmUnsubscribe(f: FormData) {
  const slug = str(f, "slug");
  await unsubscribeBySlug(slug);
  redirect(`/u/${slug}?done=1`);
}
