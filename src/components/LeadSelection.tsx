"use client";

import { Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { deleteSelected } from "@/app/actions";
import { SubmitButton } from "./SubmitButton";

const boxes = (form: HTMLFormElement | null | undefined) =>
  form ? [...form.querySelectorAll<HTMLInputElement>('input[type="checkbox"][name="lead"]:not(:disabled)')] : [];

/** Header checkbox: ticks or clears every lead on this page. */
export function SelectAll() {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = ref.current;
    const form = el?.form;
    if (!el || !form) return;
    const sync = () => {
      const all = boxes(form);
      const n = all.filter((b) => b.checked).length;
      el.checked = n > 0 && n === all.length;
      el.indeterminate = n > 0 && n < all.length;
    };
    form.addEventListener("change", sync);
    return () => form.removeEventListener("change", sync);
  }, []);
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label="Select all leads on this page"
      onChange={(e) => {
        for (const b of boxes(e.currentTarget.form)) b.checked = e.currentTarget.checked;
      }}
    />
  );
}

/** Bar that appears while leads are ticked: count, clear, delete. Must sit inside the leads form. */
export function SelectionBar({ returnTo, children }: { returnTo: string; children?: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [count, setCount] = useState(0);

  useEffect(() => {
    const form = ref.current?.closest("form");
    if (!form) return;
    const sync = () => setCount(boxes(form).filter((b) => b.checked).length);
    form.addEventListener("change", sync);
    return () => form.removeEventListener("change", sync);
  }, []);

  const clear = () => {
    const form = ref.current?.closest("form");
    for (const b of boxes(form)) b.checked = false;
    form?.dispatchEvent(new Event("change", { bubbles: true }));
  };

  return (
    <div ref={ref} className="selection-wrap">
      <input type="hidden" name="return" value={returnTo} />
      {count > 0 ? (
        <div className="action-bar selection-bar">
          <span className="selection-count">
            <strong>{count}</strong> selected
            <button type="button" className="link-btn" onClick={clear}>
              <X size={14} aria-hidden="true" />
              Clear
            </button>
          </span>
          <span
            className="selection-actions"
            onClickCapture={(e) => {
              if (!(e.target as HTMLElement).closest("[data-delete] button")) return;
              const msg = `Delete ${count} lead${count === 1 ? "" : "s"}?\n\nTheir emails, replies and page views are deleted too. This can't be undone.`;
              if (!window.confirm(msg)) {
                e.preventDefault();
                e.stopPropagation();
              }
            }}
          >
            {children}
            <span data-delete="" className="selection-delete">
              <SubmitButton pending="Deleting..." className="danger" formAction={deleteSelected}>
                <Trash2 size={16} aria-hidden="true" />
                Delete selected
              </SubmitButton>
            </span>
          </span>
        </div>
      ) : (
        children && <div className="action-bar">{children}</div>
      )}
    </div>
  );
}
