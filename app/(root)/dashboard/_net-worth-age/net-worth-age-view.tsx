import Link from "next/link";
import { ChartPanel } from "../../../../components/ui/page-shell";
import { UnknownFigure } from "../../../../components/ui/data-cell";
import { unknown } from "@/core/format";
import { EMPTY_REASON, NET_WORTH_AGE_TITLE, type Basis, type NetWorthAgeView, type TableChange, type TableYear } from "./net-worth-age-model";
import styles from "./net-worth-age.module.css";

const DESCRIPTION = "Month-end net worth from everything you’ve recorded. A month with no figure is a gap, never a guess.";

export { NetWorthAgeChart } from "./net-worth-age-chart";
import { NetWorthAgeChart } from "./net-worth-age-chart";

/** Real | Nominal, as links so the page stays a server component. Real is disabled, with its reason, when it cannot be computed. */
export function BasisToggle({ basis, realRefusal }: { basis: Basis; realRefusal: string | null }) {
  return (
    <nav className={styles.toggle} aria-label="Value basis">
      {realRefusal !== null ? (
        <span className={styles.toggleItem} aria-disabled="true" title={realRefusal}>Real</span>
      ) : (
        <Link className={styles.toggleItem} href="/dashboard?basis=real" aria-current={basis === "real" ? "true" : undefined}>Real</Link>
      )}
      <Link className={styles.toggleItem} href="/dashboard?basis=nominal" aria-current={basis === "nominal" ? "true" : undefined}>Nominal</Link>
    </nav>
  );
}

function Change({ change }: { change: TableChange }) {
  if (change.direction === null) return <span className={styles.changeFlat}>{change.text}</span>;
  return (
    <span className={change.direction === "up" ? styles.changeUp : styles.changeDown}>
      <span aria-hidden="true">{change.direction === "up" ? "▲ " : "▼ "}</span>{change.text}
    </span>
  );
}

type ReadyView = Extract<NetWorthAgeView, { kind: "ready" | "unknown" | "stale" }>;

/** The summary line shared by decade and year rows: label, count, closing figure, change. */
function RollupHead({ label, meta, closing, change, against, big }: { label: string; meta: string; closing: string; change: TableChange; against: string; big?: boolean }) {
  return (
    <summary className={styles.yearHead}>
      <span className={big ? styles.decadeLabel : styles.yearLabel}>{label}</span>
      <span className={styles.yearMeta}>{meta}</span>
      <span className={styles.yearFigure}>
        <span className={styles.eyebrow}>{big ? "Decade end" : "Year end"}</span>
        <span className={styles.yearValue}>{closing}</span>
      </span>
      <span className={styles.yearChange}><span className={styles.eyebrow}>{against}</span><Change change={change} /></span>
    </summary>
  );
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

function YearGroup({ y, view }: { y: TableYear; view: ReadyView }) {
  const showAge = view.axis === "age";
  const showNominal = view.basis === "real";
  return (
    <details className={styles.year} open={y.open}>
      <RollupHead label={y.year} meta={plural(y.months.length, "month")} closing={y.closing} change={y.change} against="vs last year" />
      <table className={styles.table}>
        <caption className={styles.srOnly}>Net worth by month, {y.year}</caption>
        <thead>
          <tr>
            <th scope="col">Month</th>
            {showAge && <th scope="col">Age</th>}
            <th scope="col">{view.basis === "real" ? "Real" : "Nominal"}</th>
            {showNominal && <th scope="col">Nominal</th>}
            <th scope="col">Change</th>
          </tr>
        </thead>
        <tbody>
          {y.months.map((row) => (
            <tr key={row.month}>
              <th scope="row">{row.month}</th>
              {showAge && <td className={styles.tableMeta}>{row.age ?? "—"}</td>}
              <td className={styles.tableFigure}>{row.value}</td>
              {showNominal && <td className={styles.tableMeta}>{row.nominal}</td>}
              <td className={styles.tableChange}><Change change={row.change} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

/**
 * Up to ten years: year → month. Beyond: decade → year → month, so a century of history
 * is ~10 rows at the top and never more than 12 at any level (DESIGN §8.1).
 */
function NetWorthYears({ view }: { view: ReadyView }) {
  if (view.decades === null) {
    return <div className={styles.ledger}>{view.years.map((y) => <YearGroup key={y.year} y={y} view={view} />)}</div>;
  }
  return (
    <div className={styles.ledger}>
      {view.decades.map((d) => (
        <details key={d.label} className={styles.year} open={d.open}>
          <RollupHead big label={d.label} meta={plural(d.years.length, "year")} closing={d.closing} change={d.change} against="vs last decade" />
          <div className={styles.nested}>{d.years.map((y) => <YearGroup key={y.year} y={y} view={view} />)}</div>
        </details>
      ))}
    </div>
  );
}

export function NetWorthAgeLoading() {
  return <ChartPanel title={NET_WORTH_AGE_TITLE} summary="Loading net worth history." state={{ kind: "loading" }} />;
}

export function NetWorthAgeError({ reason }: { reason: string }) {
  return (
    <ChartPanel
      title={NET_WORTH_AGE_TITLE}
      summary="Net worth history could not be loaded."
      state={{ kind: "error", reason, recovery: <Link href="/dashboard">Try again</Link> }}
    />
  );
}

export function NetWorthAgePanel({ view }: { view: NetWorthAgeView }) {
  if (view.kind === "empty") {
    return (
      <ChartPanel
        title={NET_WORTH_AGE_TITLE}
        description={DESCRIPTION}
        summary={view.summary}
        state={{ kind: "empty", reason: EMPTY_REASON, action: <Link href="/imports">Import a statement</Link> }}
      />
    );
  }

  const body = (
    <div className={styles.body}>
      <p className={styles.headline}>
        {view.headline !== null
          ? <span className={styles.headlineFigure}>{view.headline}</span>
          : <UnknownFigure value={unknown(view.headlineReason ?? "Unknown.")} reasonId="net-worth-age-latest" />}
        {" · "}{view.basisLabel}
      </p>
      {view.realRefusal !== null && (
        <p className={styles.footnote}>
          {view.realRefusal} <Link href="/settings/cpi">Record inflation (CPI) figures</Link>
        </p>
      )}
      <NetWorthAgeChart chart={view.chart} label={view.summary} />
      {view.dobPrompt !== null && (
        <p className={styles.note}>
          <Link href="/settings">{view.dobPrompt}</Link> Until then the axis is calendar years.
        </p>
      )}
      {(view.milestoneNote !== null || view.citation !== null || view.spliceSource !== null) && (
        <div className={styles.footnotes}>
          {view.milestoneNote !== null && <p>{view.milestoneNote}</p>}
          {view.citation !== null && <p>{view.citation}</p>}
          {view.spliceSource !== null && <p>{view.spliceSource}</p>}
        </div>
      )}
      <details className={styles.details}>
        <summary className={styles.detailsSummary}>Show as a table</summary>
        <NetWorthYears view={view} />
      </details>
    </div>
  );

  return (
    <ChartPanel
      title={NET_WORTH_AGE_TITLE}
      description={DESCRIPTION}
      actions={<BasisToggle basis={view.basis} realRefusal={view.realRefusal} />}
      summary={view.summary}
      // "unknown" keeps the line (DESIGN §8.1): the em-dash is the headline, not the whole panel.
      state={view.staleReason !== null ? { kind: "stale", reason: view.staleReason, children: body } : { kind: "ready", children: body }}
    />
  );
}
