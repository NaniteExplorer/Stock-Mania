import type { HistoryMonthRow, HistoryStatement, SignedMovement } from "../_model/history-statement-builder";
import type { HistoryComparedMonth } from "../_model/history-period-comparison";
import styles from "@/ui/history/history.module.css";

const NO_FLOW = "No income or expense recorded for this month";

export function Movement({ value }: { value: SignedMovement }) {
  return <span className={`${styles[value.direction]} ${styles.num}`}>{value.text}</span>;
}

function Unknown() {
  return (
    <span className={styles.unknownCell} title={NO_FLOW}>
      —<span className="sr-only">{NO_FLOW}</span>
    </span>
  );
}

function PreviousCell({
  compared,
  monthLabel,
}: {
  compared: HistoryComparedMonth | undefined;
  monthLabel: (monthKey: string) => string;
}) {
  if (!compared) return <td><span className={styles.unknownCell}>—</span></td>;
  return (
    <td>
      <div>{compared.previousSaved ?? "—"}</div>
      <div className={styles.compareNote}>
        {monthLabel(compared.previousMonthKey)}
        {compared.delta && <> · <Movement value={compared.delta} /></>}
      </div>
    </td>
  );
}

function SavingsCell({ rate, barPercent }: { rate: string | null; barPercent: number }) {
  if (!rate) return <Unknown />;
  return (
    <span className={styles.savings}>
      <svg className={styles.bar} viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden focusable="false">
        <rect className={styles.barFill} x="0" y="0" width={barPercent} height="4" />
      </svg>
      {rate}
    </span>
  );
}

/** Month table on tablet and desktop, stacked month rows on phone. Newest first. Money flow only. */
export function HistoryMonthStatement({
  statement,
  periodLabel,
  monthLabel,
  comparison = null,
}: {
  statement: HistoryStatement;
  periodLabel: string;
  monthLabel: (monthKey: string) => string;
  /** Previous-period counterpart per current month key; null when not comparing. */
  comparison?: ReadonlyMap<string, HistoryComparedMonth> | null;
}) {
  const rows: readonly HistoryMonthRow[] = statement.rows;
  return (
    <>
      <div className={`${styles.scrollBox} ${styles.monthTable}`}>
        <table className={`${styles.table} ${styles.num}`}>
          <caption className="sr-only">Income, expenses and savings of each month, newest first</caption>
          <thead>
            <tr>
              <th scope="col" className={styles.eyebrow}>Month</th>
              <th scope="col" className={styles.eyebrow}>Income</th>
              <th scope="col" className={styles.eyebrow}>Expenses</th>
              <th scope="col" className={styles.eyebrow}>Saved</th>
              <th scope="col" className={`${styles.eyebrow} ${styles.cellLeft}`}>Savings rate</th>
              {comparison && <th scope="col" className={styles.eyebrow}>Previous period saved</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.monthKey}>
                <th scope="row">{monthLabel(row.monthKey)}</th>
                <td>{row.income ?? <Unknown />}</td>
                <td>{row.expense ?? <Unknown />}</td>
                <td className={styles.strongCell}>{row.saved ? <Movement value={row.saved} /> : <Unknown />}</td>
                <td className={styles.cellLeft}>
                  <SavingsCell rate={row.savingsRate ? String(row.savingsRate) : null} barPercent={row.savingsBarPercent} />
                </td>
                {comparison && <PreviousCell compared={comparison.get(row.monthKey)} monthLabel={monthLabel} />}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" className={styles.eyebrow}>{periodLabel}</th>
              <td>{statement.totals.income}</td>
              <td>{statement.totals.expense}</td>
              <td><Movement value={statement.totals.saved} /></td>
              <td className={styles.cellLeft}>{statement.totals.savingsRate ?? "—"}</td>
              {comparison && <td />}
            </tr>
          </tfoot>
        </table>
      </div>

      <ul className={styles.monthList} aria-label="Month by month">
        {rows.map((row) => {
          const compared = comparison?.get(row.monthKey);
          return (
            <li key={row.monthKey} className={`${styles.monthItem} ${styles.num}`}>
              <div>
                <div className={styles.monthName}>{monthLabel(row.monthKey)}</div>
                <div className={styles.monthSub}>
                  {row.income || row.expense ? `In ${row.income ?? "₹0"} · Out ${row.expense ?? "₹0"}` : "No income or expense recorded"}
                </div>
              </div>
              <div className={styles.monthRight}>
                <div className={styles.strongCell}>{row.saved ? <Movement value={row.saved} /> : "—"}</div>
                <div className={styles.monthSub}>{row.savingsRate ? `Saved ${row.savingsRate}` : "No income recorded"}</div>
                {compared?.delta && (
                  <div className={styles.monthSub}>
                    vs {monthLabel(compared.previousMonthKey)} <Movement value={compared.delta} />
                  </div>
                )}
              </div>
            </li>
          );
        })}
      </ul>
    </>
  );
}
