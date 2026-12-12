"use client";

import * as React from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import controls from "../../components/ui/controls.module.css";
import styles from "./date-picker.module.css";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

/** "2026-12" → "Dec 2026"; anything else → "". */
export function formatMonth(value: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(value);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 12) return "";
  return `${MONTHS[Number(m[2]) - 1]} ${m[1]}`;
}

/**
 * CRED replacement for `<input type="month">`: a button showing "Dec 2026" opening a
 * year + 12-month grid in the date picker's popover style. A hidden input carries
 * `YYYY-MM` under `name`, so plain GET forms keep working.
 */
export function MonthPicker({ name, defaultValue = "", "aria-label": ariaLabel }: { name: string; defaultValue?: string; "aria-label"?: string }) {
  const [value, setValue] = React.useState(formatMonth(defaultValue) ? defaultValue : "");
  const [open, setOpen] = React.useState(false);
  const thisYear = new Date().getFullYear();
  const [year, setYear] = React.useState(value ? Number(value.slice(0, 4)) : thisYear);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const panelId = React.useId();

  React.useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (rootRef.current?.contains(t)) return;
      // A click on the wrapping <label> re-clicks the trigger, which toggles it shut itself.
      const label = rootRef.current?.closest("label");
      if (label && label.contains(t)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    // Focus the selected month (or the first) when the panel opens.
    const root = rootRef.current;
    (root?.querySelector<HTMLButtonElement>("[data-current='true']") ?? root?.querySelector<HTMLButtonElement>("[data-month]"))?.focus();
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  const close = () => { setOpen(false); triggerRef.current?.focus(); };
  const pick = (month: number) => { setValue(`${year}-${String(month).padStart(2, "0")}`); close(); };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") { e.preventDefault(); close(); return; }
    const cells = Array.from(rootRef.current?.querySelectorAll<HTMLButtonElement>("[data-month]") ?? []);
    const i = cells.indexOf(document.activeElement as HTMLButtonElement);
    if (i < 0) return;
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : e.key === "ArrowDown" ? 3 : e.key === "ArrowUp" ? -3 : 0;
    if (step === 0) return;
    e.preventDefault();
    cells[Math.max(0, Math.min(cells.length - 1, i + step))]?.focus();
  };

  return (
    <div ref={rootRef} className={styles.root} onKeyDown={onKey}>
      <input type="hidden" name={name} value={value} />
      <button
        ref={triggerRef}
        type="button"
        className={`${controls.input} ${styles.input} ${styles.monthTrigger}`}
        aria-label={ariaLabel ?? "Month"}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => { if (!open && value) setYear(Number(value.slice(0, 4))); setOpen((o) => !o); }}
      >
        <span className={value ? undefined : styles.placeholder}>{value ? formatMonth(value) : "Any month"}</span>
        <CalendarDays aria-hidden className={`${styles.icon} ${styles.monthIcon}`} />
      </button>
      {open && (
        <div id={panelId} role="dialog" aria-label="Choose a month" onClick={(e) => e.preventDefault()} className={`${styles.popup} ${styles.monthPanel}`}>
          <div className={styles.header}>
            <button type="button" className={styles.nav} aria-label="Previous year" onClick={() => setYear((y) => y - 1)}><ChevronLeft aria-hidden /></button>
            <span className={styles.title} aria-live="polite">{year}</span>
            <button type="button" className={styles.nav} aria-label="Next year" onClick={() => setYear((y) => y + 1)}><ChevronRight aria-hidden /></button>
          </div>
          <div className={styles.pickGrid} role="group" aria-label={`Months of ${year}`} style={{ minHeight: 0 }}>
            {MONTHS.map((label, i) => {
              const key = `${year}-${String(i + 1).padStart(2, "0")}`;
              return (
                <button key={key} type="button" data-month="" className={styles.pick} data-current={key === value ? "true" : undefined} aria-pressed={key === value} onClick={() => pick(i + 1)}>
                  {label}
                </button>
              );
            })}
          </div>
          <div className={styles.footer}>
            <button type="button" className={styles.link} onClick={() => { setValue(""); close(); }}>Clear</button>
            <button type="button" className={styles.link} onClick={() => { const now = new Date(); setYear(now.getFullYear()); setValue(`${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`); close(); }}>This month</button>
          </div>
        </div>
      )}
    </div>
  );
}
