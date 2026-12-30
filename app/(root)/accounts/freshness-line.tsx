import Link from "next/link";
import { cn } from "@/lib/utils";
import local from "@/ui/accounts/account-reset.module.css";

export interface FreshnessLineView {
  label: string;
  stale: boolean;
  /** Where coverage comes from: a Wallet sync or uploaded statements. */
  source?: "sync" | "statement" | "none";
}

/**
 * "Imported 12 Dec 2026, 11:30 am · statements up to 29 Aug 2026", or "Never
 * imported". Stale coverage (>45 days) is muted and offers the next import,
 * preselecting this account on /imports.
 */
export function FreshnessLine({ accountId, freshness }: { accountId: string; freshness: FreshnessLineView }) {
  return (
    <span className={cn(local.fresh, freshness.stale && local.stale)}>
      {freshness.label}
      {freshness.stale && (
        <Link href={`/imports?account=${accountId}#upload`} className={local.importNext}>
          Import next
        </Link>
      )}
    </span>
  );
}
