"use client";

import { useLayoutEffect, useState, type CSSProperties, type RefObject } from "react";

// First, invisible render: pinned to the corner at its natural size, so CSS like `min-width: 100%`
// (which means the whole screen for a fixed box) can't make the menu look too wide to fit.
const HIDDEN: CSSProperties = { position: "fixed", visibility: "hidden", left: 0, top: 0, right: "auto", bottom: "auto", minWidth: 0 };

const GAP = 6; // between button and menu
const EDGE = 8; // keep this far from the screen edges
const TOP_BAR = 64; // sticky top bar: never open over it

/**
 * Places a dropdown menu with `position: fixed` next to its button, so no card or scroll box can clip it.
 * Opens below when it fits (or below has more room), otherwise above; aligns to the button's left edge,
 * or its right edge when that's what keeps it on screen; caps the height to the room available.
 * Re-measures on scroll and resize, so the menu stays attached to the button while the page moves.
 */
export function useMenuPlace(open: boolean, anchor: RefObject<HTMLElement | null>, menu: RefObject<HTMLElement | null>): CSSProperties {
  const [style, setStyle] = useState<CSSProperties>(HIDDEN);

  useLayoutEffect(() => {
    if (!open) return;
    let frame = 0;
    const fit = () => {
      const a = anchor.current?.getBoundingClientRect();
      const m = menu.current;
      if (!a || !m) return;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const h = m.scrollHeight;
      const w = Math.max(m.offsetWidth, a.width);

      const below = vh - a.bottom - GAP - EDGE;
      const above = a.top - GAP - Math.max(EDGE, TOP_BAR);
      // Prefer opening below (scrolling inside if needed); flip above only when below is cramped.
      const up = h > below && below < 280 && above > below;
      const room = Math.max(160, up ? above : below);

      let left = a.left;
      if (left + w > vw - EDGE) left = a.right - w; // flip to align with the button's right edge
      left = Math.max(EDGE, Math.min(left, vw - EDGE - w));

      setStyle({
        position: "fixed",
        left,
        right: "auto",
        top: up ? "auto" : a.bottom + GAP,
        bottom: up ? vh - a.top + GAP : "auto",
        minWidth: a.width,
        maxWidth: vw - EDGE * 2,
        maxHeight: room,
        zIndex: 200,
      });
    };
    const onMove = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(fit);
    };
    fit();
    frame = requestAnimationFrame(fit); // once more after the first placement, with the real size applied
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true); // capture: also catches scrolling inside other boxes
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
      setStyle(HIDDEN);
    };
  }, [open, anchor, menu]);

  return style;
}
