import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { MonthPicker } from "@/ui/month-picker";
import styles from "@/ui/accounts/account-detail.module.css";

const LABEL = "grid gap-1 text-[11px] font-bold uppercase tracking-[2px] text-(--fg-muted)";

const DIRECTIONS = [
  { value: "all", label: "All" },
  { value: "in", label: "Money in" },
  { value: "out", label: "Money out" },
  { value: "transfer", label: "Transfers" },
];

/**
 * Filter and sort bar for one account's transactions. Plain GET form, so every
 * filter lives in the URL and survives a reload. Opens on the current month.
 */
export default function TransactionFilters({
  accountId,
  asOf,
  month,
  q,
  criteria,
  categories,
  summary,
  isDefault,
}: {
  accountId: string;
  asOf?: string;
  /** YYYY-MM, or "all" for the whole history. */
  month: string;
  q?: string;
  criteria: { dir: string; sort: string; src: string; cat: string; min: string; max: string };
  categories: readonly string[];
  summary: { count: number; moneyIn: string; moneyOut: string };
  isDefault: boolean;
}) {
  const base = `/accounts/${accountId}`;
  const keep = (extra: Record<string, string>) => {
    const params = new URLSearchParams();
    if (asOf) params.set("asOf", asOf);
    for (const [k, v] of Object.entries(extra)) if (v) params.set(k, v);
    const qs = params.toString();
    return qs ? `${base}?${qs}` : base;
  };
  const current = { month: month === "all" ? "all" : month, q: q ?? "", dir: criteria.dir === "all" ? "" : criteria.dir, sort: criteria.sort === "newest" ? "" : criteria.sort, src: criteria.src === "all" ? "" : criteria.src, cat: criteria.cat, min: criteria.min, max: criteria.max };

  return (
    <div className="mb-3 grid gap-3">
      <nav className="flex flex-wrap items-center gap-2" aria-label="Direction">
        {DIRECTIONS.map((d) => {
          const active = (criteria.dir || "all") === d.value;
          return (
            <Link
              key={d.value}
              href={keep({ ...current, dir: d.value === "all" ? "" : d.value })}
              aria-current={active ? "true" : undefined}
              className={`${styles.chip} ${active ? styles.chipOn : ""}`}
            >
              {d.label}
            </Link>
          );
        })}
        <span className="ml-auto flex flex-wrap gap-2">
          <Link href={keep({ ...current, month: "" })} className={`${styles.chip} ${month !== "all" ? styles.chipOn : ""}`} aria-current={month !== "all" ? "true" : undefined}>
            By month
          </Link>
          <Link href={keep({ ...current, month: "all" })} className={`${styles.chip} ${month === "all" ? styles.chipOn : ""}`} aria-current={month === "all" ? "true" : undefined}>
            All months
          </Link>
        </span>
      </nav>

      <form method="get" className="flex flex-wrap items-end gap-2" aria-label="Filter and sort transactions">
        {asOf && <input type="hidden" name="asOf" value={asOf} />}
        {current.dir && <input type="hidden" name="dir" value={current.dir} />}
        {month === "all" ? (
          <input type="hidden" name="month" value="all" />
        ) : (
          <label className={LABEL}>
            Month
            <MonthPicker name="month" defaultValue={month} />
          </label>
        )}
        <label className={`${LABEL} min-w-44 flex-1`}>
          Search
          <Input name="q" type="search" defaultValue={q ?? ""} placeholder="Name, note or reference" />
        </label>
        <label className={LABEL}>
          Category
          <NativeSelect name="cat" defaultValue={criteria.cat}>
            <option value="">Any category</option>
            {categories.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </NativeSelect>
        </label>
        <label className={LABEL}>
          Source
          <NativeSelect name="src" defaultValue={criteria.src === "all" ? "" : criteria.src}>
            <option value="">Any source</option>
            <option value="statement">Statement or sync</option>
            <option value="manual">Added by hand</option>
          </NativeSelect>
        </label>
        <label className={`${LABEL} w-28`}>
          Min ₹
          <Input name="min" inputMode="decimal" defaultValue={criteria.min} placeholder="0" className="tabular-nums" />
        </label>
        <label className={`${LABEL} w-28`}>
          Max ₹
          <Input name="max" inputMode="decimal" defaultValue={criteria.max} placeholder="Any" className="tabular-nums" />
        </label>
        <label className={LABEL}>
          Sort
          <NativeSelect name="sort" defaultValue={criteria.sort === "newest" ? "" : criteria.sort}>
            <option value="">Newest first</option>
            <option value="oldest">Oldest first</option>
            <option value="largest">Largest amount</option>
            <option value="smallest">Smallest amount</option>
          </NativeSelect>
        </label>
        <Button type="submit" variant="outline" size="sm">
          Apply
        </Button>
        {!isDefault && (
          <Link href={keep({})} className="self-center text-xs text-(--fg-secondary) hover:underline">
            Reset to this month
          </Link>
        )}
      </form>

      <p className="text-xs text-(--fg-muted)" role="status">
        <span className="tabular-nums text-(--fg-secondary)">{summary.count}</span> transaction{summary.count === 1 ? "" : "s"}
        {" · "}in <span className="tabular-nums text-(--pop-gain)">{summary.moneyIn}</span>
        {" · "}out <span className="tabular-nums text-(--pop-loss)">{summary.moneyOut}</span>
      </p>
    </div>
  );
}
