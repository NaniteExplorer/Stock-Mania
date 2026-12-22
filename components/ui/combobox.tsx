"use client";

import * as React from "react";
import { Input } from "./input";
import { filterOptions, freeTextOffer, moveActive, type ComboOption } from "./combobox-model";
import styles from "./combobox.module.css";

export type ComboboxOption = ComboOption & { readonly leading?: React.ReactNode };

type Props = Omit<React.ComponentProps<"input">, "value" | "defaultValue" | "onChange"> & {
  name: string;
  options: readonly ComboboxOption[];
  defaultValue?: string;
  /** Allow a value that is not in the list ("Use '<typed>'"). Default true. */
  allowFreeText?: boolean;
  onValueChange?: (value: string) => void;
  emptyText?: string;
};

/**
 * Searchable single-value combobox (WAI-ARIA 1.2 combobox + listbox). The input
 * itself is the submitted field, so it works in a plain server-action form.
 * Keys: ↓/↑ move, Enter picks, Escape closes, Tab leaves.
 */
export function Combobox({ name, options, defaultValue = "", allowFreeText = true, onValueChange, emptyText = "No matches", id, ...rest }: Props) {
  const autoId = React.useId();
  const listId = `${autoId}-list`;
  const [value, setValue] = React.useState(defaultValue);
  const [open, setOpen] = React.useState(false);
  const [active, setActive] = React.useState(-1);
  const shown = filterOptions(options, value);
  const free = freeTextOffer(options, value, allowFreeText);
  const rows: { key: string; label: React.ReactNode; pick: string; free?: boolean }[] = [
    ...shown.map((o) => ({ key: o.value, label: <>{o.leading}<span>{o.label}</span></>, pick: o.label })),
    ...(free ? [{ key: "__free", label: <>Use “{free}”</>, pick: free, free: true }] : []),
  ];
  const choose = (v: string) => { setValue(v); onValueChange?.(v); setOpen(false); setActive(-1); };
  return <div className={styles.root}>
    <Input
      {...rest}
      id={id}
      name={name}
      value={value}
      autoComplete="off"
      role="combobox"
      aria-expanded={open}
      aria-controls={listId}
      aria-autocomplete="list"
      aria-activedescendant={open && active >= 0 ? `${listId}opt${active}` : undefined}
      onChange={(e) => { setValue(e.target.value); onValueChange?.(e.target.value); setOpen(true); setActive(-1); }}
      onFocus={() => setOpen(true)}
      onBlur={() => setTimeout(() => setOpen(false), 120)}
      onKeyDown={(e) => {
        if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setOpen(true); setActive((a) => moveActive(a, e.key === "ArrowDown" ? "down" : "up", rows.length)); }
        else if (e.key === "Enter" && open && active >= 0 && rows[active]) { e.preventDefault(); choose(rows[active].pick); }
        else if (e.key === "Escape" && open) { e.preventDefault(); setOpen(false); }
      }}
    />
    {open && <ul id={listId} role="listbox" className={styles.list}>
      {rows.length === 0 && <li className={styles.empty} role="presentation">{emptyText}</li>}
      {rows.map((r, i) => <li key={r.key} id={`${listId}opt${i}`} role="option" aria-selected={r.pick === value}
        data-active={i === active || undefined} className={`${styles.option} ${r.free ? styles.free : ""}`}
        onMouseDown={(e) => { e.preventDefault(); choose(r.pick); }} onMouseEnter={() => setActive(i)}>{r.label}</li>)}
    </ul>}
  </div>;
}
