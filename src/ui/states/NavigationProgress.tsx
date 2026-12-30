"use client";

import * as React from "react";
import { usePathname, useSearchParams } from "next/navigation";
import styles from "./states.module.css";

/** Show delay: fast pages never flash the bar (Loading states board, 120ms rule). */
const SHOW_AFTER_MS = 120;
/** A navigation that never settles must not leave the bar stuck on screen. */
const GIVE_UP_AFTER_MS = 15000;

type Phase = "idle" | "waiting" | "running" | "done";

/**
 * Lime top bar for every in-app page change: sidebar, mobile nav, dashboard icon,
 * links and GET filter forms. It starts on the click (before the server answers)
 * and finishes when the URL actually changes.
 */
class NavigationIntent {
  /** True when a click on this anchor will be a client navigation to another URL. */
  static fromClick(event: MouseEvent): boolean {
    if (event.defaultPrevented || event.button !== 0) return false;
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return false;
    const anchor = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
    if (!anchor || anchor.hasAttribute("download")) return false;
    if (anchor.target && anchor.target !== "_self") return false;
    return NavigationIntent.isOtherInternalUrl(anchor.href);
  }

  /** True when a GET form submit will navigate in-app to a different URL. */
  static fromSubmit(event: SubmitEvent): boolean {
    const form = event.target as HTMLFormElement | null;
    if (!form || event.defaultPrevented) return false;
    const submitter = event.submitter as HTMLButtonElement | HTMLInputElement | null;
    const method = (submitter?.getAttribute("formmethod") ?? form.getAttribute("method") ?? "get").toLowerCase();
    if (method !== "get") return false;
    const action = submitter?.getAttribute("formaction") || form.getAttribute("action") || window.location.href;
    try {
      const target = new URL(action, window.location.href);
      const params = new URLSearchParams();
      new FormData(form, submitter ?? undefined).forEach((value, name) => {
        if (typeof value === "string") params.append(name, value);
      });
      target.search = params.toString();
      return NavigationIntent.isOtherInternalUrl(target.href);
    } catch {
      return false;
    }
  }

  private static isInternal(href: string): boolean {
    try {
      return new URL(href, window.location.href).origin === window.location.origin;
    } catch {
      return false;
    }
  }

  private static isOtherInternalUrl(href: string): boolean {
    if (!NavigationIntent.isInternal(href)) return false;
    const next = new URL(href, window.location.href);
    const here = new URL(window.location.href);
    return next.pathname + next.search !== here.pathname + here.search;
  }
}

function ProgressBar() {
  const pathname = usePathname();
  const search = useSearchParams();
  const [phase, setPhase] = React.useState<Phase>("idle");
  const timers = React.useRef<number[]>([]);

  const clear = React.useCallback(() => {
    timers.current.forEach((id) => window.clearTimeout(id));
    timers.current = [];
  }, []);

  const start = React.useCallback(() => {
    clear();
    setPhase("waiting");
    document.documentElement.dataset.navPending = "true";
    timers.current.push(window.setTimeout(() => setPhase("running"), SHOW_AFTER_MS));
    timers.current.push(window.setTimeout(() => {
      setPhase("idle");
      delete document.documentElement.dataset.navPending;
    }, GIVE_UP_AFTER_MS));
  }, [clear]);

  React.useEffect(() => {
    const onClick = (event: MouseEvent) => { if (NavigationIntent.fromClick(event)) start(); };
    const onSubmit = (event: SubmitEvent) => { if (NavigationIntent.fromSubmit(event)) start(); };
    document.addEventListener("click", onClick);
    document.addEventListener("submit", onSubmit);
    return () => {
      document.removeEventListener("click", onClick);
      document.removeEventListener("submit", onSubmit);
      clear();
    };
  }, [start, clear]);

  // The URL changed: the new page is in. Adjust state during render (React's
  // "storing information from previous renders" pattern), not in an effect.
  const key = `${pathname}?${search.toString()}`;
  const [seenKey, setSeenKey] = React.useState(key);
  if (seenKey !== key) {
    setSeenKey(key);
    setPhase((current) => (current === "running" ? "done" : "idle"));
  }

  React.useEffect(() => {
    clear();
    delete document.documentElement.dataset.navPending;
    const id = window.setTimeout(() => setPhase((p) => (p === "done" ? "idle" : p)), 320);
    return () => window.clearTimeout(id);
  }, [key, clear]);

  return (
    <div
      className={styles.navProgress}
      data-phase={phase}
      role="progressbar"
      aria-label="Loading page"
      aria-hidden={phase === "idle" || phase === "waiting"}
    />
  );
}

/** Mount once in the app shell. Suspense is required by useSearchParams. */
export function NavigationProgress() {
  return (
    <React.Suspense fallback={null}>
      <ProgressBar />
    </React.Suspense>
  );
}
