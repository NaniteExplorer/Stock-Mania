import type { ReactNode } from "react";
import Link from "next/link";
import type { TrailingReturn } from "./fund-trailing-returns";
import type { Money } from "@/core/money";
import type { Percentage, Quantity } from "@/core/numeric";
import type { CalendarDate } from "@/core/time";
import type { Xirr } from "@/domain/portfolio";
import type { InvestmentReturnStatement } from "@/domain/investment-returns";
import { formatMoney, formatPercent, formatPercentSigned } from "@/ui/format";
import InstrumentLogoMark from "./instrument-logo-mark";
import HoldingLedgerTable from "./holding-ledger-table";
import HoldingPriceChart from "./holding-price-chart";
import FundBenchmarkChart from "./fund-benchmark-chart";
import PriceAlertButton from "./price-alert-button";
import type { FundBenchmarkSeries } from "./fund-benchmark-comparison";
import type { HoldingLedgerView } from "./holding-ledger-presenter";
import type { FundHoldingView } from "./fund-holding-presenter";
import type { HoldingPriceChartGeometry } from "./holding-price-chart-scaler";
import styles from "./holding.module.css";

export interface HoldingOverviewProps {
  readonly name: string;
  readonly meta: string;
  readonly logoKey: string | null;
  readonly monogram: string;
  readonly quantity: Quantity;
  readonly unitLabel: string;
  readonly marketValue: Money | null;
  readonly unpricedReason: string | null;
  readonly lastPrice: Money | null;
  readonly pricedOn: CalendarDate | null;
  readonly isStale: boolean;
  readonly openCost: Money;
  readonly unrealisedGain: Money | null;
  readonly absoluteReturn: Percentage | null;
  /** Phase 1 statement; null with a reason when it could not be built. */
  readonly statement: InvestmentReturnStatement | null;
  readonly statementReason: string | null;
  readonly ledger: HoldingLedgerView;
  readonly activeXirr: Xirr | null;
  readonly lifetimeXirr: Xirr | null;
  readonly shareOfPortfolio: Percentage | null;
  readonly shareOfGroup: { readonly share: Percentage; readonly group: string } | null;
  readonly chart: HoldingPriceChartGeometry | null;
  readonly actions: ReactNode;
  readonly platform: { readonly name: string; readonly href: string | null } | null;
  readonly compareHref: string;
  /** Fund only: 1Y/3Y/5Y/since-start from stored NAV history. */
  readonly trailing: readonly TrailingReturn[] | null;
  readonly priceAlertReason: string;
  /** Present for fund instruments: switches the side column to the fund layout. */
  readonly fund: {
    readonly view: FundHoldingView;
    readonly navOn: CalendarDate | null;
    /** e.g. "Direct · Growth", parsed from the stored scheme name; null when it says neither. */
    readonly plan: { readonly direct: boolean | null; readonly growth: boolean | null } | null;
    readonly benchmark: FundBenchmarkSeries | null;
    readonly benchmarkReason: string | null;
  } | null;
}

const fmtDate = (date: CalendarDate | null): string =>
  date ? new Intl.DateTimeFormat("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${date.toISO()}T00:00:00Z`)) : "—";

const signedMoney = (value: Money): string => (value.isNegative ? formatMoney(value) : `+${formatMoney(value)}`);
const tone = (value: Money | null): string => (!value || value.isZero ? styles.t9 : value.isNegative ? styles.down : styles.up);

function XirrFigure({ xirr }: { xirr: Xirr | null }) {
  if (!xirr) return <span className={styles.unavailable}>Unavailable</span>;
  if (!xirr.ok) return <span className={styles.unavailable} title={xirr.because}>Unavailable</span>;
  return <span className={styles.num}>{formatPercent(xirr.rate.percent, 1)}</span>;
}

function Unavailable({ reason }: { reason: string }) {
  return <span className={styles.unavailable}>Unavailable · {reason}</span>;
}

export default function HoldingOverview(props: HoldingOverviewProps) {
  const { statement, ledger, fund } = props;
  const unitWord = props.unitLabel;
  return (
    <div className={styles.root}>
      <section className={styles.hero} aria-label="Holding summary">
        <div className={styles.heroMain}>
          <div className={styles.identity}>
            <InstrumentLogoMark logoKey={props.logoKey} monogram={props.monogram} name={props.name} />
            <div className={styles.identityText}>
              <p className={styles.name}>{props.name}</p>
              <p className={styles.meta}>
                {props.meta}
                {fund?.plan && <> · {[fund.plan.direct === null ? null : fund.plan.direct ? "Direct" : "Regular", fund.plan.growth === null ? null : fund.plan.growth ? "Growth" : "IDCW"].filter(Boolean).join(" · ")}</>}
                {fund && <> · <span title="Folio number is not recorded">Folio not recorded</span></>}
                {props.platform && <> · {fund ? "via" : "held on"} {props.platform.href ? <Link className={styles.chip} href={props.platform.href}>{props.platform.name}</Link> : <span className={styles.t7}>{props.platform.name}</span>}</>}
              </p>
            </div>
            {fund?.plan?.direct === true && <span className={`${styles.tag} ${styles.up}`}>Direct ✓</span>}
            <span className={styles.tag} title="The Kosh rating has no scoring source for single holdings yet.">Kosh rating · unavailable</span>
          </div>
          <div className={styles.valueRow}>
            <p className={`${styles.value} ${styles.num}`}>
              {props.marketValue ? formatMoney(props.marketValue, 0) : <Unavailable reason={props.unpricedReason ?? "no price"} />}
            </p>
            <span className={`${styles.valueSub} ${styles.num}`}>
              {props.quantity.toDecimalString()} {unitWord}
              {props.lastPrice ? ` × ${fund ? "NAV " : ""}${formatMoney(props.lastPrice)}` : ""}
              {props.pricedOn ? ` (${fmtDate(props.pricedOn)}${props.isStale ? " · stale" : ""})` : ""}
            </span>
          </div>
          <div className={styles.breakdown}>
            <div className={styles.cell}>
              <span className={styles.eyebrow}>Invested · open</span>
              <b className={`${styles.cellValue} ${styles.num}`}>{formatMoney(props.openCost, 0)}</b>
              <span className={styles.cellNote}>
                {fund && ledger.averageBuyPrice ? `avg NAV ${formatMoney(ledger.averageBuyPrice)}` : `${ledger.openLots} lot${ledger.openLots === 1 ? "" : "s"} left`}
              </span>
            </div>
            <div className={styles.cell}>
              <span className={styles.eyebrow}>Unrealised</span>
              <b className={`${styles.cellValue} ${styles.num} ${tone(props.unrealisedGain)}`}>
                {props.unrealisedGain ? signedMoney(props.unrealisedGain) : "—"}
              </b>
              <span className={styles.cellNote}>{props.absoluteReturn ? formatPercentSigned(props.absoluteReturn, 1) : "needs a price"}</span>
            </div>
            <div className={styles.cell}>
              <span className={styles.eyebrow}>+ Realised</span>
              <b className={`${styles.cellValue} ${styles.num} ${tone(statement?.realisedGain ?? null)}`}>
                {statement ? signedMoney(statement.realisedGain) : "—"}
              </b>
              <span className={styles.cellNote}>
                {ledger.soldQuantity.isPositive ? `${ledger.soldQuantity.toDecimalString()} ${unitWord} ${fund ? "redeemed" : "sold"}` : fund ? "nothing redeemed" : "nothing sold"}
              </span>
            </div>
            {fund ? (
            <div className={styles.cell}>
              <span className={styles.eyebrow}>XIRR</span>
              <b className={`${styles.cellValue} ${styles.accent}`}><XirrFigure xirr={props.activeXirr} /></b>
              <span className={styles.cellNote}>lifetime <XirrFigure xirr={props.lifetimeXirr} /></span>
            </div>
            ) : (
            <div className={styles.cell}>
              <span className={styles.eyebrow}>+ Dividends</span>
              <b className={`${styles.cellValue} ${styles.num} ${tone(statement?.income ?? null)}`}>
                {statement ? signedMoney(statement.income) : "—"}
              </b>
              <span className={styles.cellNote}>{ledger.dividendCount} payout{ledger.dividendCount === 1 ? "" : "s"}</span>
            </div>
            )}
            <div className={`${styles.cell} ${styles.cellTotal}`}>
              <span className={`${styles.eyebrow} ${styles.accent}`}>= Total returns</span>
              <b className={`${styles.cellValue} ${styles.num} ${styles.accent}`}>
                {statement ? signedMoney(statement.totalReturn) : "—"}
              </b>
              <span className={styles.cellNote}>
                {statement && fund
                  ? `${fund.plan?.growth === false ? "IDCW plan" : "growth plan"} · ${ledger.dividendCount === 0 ? "no payouts" : `${ledger.dividendCount} payout${ledger.dividendCount === 1 ? "" : "s"}`}`
                  : statement
                  ? `${statement.totalReturnRate ? formatPercent(statement.totalReturnRate, 1) : "—"} on ${formatMoney(statement.lifetimeCostIn, 0)} ever put in`
                  : (props.statementReason ?? "returns unavailable")}
              </span>
            </div>
          </div>
        </div>

        {fund ? (
          <div className={styles.side}>
            <div className={styles.sideRow}>
              <span>
                <span className={styles.eyebrow}>SIP</span>
                <span className={styles.sideNote}>
                  {fund.view.sips.length === 0
                    ? "No SIP schedule linked to this fund"
                    : fund.view.sips.map((sip) =>
                        `${sip.label}: ${sip.paid} of ${sip.due} paid${sip.missedOn.length ? ` · missed ${sip.missedOn.map(fmtDate).join(", ")}` : ""}${sip.nextDueOn ? ` · next ${fmtDate(sip.nextDueOn)}` : ""}`).join(" · ")}
                </span>
                {fund.view.sips[0] && (
                  <span className={styles.sip} role="img" aria-label={`Last ${fund.view.sips[0].cells.length} instalments`}>
                    {fund.view.sips[0].cells.map((cell) => (
                      <span
                        key={cell.dueOn.toISO()}
                        title={`${fmtDate(cell.dueOn)} · ${cell.status.toLowerCase()}`}
                        className={`${styles.sipCell} ${cell.status === "PAID" || cell.status === "LATE" ? styles.sipPaid : cell.status === "MISSED" ? styles.sipMissed : cell.status === "DUE" ? styles.sipDue : ""}`}
                      />
                    ))}
                  </span>
                )}
              </span>
              <span className={styles.sideFigure}>{fund.view.sips[0] ? formatMoney(fund.view.sips[0].amount, 0) : "—"}</span>
            </div>
            <div className={styles.sideRow}>
              <span>
                <span className={styles.eyebrow}>Units long term</span>
                <span className={styles.sideNote}>
                  {fund.view.longTermUnits === null
                    ? "No long-term rate for this fund: gains are slab-taxed"
                    : fund.view.nextLongTerm
                      ? `${fund.view.nextLongTerm.units.toDecimalString()} more turn LT on ${fmtDate(fund.view.nextLongTerm.on)}`
                      : "All open units are long term"}
                </span>
              </span>
              <span className={`${styles.sideFigure} ${styles.num}`}>{fund.view.longTermUnits?.toDecimalString() ?? "—"}</span>
            </div>
            <div className={styles.sideRow}>
              <span>
                <span className={styles.eyebrow}>Exit-load free</span>
                <span className={styles.sideNote}>Exit-load schedule is not recorded for this fund</span>
              </span>
              <span className={`${styles.sideFigure} ${styles.sideFigureMuted}`}>—</span>
            </div>
          </div>
        ) : (
          <div className={styles.side}>
            <div className={styles.sideRow}>
              <span>
                <span className={styles.eyebrow}>Avg buy price</span>
                <span className={styles.sideNote}>
                  {ledger.averageBeforeLatestSell
                    ? `${formatMoney(ledger.averageBeforeLatestSell)} before the ${fmtDate(ledger.latestSellOn)} sell`
                    : "No sell recorded"}
                </span>
              </span>
              <span className={`${styles.sideFigure} ${styles.num}`}>{ledger.averageBuyPrice ? formatMoney(ledger.averageBuyPrice) : "—"}</span>
            </div>
            <div className={styles.sideRow}>
              <span>
                <span className={styles.eyebrow}>XIRR</span>
                <span className={styles.sideNote}>Active · lifetime incl. the sell</span>
              </span>
              <span className={styles.sideFigure}>
                <XirrFigure xirr={props.activeXirr} /> <span className={styles.sideFigureMuted}>/ <XirrFigure xirr={props.lifetimeXirr} /></span>
              </span>
            </div>
            <div className={styles.sideRow}>
              <span>
                <span className={styles.eyebrow}>Share of portfolio</span>
                <span className={styles.sideNote}>
                  {props.shareOfGroup ? `${formatPercent(props.shareOfGroup.share, 1)} of ${props.shareOfGroup.group}` : "Held value only"}
                </span>
              </span>
              <span className={`${styles.sideFigure} ${styles.num}`}>{props.shareOfPortfolio ? formatPercent(props.shareOfPortfolio, 1) : "—"}</span>
            </div>
          </div>
        )}
      </section>

      {fund ? <FundPanels {...props} fund={fund} /> : <StockPanels {...props} />}
    </div>
  );
}

function Fact({ label, value, note }: { label: string; value: ReactNode; note: string }) {
  return (
    <li>
      <span className={styles.eyebrow}>{label}</span>
      <span className={styles.factValue}>{value}</span>
      <span className={styles.factNote}>{note}</span>
    </li>
  );
}

const NO_SOURCE = <span className={styles.unavailable}>—</span>;

function StockPanels(props: HoldingOverviewProps) {
  return (
    <>
      <section className={styles.grid2}>
        <div className={styles.panel}>
          <div className={styles.panelHead}>
            <div>
              <span className={styles.eyebrow}>Price · your trades on it</span>
              <p className={styles.panelNote}>▲ buy · ▼ sell · dashed = your average buy price</p>
            </div>
          </div>
          <HoldingPriceChart geometry={props.chart} currency={props.marketValue?.currency.code ?? "INR"} />
        </div>
        <div className={styles.panel} aria-label="Kosh rating">
          <div className={styles.panelHead}>
            <span className={styles.eyebrow}>Kosh rating</span>
            <span className={styles.unavailable}>— / 100</span>
          </div>
          {["Performance vs sector", "Valuation", "Financial health", "Momentum", "Red flags"].map((label) => (
            <div key={label} className={styles.ratingRow}>
              <span className={styles.t9}>{label}</span>
              <span className={styles.unavailable}>—</span>
              <span className={styles.factNote}>No scoring source for single holdings yet</span>
            </div>
          ))}
        </div>
      </section>

      <LedgerSection {...props} />

      <section className={styles.panel} aria-label="Fundamentals">
        <ul className={`${styles.facts} ${styles.facts4}`}>
          {["PE · sector", "P / B", "ROE", "EPS growth 3Y", "52-week range", "Beta", "Dividend yield", "Market cap"].map((label) => (
            <Fact key={label} label={label} value={NO_SOURCE} note="No fundamentals source yet" />
          ))}
        </ul>
      </section>

      <div className={styles.footer}>
        <Link className={styles.cta} href={props.compareHref}>Compare with another asset</Link>
        <PriceAlertButton reason={props.priceAlertReason} />
      </div>
    </>
  );
}

function LedgerSection(props: HoldingOverviewProps) {
  return (
    <section className={styles.panel} aria-label="Lots and trades">
      <div className={styles.panelHead}>
        <div>
          <span className={styles.eyebrow}>Lots &amp; trades · FIFO</span>
          <p className={styles.panelNote}>Each sell eats the oldest lot first. You enter trades by hand; Kosh does the matching.</p>
        </div>
        <div className={styles.actions}>{props.actions}</div>
      </div>
      <HoldingLedgerTable ledger={props.ledger} unitWord={props.unitLabel} />
    </section>
  );
}

function FundPanels(props: HoldingOverviewProps & { fund: NonNullable<HoldingOverviewProps["fund"]> }) {
  const { fund } = props;
  const label = fund.benchmark?.benchmarkLabel ?? "Nifty 50";
  const trailing = props.trailing ?? [];
  const pick = (years: string) => trailing.find((row) => row.label === years);
  const cell = (years: string) => {
    const row = pick(years);
    if (!row) return "—";
    return row.ok ? formatPercent(row.rate, 1) : <span className={styles.unavailable} title={row.because}>—</span>;
  };
  return (
    <>
      <section className={styles.grid2}>
        <div className={styles.panel}>
          <div className={styles.panelHead}>
            <div>
              <span className={styles.eyebrow}>Your value vs invested vs benchmark</span>
              <p className={styles.panelNote}>Benchmark = same purchases into {label}</p>
            </div>
          </div>
          <FundBenchmarkChart series={fund.benchmark} reason={fund.benchmarkReason} />
        </div>
        <div className={styles.panel}>
          <div className={styles.panelHead}><span className={styles.eyebrow}>Trailing returns</span></div>
          <table className={styles.trailing}>
            <thead><tr><th scope="col"><span className="sr-only">Series</span></th><th scope="col">1Y</th><th scope="col">3Y</th><th scope="col">5Y</th></tr></thead>
            <tbody>
              <tr><th scope="row" className={styles.accent}>You (XIRR)</th><td colSpan={3}><XirrFigure xirr={props.activeXirr} /> <span className={styles.factNote}>since your first purchase</span></td></tr>
              <tr><th scope="row" className={styles.t9}>This fund</th><td className={styles.num}>{cell("1Y")}</td><td className={styles.num}>{cell("3Y")}</td><td className={styles.num}>{cell("5Y")}</td></tr>
              <tr><th scope="row" className={styles.t7}>{label}</th><td colSpan={3}><span className={styles.unavailable}>Shown on the chart, same cash flows</span></td></tr>
              <tr><th scope="row" className={styles.t7}>Category avg</th><td colSpan={3}><span className={styles.unavailable}>No category source yet</span></td></tr>
            </tbody>
          </table>
          <p className={styles.panelNote}>Point-to-point from stored NAV history.</p>
        </div>
      </section>

      <section className={styles.panel} aria-label="Fund facts">
        <ul className={`${styles.facts} ${styles.facts6}`}>
          {["Expense ratio", "AUM", "Std deviation", "Sharpe", "Sortino", "Beta · Alpha", "Max drawdown", "Rank in category", "Fund manager", "Cash held"].map((name) => (
            <Fact key={name} label={name} value={NO_SOURCE} note="No fund-facts source yet" />
          ))}
          <Fact label="Tax" value={fund.view.longTermUnits === null ? "Slab" : "Equity"} note={fund.view.longTermUnits === null ? "Gains taxed at slab" : "Long-term rules apply"} />
          <Fact label="NAV source" value={fund.navOn ? "Stored NAV" : NO_SOURCE} note={fund.navOn ? `NAV dated ${fmtDate(fund.navOn)}` : "No NAV stored"} />
        </ul>
      </section>

      <section className={styles.gridHalf}>
        <div className={styles.panel} aria-label="What you actually own">
          <div className={styles.panelHead}>
            <span className={styles.eyebrow}>What you actually own</span>
            <span className={styles.panelNote}>Top holdings</span>
          </div>
          <p className={styles.empty}>No fund-holdings (portfolio disclosure) source is connected yet, so the stocks inside this fund cannot be listed.</p>
        </div>
        <div className={styles.panel} aria-label="Overlap with your other funds">
          <div className={styles.panelHead}>
            <span className={styles.eyebrow}>Overlap with your other funds</span>
            <span className={styles.panelNote}>Paying two managers for the same stocks?</span>
          </div>
          <p className={styles.empty}>Overlap needs each fund&apos;s holdings; no fund-holdings source is connected yet.</p>
        </div>
      </section>

      <div className={styles.footer}>
        <Link className={styles.cta} href={props.compareHref}>Compare funds</Link>
        {props.actions}
      </div>
    </>
  );
}
