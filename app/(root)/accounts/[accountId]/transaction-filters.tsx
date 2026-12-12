import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { MonthPicker } from "@/ui/month-picker";

/**
 * Month + search filter bar. Plain GET form, so every filter lives in the URL
 * and survives a reload. Category chips are deferred: the transaction query has
 * no category filter yet (see the plan amendment).
 */
export default function TransactionFilters({
  accountId,
  asOf,
  month,
  q,
}: {
  accountId: string;
  asOf?: string;
  month?: string;
  q?: string;
}) {
  const filtered = Boolean(month || q);
  return (
    <form method="get" className="mb-3 flex flex-wrap items-end gap-2" aria-label="Filter transactions">
      {asOf && <input type="hidden" name="asOf" value={asOf} />}
      <label className="grid gap-1 text-[11px] font-bold uppercase tracking-[2px] text-(--fg-muted)">
        Month
        <MonthPicker name="month" defaultValue={month ?? ""} />
      </label>
      <label className="grid min-w-48 flex-1 gap-1 text-[11px] font-bold uppercase tracking-[2px] text-(--fg-muted)">
        Search
        <Input name="q" type="search" defaultValue={q ?? ""} placeholder="Name, note or reference" />
      </label>
      <Button type="submit" variant="outline" size="sm">
        Apply
      </Button>
      {filtered && (
        <Link
          href={asOf ? `/accounts/${accountId}?asOf=${encodeURIComponent(asOf)}` : `/accounts/${accountId}`}
          className="self-center text-xs text-(--fg-secondary) hover:underline"
        >
          Show everything
        </Link>
      )}
    </form>
  );
}
