"use client";

import { usePathname } from "next/navigation";
import { FilterLinks } from "@/components/ui/filter-links";
import { EARNINGS_TABS, activeEarningsTab } from "./earnings-tabs-model";

/** The hub's URL-addressable tabs (earnings-hub.md D-EH1). Each tab is a real route, so Back, reload and sharing work. */
export function EarningsTabs() {
  const active = activeEarningsTab(usePathname() ?? "/earnings");
  return <FilterLinks label="Earnings sections" options={EARNINGS_TABS.map((t) => ({ href: t.href, label: t.label, current: t.href === active }))} />;
}
