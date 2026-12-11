import { promises as dns } from "node:dns";
import { env } from "../env";
import { fetchJson, fetchText, toDomain } from "../http";

const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi;
const JUNK = /(\.(png|jpe?g|gif|svg|webp)$)|sentry|wixpress|example\.|domain\.com|yourdomain|@2x|email\.com$/i;
const GENERIC = ["info", "hello", "enquiries", "enquiry", "contact", "office", "admin", "sales", "mail", "team", "help", "support"];

export function isValidSyntax(email: string): boolean {
  // No "%": real addresses never use it, and a leading "%20" (an encoded space from a mailto: link) bounces.
  return /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email);
}

const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

/**
 * Tidy an address picked up from a page, CSV or form: decodes URL escapes (e.g. "%20info@x.co.uk" from
 * href="mailto:%20info@x.co.uk"), drops "mailto:", spaces, brackets/quotes and a trailing dot.
 */
export function cleanEmail(raw: string): string {
  return safeDecode(raw)
    .toLowerCase()
    .replace(/^\s*mailto:/, "")
    .replace(/\s+/g, "")
    .replace(/^[<"'(]+|[>"')]+$/g, "")
    .replace(/\.$/, "");
}

/** Pull plausible addresses out of HTML, decoding simple obfuscation. */
export function extractEmails(html: string, domain: string | null): string[] {
  const decoded = html
    .replace(/&#64;|&#x40;|\s\[at\]\s|\(at\)/gi, "@")
    .replace(/&#46;|\s\[dot\]\s|\(dot\)/gi, ".")
    // URL-encoded mailto: links, e.g. href="mailto:%20info%40site.co.uk"
    .replace(/mailto:([^"'\s<>]+)/gi, (_m, a: string) => `mailto: ${safeDecode(a)}`);
  const found = new Set<string>();
  for (const m of decoded.matchAll(EMAIL_RE)) {
    const e = cleanEmail(m[0]).replace(/^(%[0-9a-f]{2})+/i, "");
    if (!JUNK.test(e) && isValidSyntax(e)) found.add(e);
  }
  const all = [...found];
  if (!domain) return all;
  // Same-domain first; third-party addresses (gmail etc.) are kept after.
  return all.sort((a, b) => Number(b.endsWith(`@${domain}`)) - Number(a.endsWith(`@${domain}`)));
}

/** Prefer a named person's address, then a generic inbox on the company domain. */
export function pickBest(emails: string[], domain: string | null, firstName?: string | null): string | null {
  if (!emails.length) return null;
  const onDomain = domain ? emails.filter((e) => e.endsWith(`@${domain}`)) : emails;
  const pool = onDomain.length ? onDomain : emails;
  if (firstName) {
    const f = firstName.toLowerCase();
    const named = pool.find((e) => e.split("@")[0].includes(f));
    if (named) return named;
  }
  const personal = pool.find((e) => !GENERIC.includes(e.split("@")[0]));
  if (personal) return personal;
  for (const g of GENERIC) {
    const hit = pool.find((e) => e.split("@")[0] === g);
    if (hit) return hit;
  }
  return pool[0];
}

export async function scrapeSiteEmails(website: string): Promise<string[]> {
  const domain = toDomain(website);
  // Listings often carry a sub-page or tracking query (e.g. "/birmingham?utm_source=..."),
  // so contact pages are built from the site root, not appended to the full URL.
  let origin = website.replace(/\/$/, "");
  try {
    origin = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`).origin;
  } catch {
    /* keep the raw value */
  }
  const urls = [website, ...["", "/contact", "/contact-us", "/about", "/about-us"].map((p) => origin + p)];
  const all = new Set<string>();
  for (const url of [...new Set(urls)]) {
    const r = await fetchText(url, { timeoutMs: 10000, maxBytes: 1_500_000 });
    if (r.ok) extractEmails(r.text, domain).forEach((e) => all.add(e));
    if (all.size >= 5) break;
  }
  return extractEmails([...all].join(" "), domain);
}

/** Text of the pages where UK sites print their company number (footer, legal pages). */
export async function siteLegalText(website: string): Promise<string> {
  let origin = website.replace(/\/$/, "");
  try {
    origin = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`).origin;
  } catch {
    /* keep the raw value */
  }
  const parts: string[] = [];
  // UK companies must print their number somewhere: usually the footer, else a legal or about page.
  for (const p of ["", "/privacy-policy", "/privacy", "/terms", "/terms-and-conditions", "/contact-us", "/contact", "/about-us", "/about"]) {
    const r = await fetchText(origin + p, { timeoutMs: 8000, maxBytes: 1_500_000 });
    if (!r.ok) continue;
    parts.push(r.text.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&nbsp;|&#160;/g, " ").replace(/&amp;/g, "&"));
    if (/registered|company\s*(?:reg|no|number)/i.test(parts.at(-1)!)) break;
  }
  return parts.join(" ").replace(/\s+/g, " ");
}

export async function hasMx(domain: string): Promise<boolean> {
  return (await checkMailDomain(domain)) === "ok";
}

/**
 * Asks DNS whether `domain` can receive mail (its MX records).
 * "nodomain": the domain is not registered at all. "nomx": it exists but has no mail server.
 * "brokendns": it is registered but its name servers don't answer (asked twice), so mail can't arrive.
 * "dnsfail": the lookup itself failed (timeout etc.), so we can't tell.
 */
export async function checkMailDomain(domain: string, retry = true): Promise<"ok" | "nodomain" | "nomx" | "brokendns" | "dnsfail"> {
  try {
    const mx = await dns.resolveMx(domain);
    return mx.some((r) => r.exchange && r.exchange !== ".") ? "ok" : "nomx";
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "ENOTFOUND") return "nodomain";
    if (code === "ENODATA") return "nomx";
    if (retry) return checkMailDomain(domain, false);
    return code === "ESERVFAIL" ? "brokendns" : "dnsfail";
  }
}

const DOMAIN_REASON = {
  brokendns: (d: string) => `No mail server: ${d} is registered but its DNS is broken (name servers don't answer), so it can't receive email.`,
  nodomain: (d: string) => `Domain doesn't exist: ${d} is not registered, so this address can't receive email.`,
  nomx: (d: string) => `No mail server: ${d} exists but has no MX record, so it can't receive email.`,
};

/** The DNS check for an address, plus a people-readable reason when its domain can't receive mail. */
export async function domainProblem(email: string) {
  const domain = email.split("@")[1] ?? "";
  const check = await checkMailDomain(domain);
  const reason = check === "nodomain" || check === "nomx" || check === "brokendns" ? DOMAIN_REASON[check](domain) : null;
  return { check, reason };
}

interface HunterDomain {
  data?: { emails?: { value: string; confidence: number; type: string; first_name?: string; last_name?: string; seniority?: string; position?: string }[] };
}

async function hunterFind(domain: string): Promise<{ email: string; first?: string; last?: string } | null> {
  const key = env.hunterKey();
  if (!key) return null;
  const r = await fetchJson<HunterDomain>(
    `https://api.hunter.io/v2/domain-search?domain=${encodeURIComponent(domain)}&limit=10&api_key=${key}`,
  );
  const list = (r.data?.emails ?? []).filter((e) => e.confidence >= 70);
  const rank = (e: (typeof list)[number]) =>
    (e.type === "personal" ? 2 : 0) +
    (e.seniority === "executive" ? 3 : 0) +
    (/owner|director|founder|managing|partner/i.test(e.position ?? "") ? 3 : 0);
  const best = list.sort((a, b) => rank(b) - rank(a))[0];
  return best ? { email: best.value.toLowerCase(), first: best.first_name, last: best.last_name } : null;
}

async function hunterVerify(email: string): Promise<{ status: "valid" | "risky" | "invalid"; reason?: string } | null> {
  const key = env.hunterKey();
  if (!key) return null;
  const r = await fetchJson<{ data?: { status?: string } }>(
    `https://api.hunter.io/v2/email-verifier?email=${encodeURIComponent(email)}&api_key=${key}`,
  );
  const s = r.data?.status;
  if (s === "valid") return { status: "valid" };
  if (s === "invalid") return { status: "invalid", reason: "Mailbox doesn't exist: the mail server rejected this address (checked by Hunter.io)." };
  if (s === "disposable") return { status: "invalid", reason: "Disposable address: a temporary inbox, not a real business contact (checked by Hunter.io)." };
  return { status: "risky" }; // accept_all, webmail, unknown
}

export interface EmailResult {
  email: string | null;
  status: "valid" | "risky" | "invalid" | "unknown";
  source: string | null;
  /** Why the address was rejected, written for people. Set when status is "invalid". */
  reason?: string;
  firstName?: string;
  lastName?: string;
}

/**
 * Find and verify an address. Never guesses patterns: a guessed address that bounces
 * damages your sending domain more than a missing lead costs you.
 */
export async function findEmail(p: {
  email?: string | null;
  website?: string | null;
  firstName?: string | null;
}): Promise<EmailResult> {
  const domain = toDomain(p.website);
  let email = p.email ? cleanEmail(p.email) || null : null;
  let source: string | null = email ? "csv" : null;
  let firstName: string | undefined;
  let lastName: string | undefined;

  if (!email && p.website) {
    const scraped = await scrapeSiteEmails(p.website);
    email = pickBest(scraped, domain, p.firstName);
    if (email) source = "site";
  }
  if (!email && domain) {
    const h = await hunterFind(domain).catch(() => null);
    if (h) {
      email = h.email;
      source = "hunter";
      firstName = h.first;
      lastName = h.last;
    }
  }
  if (!email) return { email: null, status: "unknown", source: null };
  if (!isValidSyntax(email)) return { email, status: "invalid", source, reason: "Badly written address: it isn't in the form name@domain." };

  // Free DNS check first: it gives the exact reason and saves a Hunter credit on dead domains.
  const { check: dnsCheck, reason: domainReason } = await domainProblem(email);
  if (domainReason) return { email, status: "invalid", source, reason: domainReason, firstName, lastName };

  const verified = await hunterVerify(email).catch(() => null);
  if (verified) return { email, status: verified.status, source, reason: verified.reason, firstName, lastName };

  // DNS lookup failed (not "doesn't exist"): don't reject, leave it for review.
  if (dnsCheck === "dnsfail") return { email, status: "risky", source, firstName, lastName };
  // Published on their own site + MX record = good enough to send to.
  const status = source === "site" || source === "csv" ? "valid" : "risky";
  return { email, status, source, firstName, lastName };
}
