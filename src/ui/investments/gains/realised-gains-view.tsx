import Link from "next/link";
import { Money } from "@/core/money";
import { FinancialYear } from "@/core/time";
import { groupLabel } from "@/domain/asset-groups";
import { InstitutionMark } from "@/ui/provider-picker";
import type {
  InvestmentLedger,
  LabelledFigure,
  LedgerEntry,
  LedgerFilter,
  RealisedGainsWorkspace,
} from "@/app/investment-gains.usecases";
import type { HarvestSuggestion } from "@/domain/capital-gains-tax";
import { GainsFigureFormatter } from "./gains-figure-formatter";
import styles from "./gains.module.css";

const fmt = new GainsFigureFormatter();
const BASE = "/investments/history";

export interface RealisedGainsViewProps {
  readonly workspace: RealisedGainsWorkspace;
  readonly ledger: InvestmentLedger;
  readonly filter: LedgerFilter;
}

/** Realised gains — desktop / tablet / mobile from one tree (History, MobileHistory boards). */
export function RealisedGainsView({ workspace: w, ledger, filter }: RealisedGainsViewProps) {
  const fyLabel = fmt.fy(w.financialYear.label);
  const y = w.year;
  const beforeCharges = y.total.plus(y.charges);
  return (
    <div className={styles.root}>
      <header className={styles.header}>
        <div>
          <p className={styles.crumb}><Link href="/investments">Investments</Link> / Realised gains</p>
          <h1 className={styles.title}>Realised gains</h1>
        </div>
        <div className={styles.headActions}>
          <nav className={styles.segment} aria-label="Financial year">
            {w.yearOptions.slice(0, 3).reverse().map((key) => (
              <Link key={key} href={`${BASE}?fy=${encodeURIComponent(key)}`} className={styles.segmentItem}
                aria-current={key === w.financialYear.label ? "page" : undefined}>
                {fmt.fy(key)}
              </Link>
            ))}
          </nav>
          <a className={styles.ghost} href={`${BASE}/export?fy=${encodeURIComponent(w.financialYear.label)}`} download>
            Export ITR CSV
          </a>
        </div>
      </header>

      {w.unlinkedIncome.length > 0 && (
        <p className={styles.notice} role="note">
          {w.unlinkedIncome.length} dividend/interest {w.unlinkedIncome.length === 1 ? "entry is" : "entries are"} not linked to a holding
          ({fmt.money(Money.total(w.unlinkedIncome.filter((u) => u.amount.currency.code === "INR").map((u) => u.amount)))}). Shown here only — not added to any total.
        </p>
      )}
      {w.unconvertedHoldings.length > 0 && (
        <p className={styles.notice} role="note">
          No ₹ gain for sales of {w.unconvertedHoldings.join(", ")} (no stored purchase rate or sale-date rate) — left out of the totals, split and tax estimate.
        </p>
      )}
      {w.unattributedSales > 0 && (
        <p className={styles.notice} role="note">
          
          {w.unattributedSales > 0 && <>{w.unattributedSales} sale{w.unattributedSales === 1 ? "" : "s"} could not be matched to a holding.</>}
        </p>
      )}

      <section className={styles.gridTop} aria-label="This year">
        <div className={styles.hero}>
          <p className={styles.eyebrow}>Taxable realised · {fyLabel} · {y.disposals} disposal{y.disposals === 1 ? "" : "s"}</p>
          <p className={`${styles.heroFigure} ${styles.num} ${styles[fmt.tone(y.total)]}`}>{fmt.signed(y.total)}</p>
          <p className={`${styles.heroDetail} ${styles.num}`}>
            {fmt.money(beforeCharges)} before {fmt.money(y.charges)} charges · proceeds {fmt.money(y.proceeds)} on cost {fmt.money(y.costBasis)}
          </p>
          <div className={styles.split}>
            <SplitCell label="Long term" value={fmt.money(w.estimate.longTermTotal)} note="12.5% above ₹1.25 L" />
            <SplitCell label="Short term" value={fmt.money(w.estimate.shortTermTotal)} note="20% on equity" />
            <SplitCell label="Slab-taxed" value={fmt.money(w.estimate.slab)} note="debt funds, FD" />
            <SplitCell label="Income" value={fmt.money(w.income)} note="linked dividends + interest" />
          </div>
          <div className={styles.split}>
            <LifetimeCell figure={w.taxableRealisedLifetime} note="for tax and capital gains" />
            <LifetimeCell figure={w.netRealisedLifetime} note="for profit tracking" />
          </div>
        </div>
        <div className={styles.panel}>
          <Stat label="Estimated tax" note={w.estimate.slabNotEstimated.isPositive ? `+ slab tax on ${fmt.money(w.estimate.slabNotEstimated)}` : w.estimate.longTermTotal.isZero && !w.estimate.shortTermTotal.isZero ? "Short term only so far" : w.estimate.shortTermTotal.isZero && !w.estimate.longTermTotal.isZero ? "Long term only so far" : "At the dated rates"} value={fmt.money(w.estimate.estimatedTax)} />
          <Stat label="Tax-free headroom" note="Long-term exemption left" value={fmt.money(w.estimate.exemptionLeft)} />
          <Stat label="Tax efficiency" note="Gain kept after tax" value={w.estimate.taxEfficiency ? fmt.percent(w.estimate.taxEfficiency, 1) : "—"} />
          <p className={styles.note}>{w.rulesNote}</p>
        </div>
      </section>

      <section className={styles.gridTwo}>
        <TaxPlanner workspace={w} />
        <div className={styles.panel}>
          <div className={styles.panelHead}>
            <p className={styles.eyebrow}>Realised by year</p>
            <span className={styles.small}>
              <span className={`${styles.legendDot} ${styles.barLong}`} aria-hidden />Long
              {"  "}<span className={`${styles.legendDot} ${styles.barShort}`} aria-hidden />Short
            </span>
          </div>
          <YearBars workspace={w} />
          {w.groups.length > 0 && (
            <p className={styles.small}>
              By domain · {w.groups.map((g, i) => (
                <span key={g.key}>{i > 0 && " · "}{g.label} <span className={`${styles.num} ${styles[fmt.tone(g.total)]}`}>{fmt.money(g.total)}</span></span>
              ))}
            </p>
          )}
        </div>
      </section>

      <Ledger ledger={ledger} filter={filter} fy={w.financialYear} />
    </div>
  );
}

function SplitCell({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className={styles.splitCell}>
      <span className={styles.eyebrow}>{label}</span>
      <span className={`${styles.splitValue} ${styles.num}`}>{value}</span>
      <span className={styles.small}>{note}</span>
    </div>
  );
}

function LifetimeCell({ figure, note }: { figure: LabelledFigure; note: string }) {
  return (
    <div className={styles.splitCell}>
      <span className={styles.eyebrow}>{figure.label} · lifetime</span>
      {figure.ok
        ? <span className={`${styles.splitValue} ${styles.num} ${styles[fmt.tone(figure.value)]}`}>{fmt.signed(figure.value)}</span>
        : <span className={styles.unavailable}>Unavailable — {figure.because}</span>}
      <span className={styles.small}>{note}</span>
    </div>
  );
}

function Stat({ label, note, value }: { label: string; note: string; value: string }) {
  return (
    <div className={styles.stat}>
      <div>
        <p className={styles.eyebrow}>{label}</p>
        <p className={styles.note}>{note}</p>
      </div>
      <span className={`${styles.statValue} ${styles.num}`}>{value}</span>
    </div>
  );
}

function TaxPlanner({ workspace: w }: { workspace: RealisedGainsWorkspace }) {
  const p = w.plan;
  const cap = p.exemption.toApproximateNumber() || 1;
  const usedPct = Math.min(100, (p.exemptionUsed.toApproximateNumber() / cap) * 100);
  const plannedPct = Math.min(100 - usedPct, (p.planned.toApproximateNumber() / cap) * 100);
  const isCurrent = FinancialYear.containing(p.yearEnd).label === w.financialYear.label;
  return (
    <div className={styles.panel}>
      <div className={styles.panelHead}>
        <p className={styles.eyebrow}>Tax planner · {p.daysToYearEnd} days to 31 March</p>
        {p.saveUpTo.isPositive && <span className={`${styles.accent} ${styles.num}`}>Save up to {fmt.money(p.saveUpTo)}</span>}
      </div>
      <div>
        <div className={styles.panelHead}>
          <span className={styles.small}>Long-term exemption · {fmt.money(p.exemption)}</span>
          <span className={`${styles.small} ${styles.num}`}>{fmt.money(p.exemptionUsed)} used + {fmt.money(p.planned)} planned</span>
        </div>
        <div className={styles.meter} role="meter" aria-label="Long-term exemption used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(usedPct)}>
          <span className={styles.meterUsed} style={{ width: `${usedPct}%` }} />
          <span className={styles.meterPlanned} style={{ width: `${plannedPct}%` }} />
        </div>
      </div>
      {!isCurrent && <p className={styles.note}>Suggestions are for the current financial year.</p>}
      {p.suggestions.length === 0
        ? <p className={styles.empty}>No lot to act on right now.</p>
        : (
          <ul className={styles.suggestions}>
            {p.suggestions.map((s) => <SuggestionRow key={`${s.kind}:${s.instrumentId}:${s.acquiredOn.toISO()}`} s={s} />)}
          </ul>
        )}
      {w.unpricedForPlan.length > 0 && <p className={styles.note}>Left out, no current price: {w.unpricedForPlan.join(", ")}.</p>}
      <p className={styles.note}>Sell-and-rebuy resets the cost basis; there is no wash-sale rule in India. Not tax advice.</p>
    </div>
  );
}

function SuggestionRow({ s }: { s: HarvestSuggestion }) {
  const units = s.quantity.toDecimalString();
  const text = s.kind === "HARVEST_LONG_TERM_GAIN"
    ? { t: `Sell & rebuy ${units} ${s.label}`, d: `Lot of ${fmt.fullDay(s.acquiredOn)} · long term`, k: "tax-free gain", tone: styles.up }
    : s.kind === "BOOK_LOSS"
      ? { t: `Book the loss on ${units} ${s.label}`, d: "Offsets your short-term gain", k: `saves ${fmt.money(s.taxSaved)}`, tone: styles.down }
      : { t: `Wait on ${units} ${s.label}`, d: `Turns long term on ${s.longTermOn ? fmt.fullDay(s.longTermOn) : "—"}`, k: `saves ${fmt.money(s.taxSaved)}`, tone: styles.accent };
  return (
    <li className={styles.suggestion}>
      <InstitutionMark institution={s.platform} size={24} />
      <div>
        <p className={`${styles.strong} ${styles.flush}`}>{text.t}</p>
        <p className={styles.note}>{text.d}</p>
      </div>
      <div className={styles.suggestionValue}>
        <span className={`${styles.num} ${text.tone}`}>{fmt.signed(s.gain)}</span>
        <span className={styles.small}>{text.k}</span>
      </div>
    </li>
  );
}

function YearBars({ workspace: w }: { workspace: RealisedGainsWorkspace }) {
  const years = [...w.years].sort((a, b) => a.key.localeCompare(b.key)).slice(-5);
  if (years.length === 0) return <p className={styles.empty}>Nothing sold yet.</p>;
  const max = Math.max(1, ...years.map((y) => Math.max(0, y.longTerm.toApproximateNumber()) + Math.max(0, y.shortTerm.toApproximateNumber())));
  const h = (m: Money) => `${Math.max(0, (m.toApproximateNumber() / max) * 120)}px`;
  return (
    <div className={styles.bars} role="img" aria-label={`Realised by year: ${years.map((y) => `${y.key} ${fmt.money(y.total)}`).join(", ")}`}>
      {years.map((y) => (
        <div key={y.key} className={styles.barCol} data-current={y.key === w.financialYear.label}>
          <span className={`${styles.small} ${styles.num} ${y.total.isNegative ? styles.down : ""}`}>{fmt.compact(y.total)}</span>
          <div className={styles.barStack}>
            <span className={styles.barLong} style={{ height: h(y.longTerm) }} />
            <span className={styles.barShort} style={{ height: h(y.shortTerm) }} />
          </div>
          <span className={styles.barLabel}>{fmt.fy(y.key)}</span>
        </div>
      ))}
    </div>
  );
}

function Ledger({ ledger, filter, fy }: { ledger: InvestmentLedger; filter: LedgerFilter; fy: FinancialYear }) {
  return (
    <section className={styles.panelFlush} aria-label="Ledger">
      <div className={styles.panelHead}>
        <p className={styles.eyebrow}>Ledger</p>
        <span className={`${styles.small} ${styles.num}`}>{ledger.count} entries</span>
      </div>
      <form className={styles.filters} action={BASE} method="get" role="search">
        <input type="hidden" name="fy" value={fy.label} />
        <input className={styles.input} type="search" name="q" placeholder="Search" defaultValue={filter.search ?? ""} aria-label="Search holdings" />
        <select className={styles.select} name="domain" defaultValue={filter.assetGroup ?? ""} aria-label="By domain">
          <option value="">By domain · all</option>
          {ledger.assetGroups.map((g) => <option key={g} value={g}>{groupLabel(g)}</option>)}
        </select>
        <select className={styles.select} name="platform" defaultValue={filter.platform ?? ""} aria-label="Platform">
          <option value="">Platform</option>
          {ledger.platforms.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
        <select className={styles.select} name="type" defaultValue={filter.kind ?? ""} aria-label="Entry type">
          <option value="">Buys · Sells · Income</option>
          <option value="TRADES">Buys · Sells</option>
          <option value="BUY">Buys</option>
          <option value="SELL">Sells</option>
          <option value="INCOME">Income</option>
        </select>
        <button type="submit" className={styles.ghost}>Apply</button>
      </form>
      {ledger.months.length === 0 ? (
        <p className={styles.empty}>No entries in {fmt.fy(fy.label)} for this filter.</p>
      ) : (
        <>
          <div className={styles.tableScroll}>
            <table className={styles.table}>
              <caption className="sr-only">Buys, sells and income by month</caption>
              <thead>
                <tr>
                  <th scope="col">Date</th><th scope="col">Holding</th><th scope="col">Type</th>
                  <th scope="col" className={`${styles.right} ${styles.hideTablet}`}>Qty · price</th>
                  <th scope="col" className={styles.right}>Amount</th><th scope="col" className={styles.right}>Taxable realised</th>
                </tr>
              </thead>
              <tbody>
                {ledger.months.map((m) => (
                  <MonthRows key={m.monthKey} month={m} />
                ))}
              </tbody>
            </table>
          </div>
          <ul className={styles.mobileList}>
            {ledger.months.flatMap((m) => [
              <li key={`h${m.monthKey}`} className={styles.mobileItem}>
                <span className={styles.strong}>{fmt.month(m.monthKey)}</span>
                <span className={styles.small}>Sold {fmt.money(m.sold)}</span>
              </li>,
              ...m.entries.map((e) => (
                <li key={e.key} className={styles.mobileItem}>
                  <span className={styles.holdingCell}><InstitutionMark institution={e.platform} size={20} /><span className={styles.strong}>{e.label}</span></span>
                  <span className={`${styles.num} ${styles.strong}`}>{fmt.money(e.amount)}</span>
                  <span className={styles.small}>{fmt.day(e.on)} · {kindLabel(e)}</span>
                  <RealisedCell e={e} />
                </li>
              )),
            ])}
          </ul>
        </>
      )}
    </section>
  );
}

function MonthRows({ month }: { month: InvestmentLedger["months"][number] }) {
  return (
    <>
      <tr className={styles.monthRow}>
        <td colSpan={2}>{fmt.month(month.monthKey)}</td>
        <td colSpan={4} className={`${styles.right} ${styles.num} ${styles.small}`}>
          Bought {fmt.money(month.bought)} · Sold {fmt.money(month.sold)} · Income {fmt.money(month.income)}
        </td>
      </tr>
      {month.entries.map((e) => (
        <tr key={e.key}>
          <td className={styles.num}>{fmt.day(e.on)}</td>
          <td>
            <span className={styles.holdingCell}>
              <InstitutionMark institution={e.platform} size={24} />
              <span>
                <Link href={`/investments/${e.instrumentId}`} className={styles.holdingName}>{e.label}</Link>
                <br /><span className={styles.small}>{e.domainLabel}{e.platform ? ` · ${e.platform}` : ""}</span>
              </span>
            </span>
          </td>
          <td><span className={e.kind === "SELL" ? styles.tagSell : e.kind === "BUY" ? styles.tagBuy : styles.tagIncome}>{kindLabel(e)}</span></td>
          <td className={`${styles.right} ${styles.num} ${styles.hideTablet}`}>{qtyPrice(e)}</td>
          <td className={`${styles.right} ${styles.num} ${styles.strong}`}>{fmt.money(e.amount)}</td>
          <td className={`${styles.right} ${styles.num}`}><RealisedCell e={e} /></td>
        </tr>
      ))}
    </>
  );
}

function RealisedCell({ e }: { e: LedgerEntry }) {
  if (!e.realised) return <span className={styles.muted}>—</span>;
  return <span className={styles[fmt.tone(e.realised)]}>{fmt.signed(e.realised)}{e.term ? ` ${e.term === "LONG" ? "LT" : "ST"}` : ""}</span>;
}

function kindLabel(e: LedgerEntry): string {
  return { BUY: "Buy", SELL: "Sell", DIVIDEND: "Dividend", INTEREST: "Interest" }[e.kind];
}

function qtyPrice(e: LedgerEntry): string {
  if (!e.quantity || e.quantity.isZero) return e.kind === "INTEREST" ? "Payout" : "—";
  const per = e.quantity.perUnit(e.amount);
  const fx = e.fxStamp ? ` @ ₹${e.fxStamp.toDecimalString()}` : "";
  return `${e.quantity.toDecimalString()} × ${fmt.money(per, 2)}${fx}`;
}

