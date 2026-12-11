"use client";

import * as React from "react";
import { Check, ChevronDown } from "lucide-react";
import styles from "@/ui/accounts/accounts.module.css";

export type PopOption = { value: string; label: string };

/**
 * Square, dark listbox used on the Accounts page instead of a native
 * `<select>` (whose open list is drawn by the OS and cannot be styled).
 * The list renders inline (no portal), so it also works inside the modal
 * `<dialog>` sheet, which sits in the browser's top layer.
 * Keyboard: Enter/Space/ArrowDown opens; arrows move; Enter selects; Esc closes.
 * When `name` is given, a hidden input carries the value in form posts.
 */
export function PopSelect({
  options,
  value,
  onChange,
  name,
  label,
  prefix,
  id,
  className,
}: {
  options: readonly PopOption[];
  value: string;
  onChange: (value: string) => void;
  name?: string;
  label: string;
  prefix?: string;
  id?: string;
  className?: string;
}) {
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(0);
  const rootRef = React.useRef<HTMLDivElement>(null);
  const buttonRef = React.useRef<HTMLButtonElement>(null);
  const listId = React.useId();
  const selectedIndex = Math.max(
    0,
    options.findIndex((option) => option.value === value),
  );
  const selected = options[selectedIndex];

  React.useEffect(() => {
    if (!open) return;
    const onDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  const openList = () => {
    setActive(selectedIndex);
    setOpen(true);
  };
  const choose = (index: number) => {
    const option = options[index];
    if (option) onChange(option.value);
    setOpen(false);
    buttonRef.current?.focus();
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (!open) {
      if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) {
        event.preventDefault();
        openList();
      }
      return;
    }
    if (event.key === "Escape") {
      // Keep Esc from also closing the surrounding dialog.
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => Math.min(options.length - 1, index + 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(0, index - 1));
    } else if (event.key === "Home") {
      event.preventDefault();
      setActive(0);
    } else if (event.key === "End") {
      event.preventDefault();
      setActive(options.length - 1);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      choose(active);
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  };

  return (
    <div ref={rootRef} className={`${styles.popSelect} ${className ?? ""}`}>
      {name ? <input type="hidden" name={name} value={value} /> : null}
      <button
        ref={buttonRef}
        id={id}
        type="button"
        className={styles.popTrigger}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={`${label}: ${selected?.label ?? ""}`}
        aria-activedescendant={open ? `${listId}-${active}` : undefined}
        onClick={() => (open ? setOpen(false) : openList())}
        onKeyDown={onKeyDown}
      >
        <span className={styles.popValue}>
          {prefix ? <span className={styles.popPrefix}>{prefix}</span> : null}
          {selected?.label}
        </span>
        <ChevronDown className={styles.popChevron} aria-hidden data-open={open} />
      </button>
      {open ? (
        <ul id={listId} role="listbox" aria-label={label} className={styles.popList}>
          {options.map((option, index) => (
            <li
              key={option.value || "_all"}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === selectedIndex}
              data-active={index === active}
              className={styles.popOption}
              onPointerEnter={() => setActive(index)}
              onPointerDown={(event) => event.preventDefault()}
              onClick={() => choose(index)}
            >
              <span>{option.label}</span>
              {index === selectedIndex ? (
                <Check className={styles.popCheck} aria-hidden />
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
