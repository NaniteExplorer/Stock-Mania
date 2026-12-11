"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { NAV_GROUPS, activeNavHref } from "@/ui/nav";
import { BrandMark } from "@/components/Logo";
import type { DebtHeaderFigures } from "@/ui/debt-header";
import { ArrowUpRight, ArrowDownRight, ArrowLeft } from "lucide-react";
import styles from "@/ui/shell/shell.module.css";

export interface SidebarSummary {
  netWorth: string;
  changeLabel: string;
  positive: boolean;
}

const Sidebar = ({ summary, debt }: { summary?: SidebarSummary; debt?: DebtHeaderFigures | null }) => {
  const pathname = usePathname();
  const active = activeNavHref(pathname ?? "");

  return (
    <aside className={styles.sidebar}>
      <Link href="/" className={styles.sidebarBrand} aria-label="stockMania home">
        <BrandMark variant="pop" subtitle="Wealth OS" />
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

      <nav aria-label="Main" className={styles.nav}>
        {NAV_GROUPS.map((group) => (
          <div key={group.label} className={styles.group}>
            <p className={styles.groupLabel}>{group.label}</p>
            {group.label === "Debt" && debt && (
              <p className={styles.groupFigures} data-testid="debt-group-figures">
                Total outstanding <span className={styles.figure}>{debt.totalOutstanding}</span>
                {debt.blendedRate !== null && (
                  <>
                    <br />
                    Blended rate <span className={styles.figure}>{debt.blendedRate}</span> · loans only
                  </>
                )}
                {debt.monthlyOutgo !== null && (
                  <>
                    <br />
                    Monthly outgo <span className={styles.figure}>{debt.monthlyOutgo}</span>
                    {debt.outgoLoansOnly && " · loans only"}
                  </>
                )}
              </p>
            )}
            <ul className={styles.list}>
              {group.items.map(({ href, label, icon: Icon }) => (
                <li key={href}>
                  <Link
                    href={href}
                    aria-current={active === href ? "page" : undefined}
                    className={styles.item}
                  >
                    <Icon className={styles.itemIcon} aria-hidden="true" />
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>

      <div className={styles.manual}>
        <p className={styles.manualTitle}>
          <span className={styles.manualDot} aria-hidden="true" /> Manual mode
        </p>
        <p className={styles.manualBody}>
          Your entries change only when you edit them or request a price refresh.
        </p>
      </div>

      <Link href="/" className={styles.backHome}>
        <ArrowLeft className={styles.itemIcon} aria-hidden="true" />
        Back to home
      </Link>
    </aside>
  );
};

export default Sidebar;
