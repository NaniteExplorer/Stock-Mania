/** Tabs of the Earnings hub, in order. Overview is the hub's reason to exist (D-EH2). */
export const EARNINGS_TABS = [
  { href: "/earnings", label: "Overview" },
  { href: "/earnings/career", label: "Career" },
  { href: "/earnings/journal", label: "Journal" },
  { href: "/earnings/income", label: "Income" },
] as const;

/** The tab lit for `pathname`: the longest whole-segment match, Overview only on `/earnings` itself. */
export function activeEarningsTab(pathname: string): string {
  const sub = EARNINGS_TABS.slice(1).find((t) => pathname === t.href || pathname.startsWith(`${t.href}/`));
  return sub ? sub.href : "/earnings";
}
