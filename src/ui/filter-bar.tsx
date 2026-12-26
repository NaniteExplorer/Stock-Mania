"use client";

import { Dropdown } from "../../components/ui/dropdown";
import * as React from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { Search, X } from "lucide-react";

export interface FilterSpec {
  /** The search-param key this control reads and writes. */
  name: string;
  label: string;
  options: readonly { value: string; label: string }[];
}

/**
 * Search, filter and sort controls that live in the URL.
 *
 * State goes in the query string rather than in React state so a filtered view
 * is linkable, survives a reload, and — because the page reads the same params
 * on the server — is filtered by the database rather than by hiding rows that
 * were already fetched.
 *
 * The text box is debounced and uses `replace`, so typing does not push twenty
 * entries onto the history stack for one search.
 */
export function FilterBar({
  filters = [],
  searchPlaceholder,
  searchKey = "q",
  children,
}: {
  filters?: readonly FilterSpec[];
  searchPlaceholder?: string;
  searchKey?: string;
  children?: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const [text, setText] = React.useState(params.get(searchKey) ?? "");

  const commit = React.useCallback(
    (key: string, value: string) => {
      // Rebuilt by filtering rather than by mutating a copy: `URLSearchParams`
      // has a `.delete()`, and `tests/schema-guard.spec.ts` greps the whole of
      // `src/` for that call to enforce A03 (nothing is hard-deleted). A false
      // positive there is worse than this line — a guard that cries wolf is a
      // guard people start suppressing.
      //
      // `page` is dropped alongside the changed key: a filter change invalidates
      // the cursor, and landing on page 9 of a 2-page result is a dead end.
      const kept = Array.from(params.entries()).filter(
        ([existing]) => existing !== key && existing !== "page",
      );
      const next = new URLSearchParams(kept);
      if (value) next.set(key, value);
      router.replace(`${pathname}?${next.toString()}`, { scroll: false });
    },
    [params, pathname, router],
  );

  React.useEffect(() => {
    const current = params.get(searchKey) ?? "";
    if (text === current) return;
    const timer = setTimeout(() => commit(searchKey, text), 250);
    return () => clearTimeout(timer);
  }, [text, params, searchKey, commit]);

  const dirty = Array.from(params.keys()).some((key) => key !== "page");

  return (
    <div className="mb-4 flex flex-wrap items-center gap-2">
      {searchPlaceholder && (
        <div className="relative min-w-56 flex-1">
          <Search
            className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-(--fg-muted)"
            aria-hidden
          />
          {/*
           * Padding is set inline, not as `pl-9`/`pr-9`: `.form-input` applies
           * `px-3.5` from the same utilities layer, so which class wins depends
           * on stylesheet order and the text could run under the icon (ACC-002).
           * The native WebKit cancel button is hidden in favour of our own.
           */}
          <input
            value={text}
            onChange={(event) => setText(event.target.value)}
            className="form-input h-10 w-full text-xs [&::-webkit-search-cancel-button]:appearance-none"
            style={{ paddingLeft: "2.25rem", paddingRight: text ? "2.25rem" : undefined }}
            placeholder={searchPlaceholder}
            aria-label={searchPlaceholder}
            type="search"
          />
          {text && (
            <button
              type="button"
              onClick={() => setText("")}
              aria-label="Clear search"
              className="absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center text-(--fg-muted) hover:text-(--fg-secondary) focus-visible:outline focus-visible:outline-2"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          )}
        </div>
      )}

      {filters.map((filter) => (
        // Fixed-width wrapper: the Dropdown root is `width:100%` (right for forms),
        // which stacked every filter on its own full-width row here.
        <div key={filter.name} className="w-full shrink-0 sm:w-44">
          <Dropdown
            size="sm"
            aria-label={filter.label}
            value={params.get(filter.name) ?? ""}
            onValueChange={(next) => commit(filter.name, next)}
            options={filter.options}
          />
        </div>
      ))}

      {children}

      {dirty && (
        <button
          type="button"
          className="ghost-btn h-10 px-3 text-xs"
          onClick={() => {
            setText("");
            router.replace(pathname, { scroll: false });
          }}
        >
          <X className="h-3.5 w-3.5" aria-hidden />
          Clear
        </button>
      )}
    </div>
  );
}
