import type { Money } from "@/core/money";
import type { CalendarDate } from "@/core/time";
import { formatMoney } from "@/ui/format";
import type { HoldingLedgerView, HoldingLedgerRow } from "./holding-ledger-presenter";
import styles from "./holding.module.css";

const fmtDate = (date: CalendarDate | null): string =>
  date ? new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${date.toISO()}T00:00:00Z`)) : "—";
const signed = (value: Money): string => (value.isNegative ? formatMoney(value, 0) : `+${formatMoney(value, 0)}`);
const toneOf = (value: Money | null): string => (!value || value.isZero ? "" : value.isNegative ? styles.down : styles.up);

function Row({ row }: { row: HoldingLedgerRow }) {
  if (row.kind === "BUY") {
    const pct = row.quantity.isPositive ? Math.round((row.remaining.toApproximateNumber() / row.quantity.toApproximateNumber()) * 100) : 0;
    const status = row.status === "CLOSED"
      ? `${row.lotLabel} · fully sold${row.closedOn ? ` on ${fmtDate(row.closedOn)}` : ""}`
      : `${row.lotLabel} · ${row.remaining.toDecimalString()} of ${row.quantity.toDecimalString()} left${row.status === "PARTLY_SOLD" ? " · partly sold" : ""}${row.isLongTerm ? " · long term" : ""}`;
    const tax = row.status === "CLOSED"
      ? "closed"
      : row.longTermFrom === null ? "slab" : row.isLongTerm ? `LT since ${fmtDate(row.longTermFrom)}` : `ST · LT from ${fmtDate(row.longTermFrom)}`;
    return (
      <tr className={row.status === "CLOSED" ? styles.closed : undefined}>
        <td className={styles.num}>{fmtDate(row.on)}</td>
        <td className={styles.typeBuy}>Buy</td>
        <td className={`${styles.num} ${styles.right}`}>{row.quantity.toDecimalString()}</td>
        <td>
          <span className={styles.status}>{status}</span>
          <span className={styles.bar} aria-hidden="true"><span className={`${styles.barFill} ${styles.fillOpen}`} style={{ width: `${pct}%` }} /></span>
        </td>
        <td className={`${styles.num} ${styles.right}`}>{formatMoney(row.pricePerUnit)}</td>
        <td className={`${styles.num} ${styles.right}`}>{formatMoney(row.cost, 0)}{row.charges.isPositive ? <span className={styles.status}>incl. charges {formatMoney(row.charges)}</span> : null}</td>
        <td className={`${styles.num} ${styles.right} ${toneOf(row.unrealisedGain)}`}>{row.unrealisedGain ? <>{signed(row.unrealisedGain)}<span className={styles.status}>unrealised</span></> : "—"}</td>
        <td>{tax}</td>
      </tr>
    );
  }
  if (row.kind === "SELL") {
    const matched = row.matches.length
      ? `Matched to ${row.matches.map((match) => `${match.lotLabel} (${match.quantity.toDecimalString()})`).join(", ")} · FIFO`
      : "No stored lot match";
    return (
      <tr>
        <td className={styles.num}>{fmtDate(row.on)}</td>
        <td className={styles.typeSell}>Sell</td>
        <td className={`${styles.num} ${styles.right}`}>−{row.quantity.toDecimalString()}</td>
        <td>
          <span className={styles.status}>{matched} · charges {formatMoney(row.charges)}</span>
          <span className={styles.bar} aria-hidden="true"><span className={`${styles.barFill} ${styles.fillSell}`} style={{ width: "100%" }} /></span>
        </td>
        <td className={`${styles.num} ${styles.right}`}>{formatMoney(row.pricePerUnit)}</td>
        <td className={`${styles.num} ${styles.right}`}>{formatMoney(row.proceeds, 0)}<span className={styles.status}>proceeds</span></td>
        <td className={`${styles.num} ${styles.right} ${toneOf(row.realisedGain)}`}>{row.realisedGain ? <>{signed(row.realisedGain)}<span className={styles.status}>realised · net of charges</span>{row.taxableGain && !row.taxableGain.equals(row.realisedGain) ? <span className={styles.status}>taxable gain {signed(row.taxableGain)}</span> : null}</> : "—"}</td>
        <td>{row.taxClass} · FY {row.financialYear}</td>
      </tr>
    );
  }
  return (
    <tr>
      <td className={styles.num}>{fmtDate(row.on)}</td>
      <td className={styles.typeDiv}>Div</td>
      <td className={styles.right}>—</td>
      <td><span className={styles.status}>Dividend credited</span></td>
      <td className={styles.right}>—</td>
      <td className={`${styles.num} ${styles.right}`}>{formatMoney(row.amount, 0)}</td>
      <td className={`${styles.num} ${styles.right} ${styles.up}`}>{signed(row.amount)}<span className={styles.status}>income</span></td>
      <td>slab income</td>
    </tr>
  );
}

export default function HoldingLedgerTable({ ledger, unitWord }: { ledger: HoldingLedgerView; unitWord: string }) {
  if (ledger.rows.length === 0) {
    return <p className={styles.empty}>No trades recorded yet. Use + Buy to record the first purchase.</p>;
  }
  return (
    <div className={styles.tableWrap}>
      <table className={styles.table}>
        <caption className="sr-only">Lots, sells matched to lots, and dividends, oldest first</caption>
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">Type</th>
            <th scope="col" className={styles.right}>Qty ({unitWord})</th>
            <th scope="col">Lot status</th>
            <th scope="col" className={styles.right}>Price</th>
            <th scope="col" className={styles.right}>Cost / proceeds</th>
            <th scope="col" className={styles.right}>P&amp;L</th>
            <th scope="col">Tax</th>
          </tr>
        </thead>
        <tbody>
          {ledger.rows.map((row) => <Row key={`${row.kind}-${row.id}`} row={row} />)}
        </tbody>
      </table>
    </div>
  );
}
