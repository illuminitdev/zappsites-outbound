// Leads rejected before exact reasons were saved only say "Email failed verification".
// This re-runs the free DNS check and saves the one exact reason: `npx tsx scripts/email-reason-backfill.mts`
// Add --dry to only print what would change. Only last_error text changes; nothing is sent or re-queued.
import { existsSync } from "node:fs";
if (existsSync(".env.local")) process.loadEnvFile(".env.local");
else if (existsSync(".env")) process.loadEnvFile(".env");

const { db, must } = await import("../src/lib/db");
const { domainProblem, isValidSyntax } = await import("../src/lib/leads/email");
const dry = process.argv.includes("--dry");

const leads = must(
  await db().from("leads").select("id,company,email").eq("status", "error").eq("last_error", "Email failed verification"),
) as { id: string; company: string; email: string | null }[];

const tally: Record<string, number> = {};
for (const lead of leads) {
  let reason: string | null = null;
  let kind: string;
  if (!lead.email) kind = "no email";
  else if (!isValidSyntax(lead.email)) {
    kind = "badsyntax";
    reason = "Badly written address: it isn't in the form name@domain.";
  } else {
    const r = await domainProblem(lead.email);
    kind = r.check;
    reason = r.reason;
  }
  tally[kind] = (tally[kind] ?? 0) + 1;
  console.log(`${kind.padEnd(10)} ${lead.email ?? "-"}  (${lead.company})`);
  if (reason && !dry) must(await db().from("leads").update({ last_error: reason }).eq("id", lead.id));
}
console.log(`\n${leads.length} checked:`, tally, dry ? "(dry run, nothing saved)" : "");
