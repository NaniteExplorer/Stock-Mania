"use client";

import * as React from "react";
import { CalendarDays, ChevronLeft, ChevronRight } from "lucide-react";
import { todayInIST } from "@/core/time/today";
import controls from "../../components/ui/controls.module.css";
import styles from "./date-picker.module.css";
import {
  MONTHS, MONTHS_LONG, WEEKDAYS, addMonths, clampToRange, formatDisplay, isOutOfRange,
  keyTarget, monthGrid, parseIso, parseTyped,
} from "./date-picker-logic";

/** Shape of the change payload, so `onChange={(e) => set(e.target.value)}` keeps working. */
export type DatePickerChange = { target: { value: string; name?: string } };

export type DatePickerProps = {
  name?: string;
  id?: string;
  value?: string;
  defaultValue?: string;
  onChange?: (event: DatePickerChange) => void;
  required?: boolean;
  min?: string;
  max?: string;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  "aria-invalid"?: boolean | "true" | "false";
  "aria-describedby"?: string;
  "aria-required"?: boolean | "true" | "false";
  "aria-label"?: string;
};

type View = "days" | "months" | "years";
const POPUP_W = 288;
const POPUP_H = 360;

/**
 * CRED-style replacement for `<input type="date">`. The visible input shows
 * "11 Dec 2026" and accepts typed dates; a hidden input carries `YYYY-MM-DD`
 * under `name`, so GET forms, server actions and FormData are unchanged.
 * The calendar uses the Popover API (top layer), so it is never clipped by a
 * modal dialog, side sheet or overflow container.
 */
export function DatePicker({
  name, id, value, defaultValue, onChange, required, min, max, disabled, placeholder,
  className, ...aria
}: DatePickerProps) {
  const controlled = value !== undefined;
  const [inner, setInner] = React.useState(defaultValue ?? "");
  const current = controlled ? value : inner;
  const [draft, setText] = React.useState("");
  const [editing, setEditing] = React.useState(false);
  // While typing show the draft; otherwise always the formatted value.
  const text = editing ? draft : formatDisplay(current);
  const [open, setOpen] = React.useState(false);
  const [view, setView] = React.useState<View>("days");
  const [focusIso, setFocusIso] = React.useState(current || "");
  const [yearPage, setYearPage] = React.useState(0);
  const [pos, setPos] = React.useState<{ top: number; left: number } | null>(null);

  const rootRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const popRef = React.useRef<HTMLDivElement>(null);
  const gridRef = React.useRef<HTMLDivElement>(null);
  const dialogId = React.useId();

  const today = React.useMemo(() => todayInIST().toISO(), []);
  const minOk = parseIso(min) ? min : undefined;
  const maxOk = parseIso(max) ? max : undefined;

  // Native validation for out-of-range values (hidden inputs are never validated).
  React.useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    if (current && isOutOfRange(current, minOk, maxOk)) {
      input.setCustomValidity(
        minOk && current < minOk
          ? `Pick ${formatDisplay(minOk)} or later.`
          : `Pick ${formatDisplay(maxOk)} or earlier.`,
      );
    } else input.setCustomValidity("");
  }, [current, minOk, maxOk]);

  // Form reset restores the default (uncontrolled only).
  React.useEffect(() => {
    const form = rootRef.current?.closest("form");
    if (!form || controlled) return;
    const onReset = () => {
      setInner(defaultValue ?? "");
      setEditing(false);
    };
    form.addEventListener("reset", onReset);
    return () => form.removeEventListener("reset", onReset);
  }, [controlled, defaultValue]);

  const commit = React.useCallback((next: string) => {
    if (!controlled) setInner(next);
    onChange?.({ target: { value: next, name } });
  }, [controlled, onChange, name]);

  const place = React.useCallback(() => {
    const rect = rootRef.current?.getBoundingClientRect();
    if (!rect) return;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const below = rect.bottom + 4;
    const top = below + POPUP_H > vh && rect.top - 4 - POPUP_H > 0 ? rect.top - 4 - POPUP_H : below;
    const left = Math.max(8, Math.min(rect.left, vw - POPUP_W - 8));
    setPos({ top, left });
  }, []);

  const openPopup = () => {
    if (disabled) return;
    const start = clampToRange(current || today, minOk, maxOk);
    setFocusIso(start);
    setView("days");
    place();
    setOpen(true);
  };
  const close = React.useCallback((refocus: boolean) => {
    setOpen(false);
    if (refocus) inputRef.current?.focus();
  }, []);

  // Show/hide in the top layer; reposition on scroll/resize; close on outside click.
  React.useEffect(() => {
    const pop = popRef.current;
    if (!open || !pop) return;
    try { pop.showPopover?.(); } catch { /* already shown */ }
    const onMove = () => place();
    const onDown = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!pop.contains(target) && !rootRef.current?.contains(target)) setOpen(false);
    };
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    document.addEventListener("pointerdown", onDown);
    return () => {
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
      document.removeEventListener("pointerdown", onDown);
      try { pop.hidePopover?.(); } catch { /* already hidden */ }
    };
  }, [open, place]);

  // Move DOM focus to the active cell while the grid is shown.
  React.useEffect(() => {
    if (!open) return;
    const selector = view === "days" ? `[data-iso="${focusIso}"]` : "[data-current='true']";
    const el = (view === "days" ? gridRef.current : popRef.current)?.querySelector<HTMLElement>(selector);
    el?.focus({ preventScroll: true });
  }, [open, view, focusIso, yearPage]);

  const choose = (iso: string) => {
    if (isOutOfRange(iso, minOk, maxOk)) return;
    commit(iso);
    close(true);
  };

  const focusYmd = parseIso(focusIso) ?? parseIso(today)!;
  const cells = monthGrid(focusYmd.y, focusYmd.m);
  const yearStart = focusYmd.y - (focusYmd.y % 12) + yearPage * 12;

  const onGridKey = (event: React.KeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      choose(focusIso);
      return;
    }
    const next = keyTarget(focusIso, event.key, event.shiftKey);
    if (next) {
      event.preventDefault();
      setFocusIso(next);
    }
  };

  const onPopKey = (event: React.KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation(); // keep a surrounding <dialog> open
      if (view !== "days") setView("days");
      else close(true);
    } else if (event.key === "Tab") {
      // Keep focus inside the dialog.
      const items = popRef.current?.querySelectorAll<HTMLElement>("button:not([disabled]):not([tabindex='-1']), [tabindex='0']");
      if (!items?.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    }
  };

  const commitText = () => {
    setEditing(false);
    const parsed = parseTyped(text);
    if (parsed !== null && parsed !== current) commit(parsed);
  };

  const onInputKey = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" && event.altKey) { event.preventDefault(); openPopup(); }
    else if (event.key === "Enter" && editing) { event.preventDefault(); commitText(); }
    else if (event.key === "Escape" && open) { event.preventDefault(); event.stopPropagation(); close(true); }
  };

  const setMonth = (y: number, m: number) => {
    setFocusIso(clampToRange(`${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(Math.min(focusYmd.d, 28)).padStart(2, "0")}`, minOk, maxOk));
    setView("days");
  };

  return (
    <div ref={rootRef} className={styles.root}>
      {name ? <input type="hidden" name={name} value={current} /> : null}
      <input
        ref={inputRef}
        id={id}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        className={`${className ?? controls.input} ${styles.input}`}
        value={text}
        placeholder={placeholder ?? "dd-mm-yyyy"}
        required={required}
        disabled={disabled}
        aria-invalid={aria["aria-invalid"]}
        aria-describedby={aria["aria-describedby"]}
        aria-required={aria["aria-required"]}
        aria-label={aria["aria-label"]}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? dialogId : undefined}
        onChange={(event) => { setEditing(true); setText(event.target.value); }}
        role="combobox"
        onBlur={() => { if (editing) commitText(); }}
        onKeyDown={onInputKey}
      />
      <button
        type="button"
        className={styles.iconButton}
        disabled={disabled}
        aria-label="Open calendar"
        aria-haspopup="dialog"
        aria-expanded={open}
        onPointerDown={(event) => event.preventDefault()}
        onClick={() => (open ? close(true) : openPopup())}
      >
        <CalendarDays aria-hidden className={styles.icon} />
      </button>

      {open ? (
        <div
          ref={popRef}
          id={dialogId}
          popover="manual"
          role="dialog"
          aria-modal="false"
          aria-label="Choose date"
          className={styles.popup}
          style={pos ? { top: pos.top, left: pos.left } : undefined}
          onKeyDown={onPopKey}
        >
          <div className={styles.header}>
            <button
              type="button"
              className={styles.nav}
              aria-label={view === "years" ? "Earlier years" : view === "months" ? "Previous year" : "Previous month"}
              onClick={() => {
                if (view === "years") setYearPage((p) => p - 1);
                else setFocusIso(addMonths(focusIso, view === "months" ? -12 : -1));
              }}
            >
              <ChevronLeft aria-hidden />
            </button>
            <button
              type="button"
              className={styles.title}
              aria-live="polite"
              aria-label={`${MONTHS_LONG[focusYmd.m - 1]} ${focusYmd.y}, change month and year`}
              onClick={() => { setYearPage(0); setView(view === "days" ? "months" : view === "months" ? "years" : "days"); }}
            >
              {view === "years"
                ? `${yearStart} – ${yearStart + 11}`
                : view === "months" ? focusYmd.y : `${MONTHS_LONG[focusYmd.m - 1]} ${focusYmd.y}`}
            </button>
            <button
              type="button"
              className={styles.nav}
              aria-label={view === "years" ? "Later years" : view === "months" ? "Next year" : "Next month"}
              onClick={() => {
                if (view === "years") setYearPage((p) => p + 1);
                else setFocusIso(addMonths(focusIso, view === "months" ? 12 : 1));
              }}
            >
              <ChevronRight aria-hidden />
            </button>
          </div>

          {view === "days" ? (
            <div ref={gridRef} role="grid" aria-label={`${MONTHS_LONG[focusYmd.m - 1]} ${focusYmd.y}`} className={styles.grid} onKeyDown={onGridKey}>
              <div role="row" className={styles.row}>
                {WEEKDAYS.map((day) => (
                  <span key={day} role="columnheader" className={styles.weekday}>{day}</span>
                ))}
              </div>
              {[0, 1, 2, 3, 4, 5].map((week) => (
                <div role="row" key={week} className={styles.row}>
                  {cells.slice(week * 7, week * 7 + 7).map((cell) => {
                    const off = isOutOfRange(cell.iso, minOk, maxOk);
                    const selected = cell.iso === current;
                    return (
                      <button
                        key={cell.iso}
                        type="button"
                        role="gridcell"
                        data-iso={cell.iso}
                        tabIndex={cell.iso === focusIso ? 0 : -1}
                        aria-selected={selected}
                        aria-disabled={off || undefined}
                        aria-current={cell.iso === today ? "date" : undefined}
                        aria-label={formatDisplay(cell.iso)}
                        className={styles.day}
                        data-out={!cell.inMonth || undefined}
                        data-disabled={off || undefined}
                        data-today={cell.iso === today || undefined}
                        data-selected={selected || undefined}
                        onClick={() => { setFocusIso(cell.iso); choose(cell.iso); }}
                      >
                        {cell.day}
                      </button>
                    );
                  })}
                </div>
              ))}
            </div>
          ) : (
            <div className={styles.pickGrid} role="listbox" aria-label={view === "months" ? "Month" : "Year"}>
              {view === "months"
                ? MONTHS.map((label, index) => (
                    <button
                      key={label}
                      type="button"
                      role="option"
                      aria-selected={index + 1 === focusYmd.m}
                      data-current={index + 1 === focusYmd.m}
                      className={styles.pick}
                      onClick={() => setMonth(focusYmd.y, index + 1)}
                    >
                      {label}
                    </button>
                  ))
                : Array.from({ length: 12 }, (_, i) => yearStart + i).map((year) => (
                    <button
                      key={year}
                      type="button"
                      role="option"
                      aria-selected={year === focusYmd.y}
                      data-current={year === focusYmd.y}
                      className={styles.pick}
                      onClick={() => { setFocusIso(clampToRange(`${year}-${String(focusYmd.m).padStart(2, "0")}-${String(Math.min(focusYmd.d, 28)).padStart(2, "0")}`, minOk, maxOk)); setView("months"); }}
                    >
                      {year}
                    </button>
                  ))}
            </div>
          )}

          <div className={styles.footer}>
            <button type="button" className={styles.link} onClick={() => { commit(""); close(true); }}>
              Clear
            </button>
            <button
              type="button"
              className={styles.link}
              disabled={isOutOfRange(today, minOk, maxOk)}
              onClick={() => choose(today)}
            >
              Today
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
