"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Activity, BriefcaseBusiness, CalendarClock, Globe, GitCompareArrows, LayoutDashboard, PlusCircle, Radar, RadioTower, ReceiptIndianRupee } from "lucide-react";
import { cn } from "@/lib/utils";

const ITEMS = [
  { href: "/investments", label: "Overview", icon: LayoutDashboard, exact: true },
  { href: "/investments/analysis", label: "Analytics", icon: Radar },
  { href: "/investments/compare", label: "Compare", icon: GitCompareArrows },
  { href: "/investments/history", label: "Realised gains", icon: ReceiptIndianRupee },
  { href: "/investments/global", label: "Global", icon: Globe },
  { href: "/investments/holdings", label: "Holdings", icon: BriefcaseBusiness },
  { href: "/investments/schedules", label: "Schedules", icon: CalendarClock },
  { href: "/investments/tracker", label: "Market tracker", icon: RadioTower },
  { href: "/investments/activity", label: "Activity", icon: Activity },
  { href: "/investments/new", label: "Add", icon: PlusCircle },
] as const;

/** Developer-facing surfaces sit after the tabs, not among them. */
const ADVANCED = { href: "/investments/data", label: "Advanced" } as const;

export default function InvestmentNav() {
  const pathname = usePathname();

  return (
    <nav aria-label="Investment workspace" className="flex gap-2 overflow-x-auto pb-1">
      {ITEMS.map((item) => {
        const active = "exact" in item ? pathname === item.href : pathname.startsWith(item.href);
        const Icon = item.icon;
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "focus-brand inline-flex h-10 shrink-0 items-center gap-2 border px-3 text-sm transition-colors",
              active
                ? "border-brand-500 bg-brand-500/10 text-(--fg)"
                : "border-(--border) text-(--fg-secondary) hover:border-(--border-control) hover:text-(--fg)",
            )}
          >
            <Icon className="h-4 w-4" aria-hidden />
            {item.label}
          </Link>
        );
      })}
      <Link
        href={ADVANCED.href}
        aria-current={pathname.startsWith(ADVANCED.href) ? "page" : undefined}
        className="focus-brand ml-auto inline-flex h-10 shrink-0 items-center px-2 text-xs text-(--fg-muted) hover:text-(--fg)"
      >
        {ADVANCED.label}
      </Link>
    </nav>
  );
}
