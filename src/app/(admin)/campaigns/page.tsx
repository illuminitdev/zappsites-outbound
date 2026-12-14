import Link from "next/link";
import { CalendarDays, Mail, Megaphone, Pause, Play, Sparkles, Target } from "lucide-react";
import { saveCampaign, setCampaignActive } from "@/app/actions";
import { ModalButton } from "@/components/Modal";
import { SubmitButton } from "@/components/SubmitButton";
import { Empty, Flash } from "@/components/ui";
import { db, must } from "@/lib/db";
import type { Campaign } from "@/lib/types";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** "Mon-Fri", "Mon-Sun", or a list like "Mon, Wed, Fri". */
function dayLabel(days: number[] = [1, 2, 3, 4, 5]): string {
  const s = [...days].sort();
  const run = s.length > 1 && s.every((d, i) => i === 0 || d === s[i - 1] + 1);
  return run ? `${DAYS[s[0] - 1]}-${DAYS[s[s.length - 1] - 1]}` : s.map((d) => DAYS[d - 1]).join(", ");
}

// Only what a campaign needs. Sequence steps, tone and signature use sensible defaults
// (3 emails on day 0/3/7, 08:00-17:00 UK, signature from BRAND_PERSON) and are kept as-is on edit.
function CampaignForm({ c }: { c?: Campaign }) {
  return (
    <form action={saveCampaign} className="form-sections">
      {c && <input type="hidden" name="id" value={c.id} />}

      <label>Campaign name</label>
      <input name="name" required defaultValue={c?.name} placeholder="Leeds plumbers" />

      <label>What you&apos;re selling</label>
      <textarea
        name="offer"
        required
        defaultValue={c?.offer}
        placeholder="We fix the website problems that stop local trades getting calls from Google and AI search."
      />

      <label>Who it&apos;s for</label>
      <input name="icp" required defaultValue={c?.icp} placeholder="Plumbing and heating companies in Leeds, 1-20 staff" />

      <label>Proof (optional, only true facts)</label>
      <textarea name="proof" defaultValue={c?.proof} placeholder="A real result, e.g. a client who got more calls after we fixed their site. Leave empty if none yet." />

      <label>What their customers search for (optional)</label>
      <input name="aeo_category" defaultValue={c?.aeo_category} placeholder="plumbers in Leeds" />
      <p className="muted small">Used to check if the business shows up when people ask ChatGPT or Google AI. Leave empty to skip.</p>

      <input type="hidden" name="send_days_shown" value="1" />
      <label>Send days</label>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 12 }}>
        {DAYS.map((d, i) => (
          <label key={d} style={{ display: "flex", gap: 6, alignItems: "center", fontWeight: 400, cursor: "pointer", margin: 0 }}>
            <input type="checkbox" name="send_days" value={i + 1} defaultChecked={(c?.send_days ?? [1, 2, 3, 4, 5]).includes(i + 1)} />
            {d}
          </label>
        ))}
      </div>
      <p className="muted small">
        Emails only go out on these days, {c?.send_window_start ?? 8}:00 to {c?.send_window_end ?? 17}:00 UK time. A follow-up due on another day waits for the next send day.
        Changes apply to emails scheduled from now on.
      </p>

      <input type="hidden" name="auto_approve_shown" value="1" />
      <label style={{ display: "flex", gap: 10, alignItems: "flex-start", fontWeight: 400, cursor: "pointer" }}>
        <input type="checkbox" name="auto_approve" defaultChecked={c?.auto_approve ?? true} style={{ marginTop: 3 }} />
        <span>
          <b>Send automatically</b>
          <br />
          <span className="muted small">
            Emails Claude writes go out on their own, without you approving each lead. Only limited companies/LLPs are emailed (UK PECR rule).
          </span>
        </span>
      </label>

      <div className="form-foot">
        <SubmitButton pending="Saving...">{c ? "Save campaign" : "Create campaign"}</SubmitButton>
      </div>
    </form>
  );
}

export default async function Campaigns({ searchParams }: { searchParams: Promise<{ msg?: string }> }) {
  const { msg } = await searchParams;
  // The list and the stats in one parallel round trip (campaign_stats() is from migration 0007).
  const [list, statsRpc] = await Promise.all([
    db().from("campaigns").select("*").order("created_at", { ascending: false }),
    db().rpc("campaign_stats"),
  ]);
  const campaigns = must(list) as Campaign[];
  type Stats = { leads: number; ready: number; sent: number; replies: number; interested: number };
  let stats: Stats[];
  if (!statsRpc.error && statsRpc.data) {
    const byId = new Map((statsRpc.data as ({ campaign_id: string } & Stats)[]).map((r) => [r.campaign_id, r]));
    const zero: Stats = { leads: 0, ready: 0, sent: 0, replies: 0, interested: 0 };
    stats = campaigns.map((c) => {
      const r = byId.get(c.id) ?? zero;
      return { leads: Number(r.leads), ready: Number(r.ready), sent: Number(r.sent), replies: Number(r.replies), interested: Number(r.interested) };
    });
  } else {
    // Fallback until migration 0007 is run: per-campaign counts, in parallel.
    const head = { count: "exact" as const, head: true };
    const leadsQ = () => db().from("leads").select("id", head);
    const msgsQ = () => db().from("messages").select("id", head);
    stats = await Promise.all(
      campaigns.map(async (c) => {
        const [leads, ready, sent, replies, interested] = await Promise.all([
          leadsQ().eq("campaign_id", c.id),
          leadsQ().eq("campaign_id", c.id).eq("status", "ready"),
          msgsQ().eq("campaign_id", c.id).eq("direction", "out").eq("status", "sent"),
          msgsQ().eq("campaign_id", c.id).eq("direction", "in").neq("classification", "bounce").neq("classification", "out_of_office"),
          msgsQ().eq("campaign_id", c.id).eq("direction", "in").eq("classification", "interested"),
        ]);
        return { leads: leads.count ?? 0, ready: ready.count ?? 0, sent: sent.count ?? 0, replies: replies.count ?? 0, interested: interested.count ?? 0 };
      }),
    );
  }
  const activeCount = campaigns.filter((c) => c.active).length;

  return (
    <>
      <section className="dash-hero">
        <div>
          <h1>Campaigns</h1>
          <p>
            What you sell and who to. Claude writes every email from this. · {campaigns.length} {campaigns.length === 1 ? "campaign" : "campaigns"}, {activeCount}{" "}
            active
          </p>
        </div>
        <div className="head-actions">
          <ModalButton label="New campaign" title="New campaign">
            <CampaignForm />
          </ModalButton>
        </div>
      </section>
      <Flash msg={msg} />

      {campaigns.length === 0 ? (
        <div className="card">
          <Empty icon={Megaphone} title="No campaigns yet">
            Click New campaign to create your first one.
          </Empty>
        </div>
      ) : (
        <div className="camp-grid">
          {campaigns.map((c, i) => {
            const st = stats[i];
            const steps = c.steps?.length ?? 0;
            return (
              <article key={c.id} className={`card camp ${c.active ? "" : "paused"}`}>
                <header className="camp-head">
                  <span className="dash-chip orange">
                    <Megaphone size={18} aria-hidden="true" />
                  </span>
                  <div className="camp-title">
                    <h2>{c.name}</h2>
                    <span className="muted small camp-icp">
                      <Target size={12} aria-hidden="true" />
                      {c.icp}
                    </span>
                  </div>
                  {c.active ? (
                    <span className="pill good camp-status">
                      <span className="camp-dot" />
                      Active
                    </span>
                  ) : (
                    <span className="pill camp-status">Paused</span>
                  )}
                </header>

                <p className="camp-offer">{c.offer}</p>

                <div className="camp-stats">
                  <Link href="/leads" className="camp-stat">
                    <b>{st.leads}</b>
                    <span>Leads</span>
                  </Link>
                  <Link
                    href="/leads?status=ready"
                    className={`camp-stat ${st.ready ? "hl" : ""}`}
                    title={c.auto_approve ? "Emails are written but not sent until the business is confirmed as a Ltd or LLP on Companies House (PECR). Re-checked every 3 days." : undefined}
                  >
                    <b>{st.ready}</b>
                    {/* Auto-approve sends every confirmed company itself, so anything left "ready" is waiting on the PECR company check. */}
                    <span>{c.auto_approve ? "On hold (company check)" : "To approve"}</span>
                  </Link>
                  <div className="camp-stat">
                    <b>{st.sent}</b>
                    <span>Sent</span>
                  </div>
                  <div className="camp-stat">
                    <b>{st.replies}</b>
                    <span>Replies</span>
                  </div>
                  <div className="camp-stat">
                    <b>{st.interested}</b>
                    <span>Interested</span>
                  </div>
                </div>

                <div className="camp-tags">
                  <span className="chip">
                    <Mail size={12} aria-hidden="true" />
                    {steps} {steps === 1 ? "email" : "emails"} per lead
                  </span>
                  <span className="chip">
                    <CalendarDays size={12} aria-hidden="true" />
                    Sends {dayLabel(c.send_days)}
                  </span>
                  {c.aeo_category ? (
                    <span className="chip">
                      <Sparkles size={12} aria-hidden="true" />
                      AI check: {c.aeo_category}
                    </span>
                  ) : null}
                  {c.auto_approve && <span className="chip">Auto-approve on</span>}
                </div>

                <footer className="camp-foot">
                  <ModalButton label="Edit" title={`Edit ${c.name}`} icon="pencil" variant="small">
                    <CampaignForm c={c} />
                  </ModalButton>
                  <form action={setCampaignActive}>
                    <input type="hidden" name="id" value={c.id} />
                    <input type="hidden" name="active" value={String(!c.active)} />
                    <SubmitButton className="secondary sm" pending={c.active ? "Pausing..." : "Resuming..."}>
                      {c.active ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
                      {c.active ? "Pause" : "Resume"}
                    </SubmitButton>
                  </form>
                </footer>
              </article>
            );
          })}
        </div>
      )}
    </>
  );
}
