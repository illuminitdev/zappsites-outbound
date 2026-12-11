"use client";

import { Info } from "lucide-react";
import { useEffect, useRef, useState } from "react";

const POP_HEIGHT = 150; // a bit more than the tallest popup, to decide whether it fits below

/**
 * Small (i) icon that shows an explanation on hover (tap or focus on touch / keyboard).
 * Opens below the icon, or above it when there isn't room below.
 */
export function InfoTip({ title, text }: { title: string; text: string }) {
  const [open, setOpen] = useState(false);
  const [up, setUp] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const show = () => {
    clearTimeout(closeTimer.current);
    const r = ref.current?.getBoundingClientRect();
    if (r) setUp(window.innerHeight - r.bottom < POP_HEIGHT && r.top > POP_HEIGHT);
    setOpen(true);
  };
  // Short delay so the pointer can move from the icon onto the popup without it closing.
  const hide = () => {
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setOpen(false), 120);
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const onScroll = () => setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, { passive: true, capture: true });
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, { capture: true });
    };
  }, [open]);

  useEffect(() => () => clearTimeout(closeTimer.current), []);

  return (
    <span className="infotip" ref={ref} onMouseEnter={show} onMouseLeave={hide}>
      <button
        type="button"
        className="infotip-btn"
        aria-label={`Why: ${title}`}
        aria-expanded={open}
        onFocus={show}
        onBlur={hide}
        onClick={() => (open ? setOpen(false) : show())}
      >
        <Info size={14} aria-hidden="true" />
      </button>
      {open && (
        <span className={`infotip-pop${up ? " up" : ""}`} role="tooltip">
          <strong>{title}</strong>
          <span>{text}</span>
        </span>
      )}
    </span>
  );
}
