import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { todayInIST } from "@/core/time/today";
import { CHART_SERIES } from "@/ui/charts";
import styles from "@/ui/investments/compare/compare.module.css";
import { CompareSlotStrip } from "@/ui/investments/compare/compare-slot-strip";
import { ComparisonTable } from "@/ui/investments/compare/comparison-table";
import { ComparisonVerdict, ComparisonViewToggle } from "@/ui/investments/compare/comparison-verdict";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import { InvestmentsCompareWiring } from "@/infra/wiring/investments-compare";
import ComparisonChart from "./comparison-chart";
import { CompareSlotSelection, ComparisonRange, ComparisonViewMode } from "./_model/compare-slot-selection";
import { ComparisonVerdictSummariser } from "./_model/comparison-verdict-summariser";
import { OpenLotHoldingPeriodCalculator } from "./_model/open-lot-holding-period-calculator";
import { GrowthOfHundredRebaser } from "./_model/growth-of-hundred-rebaser";
import { InstrumentComparisonTableBuilder } from "./_model/instrument-comparison-table-builder";
import { InvestmentComparisonWorkspace } from "./_model/investment-comparison-workspace";
import { PriceHistoryRiskProfiler } from "./_model/price-history-risk-profiler";

export const metadata: Metadata = { title: "Compare holdings" };

/**
 * Compare 2–4 things the owner holds, on their own money (T-compare LLD:
 * `_architecture/requirements/investments-v3/compare.md`).
 *
 * The selection lives in the URL, so a comparison is a link and the page stays
 * a server component. Figures are composed by `InvestmentComparisonWorkspace`
 * from one `asOf` snapshot; this file only lays them out.
 */
export default async function ComparePage({
  searchParams,
}: {
  searchParams: Promise<{ ids?: string | string[]; range?: string | string[]; view?: string | string[] }>;
}) {
  await connection();
  const selection = new CompareSlotSelection(await searchParams);

  const userId = await currentUserId();
  await ensureSeeded(userId);
  const ports = new InvestmentsCompareWiring(services()).ports();
  const workspace = new InvestmentComparisonWorkspace(
    ports.returns,
    ports.instruments,
    ports.priceHistory,
    ports.taxRegimes,
    new GrowthOfHundredRebaser(),
    new PriceHistoryRiskProfiler(ports.riskFree),
    new InstrumentComparisonTableBuilder(),
    ports.lots,
    new OpenLotHoldingPeriodCalculator(),
  );
  const result = await workspace.compare(userId, todayInIST(), selection);

  const header = (
    <div className={styles.header}>
      <div>
        <p className={styles.eyebrow}>Compare anything you own — or might</p>
        <h1 className={styles.title}>Stock vs fund vs gold, on <i>your</i> money</h1>
      </div>
      <Link href="/investments" className={styles.backLink}>← Investments</Link>
    </div>
  );

  if (!result.ok) {
    return (
      <div className={styles.root}>
        {header}
        <p role="alert" className={styles.notice}>
          <strong>Returns are unavailable.</strong> {result.error.userMessage}
        </p>
      </div>
    );
  }

  const view = result.value;
  const colorOf = (index: number) => CHART_SERIES[index % CHART_SERIES.length];
  const slotIds = view.slots.map((one) => one.instrumentId);
  const otherCurrency = view.otherCurrency;
  const enough = view.slots.length >= CompareSlotSelection.MIN_SLOTS;
  const visibleSections = view.sections.filter((section) => selection.view.shows(section.title));
  const verdict = new ComparisonVerdictSummariser().summarise(visibleSections, view.slots.length);

  return (
    <div className={`${styles.root} ${[styles.slots1, styles.slots2, styles.slots3, styles.slots4][Math.min(4, Math.max(view.slots.length, 1)) - 1]}`}>
      {header}

      <CompareSlotStrip
        maxSlots={CompareSlotSelection.MAX_SLOTS}
        rangeKey={selection.range.key}
        viewKey={selection.view.key}
        slots={view.slots.map((slot, index) => ({
          id: slot.instrumentId,
          symbol: slot.symbol,
          name: slot.name,
          descriptor: slot.descriptor,
          color: colorOf(index),
          logoKey: ports.logos.keyFor({ symbol: slot.symbol, name: slot.name, isFund: slot.isFund })?.value ?? null,
          monogram: ports.monogram.of(slot.name),
          removeHref: selection.hrefWith(slotIds.filter((id) => id !== slot.instrumentId)),
        }))}
        candidates={view.candidates.map((one) => ({
          id: one.instrumentId,
          symbol: one.symbol,
          name: one.name,
          descriptor: one.descriptor,
          selected: slotIds.includes(one.instrumentId),
        }))}
      />

      {view.candidates.length === 0 ? (
        <p role="status" className={styles.notice}>
          <strong>Nothing to compare yet.</strong> Add a holding and its returns will be comparable here.
        </p>
      ) : !enough ? (
        <p role="status" className={styles.notice}>
          <strong>Pick at least two holdings.</strong> One holding on its own is a holding page, not a comparison. Use
          + Add to choose up to {CompareSlotSelection.MAX_SLOTS}.
        </p>
      ) : (
        <>
          {otherCurrency.length > 0 && (
            <p role="status" className={styles.notice}>
              <strong>Only {view.reportingCode} holdings are drawn.</strong>{" "}
              {otherCurrency.map((one) => `${one.symbol} (${one.currencyCode})`).join(", ")}{" "}
              {otherCurrency.length === 1 ? "is" : "are"} priced in another currency and left off the chart: an indexed
              line in a foreign currency leaves out the exchange-rate move. Their returns rows below are in{" "}
              {view.reportingCode}.
            </p>
          )}

          <section className={styles.panel} aria-labelledby="growth-heading">
            <div className={styles.panelHead}>
              <div>
                <p id="growth-heading" className={styles.eyebrow}>Growth of ₹100 · rebased</p>
                <p className={styles.lead}>
                  {view.chart.baseDate ? `Since ${view.chart.baseDate}, the first day every drawn line has a price` : "No shared price history"}
                </p>
              </div>
              <nav className={styles.rangeTabs} aria-label="Chart range">
                {ComparisonRange.ALL.map((range) => (
                  <Link
                    key={range.key}
                    href={selection.hrefWith(slotIds, range.key)}
                    className={styles.rangeTab}
                    aria-current={range.key === selection.range.key ? "page" : undefined}
                  >
                    {range.label}
                  </Link>
                ))}
              </nav>
            </div>
            <ComparisonChart
              series={view.chart.series.map((one) => ({ ...one, color: colorOf(slotIds.indexOf(one.id)) }))}
              data={view.chart.data}
              baseDate={view.chart.baseDate}
              partial={view.chart.partial}
            />
          </section>

          <div className={styles.headerActions}>
            <ComparisonViewToggle
              options={ComparisonViewMode.ALL.map((mode) => ({
                key: mode.key,
                label: mode.label,
                href: selection.hrefWith(slotIds, selection.range.key, mode.key),
                current: mode.key === selection.view.key,
              }))}
            />
          </div>
          <ComparisonVerdict
            slots={verdict.slots.map((one) => ({
              label: view.slots[one.slotIndex].symbol,
              color: colorOf(one.slotIndex),
              rowsWon: one.rowsWon,
              strongest: one.strongest,
            }))}
            leaders={verdict.leaders}
            contestedRows={verdict.contestedRows}
          />
          <ComparisonTable
            columns={view.slots.map((slot, index) => ({ id: slot.instrumentId, label: slot.symbol, color: colorOf(index) }))}
            sections={visibleSections}
          />
          <p className={styles.note}>
            Figures as of {view.asOf}. Returns include realised gains and linked income; worth counts only units still
            held. UNAVAILABLE means the source data is missing — hover or read the reason beneath it.
          </p>
        </>
      )}
    </div>
  );
}
