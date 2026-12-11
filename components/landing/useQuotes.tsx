"use client";

/**
 * One poll of GET /api/public/quotes shared by every market block on `/`.
 * Polls every 60 s, pauses while the tab is hidden, refetches on return.
 * A failed poll keeps the last good payload (blocks mark it stale by asOf);
 * with no payload at all the blocks render "unavailable", never zeros.
 */

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { PublicQuotes } from "./quotes";

export const QUOTES_URL = "/api/public/quotes";
export const POLL_MS = 60_000;

export interface QuotesState {
  data: PublicQuotes | null;
  status: "loading" | "ready" | "error";
  /** True when the latest poll failed but older data is still shown. */
  refreshFailed: boolean;
}

const INITIAL: QuotesState = { data: null, status: "loading", refreshFailed: false };

function isPublicQuotes(v: unknown): v is PublicQuotes {
  if (!v || typeof v !== "object") return false;
  const o = v as Record<string, unknown>;
  const stocks = o.stocks as Record<string, unknown> | undefined;
  return (
    Array.isArray(o.indices) &&
    Array.isArray(o.sectors) &&
    Array.isArray(o.commodities) &&
    !!stocks &&
    Array.isArray(stocks.IN) &&
    Array.isArray(stocks.US)
  );
}

export function useQuotes(): QuotesState {
  const [state, setState] = useState<QuotesState>(INITIAL);
  const inFlight = useRef<AbortController | null>(null);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;

    const load = async () => {
      inFlight.current?.abort();
      const ctrl = new AbortController();
      inFlight.current = ctrl;
      try {
        const res = await fetch(QUOTES_URL, { signal: ctrl.signal, cache: "no-store" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json: unknown = await res.json();
        if (!isPublicQuotes(json)) throw new Error("Unexpected payload");
        if (!disposed) setState({ data: json, status: "ready", refreshFailed: false });
      } catch (err) {
        if (disposed || (err instanceof DOMException && err.name === "AbortError")) return;
        setState((prev) =>
          prev.data ? { ...prev, refreshFailed: true } : { data: null, status: "error", refreshFailed: true },
        );
      }
    };

    const schedule = () => {
      clearTimeout(timer);
      if (document.visibilityState === "hidden") return;
      timer = setTimeout(async () => {
        await load();
        if (!disposed) schedule();
      }, POLL_MS);
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void load().then(() => !disposed && schedule());
      } else {
        clearTimeout(timer);
      }
    };

    void load().then(() => !disposed && schedule());
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      disposed = true;
      clearTimeout(timer);
      inFlight.current?.abort();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return state;
}

const QuotesContext = createContext<QuotesState>(INITIAL);

export function QuotesProvider({ children }: { children: ReactNode }) {
  const state = useQuotes();
  return <QuotesContext.Provider value={state}>{children}</QuotesContext.Provider>;
}

export function useQuotesContext(): QuotesState {
  return useContext(QuotesContext);
}

/**
 * Returns "up" | "down" for a short moment after a real price change, else null.
 * Used for a subtle colour flash; CSS disables it under prefers-reduced-motion.
 */
export function usePriceFlash(price: number | null): "up" | "down" | null {
  const prev = useRef<number | null>(price);
  const [flash, setFlash] = useState<"up" | "down" | null>(null);
  useEffect(() => {
    const before = prev.current;
    prev.current = price;
    if (before == null || price == null || before === price) return;
    setFlash(price > before ? "up" : "down");
    const t = setTimeout(() => setFlash(null), 700);
    return () => clearTimeout(t);
  }, [price]);
  return flash;
}
