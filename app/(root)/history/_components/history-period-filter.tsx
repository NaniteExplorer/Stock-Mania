import type { HistoryPeriod, HistoryPeriodOption } from "../_model/history-period-selection";
import styles from "@/ui/history/history.module.css";
import { Button } from "@/components/ui/button";

/**
 * Period control: preset links (6M · 12M · 3Y · 5Y · FY) and a custom month range.
 * Plain links and a GET form, so it works without client JavaScript. The compare
 * toggle is a link with `aria-pressed`; Export CSV downloads `/history/export`.
 */
export function HistoryPeriodFilter({
  period,
  options,
  maxMonth,
  compare,
  compareHref,
  exportHref,
}: {
  period: HistoryPeriod;
  options: readonly HistoryPeriodOption[];
  maxMonth: string;
  /** `?compare=prev` is on; preset links and the range form keep it. */
  compare: boolean;
  compareHref: string;
  exportHref: string;
}) {
  const isCustom = period.key === "custom";
  return (
    <div className={styles.periodBar}>
      <div className={styles.periodGroup}>
        <span className={styles.eyebrow} id="history-period-label">Period</span>
        <nav className={styles.segment} aria-labelledby="history-period-label">
          {options.map((option) => (
            <a
              key={option.key}
              href={option.href}
              className={styles.segmentItem}
              aria-current={option.key === period.key ? "page" : undefined}
            >
              {option.label}
            </a>
          ))}
        </nav>
        <a href={compareHref} className={styles.toggleLink} aria-pressed={compare} role="button">
          <span className={styles.toggleBox} aria-hidden>{compare ? "✓" : ""}</span>
          Compare with previous period
        </a>
      </div>
      <form method="get" action="/history" className={styles.rangeForm} aria-label="Custom month range">
        <label className={styles.rangeField}>
          From
          <input
            type="month"
            name="from"
            required
            max={maxMonth}
            defaultValue={period.fromMonth}
            data-active={isCustom}
            className={`${styles.monthInput} ${styles.num}`}
          />
        </label>
        <label className={styles.rangeField}>
          To
          <input
            type="month"
            name="to"
            required
            max={maxMonth}
            defaultValue={period.toMonth}
            data-active={isCustom}
            className={`${styles.monthInput} ${styles.num}`}
          />
        </label>
        {compare && <input type="hidden" name="compare" value="prev" />}
        {/* Lime when a custom range is the active period; a submit carries no pressed state. */}
        <Button type="submit" variant={isCustom ? "default" : "outline"} className={styles.applyButton}>
          Apply range
        </Button>
      </form>
      <a href={exportHref} className={styles.ghostButton} download>
        Export CSV
      </a>
    </div>
  );
}
