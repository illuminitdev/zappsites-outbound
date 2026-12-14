// The report as a designed .xlsx: a Summary sheet (navy header with the logo, headline tiles, one table per
// section, status and problem tables) and a Leads sheet (one styled row per lead).

import type { Report } from "@/lib/report";
import { SERIES } from "@/lib/report";
import { LOGO, THEME as T, loadLogo, tint } from "@/lib/reportAssets";

type Cell = Record<string, unknown> | null;
type Row = Cell[];

const GROUP_OF: Record<string, number> = {
  sequencing: 0, bounced: 1, replied: 2, interested: 2, meeting: 2, ready: 3, error: 4, new: 5, enriched: 5, audited: 5, "not interested": 6, unsubscribed: 6,
};

/** A full-width row: `cells` go in B..E, margins in A and F share the row's fill. */
function row(cells: Cell[], fill?: string, height?: number): Row {
  const edge = (): Cell => ({ value: "", ...(fill ? { backgroundColor: fill } : {}), ...(height ? { height } : {}) });
  return [edge(), ...cells, ...Array(4 - cells.length).fill(null), edge()];
}
const blank = (height = 10): Row => row([{ value: "", columnSpan: 4, height }]);
/** One cell spanning B..E. */
const wide = (c: Record<string, unknown>): Row => row([{ columnSpan: 4, ...c }, null, null, null], c.backgroundColor as string | undefined, c.height as number | undefined);

function tableHead(title: string, second: string, third: string): Row {
  const h = { backgroundColor: T.navy, textColor: "#ffffff", fontWeight: "bold", height: 22, alignVertical: "center", bottomBorderColor: T.orange, bottomBorderStyle: "medium" };
  return row([
    { value: title.toUpperCase(), ...h, indent: 1 },
    { value: second, ...h, align: "right" },
    { value: third, ...h, columnSpan: 2, indent: 1 },
    null,
  ]);
}

function tableRow(i: number, label: string, value: number | string, note: string, opts: { valueColor?: string; marker?: string } = {}): Row {
  const base = { backgroundColor: i % 2 ? T.zebra : "#ffffff", bottomBorderColor: T.line, bottomBorderStyle: "thin", height: 20, alignVertical: "center" };
  return row([
    { value: label, ...base, indent: 1, textColor: T.ink, ...(opts.marker ? { leftBorderColor: opts.marker, leftBorderStyle: "thick" } : {}) },
    { value, ...base, align: "right", fontWeight: "bold", textColor: opts.valueColor ?? T.ink },
    { value: note, ...base, columnSpan: 2, indent: 1, textColor: T.muted },
    null,
  ]);
}

const toneColor = (tone?: string) => (tone === "good" ? T.good : tone === "bad" ? T.bad : tone === "warn" ? T.orangeText : undefined);

export async function reportToExcel(r: Report): Promise<Buffer> {
  const { default: writeExcelFile } = await import("write-excel-file/node");
  const logo = await loadLogo();

  // ---- Summary sheet ----
  const navy = (c: Record<string, unknown> = {}) => ({ value: "", backgroundColor: T.navy, ...c });
  const s: Row[] = [
    row([navy({ columnSpan: 4, height: 10 }), null, null, null], T.navy, 10),
    row([navy({ columnSpan: 2, height: 34 }), null, navy({ value: "LEADS REPORT", columnSpan: 2, align: "right", alignVertical: "bottom", textColor: "#ffffff", fontWeight: "bold", fontSize: 18 }), null], T.navy, 34),
    row([navy({ columnSpan: 2, height: 22 }), null, navy({ value: r.subject, columnSpan: 2, align: "right", alignVertical: "top", textColor: T.orange, fontWeight: "bold", fontSize: 12 }), null], T.navy, 22),
    row([navy({ columnSpan: 4, height: 10 }), null, null, null], T.navy, 10),
    blank(14),
    wide({ value: r.scope, textColor: T.ink, wrap: true, height: 32, alignVertical: "top" }),
    wide({ value: `Generated ${r.generatedAt}`, textColor: T.muted, fontSize: 9, height: 16 }),
    blank(14),
  ];

  // Headline tiles: value, label, detail; orange rule on top.
  const tile = (c: Record<string, unknown>) => ({ backgroundColor: T.orangeTint, align: "center", leftBorderColor: "#ffffff", leftBorderStyle: "medium", rightBorderColor: "#ffffff", rightBorderStyle: "medium", ...c });
  s.push(
    row(r.kpis.map((k) => tile({ value: k.value, fontSize: 20, fontWeight: "bold", textColor: T.navy, height: 34, alignVertical: "bottom", topBorderColor: T.orange, topBorderStyle: "thick" }))),
    row(r.kpis.map((k) => tile({ value: k.label.toUpperCase(), fontSize: 9, fontWeight: "bold", textColor: T.orangeText, height: 16 }))),
    row(r.kpis.map((k) => tile({ value: k.sub, fontSize: 9, textColor: T.muted, height: 18, alignVertical: "top", bottomBorderColor: T.orangeTint, bottomBorderStyle: "thin" }))),
    blank(18),
  );

  for (const sec of r.sections) {
    s.push(tableHead(sec.title, "Count", "Note"));
    sec.metrics.forEach((m, i) => s.push(tableRow(i, m.label, m.value, m.sub ?? "", { valueColor: toneColor(m.tone) })));
    s.push(blank(16));
  }

  const total = r.statusGroups.reduce((a, g) => a + g.count, 0);
  s.push(tableHead("Lead status", "Leads", "Share"));
  r.statusGroups.forEach((g, i) => s.push(tableRow(i, g.label, g.count, total ? `${((g.count / total) * 100).toFixed(1)}%` : "", { marker: g.color })));
  s.push(blank(16));

  if (r.problems.length) {
    s.push(tableHead("Why not sent", "Leads", ""));
    r.problems.forEach((p, i) => s.push(tableRow(i, p.reason, p.count, "")));
    s.push(blank(16));
  }
  s.push(wide({ value: "Opens and clicks can include email security scanners, not only people.", textColor: T.muted, fontStyle: "italic", fontSize: 9 }));

  // ---- Leads sheet ----
  const head = ["Company", "Email", "Email check", "Status", "Score", "PECR", "Emails sent", "First sent", "Last sent", "Opened", "Viewed report", "Clicked booking", "Reply", "Booking", "Audited", "Uploaded", "Problem"];
  const widths = [32, 32, 12, 16, 8, 7, 11, 19, 19, 9, 13, 14, 16, 24, 19, 19, 42];
  const right = new Set(["Score", "Emails sent"]);
  const center = new Set(["Email check", "PECR", "Opened", "Viewed report", "Clicked booking"]);
  const leadHead: Row = head.map((h) => ({
    value: h,
    backgroundColor: T.navy,
    textColor: "#ffffff",
    fontWeight: "bold",
    height: 26,
    alignVertical: "center",
    align: right.has(h) ? "right" : center.has(h) ? "center" : "left",
    bottomBorderColor: T.orange,
    bottomBorderStyle: "medium",
  }));
  const yn = (b: boolean) => (b ? "✓" : "");
  const leadRows: Row[] = r.leads.map((l, i) => {
    const base = { backgroundColor: i % 2 ? T.zebra : "#ffffff", bottomBorderColor: T.line, bottomBorderStyle: "thin", height: 20, alignVertical: "center", textColor: T.ink };
    const g = GROUP_OF[l.status];
    const checkColor = l.emailCheck === "valid" ? T.good : l.emailCheck === "invalid" ? T.bad : T.muted;
    const vals: [string, unknown][] = [
      ["Company", l.company],
      ["Email", l.email],
      ["Email check", l.emailCheck],
      ["Status", l.status],
      ["Score", l.score ?? ""],
      ["PECR", l.pecr],
      ["Emails sent", l.emailsSent],
      ["First sent", l.firstSent],
      ["Last sent", l.lastSent],
      ["Opened", yn(l.opened)],
      ["Viewed report", yn(l.viewedReport)],
      ["Clicked booking", yn(l.clickedBooking)],
      ["Reply", l.reply],
      ["Booking", l.booking],
      ["Audited", l.audited],
      ["Uploaded", l.uploaded],
      ["Problem", l.problem],
    ];
    return vals.map(([h, value]) => ({
      ...base,
      value,
      align: right.has(h) ? "right" : center.has(h) ? "center" : "left",
      ...(h === "Company" ? { fontWeight: "bold" } : {}),
      ...(h === "Email check" ? { textColor: checkColor, fontWeight: "bold" } : {}),
      // Status as a soft chip: its pie colour, mixed with white, behind dark text.
      ...(h === "Status" && g != null ? { backgroundColor: tint(SERIES[g], 0.18), fontWeight: "bold", leftBorderColor: SERIES[g], leftBorderStyle: "thick" } : {}),
      ...(h === "Problem" ? { textColor: T.bad } : {}),
      ...(["Opened", "Viewed report", "Clicked booking"].includes(h) && value ? { textColor: T.good, fontWeight: "bold" } : {}),
    }));
  });

  const sheets = [
    {
      sheet: "Summary",
      data: s,
      columns: [2, 24, 24, 24, 24, 2].map((width) => ({ width })),
      showGridLines: false,
      ...(logo
        ? {
            images: [
              {
                content: logo,
                contentType: "image/png",
                // 150 px wide, kept to the logo's shape; sits in the header's left half.
                width: 150,
                height: Math.round((150 * LOGO.height) / LOGO.width),
                dpi: 96,
                anchor: { row: 2, column: 2 },
                offsetY: 0,
                title: "ZappSites",
              },
            ],
          }
        : {}),
    },
    { sheet: "Leads", data: [leadHead, ...leadRows], columns: widths.map((width) => ({ width })), stickyRowsCount: 1, stickyColumnsCount: 1, showGridLines: false },
  ];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (await writeExcelFile(sheets as any, { fontFamily: "Calibri", fontSize: 11 } as any).toBuffer()) as Buffer;
}
