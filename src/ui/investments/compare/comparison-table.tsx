import styles from "./compare.module.css";

export type ComparisonTableCell =
  | { readonly available: true; readonly display: string; readonly tone: "gain" | "loss" | "neutral" }
  | { readonly available: false; readonly reason: string };

export interface ComparisonTableRow {
  readonly label: string;
  readonly caption: string;
  readonly cells: readonly ComparisonTableCell[];
  readonly winner: number | null;
}

export interface ComparisonTableSection {
  readonly title: string;
  readonly rows: readonly ComparisonTableRow[];
}

export interface ComparisonTableColumn {
  readonly id: string;
  readonly label: string;
  readonly color: string;
}

/**
 * The row-by-row comparison. A real table (row and column headers) so a screen
 * reader announces "Total returns, HDFCBANK"; the winner is marked in text as
 * well as colour, and a missing figure says UNAVAILABLE with its reason.
 */
export function ComparisonTable({
  columns,
  sections,
}: {
  columns: readonly ComparisonTableColumn[];
  sections: readonly ComparisonTableSection[];
}) {
  return (
    <div className={styles.tableWrap}>
      <table className={`${styles.table} ${styles.num}`}>
        <caption className={styles.srOnly}>Side-by-side comparison, best figure per row marked</caption>
        <colgroup>
          <col className={styles.labelCol} />
          {columns.map((column) => (
            <col key={column.id} />
          ))}
          <col className={styles.noteCol} />
        </colgroup>
        <thead>
          <tr>
            <th scope="col" className={styles.rowLabel}>Measure</th>
            {columns.map((column) => (
              <th key={column.id} scope="col" style={{ ["--cmp-slot-color" as string]: column.color }}>
                {column.label}
              </th>
            ))}
            <th scope="col" className={styles.noteCell}>Note</th>
          </tr>
        </thead>
        {sections.map((section) => (
          <tbody key={section.title}>
            <tr className={styles.sectionRow}>
              <th scope="rowgroup" colSpan={columns.length + 2}>{section.title}</th>
            </tr>
            {section.rows.map((row) => (
              <tr key={row.label}>
                <th scope="row" className={styles.rowLabel}>{row.label}</th>
                {row.cells.map((cell, index) => (
                  <td key={columns[index]?.id ?? index} className={styles.cell}>
                    {cell.available ? (
                      <span
                        className={
                          index === row.winner ? styles.winner : cell.tone === "gain" ? styles.gain : cell.tone === "loss" ? styles.loss : undefined
                        }
                      >
                        {cell.display}
                        {index === row.winner && <span className={styles.bestTag}>BEST</span>}
                      </span>
                    ) : (
                      <span title={cell.reason}>
                        <span className={styles.unavailable}>UNAVAILABLE</span>
                        <span className={styles.reason}>{cell.reason}</span>
                      </span>
                    )}
                  </td>
                ))}
                <td className={`${styles.note} ${styles.noteCell}`}>{row.caption}</td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}
