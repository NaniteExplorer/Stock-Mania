"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { NAV_GROUPS, activeNavHref } from "@/ui/nav";
import { BrandMark } from "@/components/Logo";
import type { DebtHeaderFigures } from "@/ui/debt-header";
import { ArrowUpRight, ArrowDownRight, PencilLine } from "lucide-react";

export interface SidebarSummary {
  netWorth: string;
  changeLabel: string;
  positive: boolean;
}

const Sidebar = ({ summary, debt }: { summary?: SidebarSummary; debt?: DebtHeaderFigures | null }) => {
  const pathname = usePathname();
  const active = activeNavHref(pathname ?? "");

  return (
    <aside className="sticky top-0 hidden h-screen w-[272px] shrink-0 flex-col border-r border-gray-600 bg-sidebar/95 px-3 py-5 backdrop-blur-xl lg:flex">
      <Link href="/dashboard" className="px-1">
        <BrandMark logoClassName="h-10 w-10" subtitle="Wealth OS" />
      </Link>

      {summary && (
        <Link
          href="/dashboard"
          className="mt-5 block rounded-2xl border border-gray-600 bg-gray-700/50 p-4 transition-colors hover:border-brand-500/40"
        >
          <p className="text-[11px] font-medium uppercase tracking-wide text-gray-500">
            Net worth
          </p>
          <p className="mt-1 text-xl font-bold tracking-tight text-gray-100 tnum">
            {summary.netWorth}
          </p>
          <p
            className={`mt-1 inline-flex items-center gap-1 text-xs font-semibold ${
              summary.positive ? "text-green-500" : "text-red-500"
            }`}
          >
            {summary.positive ? (
              <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
            ) : (
              <ArrowDownRight className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            {summary.changeLabel}
          </p>
        </Link>
      )}

      <nav aria-label="Main" className="mt-2 flex-1 overflow-y-auto scrollbar-hide">
        {NAV_GROUPS.map((group) => (
          <div key={group.label}>
            <p className="side-group-label">{group.label}</p>
            {group.label === "Debt" && debt && (
              <p className="-mt-1 mb-1 px-3 text-[11px] text-gray-500" data-testid="debt-group-figures">
                Total outstanding <span className="font-semibold text-gray-300 tnum">{debt.totalOutstanding}</span>
                {debt.blendedRate !== null && (
                  <>
                    <br />
                    Blended rate <span className="font-semibold text-gray-300 tnum">{debt.blendedRate}</span> · loans only
                  </>
                )}
                {debt.monthlyOutgo !== null && (
                  <>
                    <br />
                    Monthly outgo <span className="font-semibold text-gray-300 tnum">{debt.monthlyOutgo}</span>
                    {debt.outgoLoansOnly && " · loans only"}
                  </>
                )}
              </p>
            )}
            <ul className="flex flex-col gap-0.5">
              {group.items.map(({ href, label, icon: Icon }) => (
                <li key={href}>
                  <Link
                    href={href}
                    aria-current={active === href ? "page" : undefined}
                    className={`side-link ${active === href ? "side-link-active" : ""}`}
                  >
                    <Icon className="h-[18px] w-[18px]" aria-hidden="true" />
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>

      <div className="mt-3 rounded-xl border border-gray-600 bg-gray-700/40 p-3">
        <p className="flex items-center gap-2 text-xs font-semibold text-gray-300">
          <PencilLine className="h-3.5 w-3.5 text-green-500" aria-hidden="true" /> Manual mode
        </p>
        <p className="mt-1 text-[11px] leading-4 text-gray-500">
          Your entries change only when you edit them or request a price refresh.
        </p>
      </div>
    </aside>
  );
};

export default Sidebar;
