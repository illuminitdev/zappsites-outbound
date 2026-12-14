"use client";

import Link from "next/link";
import { useState } from "react";
import { CalendarDays, Download, FileSpreadsheet, FileText, LoaderCircle, Play, TriangleAlert } from "lucide-react";
import type { Report, Upload } from "@/lib/report";

type Mode = "dates" | "upload";
type Format = "json" | "xlsx" | "pdf";

const fmt = (iso: string) => new Date(iso).toLocaleString("en-GB", { timeZone: "Europe/London", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);

/** Reports page: choose dates or a file, generate, read the numbers, export to Excel. */
export function ReportBuilder({ today, uploads }: { today: string; uploads: Upload[] }) {
  const [mode, setMode] = useState<Mode>("upload");
  const [upload, setUpload] = useState(uploads[0]?.key ?? "");
  const [from, setFrom] = useState(addDays(today, -6));
  const [to, setTo] = useState(today);
  const [busy, setBusy] = useState<"" | Format>("");
  const [error, setError] = useState("");
  const [report, setReport] = useState<Report | null>(null);

  const presets: { label: string; from: string; to: string }[] = [
    { label: "Today", from: today, to: today },
    { label: "Yesterday", from: addDays(today, -1), to: addDays(today, -1) },
    { label: "Last 7 days", from: addDays(today, -6), to: today },
    { label: "Last 30 days", from: addDays(today, -29), to: today },
    { label: "This month", from: `${today.slice(0, 8)}01`, to: today },
  ];

  const form = (format: Format, key: string) => {
    const f = new FormData();
    f.set("mode", mode);
    f.set("format", format);
    if (mode === "dates") {
      f.set("from", from);
      f.set("to", to);
    } else {
      f.set("upload", key);
    }
    return f;
  };

  /** `key` picks an upload straight from its row's buttons. */
  const run = async (format: Format, key = upload) => {
    if (mode === "upload" && !key) return setError("Pick an upload first");
    if (mode === "dates" && (!from || !to)) return setError("Pick a start and end date");
    setError("");
    setBusy(format);
    try {
      const res = await fetch("/reports/generate", { method: "POST", body: form(format, key) });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error ?? `Couldn't build the report (${res.status})`);
      }
      if (format === "json") {
        setReport((await res.json()) as Report);
      } else {
        const blob = await res.blob();
        const name = /filename="([^"]+)"/.exec(res.headers.get("Content-Disposition") ?? "")?.[1] ?? `leads-report.${format}`;
        const a = document.createElement("a");
        a.href = URL.createObjectURL(blob);
        a.download = name;
        a.click();
        URL.revokeObjectURL(a.href);
      }
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy("");
    }
  };

  return (
    <>
      <div className="card rp-form">
        <div className="rp-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={mode === "upload"} className={mode === "upload" ? "on" : ""} onClick={() => setMode("upload")}>
            <FileSpreadsheet size={16} aria-hidden="true" /> By uploaded file
          </button>
          <button type="button" role="tab" aria-selected={mode === "dates"} className={mode === "dates" ? "on" : ""} onClick={() => setMode("dates")}>
            <CalendarDays size={16} aria-hidden="true" /> By upload dates
          </button>
        </div>

        {mode === "dates" ? (
          <div className="rp-body">
            <div className="rp-dates">
              <label>
                From
                <input type="date" value={from} max={today} onChange={(e) => setFrom(e.target.value)} />
              </label>
              <label>
                To
                <input type="date" value={to} max={today} onChange={(e) => setTo(e.target.value)} />
              </label>
            </div>
            <div className="rp-presets">
              {presets.map((p) => (
                <button key={p.label} type="button" className={`rp-chip${p.from === from && p.to === to ? " on" : ""}`} onClick={() => (setFrom(p.from), setTo(p.to))}>
                  {p.label}
                </button>
              ))}
            </div>
            <p className="muted small">Leads uploaded on these dates, and everything that has happened to them since.</p>
          </div>
        ) : (
          <div className="rp-body">
            {uploads.length ? (
              <div className="rp-uploads" role="radiogroup" aria-label="Uploaded files">
                {uploads.map((u) => (
                  <div key={u.key} role="radio" aria-checked={upload === u.key} tabIndex={0} className={`rp-upload${upload === u.key ? " on" : ""}`} onClick={() => setUpload(u.key)} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && setUpload(u.key)}>
                    <span className="rp-upload-icon">
                      <FileSpreadsheet size={18} aria-hidden="true" />
                    </span>
                    <span className="rp-upload-text">
                      <b>{u.name}</b>
                      <small>
                        {fmt(u.createdAt)} · {u.leads} {u.leads === 1 ? "lead" : "leads"}
                        {u.rows != null && u.rows !== u.leads ? ` (${u.rows} rows in file)` : ""}
                      </small>
                    </span>
                    <span className="rp-upload-btns">
                      <button type="button" className="rp-go sm" disabled={!!busy} onClick={(e) => (e.stopPropagation(), setUpload(u.key), run("json", u.key))}>
                        {busy === "json" && upload === u.key ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
                        Report
                      </button>
                      <button type="button" className="secondary rp-export sm" disabled={!!busy} title="Export this upload's report to Excel" onClick={(e) => (e.stopPropagation(), setUpload(u.key), run("xlsx", u.key))}>
                        {busy === "xlsx" && upload === u.key ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <Download size={14} aria-hidden="true" />}
                        Excel
                      </button>
                      <button type="button" className="secondary rp-pdf sm" disabled={!!busy} title="Download this upload's report as a PDF" onClick={(e) => (e.stopPropagation(), setUpload(u.key), run("pdf", u.key))}>
                        {busy === "pdf" && upload === u.key ? <LoaderCircle size={14} className="spin" aria-hidden="true" /> : <FileText size={14} aria-hidden="true" />}
                        PDF
                      </button>
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="muted">No uploads yet. Upload an Excel or CSV file on the Leads page, then come back here.</p>
            )}
          </div>
        )}

        {mode === "dates" && <div className="rp-actions">
          <button type="button" className="rp-go" onClick={() => run("json")} disabled={!!busy}>
            {busy === "json" ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
            {busy === "json" ? "Generating..." : "Generate report"}
          </button>
          <button type="button" className="secondary rp-export" onClick={() => run("xlsx")} disabled={!!busy}>
            {busy === "xlsx" ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <Download size={16} aria-hidden="true" />}
            {busy === "xlsx" ? "Exporting..." : "Export to Excel"}
          </button>
          <button type="button" className="secondary rp-pdf" onClick={() => run("pdf")} disabled={!!busy}>
            {busy === "pdf" ? <LoaderCircle size={16} className="spin" aria-hidden="true" /> : <FileText size={16} aria-hidden="true" />}
            {busy === "pdf" ? "Making PDF..." : "Download PDF"}
          </button>
        </div>}
        {error && (
          <p className="rp-error">
            <TriangleAlert size={15} aria-hidden="true" /> {error}
          </p>
        )}
      </div>

      {report && <ReportView r={report} />}
    </>
  );
}

function ReportView({ r }: { r: Report }) {
  return (
    <div className="rp-report">
      <div className="rp-head">
        <div>
          <h2>{r.title}</h2>
          <p className="muted small">
            {r.scope} · generated {r.generatedAt}
          </p>
        </div>
      </div>

      {r.sections.map((s) => (
        <section key={s.title} className="card rp-section">
          <h3>{s.title}</h3>
          <div className="rp-metrics">
            {s.metrics.map((m) => (
              <div key={m.label} className={`rp-metric ${m.tone ?? ""}`}>
                <b>{m.value}</b>
                <span>{m.label}</span>
                {m.sub && <small>{m.sub}</small>}
              </div>
            ))}
          </div>
        </section>
      ))}

      <div className="rp-two">
        <section className="card rp-section">
          <h3>Lead status</h3>
          <table className="rp-mini">
            <tbody>
              {r.statuses.map((s) => (
                <tr key={s.status}>
                  <td style={{ textTransform: "capitalize" }}>{s.status}</td>
                  <td>{s.count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
        <section className="card rp-section">
          <h3>Why not sent</h3>
          {r.problems.length ? (
            <table className="rp-mini">
              <tbody>
                {r.problems.map((p) => (
                  <tr key={p.reason}>
                    <td>{p.reason}</td>
                    <td>{p.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="muted small">No problems.</p>
          )}
        </section>
      </div>

      <section className="card rp-section">
        <h3>Leads ({r.leads.length})</h3>
        <div className="rp-table-wrap">
          <table className="rp-table">
            <thead>
              <tr>
                <th>Company</th>
                <th>Email</th>
                <th>Check</th>
                <th>Score</th>
                <th>Status</th>
                <th>Sent</th>
                <th>Engagement</th>
                <th>Reply / booking</th>
                <th>Problem</th>
              </tr>
            </thead>
            <tbody>
              {r.leads.map((l) => (
                <tr key={l.id}>
                  <td>
                    <Link href={`/leads/${l.id}`}>{l.company}</Link>
                  </td>
                  <td className="muted">{l.email}</td>
                  <td>{l.emailCheck}</td>
                  <td>{l.score ?? "–"}</td>
                  <td style={{ textTransform: "capitalize" }}>{l.status}</td>
                  <td>{l.emailsSent || "–"}</td>
                  <td className="muted">{[l.opened && "Opened", l.viewedReport && "Viewed", l.clickedBooking && "Clicked"].filter(Boolean).join(", ") || "–"}</td>
                  <td>{[l.reply, l.booking].filter(Boolean).join(" · ") || "–"}</td>
                  <td className="muted small">{l.problem}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="muted small" style={{ marginTop: 10 }}>
          Opens and clicks can include email security scanners, not only people.
        </p>
      </section>
    </div>
  );
}
