"use client";

/**
 * Public symbol search — WAI-ARIA combobox (list autocomplete).
 * Debounced GET /api/public/market/search; ↑/↓ move, Enter opens, Escape closes/clears.
 * Plan: _architecture/requirements/public-stock-explorer.md. No session, no user data.
 */

import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";
import x from "./explorer.module.css";
import { marketHref } from "./quotes";

interface Result {
  symbol: string;
  name: string;
  exchange: string | null;
  type: string | null;
  currency: string | null;
}

const DEBOUNCE_MS = 250;

export default function SymbolSearch({ variant = "inline", label = "Search stocks, indices and ETFs" }: { variant?: "header" | "inline"; label?: string }) {
  const router = useRouter();
  const base = useId();
  const listId = `${base}-list`;
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Result[]>([]);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const q = query.trim();
    if (q.length === 0) return;
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      setStatus("loading");
      try {
        const res = await fetch(`/api/public/market/search?q=${encodeURIComponent(q)}`, { signal: ctrl.signal });
        if (res.status === 400) {
          setResults([]);
          setStatus("ready");
          return;
        }
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as { results?: Result[] };
        setResults(Array.isArray(body.results) ? body.results : []);
        setActive(-1);
        setStatus("ready");
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
        setResults([]);
        setStatus("error");
      }
    }, DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [query]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (wrap.current && !wrap.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  const go = (r: Result) => {
    setOpen(false);
    setQuery("");
    setResults([]);
    setStatus("idle");
    router.push(marketHref(r.symbol));
  };

  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      if (results.length) setActive((i) => (i + 1) % results.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setOpen(true);
      if (results.length) setActive((i) => (i <= 0 ? results.length - 1 : i - 1));
    } else if (e.key === "Enter") {
      const pick = results[active] ?? (results.length === 1 ? results[0] : undefined);
      if (pick) {
        e.preventDefault();
        go(pick);
      }
    } else if (e.key === "Escape") {
      if (open) setOpen(false);
      else setQuery("");
      setActive(-1);
    }
  };

  const hasQuery = query.trim().length > 0;
  const showList = open && hasQuery;
  const activeId = showList && active >= 0 && results[active] ? `${base}-opt-${active}` : undefined;

  return (
    <div ref={wrap} className={variant === "header" ? x.searchHeader : x.search}>
      <label htmlFor={`${base}-input`} className={x.srOnly}>
        {label}
      </label>
      <Search size={16} aria-hidden className={x.searchIcon} />
      <input
        id={`${base}-input`}
        type="text"
        role="combobox"
        aria-expanded={showList}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={activeId}
        autoComplete="off"
        spellCheck={false}
        maxLength={40}
        placeholder={variant === "header" ? "Search symbol" : "Search any stock — RELIANCE, AAPL, NIFTY…"}
        className={x.searchInput}
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
          setActive(-1);
          if (!e.target.value.trim()) {
            setResults([]);
            setStatus("idle");
          }
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={onKey}
      />
      <ul id={listId} role="listbox" aria-label="Matching symbols" className={x.listbox} hidden={!showList}>
        {showList && status === "loading" && results.length === 0 && (
          <li className={x.optNote} role="presentation">
            Searching…
          </li>
        )}
        {showList && status === "error" && (
          <li className={x.optNote} role="presentation">
            Search unavailable right now.
          </li>
        )}
        {showList && status === "ready" && results.length === 0 && (
          <li className={x.optNote} role="presentation">
            No matching symbols.
          </li>
        )}
        {showList &&
          results.map((r, i) => (
            <li
              key={r.symbol}
              id={`${base}-opt-${i}`}
              role="option"
              aria-selected={i === active}
              className={i === active ? x.optOn : x.opt}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => go(r)}
              onMouseEnter={() => setActive(i)}
            >
              <span className={x.optSym}>{r.symbol}</span>
              <span className={x.optName}>{r.name}</span>
              <span className={x.optMeta}>{[r.exchange, r.type].filter(Boolean).join(" · ")}</span>
            </li>
          ))}
      </ul>
      <span className={x.srOnly} aria-live="polite">
        {showList && status === "ready" ? `${results.length} result${results.length === 1 ? "" : "s"}` : ""}
      </span>
    </div>
  );
}
