// The report as a designed A4 PDF.
// Page 1: navy header with the logo, headline tiles, lead-status donut, funnel bars, why-not-sent bars.
// Page 2: one card per section. Page 3+: every lead, with the table header repeated on each page.
// Every page: 36pt side margins and a footer with the report name and page numbers.

import { Document, Font, Image, Page, Path, StyleSheet, Svg, Text, View, renderToBuffer } from "@react-pdf/renderer";
import type { Report } from "@/lib/report";
import { SERIES } from "@/lib/report";
import { THEME as T, loadLogo, tint } from "@/lib/reportAssets";

// Never hyphenate: emails and domains must stay whole ("info@firstram.co.uk", not "first-ram").
Font.registerHyphenationCallback((word) => [word]);

const M = 36; // page side margin
const GAP = 12;

const st = StyleSheet.create({
  page: { paddingTop: 36, paddingBottom: 52, paddingHorizontal: M, fontFamily: "Helvetica", fontSize: 9, color: T.ink, backgroundColor: T.page },
  band: { marginTop: -36, marginHorizontal: -M, paddingHorizontal: M, paddingVertical: 22, backgroundColor: T.navy, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  bandRule: { marginHorizontal: -M, height: 3, backgroundColor: T.orange },
  bandRight: { alignItems: "flex-end" },
  kicker: { fontFamily: "Helvetica-Bold", fontSize: 18, color: "#ffffff", letterSpacing: 1.5 },
  subject: { fontFamily: "Helvetica-Bold", fontSize: 11, color: T.orange, marginTop: 4 },
  generated: { fontSize: 8, color: "#aab3c5", marginTop: 4 },
  scope: { fontSize: 9, color: T.muted, marginTop: 14, lineHeight: 1.4 },

  kpis: { flexDirection: "row", marginTop: 14 },
  kpi: { flex: 1, backgroundColor: T.orangeTint, borderTopWidth: 3, borderTopColor: T.orange, borderRadius: 6, paddingVertical: 10, paddingHorizontal: 12 },
  kpiValue: { fontFamily: "Helvetica-Bold", fontSize: 20, color: T.navy },
  kpiLabel: { fontFamily: "Helvetica-Bold", fontSize: 7.5, color: T.orangeText, letterSpacing: 0.8, marginTop: 3 },
  kpiSub: { fontSize: 7.5, color: T.muted, marginTop: 2 },

  row: { flexDirection: "row" },
  card: { borderWidth: 1, borderColor: T.line, borderRadius: 8, padding: 14, marginTop: GAP },
  cardTitle: { fontFamily: "Helvetica-Bold", fontSize: 8.5, color: T.navy, letterSpacing: 0.8, paddingBottom: 6, marginBottom: 10, borderBottomWidth: 1.5, borderBottomColor: T.orange },

  legendRow: { flexDirection: "row", alignItems: "center", paddingVertical: 3 },
  swatch: { width: 8, height: 8, borderRadius: 2, marginRight: 6 },
  legendLabel: { flex: 1, fontSize: 8 },
  legendNum: { width: 26, textAlign: "right", fontFamily: "Helvetica-Bold", fontSize: 8 },
  legendPct: { width: 34, textAlign: "right", fontSize: 8, color: T.muted },

  barRow: { flexDirection: "row", alignItems: "center", marginBottom: 7 },
  barLabel: { fontSize: 8, color: T.ink },
  barTrack: { flex: 1, height: 10, backgroundColor: "#f1f3f6", borderRadius: 3, marginHorizontal: 8 },
  barFill: { height: 10, borderRadius: 3 },
  barValue: { width: 28, textAlign: "right", fontFamily: "Helvetica-Bold", fontSize: 8 },

  mRow: { flexDirection: "row", alignItems: "center", paddingVertical: 5, borderBottomWidth: 0.5, borderBottomColor: T.line },
  mLabel: { flex: 1, fontSize: 8.5 },
  mValue: { width: 46, textAlign: "right", fontFamily: "Helvetica-Bold", fontSize: 10 },
  mNote: { width: 104, textAlign: "right", fontSize: 7.5, color: T.muted },

  th: { flexDirection: "row", backgroundColor: T.navy, borderBottomWidth: 2, borderBottomColor: T.orange, paddingVertical: 6 },
  thCell: { fontFamily: "Helvetica-Bold", fontSize: 7.5, color: "#ffffff", paddingHorizontal: 5 },
  tr: { flexDirection: "row", alignItems: "center", paddingVertical: 4.5, borderBottomWidth: 0.5, borderBottomColor: T.line },
  td: { fontSize: 7.5, paddingHorizontal: 5 },
  chip: { fontFamily: "Helvetica-Bold", fontSize: 7, paddingVertical: 2, paddingHorizontal: 5, borderRadius: 3, borderLeftWidth: 2 },

  footer: { position: "absolute", left: M, right: M, bottom: 22, flexDirection: "row", justifyContent: "space-between", borderTopWidth: 0.5, borderTopColor: T.line, paddingTop: 6, fontSize: 7.5, color: T.muted },
  h2: { fontFamily: "Helvetica-Bold", fontSize: 14, color: T.navy },
  h2Sub: { fontSize: 8.5, color: T.muted, marginTop: 3, marginBottom: 2 },
  note: { fontSize: 7.5, color: T.muted, fontStyle: "italic", marginTop: 10 },
});

const toneColor = (tone?: string) => (tone === "good" ? T.good : tone === "bad" ? T.bad : tone === "warn" ? T.orangeText : T.ink);
const GROUP_OF: Record<string, number> = { sequencing: 0, bounced: 1, replied: 2, interested: 2, meeting: 2, ready: 3, error: 4, new: 5, enriched: 5, audited: 5, "not interested": 6, unsubscribed: 6 };

/** Donut slices as SVG paths; a 1.5pt white stroke is the gap between slices. */
function Donut({ groups, size }: { groups: Report["statusGroups"]; size: number }) {
  const total = groups.reduce((a, g) => a + g.count, 0);
  const c = size / 2;
  const R = c - 2;
  const r = R * 0.6;
  const pt = (rad: number, a: number) => `${(c + rad * Math.cos(a)).toFixed(2)} ${(c + rad * Math.sin(a)).toFixed(2)}`;
  const slice = (a0: number, a1: number) => {
    const large = a1 - a0 > Math.PI ? 1 : 0;
    return `M ${pt(R, a0)} A ${R} ${R} 0 ${large} 1 ${pt(R, a1)} L ${pt(r, a1)} A ${r} ${r} 0 ${large} 0 ${pt(r, a0)} Z`;
  };
  let a = -Math.PI / 2;
  const paths: { d: string; color: string }[] = [];
  for (const g of groups) {
    if (!total) break;
    const sweep = (g.count / total) * Math.PI * 2;
    // A whole circle can't be one arc: draw it as two halves.
    if (sweep >= Math.PI * 2 - 1e-6) paths.push({ d: slice(a, a + Math.PI), color: g.color }, { d: slice(a + Math.PI, a + Math.PI * 2 - 1e-4), color: g.color });
    else paths.push({ d: slice(a, a + sweep), color: g.color });
    a += sweep;
  }
  return (
    <View style={{ width: size, height: size }}>
      <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        {total ? paths.map((p, i) => <Path key={i} d={p.d} fill={p.color} stroke="#ffffff" strokeWidth={1.5} />) : <Path d={slice(-Math.PI / 2, Math.PI / 2)} fill={T.line} />}
      </Svg>
      <View style={{ position: "absolute", top: 0, left: 0, width: size, height: size, alignItems: "center", justifyContent: "center" }}>
        <Text style={{ fontFamily: "Helvetica-Bold", fontSize: 18, color: T.navy }}>{total}</Text>
        <Text style={{ fontSize: 7.5, color: T.muted }}>leads</Text>
      </View>
    </View>
  );
}

function Bars({ items, color, labelWidth, showShare }: { items: { label: string; value: number }[]; color: string; labelWidth: number; showShare?: boolean }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  const first = items[0]?.value || 0;
  return (
    <View>
      {items.map((i) => (
        <View key={i.label} style={st.barRow} wrap={false}>
          <Text style={[st.barLabel, { width: labelWidth }]}>{i.label}</Text>
          <View style={st.barTrack}>
            <View style={[st.barFill, { width: `${(i.value / max) * 100}%`, backgroundColor: color, minWidth: i.value ? 3 : 0 }]} />
          </View>
          <Text style={st.barValue}>{i.value}</Text>
          {showShare && <Text style={[st.legendPct, { width: 36 }]}>{first ? `${Math.round((i.value / first) * 100)}%` : ""}</Text>}
        </View>
      ))}
    </View>
  );
}

function Footer({ r }: { r: Report }) {
  return (
    <View style={st.footer} fixed>
      <Text>ZappSites · Leads report · {r.subject}</Text>
      <Text render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
    </View>
  );
}

function ReportDoc({ r, logo }: { r: Report; logo: Buffer | null }) {
  const total = r.statusGroups.reduce((a, g) => a + g.count, 0);
  const cols = [
    { h: "Company", flex: 2.3 },
    { h: "Email", flex: 2.5 },
    { h: "Status", flex: 1.35 },
    { h: "Score", flex: 0.6, right: true },
    { h: "Sent", flex: 0.5, right: true },
    { h: "Engagement", flex: 1.5 },
    { h: "Outcome", flex: 2 },
  ];
  return (
    <Document title={`Leads report: ${r.subject}`} author="ZappSites" creator="ZappSites Outbound">
      {/* ---- Page 1: overview ---- */}
      <Page size="A4" style={st.page}>
        <View style={st.band}>
          {logo ? <Image src={{ data: logo, format: "png" }} style={{ width: 132, height: 53 }} /> : <Text style={[st.kicker, { color: T.orange }]}>ZappSites</Text>}
          <View style={st.bandRight}>
            <Text style={st.kicker}>LEADS REPORT</Text>
            <Text style={st.subject}>{r.subject}</Text>
            <Text style={st.generated}>Generated {r.generatedAt}</Text>
          </View>
        </View>
        <View style={st.bandRule} />
        <Text style={st.scope}>{r.scope}.</Text>

        <View style={st.kpis}>
          {r.kpis.map((k, i) => (
            <View key={k.label} style={[st.kpi, i ? { marginLeft: 10 } : {}]}>
              <Text style={st.kpiValue}>{k.value}</Text>
              <Text style={st.kpiLabel}>{k.label.toUpperCase()}</Text>
              <Text style={st.kpiSub}>{k.sub}</Text>
            </View>
          ))}
        </View>

        <View style={st.row}>
          <View style={[st.card, { flex: 1, marginRight: GAP / 2 }]} wrap={false}>
            <Text style={st.cardTitle}>LEAD STATUS</Text>
            <View style={{ alignItems: "center", marginBottom: 10 }}>
              <Donut groups={r.statusGroups} size={128} />
            </View>
            {r.statusGroups.map((g) => (
              <View key={g.label} style={st.legendRow}>
                <View style={[st.swatch, { backgroundColor: g.color }]} />
                <Text style={st.legendLabel}>{g.label}</Text>
                <Text style={st.legendNum}>{g.count}</Text>
                <Text style={st.legendPct}>{total ? `${((g.count / total) * 100).toFixed(1)}%` : ""}</Text>
              </View>
            ))}
          </View>
          <View style={[st.card, { flex: 1, marginLeft: GAP / 2 }]} wrap={false}>
            <Text style={st.cardTitle}>PIPELINE FUNNEL</Text>
            <Bars items={r.funnel} color={T.orange} labelWidth={56} showShare />
            <Text style={[st.note, { marginTop: 6 }]}>Share of all leads in this report at each step.</Text>
          </View>
        </View>

        {r.problems.length > 0 && (
          <View style={st.card} wrap={false}>
            <Text style={st.cardTitle}>WHY LEADS WEREN&apos;T SENT</Text>
            <Bars items={r.problems.slice(0, 6).map((p) => ({ label: p.reason, value: p.count }))} color={SERIES[7]} labelWidth={150} />
          </View>
        )}
        <Footer r={r} />
      </Page>

      {/* ---- Page 2: every number, by section ---- */}
      <Page size="A4" style={st.page}>
        <Text style={st.h2}>The numbers</Text>
        <Text style={st.h2Sub}>Everything counted for this report, section by section.</Text>
        <View style={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between" }}>
          {r.sections.map((s) => (
            <View key={s.title} style={[st.card, { width: "48.6%" }]} wrap={false}>
              <Text style={st.cardTitle}>{s.title.toUpperCase()}</Text>
              {s.metrics.map((m, i) => (
                <View key={m.label} style={[st.mRow, i === s.metrics.length - 1 ? { borderBottomWidth: 0 } : {}]}>
                  <Text style={st.mLabel}>{m.label}</Text>
                  <Text style={[st.mValue, { color: toneColor(m.tone) }]}>{m.value}</Text>
                  <Text style={st.mNote}>{m.sub ?? ""}</Text>
                </View>
              ))}
            </View>
          ))}
        </View>
        <Text style={st.note}>Opens and clicks can include email security scanners, not only people.</Text>
        <Footer r={r} />
      </Page>

      {/* ---- Page 3+: every lead ---- */}
      {r.leads.length > 0 && (
        <Page size="A4" style={st.page}>
          <Text style={st.h2}>Leads ({r.leads.length})</Text>
          <Text style={[st.h2Sub, { marginBottom: 10 }]}>Every lead in this report and where it stands.</Text>
          <View style={st.th} fixed>
            {cols.map((c) => (
              <Text key={c.h} style={[st.thCell, { flex: c.flex, textAlign: c.right ? "right" : "left" }]}>
                {c.h}
              </Text>
            ))}
          </View>
          {r.leads.map((l, i) => {
            const g = GROUP_OF[l.status];
            const color = g != null ? SERIES[g] : T.muted;
            const engagement = [l.opened && "Opened", l.viewedReport && "Viewed", l.clickedBooking && "Clicked"].filter(Boolean).join(" · ");
            const outcome = [l.reply, l.booking].filter(Boolean).join(" · ");
            return (
              <View key={l.id} style={[st.tr, { backgroundColor: i % 2 ? T.zebra : "#ffffff" }]} wrap={false}>
                <Text style={[st.td, { flex: cols[0].flex, fontFamily: "Helvetica-Bold" }]}>{l.company}</Text>
                <Text style={[st.td, { flex: cols[1].flex, color: T.muted }]}>{l.email}</Text>
                <View style={{ flex: cols[2].flex, paddingHorizontal: 5, flexDirection: "row" }}>
                  <Text style={[st.chip, { backgroundColor: tint(color, 0.16), borderLeftColor: color, color: T.ink }]}>{l.status}</Text>
                </View>
                <Text style={[st.td, { flex: cols[3].flex, textAlign: "right" }]}>{l.score ?? "–"}</Text>
                <Text style={[st.td, { flex: cols[4].flex, textAlign: "right" }]}>{l.emailsSent || "–"}</Text>
                <Text style={[st.td, { flex: cols[5].flex, color: engagement ? T.good : T.muted }]}>{engagement || "–"}</Text>
                <Text style={[st.td, { flex: cols[6].flex, color: outcome ? T.ink : l.problem ? T.bad : T.muted }]}>{outcome || l.problem || "–"}</Text>
              </View>
            );
          })}
          <Footer r={r} />
        </Page>
      )}
    </Document>
  );
}

export async function reportToPdf(r: Report): Promise<Buffer> {
  const logo = await loadLogo();
  return renderToBuffer(<ReportDoc r={r} logo={logo} />);
}
