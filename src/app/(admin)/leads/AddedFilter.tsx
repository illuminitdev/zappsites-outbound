"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { useMenuPlace } from "@/components/useMenuPlace";
import { CalendarDays, Check, ChevronDown, ListFilter } from "lucide-react";
import { ADDED_PRESETS } from "./filters";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const niceDate = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** Label for a custom "from..to" value: one date if both ends match. */
export function customLabel(v: string) {
  const [from, to] = v.split("..");
  return from === to ? niceDate(from) : `${niceDate(from)} – ${niceDate(to)}`;
}

/**
 * Leads "Uploaded" filter: when the lead was added. Value is a preset ("today", "7d", "last_month"...),
 * a custom range "YYYY-MM-DD..YYYY-MM-DD", or "all".
 */
export function AddedFilter({
  value,
  counts,
  params,
  today,
}: {
  value: string;
  /** Lead counts by value, plus "all". */
  counts: Record<string, number>;
  params: Record<string, string | undefined>;
  /** Today's date (YYYY-MM-DD, UK time): the latest day the calendar allows. */
  today: string;
}) {
  const router = useRouter();
  const ref = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuStyle = useMenuPlace(open, ref, menuRef);
  const isCustom = value.includes("..");
  const [from, setFrom] = useState(isCustom ? value.split("..")[0] : "");
  const [to, setTo] = useState(isCustom ? value.split("..")[1] : "");

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const href = (v: string) => {
    const u = new URLSearchParams();
    for (const [k, val] of Object.entries({ ...params, added: v })) if (val && val !== "all" && k !== "page") u.set(k, val);
    return u.size ? `/leads?${u}` : "/leads";
  };

  const label = value === "all" ? "All" : isCustom ? customLabel(value) : (ADDED_PRESETS.find((p) => p.value === value)?.label ?? "All");
  const count = counts[value];
  // Either end can be left empty: a single date then means just that day.
  const start = from || to;
  const end = to || from;
  const valid = DATE_RE.test(start) && DATE_RE.test(end);
  const apply = () => {
    if (!valid) return;
    const [a, b] = start <= end ? [start, end] : [end, start];
    setOpen(false);
    router.push(href(`${a}..${b}`));
  };

  return (
    <div className="filter" ref={ref}>
      <button type="button" className={`filter-btn${value !== "all" ? " active" : ""}`} onClick={() => setOpen((o) => !o)} aria-haspopup="dialog" aria-expanded={open}>
        <ListFilter size={16} aria-hidden="true" />
        <span className="filter-label">Uploaded:</span>
        <b>{label}</b>
        {count != null && <span className="filter-count">{count}</span>}
        <ChevronDown size={14} aria-hidden="true" />
      </button>
      {open && (
        <div ref={menuRef} style={menuStyle} className="filter-menu sent-menu" role="dialog" aria-label="Filter by when leads were uploaded">
          <Link href={href("all")} className={value === "all" ? "on" : undefined} onClick={() => setOpen(false)}>
            <span className="filter-check">{value === "all" && <Check size={14} aria-hidden="true" />}</span>
            <span className="filter-name">All leads</span>
            <span className="filter-count">{counts.all}</span>
          </Link>
          {ADDED_PRESETS.map((p) => (
            <Link key={p.value} href={href(p.value)} className={p.value === value ? "on" : undefined} onClick={() => setOpen(false)}>
              <span className="filter-check">{p.value === value && <Check size={14} aria-hidden="true" />}</span>
              <span className="filter-name">{p.label}</span>
              <span className="filter-count">{counts[p.value] ?? 0}</span>
            </Link>
          ))}

          <div className="sent-date">
            <label>
              <CalendarDays size={15} aria-hidden="true" />
              Custom dates
              {isCustom && <span className="filter-count">{counts[value] ?? 0}</span>}
            </label>
            <div className="added-range">
              <input type="date" aria-label="From" max={today} value={from} onChange={(e) => setFrom(e.target.value)} onKeyDown={(e) => e.key === "Enter" && apply()} />
              <input type="date" aria-label="To" max={today} value={to} onChange={(e) => setTo(e.target.value)} onKeyDown={(e) => e.key === "Enter" && apply()} />
            </div>
            <button type="button" className="added-range-go" disabled={!valid} onClick={apply}>
              Apply
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
