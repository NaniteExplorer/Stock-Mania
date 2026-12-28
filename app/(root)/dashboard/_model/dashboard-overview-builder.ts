/**
 * Dashboard overview (dashboard-worth-disclosure-redesign.md, steps 8 and 11):
 * action items, KPI summaries and financial-health triage, plus every `?panel=`
 * key that exists on this render. Every figure comes from `DashboardInputs`,
 * which the page reads once.
 */
import { ActionItemBuilder, DEFAULT_ACTION_ITEM_ROUTES, type ActionItem } from "./action-item-builder";
import { FinancialHealthTriage, type FinancialHealthTriageResult } from "./financial-health-triage";
import { DEFAULT_KPI_THRESHOLDS, KpiAssessmentPolicy, KpiSummaryBuilder, type KpiSummary } from "./kpi-summary-builder";
import type { DashboardInputs } from "./net-worth-summary-builder";

export interface DashboardOverview {
  readonly actionItems: readonly ActionItem[];
  readonly kpis: readonly KpiSummary[];
  readonly health: FinancialHealthTriageResult;
  /** Every panel key that exists on this render. */
  readonly panelKeys: ReadonlySet<string>;
}

/** The panel listing all financial-health pillars. */
export const FINANCIAL_HEALTH_PANEL = "financial-health";

export class DashboardOverviewBuilder {
  constructor(
    private readonly actionItems: ActionItemBuilder,
    private readonly kpis: KpiSummaryBuilder,
    private readonly triage: FinancialHealthTriage,
  ) {}

  /** The production wiring: default routes, thresholds and the 0.70 pillar bar. */
  static standard(): DashboardOverviewBuilder {
    return new DashboardOverviewBuilder(
      new ActionItemBuilder(DEFAULT_ACTION_ITEM_ROUTES),
      new KpiSummaryBuilder(new KpiAssessmentPolicy(DEFAULT_KPI_THRESHOLDS)),
      new FinancialHealthTriage(0.7),
    );
  }

  build(input: DashboardInputs): DashboardOverview {
    const actionItems = this.actionItems.build(input);
    const kpis = this.kpis.build(input);
    return {
      actionItems, kpis, health: this.triage.triage(input.card),
      panelKeys: new Set([...actionItems.map((m) => m.key), ...kpis.map((s) => s.key), FINANCIAL_HEALTH_PANEL]),
    };
  }
}
