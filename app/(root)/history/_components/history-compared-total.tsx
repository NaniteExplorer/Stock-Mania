import type { HistoryComparedFigure } from "../_model/history-period-comparison";
import { Movement } from "./history-month-statement";
import styles from "@/ui/history/history.module.css";

/** "Prev ₹1,20,000 · ▲ +₹8,400" under a totals-strip figure. Arrow and sign carry the direction. */
export function ComparedTotal({ figure }: { figure: HistoryComparedFigure }) {
  if (figure.previous === null) {
    return <span className={styles.totalCompare}>No figures in the previous period</span>;
  }
  return (
    <span className={`${styles.totalCompare} ${styles.num}`}>
      Prev {figure.previous}
      {figure.delta && (
        <>
          {" · "}
          <Movement value={figure.delta} />
          <span className="sr-only"> versus the previous period</span>
        </>
      )}
    </span>
  );
}
