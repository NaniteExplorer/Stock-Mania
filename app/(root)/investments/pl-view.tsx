"use client";

import * as React from "react";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { PL_LABELS } from "@/domain/pl-labels";

export type PlView = "net" | "gross";

const STORAGE_KEY = "kosh.plView";
const PlViewContext = React.createContext<PlView>("net");

/**
 * The holdings table's `NET | GROSS` switch (avg-buy-price-incl-excl-tax.md AC18).
 * Default Net; the choice persists in localStorage. Both figures arrive server-rendered
 * as children of `NetOnly` / `GrossOnly` — this only chooses which one shows, so the
 * toggle never changes a number.
 */
export function PlViewSwitch({ children, caption }: { children: React.ReactNode; caption?: string }) {
  const [view, setView] = React.useState<PlView>("net");
  React.useEffect(() => {
    const stored = window.localStorage.getItem(STORAGE_KEY);
    // A one-time read of a stored preference after hydration; nothing to subscribe to.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (stored === "gross" || stored === "net") setView(stored);
  }, []);
  const choose = (next: string) => {
    const value: PlView = next === "gross" ? "gross" : "net";
    setView(value);
    window.localStorage.setItem(STORAGE_KEY, value);
  };
  return (
    <PlViewContext.Provider value={view}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl
          mode="radio"
          size="sm"
          aria-label="Show cost and gain after charges (Net) or before charges (Gross)"
          options={[
            { value: "net", label: PL_LABELS.netShort.toUpperCase() },
            { value: "gross", label: PL_LABELS.grossShort.toUpperCase() },
          ]}
          value={view}
          onValueChange={choose}
        />
        {caption && (
          <span className="text-xs text-(--fg-muted)">
            {view === "net" ? PL_LABELS.netPl : PL_LABELS.grossPl}
            {caption}
          </span>
        )}
      </div>
      {children}
    </PlViewContext.Provider>
  );
}

/** Rendered only in the Net view. */
export function NetOnly({ children }: { children: React.ReactNode }) {
  return React.useContext(PlViewContext) === "net" ? <>{children}</> : null;
}

/** Rendered only in the Gross view. */
export function GrossOnly({ children }: { children: React.ReactNode }) {
  return React.useContext(PlViewContext) === "gross" ? <>{children}</> : null;
}
