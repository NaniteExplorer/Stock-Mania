"use client";

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { Search, X } from "lucide-react";
import styles from "@/ui/accounts/accounts.module.css";
import { PopSelect } from "./pop-select";

export interface AccountFilters {
  q?: string;
  kind?: string;
  status?: string;
  sort?: string;
}

const STATUS = [
  { value: "open", label: "Active" },
  { value: "closed", label: "Closed" },
  { value: "", label: "All" },
] as const;

const SORTS = [
  { value: "", label: "Your order" },
  { value: "balance", label: "Largest balance" },
  { value: "name", label: "Name A–Z" },
  { value: "postings", label: "Most active" },
] as const;

/**
 * Search, status and sort for the accounts list.
 *
 * Writes the same `q` / `status` / `kind` / `sort` search params the page has
 * always read, so filtering still happens on the server and old links still
 * work. Clear appears only when something is set.
 */
export function AccountsToolbar({
  filters,
  kinds,
}: {
  filters: AccountFilters;
  kinds: readonly { value: string; label: string }[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [query, setQuery] = React.useState(filters.q ?? "");

  const go = (patch: Partial<AccountFilters>) => {
    const next = { ...filters, ...patch };
    const params = new URLSearchParams();
    for (const key of ["q", "status", "kind", "sort"] as const) {
      const value = (next[key] ?? "").trim();
      if (value) params.set(key, value);
    }
    const search = params.toString();
    router.replace(search ? `${pathname}?${search}` : pathname, { scroll: false });
  };

  const active = Boolean((filters.q ?? "").trim() || filters.kind || filters.status || filters.sort);

  return (
    <div className={styles.toolbar} role="search">
      <form
        className={styles.search}
        onSubmit={(event) => {
          event.preventDefault();
          go({ q: query });
        }}
      >
        <Search aria-hidden size={16} />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onBlur={() => {
            if (query.trim() !== (filters.q ?? "").trim()) go({ q: query });
          }}
          placeholder="Search name or bank"
          aria-label="Search accounts by name or bank"
        />
      </form>

      <div className={styles.seg} role="group" aria-label="Status">
        {STATUS.map((option) => (
          <button
            key={option.label}
            type="button"
            aria-pressed={(filters.status ?? "") === option.value}
            onClick={() => go({ status: option.value })}
          >
            {option.label}
          </button>
        ))}
      </div>

      <PopSelect
        label="Kind"
        options={kinds}
        value={filters.kind ?? ""}
        onChange={(value) => go({ kind: value })}
      />

      <PopSelect
        label="Sort"
        prefix="Sort:"
        options={SORTS}
        value={filters.sort ?? ""}
        onChange={(value) => go({ sort: value })}
      />

      {active && (
        <button
          type="button"
          className={styles.linkBtn}
          onClick={() => {
            setQuery("");
            router.replace(pathname, { scroll: false });
          }}
        >
          <X aria-hidden size={14} />
          Clear
        </button>
      )}
    </div>
  );
}
