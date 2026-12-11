const STAGE: Record<string, string> = {
  Enrich: "Couldn't find contact details",
  Audit: "Website audit failed",
  "Inbound audit": "Website audit failed",
  Write: "Couldn't write the email",
};

const EMAIL_REASON = /^(Domain doesn't exist|No mail server|Mailbox doesn't exist|Disposable address|Badly written address|Email failed verification):/;

/** Splits a stored email rejection ("Domain doesn't exist: x.co.uk is not registered…") into title and sentence. */
export function emailReason(raw: string | null | undefined): { title: string; text: string } | null {
  const m = raw?.match(/^([^:]+):\s*([\s\S]+)$/);
  return m && EMAIL_REASON.test(raw!) ? { title: m[1], text: m[2].charAt(0).toUpperCase() + m[2].slice(1) } : null;
}

/** One-line label for tight table cells; the full `friendlyError` text goes in the hover. */
export function shortError(raw: string | null | undefined): string | null {
  const full = friendlyError(raw);
  return full?.match(EMAIL_REASON)?.[1] ?? full;
}

/**
 * Turns a stored `last_error` (often "Stage: 401 {raw json}") into one short, readable line.
 * The raw text is still kept in the database for debugging.
 */
export function friendlyError(raw: string | null | undefined): string | null {
  if (!raw) return null;
  // Already written for people (see enrich): show as is.
  if (raw.startsWith("Duplicate:") || EMAIL_REASON.test(raw)) return raw;
  if (raw === "Email failed verification") return "Email failed verification: reset the lead to 'new' to re-check it.";
  // Older leads saved the raw database error for the one-email-per-campaign rule.
  if (/leads_campaign_email_uniq/.test(raw)) return "Duplicate: this email already belongs to another lead in this campaign.";
  const m = raw.match(/^(Enrich|Audit|Inbound audit|Write):\s*([\s\S]*)$/);
  const stage = m ? STAGE[m[1]] : null;
  const rest = (m ? m[2] : raw).trim();

  const http = rest.match(/^(\d{3})\b\s*([\s\S]*)$/);
  const code = http ? Number(http[1]) : null;
  let detail = http ? http[2] : rest;
  try {
    const j = JSON.parse(detail);
    detail = j?.error?.message ?? j?.message ?? j?.error ?? detail;
  } catch {
    /* not JSON */
  }
  const text = String(detail).toLowerCase();

  let reason: string;
  if (code === 401 || code === 403 || /api[-_ ]?key|unauthori[sz]ed|authentication/.test(text)) reason = "API key is invalid or missing. Check your environment settings.";
  else if (code === 429 || /rate limit/.test(text)) reason = "Rate limited. It will be retried later.";
  else if (code === 529 || /overloaded/.test(text)) reason = "Service is busy. It will be retried later.";
  else if (code && code >= 500) reason = "Service error. Try again later.";
  else if (/credit|billing|balance/.test(text)) reason = "Out of API credit. Check your billing.";
  else if (/timeout|timed out|aborted/.test(text)) reason = "Request timed out.";
  else if (/fetch failed|enotfound|econnrefused|network/.test(text)) reason = "Couldn't reach the site.";
  else {
    const s = String(detail).replace(/\s+/g, " ").trim();
    reason = s.length > 90 ? `${s.slice(0, 87)}…` : s;
  }
  return stage ? `${stage}: ${reason}` : reason;
}
