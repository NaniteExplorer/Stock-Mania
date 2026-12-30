import Link from "next/link";
import styles from "./compare.module.css";

export interface ComparisonVerdictSlotView {
  readonly label: string;
  readonly color: string;
  readonly rowsWon: number;
  readonly strongest: readonly string[];
}

export interface ComparisonViewToggleOption {
  readonly key: string;
  readonly label: string;
  readonly href: string;
  readonly current: boolean;
}

/** "A, B and C" */
function listOf(items: readonly string[]): string {
  return items.length <= 1 ? (items[0] ?? "") : `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/**
 * The verdict: a count of rows each slot won in the visible table, its
 * strongest section, and ties named as ties. Nothing here is a new figure.
 */
export function ComparisonVerdict({
  slots,
  leaders,
  contestedRows,
}: {
  slots: readonly ComparisonVerdictSlotView[];
  leaders: readonly number[];
  contestedRows: number;
}) {
  const leaderNames = leaders.map((index) => slots[index]?.label ?? "");
  const headline =
    contestedRows === 0
      ? "No row has a winner yet, so there is no verdict — most figures are unavailable or not comparable."
      : leaders.length === 1
        ? `${leaderNames[0]} leads, winning ${slots[leaders[0]].rowsWon} of ${contestedRows} contested rows.`
        : `Tie: ${listOf(leaderNames)} each win ${slots[leaders[0]].rowsWon} of ${contestedRows} contested rows.`;
  return (
    <section className={styles.verdict} aria-labelledby="verdict-heading">
      <span id="verdict-heading" className={styles.verdictTag}>Verdict</span>
      <div className={styles.verdictBody}>
        <p className={styles.verdictLead}>{headline}</p>
        {contestedRows > 0 && (
          <ul className={styles.verdictList}>
            {slots.map((slot) => (
              <li key={slot.label} style={{ ["--cmp-slot-color" as string]: slot.color }}>
                <b>{slot.label}</b>{" "}
                {slot.rowsWon === 0
                  ? "wins no row"
                  : `wins ${slot.rowsWon} ${slot.rowsWon === 1 ? "row" : "rows"} · strongest in ${
                      slot.strongest.length > 1 ? `${listOf(slot.strongest)} (tie)` : slot.strongest[0]
                    }`}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/** "Your returns / Market data": links, so the toggle works before JavaScript. */
export function ComparisonViewToggle({ options }: { options: readonly ComparisonViewToggleOption[] }) {
  return (
    <nav className={styles.viewToggle} aria-label="Comparison view">
      {options.map((one) => (
        <Link key={one.key} href={one.href} className={styles.viewOption} aria-current={one.current ? "page" : undefined}>
          {one.label}
        </Link>
      ))}
    </nav>
  );
}
