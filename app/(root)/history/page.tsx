import type { Metadata } from "next";
import { connection } from "next/server";
import { Money } from "@/core/money";
import { FinancialYear } from "@/core/time";
import { todayInIST } from "@/core/time/today";
import { Percentage } from "@/core/numeric";
import { count, rupee } from "@/core/format";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import { unconvertedSalesView } from "./unconverted-sales";
import { UnconvertedSalesBanner } from "./unconverted-sales-banner";
import { RealisedHistory } from "./realised-history";
import { HistoryPeriodSelection, type HistorySearchParams } from "./_model/history-period-selection";
import { HistoryStatementBuilder } from "./_model/history-statement-builder";
import { HistoryPeriodComparison } from "./_model/history-period-comparison";
import { HistoryStatementLoader } from "./_feature/history-statement-loader";
import { HistoryPeriodFilter } from "./_components/history-period-filter";
import { HistoryMonthStatement, Movement } from "./_components/history-month-statement";
import { HistoryFlowChart } from "./_components/history-flow-chart";
import { ComparedTotal } from "./_components/history-compared-total";
import styles from "@/ui/history/history.module.css";

export const metadata: Metadata = { title: "History" };

/**
 * Month by month, for a chosen period, and the financial year's tax lines.
 *
 * Period search params (HistoryPeriodSelection): `?months=6|12|36|60`,
 * `?fy=current`, `?from=YYYY-MM&to=YYYY-MM`; anything else falls back to 12 months.
 * `?compare=prev` adds the same-length window just before it; `/history/export`
 * takes the same params and returns the statement as CSV.
 *
 * Money flow only (H9, 2026-12-29): income, expenses and savings per month from
 * the rebuildable journal projections. History shows no worth figure — Net and
 * Total worth live on /worth and the Dashboard. The tax
 * section names the rule behind every line, so "Why is this ₹37,500?" still has
 * the same answer in three years when the rates have changed.
 */
export default async function Page({ searchParams }: { searchParams: Promise<HistorySearchParams> }) {
  await connection();

  const today = todayInIST();
  const selection = new HistoryPeriodSelection(today);
  const params = await searchParams;
  const period = selection.resolve(params);
  const compare = selection.isComparing(params);
  const previousPeriod = compare ? selection.previous(period) : null;

  const userId = await currentUserId();
  await ensureSeeded(userId);

  const financialYear = FinancialYear.containing(today);
  const { reports, repositories } = services();

  /*
   * The user's own circumstances, from `/settings`. When nothing is stored the
   * report still runs at the top slab, so the figure is a ceiling rather than an
   * underestimate, and the section says which of the two it is looking at.
   */
  const storedTax = await repositories.taxSettings.findFor(userId, financialYear);
  const taxSettings = {
    isAssumed: storedTax === null,
    settings: {
      slabRate: storedTax?.marginalSlabRate ?? Percentage.of("30"),
      totalIncome: storedTax?.totalIncome ?? Money.zero(),
      residentStatus: storedTax?.residentStatus ?? ("RESIDENT" as const),
    },
  };

  const loader = new HistoryStatementLoader(repositories.balances);
  const [ledger, previousLedger, tax, instruments] = await Promise.all([
    loader.load(userId, period),
    previousPeriod ? loader.load(userId, previousPeriod) : Promise.resolve(null),
    reports.tax.execute({ userId, financialYear, settings: taxSettings.settings }),
    repositories.instruments.list(userId, { includeClosed: true }),
  ]);
  const instrumentNames = new Map(instruments.map((instrument) => [instrument.id.value, instrument.name]));
  const unconvertedSales = tax.ok ? unconvertedSalesView(tax.value.unconverted, (id) => instrumentNames.get(id)) : null;

  const builder = new HistoryStatementBuilder();
  const statement = builder.build(ledger);
  const comparison = previousLedger ? new HistoryPeriodComparison().compare(ledger, previousLedger, period.months) : null;
  const taxSummary =
    tax.ok
      ? builder.taxSummary(
          tax.value.events.map((event) => event.gain),
          tax.value.assessment.lines.map((line) => line.taxableAmount),
          tax.value.assessment.totalTax,
        )
      : null;
  const monthLabel = (monthKey: string) => selection.monthLabel(monthKey);

  return (
    <div className={styles.root}>
      <div className={styles.inner}>
        <header className={styles.header}>
          <div className={styles.headText}>
            <p className={styles.eyebrow}>History · Money in and out</p>
            <h1 className={styles.title}>How your money moved</h1>
            <p className={styles.lead}>Counts every rupee entering or leaving your accounts. Moves between your own accounts are left out.</p>
            <a href="/worth" className={styles.ghostButton}>Net worth and Total worth live on Worth →</a>
          </div>
        </header>

        <HistoryPeriodFilter
          period={period}
          options={selection.options(compare)}
          maxMonth={today.toMonthKey()}
          compare={compare}
          compareHref={selection.compareToggleHref(period, compare)}
          exportHref={selection.exportHref(period, compare)}
        />

        {!statement.hasFlows ? (
          <div className={styles.empty} role="status">
            <p className={styles.emptyTitle}>No income or expenses in this period</p>
            <p className={styles.muted}>Record a month of activity, or choose a longer period, and it will appear here.</p>
          </div>
        ) : (
          <section className={styles.overview} aria-label="Saved this period">
            <div className={styles.hero}>
              <p className={styles.eyebrow}>Saved · {period.label}</p>
              <p className={`${styles.heroFigure} ${styles.num}`}>
                <Movement value={statement.totals.saved} />
              </p>
              <div className={styles.heroChange}>
                <span className={styles.num}>Savings rate {statement.totals.savingsRate ?? "—"}</span>
                <span>{period.phrase}</span>
              </div>
              {comparison && previousPeriod && (
                <dl className={styles.heroCompare} aria-label={`Compared with ${previousPeriod.label}`}>
                  <div>
                    <dt className={styles.eyebrow}>vs {previousPeriod.label}</dt>
                    <dd><ComparedTotal figure={comparison.totals.saved} /></dd>
                  </div>
                  <div>
                    <dt className={styles.eyebrow}>Savings rate then</dt>
                    <dd><ComparedTotal figure={comparison.totals.savingsRate} /></dd>
                  </div>
                </dl>
              )}
              <div className={styles.rule} aria-hidden />
              <div className={styles.heroSplit}>
                <div>
                  <p className={styles.eyebrow}>Income</p>
                  <p className={`${styles.heroSplitValue} ${styles.num}`}>{statement.totals.income}</p>
                  {comparison && <ComparedTotal figure={comparison.totals.income} />}
                </div>
                <div>
                  <p className={styles.eyebrow}>Expenses</p>
                  <p className={`${styles.heroSplitValue} ${styles.num}`}>{statement.totals.expense}</p>
                  {comparison && <ComparedTotal figure={comparison.totals.expense} />}
                </div>
              </div>
            </div>
            <div className={styles.chart}>
              <HistoryFlowChart
                points={statement.chart.map((point) => ({
                  month: monthLabel(point.monthKey),
                  incomeMinor: point.incomeMinor,
                  expenseMinor: point.expenseMinor,
                }))}
              />
            </div>
          </section>
        )}

        <section aria-label="Totals for the period" className={styles.totals}>
          <div className={styles.total}>
            <span className={styles.eyebrow}>Realised gain · FY {financialYear.label}</span>
            <span className={`${styles.totalValue} ${styles.num}`}>
              {taxSummary ? <Movement value={taxSummary.gain} /> : "—"}
            </span>
          </div>
        </section>

        {statement.rows.length > 0 && (
          <section className={styles.section} aria-labelledby="history-months">
            <div className={styles.sectionHead}>
              <div className={styles.sectionTitleGroup}>
                <span className={styles.eyebrow}>Statement</span>
                <h2 id="history-months" className={styles.sectionTitle}>Month by month</h2>
              </div>
              <span className={styles.muted}>Newest first · {period.label}</span>
            </div>
            <HistoryMonthStatement
              statement={statement}
              periodLabel={period.label}
              monthLabel={monthLabel}
              comparison={comparison?.months ?? null}
            />
          </section>
        )}

        {tax.ok && (
          <section className={styles.section} aria-labelledby="history-tax">
            <div className={styles.sectionTitleGroup}>
              <span className={styles.eyebrow}>Tax · FY {financialYear.label}</span>
              <h2 id="history-tax" className={styles.sectionTitle}>Every line, with its rule</h2>
              <p className={styles.muted}>
                {taxSettings.isAssumed
                  ? "No tax settings are stored for this year, so slab income is computed at 30%: a ceiling, not an underestimate. Set your marginal rate on Settings."
                  : `Slab income is computed at your stored marginal rate of ${taxSettings.settings.slabRate.toFixed(2)}%.`}
              </p>
            </div>
            <div className={styles.scrollBox}>
              <UnconvertedSalesBanner view={unconvertedSales} />
            </div>
            {tax.value.events.length === 0 ? (
              <div className={styles.empty}>
                <p className={styles.emptyTitle}>Nothing sold this financial year</p>
                <p className={styles.muted}>There is no capital gain to report.</p>
              </div>
            ) : (
              <>
                {taxSummary && (
                  <div className={styles.totals}>
                    <div className={styles.total}>
                      <span className={styles.eyebrow}>Disposals</span>
                      <span className={`${styles.totalValue} ${styles.num}`}>{count(tax.value.events.length)}</span>
                    </div>
                    <div className={styles.total}>
                      <span className={styles.eyebrow}>Gain before relief</span>
                      <span className={`${styles.totalValue} ${styles.num}`}><Movement value={taxSummary.gain} /></span>
                    </div>
                    <div className={styles.total}>
                      <span className={styles.eyebrow}>Taxable</span>
                      <span className={`${styles.totalValue} ${styles.num}`}>{taxSummary.taxable}</span>
                    </div>
                    <div className={styles.total}>
                      <span className={styles.eyebrow}>Tax</span>
                      <span className={`${styles.totalValue} ${styles.num}`}>{taxSummary.tax}</span>
                    </div>
                  </div>
                )}
                <ul className={styles.lines} aria-label="Tax lines with their rule">
                  {tax.value.assessment.lines.map((line, index) => (
                    <li key={`${line.eventId}-${index}`} className={styles.line}>
                      <div className={styles.lineText}>
                        <div className={styles.lineLabel}>{line.label}</div>
                        <div className={styles.lineSub}>{line.bucket} · rule version {line.ruleVersion}</div>
                      </div>
                      <span className={styles.chip}>{line.rule}</span>
                      <span className={`${styles.lineValue} ${styles.num}`}>
                        {rupee(line.taxableAmount, 0)} taxable · tax {rupee(line.tax, 0)}
                      </span>
                    </li>
                  ))}
                </ul>

                {tax.value.realised && tax.value.realised.length > 0 && (
                  <div className={styles.scrollBox}>
                    <RealisedHistory
                      rows={tax.value.realised}
                      nameOf={(id) => instrumentNames.get(id)}
                      sttNotDeducted={tax.value.sttNotDeducted ?? null}
                      taxCredits={tax.value.taxCredits ?? null}
                    />
                  </div>
                )}

                {tax.value.assessment.warnings.length > 0 && (
                  <ul className={styles.warnings}>
                    {tax.value.assessment.warnings.map((warning) => <li key={warning}>{warning}</li>)}
                  </ul>
                )}
              </>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
