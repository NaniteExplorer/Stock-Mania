import "server-only";
import { Money } from "@/core/money";
import { todayInIST } from "@/core/time/today";
import { FinancialYear, CalendarDate } from "@/core/time";
import { Rate } from "@/core/numeric";
import { rupee } from "@/core/format";
import { currentUserId, services } from "@/infra/container";
import type { NpsPlanView } from "./nps-plan";
import { bpsToPercent, NPS_CLASSES } from "./nps-plan-schema";
import type { ClassBps } from "@/domain/nps-projection";
import type { GetNpsProjectionsOutput } from "@/app/nps-projection.usecases";
import type { DepositPosition } from "@/app/lending.usecases";
import type { FundingAccount, WalletAccountChoice } from "./add-deposit-form";
import { CashAsset } from "@/domain/assets";
import { EmployeeProvidentFund, FixedDeposit, NationalPensionSystem, PublicProvidentFund, RecurringDeposit } from "@/domain/deposits";
import { closureTermsOf } from "@/domain/deposit-closure-preview";
import { officialTimelines, rateHistory, type OfficialRateRow, type RateTimeline } from "@/domain/scheme-rate-history";
import type { OfficialRateView } from "@/app/lending.usecases";
import type { DeleteSummary, EditableDeposit, InstalmentRow, LifecycleProps } from "./deposit-lifecycle";
import { instalmentStates } from "@/domain/deposit-events";
import type { PpfClosureView, RateYearView, SchemeProps, SchemeRowView, SipView } from "./scheme-contributions";
import { LEGACY_ROW_PREFIX, activeSip, type SchemeRow, type SipConfig } from "@/domain/scheme-contribution";
import { describeDepositFootprint, describeReversal, describeImportCounts } from "@/domain/account-reset";

/**
 * Server-side loading and view-model building shared by /deposits and
 * /deposits/[depositId] (audit D). Every read is user-scoped through the existing
 * use cases; nothing here mutates.
 */
type UserId = Awaited<ReturnType<typeof currentUserId>>;
type Today = ReturnType<typeof todayInIST>;

export type DepositsContext = Awaited<ReturnType<typeof loadDepositsContext>>;

/** Everything both deposit pages read. `only` limits the per-deposit delete preview to one account. */
export async function loadDepositsContext(userId: UserId, today: Today, only?: string) {
  // Horizons come from the same Worth lines the Worth page edits; loaded alongside the deposits.
  const worthPromise = services().plans.worth.execute({ userId, asOf: today }).catch((error: unknown) => {
    console.error("Deposits: horizons could not be loaded", error);
    return null;
  });
  const result = await services().lending.listDeposits.execute({ userId, asOf: today });
  if (!result.ok) throw new Error(result.error.message);
  const { positions, total, unvalued } = result.value;
  const worthResult = await worthPromise;
  const npsPfms = positions.some((position) => position.scheme?.kind === "NPS")
    ? await services().lending.listNpsFundManagers.execute().catch(() => null)
    : null;
  const horizons = new Map((worthResult?.ok ? worthResult.value.lines : []).filter((line) => line.kind === "ACCOUNT").map((line) => [line.id, line]));
  const fundingAccounts = await loadFundingAccounts(userId);
  const walletAccounts = await loadWalletAccounts(userId);
  const rateRowsResult = await services().lending.listSchemeRateRows.execute({ userId });
  const rateRows = rateRowsResult.ok ? rateRowsResult.value : [];
  const officialResult = await services().lending.listOfficialRates.execute({ userId }).catch(() => null);
  const officialRates: readonly OfficialRateView[] | null = officialResult?.ok ? officialResult.value : null;
  const timelines = officialRates && officialRates.length > 0 ? officialTimelines(officialRates.map(officialRow)) : undefined;
  const splitsResult = await services().lending.listDepositSplits.execute({ userId });
  const splits = splitsResult.ok ? splitsResult.value : [];
  const walletStatusResult = await services().lending.listDepositWalletStatus.execute({ userId }).catch(() => null);
  const walletStatus = new Map((walletStatusResult?.ok ? walletStatusResult.value : []).map((s) => [s.accountId, s]));
  // The projection is an estimate kept apart from every total; a failure only hides it.
  const npsResult = await services().lending.npsProjections.execute({ userId, asOf: today }).catch(() => null);
  const nps: GetNpsProjectionsOutput | null = npsResult?.ok ? npsResult.value : null;
  const npsPlans = new Map((nps?.items ?? []).map((item) => [item.accountId, item.plan]));
  const deleteSummaries = await loadDeleteSummaries(userId,
    positions.map((position) => position.deposit.account.id).filter((id) => only === undefined || id.value === only));
  return { userId, today, positions, total, unvalued, horizons, npsPfms, fundingAccounts, walletAccounts, rateRows, officialRates, timelines, splits, walletStatus, nps, npsPlans, deleteSummaries };
}

export function isEnded(position: DepositPosition): boolean {
  return position.status === "CLOSED" || position.status === "MATURED" || position.status === "RENEWED";
}

/** FD/RD lifecycle props, or null for a scheme. */
export function lifecycleProps(position: DepositPosition, ctx: DepositsContext): LifecycleProps | null {
  const { deposit } = position;
  if (!(deposit instanceof FixedDeposit || deposit instanceof RecurringDeposit)) return null;
  return {
    accountId: deposit.account.id.value,
    name: deposit.displayName,
    status: position.status,
    actions: position.actions,
    terms: closureTermsOf(deposit),
    maturesOn: position.maturesOn?.toISO() ?? "",
    maturityValue: rupee(deposit.maturityValue()),
    accounts: ctx.fundingAccounts ?? [],
    accountsFailed: ctx.fundingAccounts === null,
    today: ctx.today.toISO(),
    instalments: deposit instanceof RecurringDeposit ? instalmentRows(deposit, position.events, ctx.today) : undefined,
  };
}

/** PPF / EPF / NPS scheme props, or null for an FD/RD. */
export function schemeProps(position: DepositPosition, ctx: DepositsContext): SchemeProps | null {
  const { deposit, scheme } = position;
  if (!scheme || deposit instanceof FixedDeposit || deposit instanceof RecurringDeposit) return null;
  const id = deposit.account.id.value;
  const split = ctx.splits.find((s) => s.accountId === id);
  const today = ctx.today;
  return {
    accountId: id,
    name: deposit.displayName,
    kind: scheme.kind,
    rows: scheme.rows.map(schemeRowView),
    sip: sipView(scheme.sip, today),
    unitsPending: scheme.unitsPending,
    accounts: ctx.fundingAccounts ?? [],
    accountsFailed: ctx.fundingAccounts === null,
    today: today.toISO(),
    ended: isEnded(position),
    ppfClosure: deposit instanceof PublicProvidentFund ? ppfClosureView(deposit, today) : undefined,
    npsSplit: deposit instanceof NationalPensionSystem && deposit.terms.tier === "TIER_I" ? {
      toAccountId: split?.toAccountId ?? null,
      percent: split ? Number(split.share.toFixed(2)).toString() : null,
      tier2: ctx.positions.filter((p) => p.deposit instanceof NationalPensionSystem && p.deposit.terms.tier === "TIER_II").map((p) => ({ id: p.deposit.account.id.value, name: p.deposit.displayName })),
    } : undefined,
    walletAccountName: ctx.walletStatus.get(id)?.walletAccountName ?? null,
    rates: scheme.kind === "NPS" ? undefined : withInterest(deposit as PublicProvidentFund | EmployeeProvidentFund, rateHistory({
      scheme: scheme.kind,
      openedOn: (deposit as PublicProvidentFund | EmployeeProvidentFund).terms.openedOn.toISO(),
      today: today.toISO(),
      shared: new Map(ctx.rateRows.filter((r) => r.schemeKey === scheme.kind).map((r) => [r.financialYear, percentText(r.rate)])),
      own: new Map(ctx.rateRows.filter((r) => r.schemeKey === id).map((r) => [r.financialYear, percentText(r.rate)])),
      fallback: deposit instanceof PublicProvidentFund && deposit.terms.rate ? percentText(deposit.terms.rate) : null,
      timeline: timelineFor(ctx.timelines, scheme.kind),
    })),
    officialRates: scheme.kind === "NPS" ? undefined : ctx.officialRates,
    npsPlan: deposit instanceof NationalPensionSystem && ctx.nps ? npsPlanView(deposit.terms.tier, ctx.npsPlans.get(id) ?? null) : undefined,
  } as SchemeProps;
}

export function editableDeposit(position: DepositPosition, ctx: DepositsContext): EditableDeposit {
  const { deposit } = position;
  const rateText = (rate: Rate) => Number(rate.percent.toFixed(4)).toString();
  return {
    accountId: deposit.account.id.value,
    name: deposit.account.name,
    institution: deposit.account.institution,
    kind: deposit.kind,
    rate: deposit instanceof FixedDeposit || deposit instanceof RecurringDeposit
      ? rateText(deposit.terms.rate)
      // PPF: its own rate, or "" when it uses the shared yearly rates (QA 2026-12-22:
      // pre-filling the shared rate made an unchanged save convert the account).
      : deposit instanceof PublicProvidentFund
        ? (deposit.terms.rate ? rateText(deposit.terms.rate) : "")
        : null,
    ratePlaceholder: deposit instanceof PublicProvidentFund && !deposit.terms.rate
      ? (() => { const rate = deposit.rateFor(FinancialYear.containing(ctx.today).label); return rate ? rateText(rate) : undefined; })()
      : undefined,
    maturesOn: deposit instanceof FixedDeposit ? deposit.terms.maturesOn.toISO() : null,
    openedOn: deposit instanceof FixedDeposit || deposit instanceof RecurringDeposit ? deposit.terms.openedOn.toISO() : "",
    months: deposit instanceof RecurringDeposit ? deposit.terms.months : null,
    autoDebit: deposit instanceof RecurringDeposit ? deposit.terms.autoDebit !== false : null,
    walletAccountName: ctx.walletStatus.get(deposit.account.id.value)?.walletAccountName ?? null,
    ended: isEnded(position),
  } as EditableDeposit;
}

/** Phase 2: each FY's estimated and actual interest from the schedule, on the rate rows. */
export function withInterest(deposit: PublicProvidentFund | EmployeeProvidentFund, rates: readonly RateYearView[]): RateYearView[] {
  const byYear = new Map<string, { estimated: Money; actual: Money | null }>();
  try {
    for (const row of deposit.schedule().rows) {
      byYear.set(FinancialYear.containing(row.on).label, row.estimatedInterest
        ? { estimated: row.estimatedInterest, actual: row.interest }
        : { estimated: row.interest, actual: null });
    }
  } catch {
    // A schedule that cannot be worked out leaves the interest columns as "—".
  }
  return rates.map((year) => {
    const found = byYear.get(year.financialYear);
    return {
      ...year,
      estimated: found?.estimated.toDecimalString() ?? null,
      actual: found?.actual?.toDecimalString() ?? null,
      difference: found?.actual ? found.actual.minus(found.estimated).toDecimalString() : null,
    };
  });
}

/** The view row back to the domain row `officialTimelines` reads (no new use case needed). */
function officialRow(view: OfficialRateView): OfficialRateRow {
  return {
    id: view.id,
    scheme: view.scheme,
    effectiveFrom: CalendarDate.parse(view.effectiveFrom),
    rate: Rate.annual(view.percent, "ACT_365F"),
    declaredOn: view.declaredOn ? CalendarDate.parse(view.declaredOn) : null,
    sourceNote: view.sourceNote,
  };
}

function timelineFor(timelines: Record<"PPF" | "EPF", RateTimeline> | undefined, kind: string): RateTimeline | undefined {
  return timelines && (kind === "PPF" || kind === "EPF") ? timelines[kind] : undefined;
}

/** "7.1" from a Rate: trailing zeros trimmed. */
function percentText(rate: Rate): string {
  return Number(rate.percent.toFixed(4)).toString();
}

/** Slice 3: plain props for the client contributions sheet. */
function schemeRowView(row: SchemeRow): SchemeRowView {
  return {
    id: row.id,
    kind: row.kind,
    source: row.source,
    on: row.on.toISO(),
    financialYear: row.financialYear,
    amount: row.amount.toDecimalString(),
    employee: row.employee.toDecimalString(),
    employer: row.employer.toDecimalString(),
    voluntary: row.voluntary.toDecimalString(),
    npsScheme: row.npsScheme,
    units: row.units?.toDecimalString() ?? null,
    nav: row.nav?.toMoney().toDecimalString() ?? null,
    sipDueOn: row.sipDueOn?.toISO() ?? null,
    derived: row.derived,
    legacy: row.id?.startsWith(LEGACY_ROW_PREFIX) ?? false,
    fromAccountId: row.fromAccountId,
  };
}

function percentMap(bps: ClassBps | null): NpsPlanView["returns"] {
  return bps ? Object.fromEntries(NPS_CLASSES.map((c) => [c, bpsToPercent(bps[c])])) as Record<(typeof NPS_CLASSES)[number], string> : null;
}

function npsPlanView(tier: "TIER_I" | "TIER_II", plan: GetNpsProjectionsOutput["items"][number]["plan"]): NpsPlanView {
  return {
    tier,
    choice: plan?.choice ?? null,
    allocation: percentMap(plan?.allocation ?? null),
    returns: percentMap(plan?.returns ?? null),
    targetDate: plan?.targetDate?.toISO() ?? null,
    subscriber: plan?.subscriber ?? "NON_GOVT",
  };
}

function sipView(sip: SipConfig | null, today: ReturnType<typeof todayInIST>): SipView | null {
  const plan = activeSip(sip, today) ?? sip?.segments.find((segment) => segment.endOn === null) ?? null;
  if (!plan) return null;
  return {
    startOn: plan.startOn.toISO(),
    day: plan.day,
    amount: plan.amount.toDecimalString(),
    employee: plan.employee.toDecimalString(),
    employer: plan.employer.toDecimalString(),
    voluntary: plan.voluntary.toDecimalString(),
    fromAccountId: plan.fromAccountId,
    npsScheme: plan.npsScheme,
    mode: plan.mode,
    frequency: plan.frequency,
  };
}

/** Every due RD instalment with its state, for the Instalments sheet. */
function instalmentRows(
  deposit: RecurringDeposit,
  events: Parameters<typeof instalmentStates>[0],
  today: ReturnType<typeof todayInIST>,
): InstalmentRow[] {
  const { paid, missed } = instalmentStates(events);
  const auto = deposit.terms.autoDebit !== false;
  return deposit.instalmentsDueBy(today).map((n) => ({
    n,
    dueOn: deposit.instalmentDueOn(n).toISO(),
    state: paid.has(n) ? "recorded" : missed.has(n) ? "missed" : auto ? "auto" : "due",
  }));
}

/** Delete-preview copy per deposit account; a failed read is absent (the sheet says so). */
async function loadDeleteSummaries(
  userId: Awaited<ReturnType<typeof currentUserId>>,
  accountIds: readonly import("@/domain/accounts").AccountId[],
): Promise<ReadonlyMap<string, DeleteSummary>> {
  const entries = await Promise.all(
    accountIds.map(async (accountId) => {
      try {
        const preview = await services().accountReset.preview.execute({ userId, accountId });
        if (!preview.ok) return null;
        const { footprint, deposit, reversals, deletionRefusal } = preview.value;
        const summary: DeleteSummary = {
          imports: footprint.imports > 0 ? describeImportCounts(footprint) : null,
          depositRows: describeDepositFootprint(deposit),
          reversals: reversals.map(describeReversal),
          refusal: deletionRefusal,
        };
        return [accountId.value, summary] as const;
      } catch {
        return null;
      }
    }),
  );
  return new Map(entries.filter((entry): entry is readonly [string, DeleteSummary] => entry !== null));
}

const GROUP_CODES = new Set(["Assets:Bank", "Assets:Cash", "Assets:Wallets"]);

/** Open cash-like accounts a new deposit can be paid from; `null` if they could not be read. */
async function loadFundingAccounts(userId: Awaited<ReturnType<typeof currentUserId>>): Promise<FundingAccount[] | null> {
  try {
    const accounts = await services().repositories.accounts.list(userId, { includeClosed: false });
    return accounts
      .filter((account) => !account.isClosed && CashAsset.classify(account) !== null && !GROUP_CODES.has(account.code.toString()))
      .map((account) => ({
        id: account.id.value,
        label: account.institution ? `${account.displayName} — ${account.institution}` : account.displayName,
      }));
  } catch {
    return null;
  }
}

/** Interest earned: value today minus money put in; zero once a deposit has paid out. */
export function earnedOf(position: { value: Money; invested: Money; status: string }): Money {
  if (position.status === "CLOSED" || position.status === "MATURED" || position.status === "RENEWED") return Money.zero(position.value.currency);
  return position.value.minus(position.invested);
}

/** PPF premature-closure terms for today, for the Close early sheet. */
function ppfClosureView(deposit: PublicProvidentFund, today: ReturnType<typeof todayInIST>): PpfClosureView {
  const closure = deposit.prematureClosure(today);
  return {
    earliestOn: deposit.earliestClosureOn.toISO(),
    eligible: today.isOnOrAfter(deposit.earliestClosureOn) && today.isBefore(deposit.maturesOn),
    proceeds: closure.proceeds.toDecimalString(),
    normalValue: closure.normalValue.toDecimalString(),
    penaltyImpact: closure.penaltyImpact.toDecimalString(),
  };
}

/** Value on the maturity date; an ended or un-projectable deposit falls back to today's value. */
export function maturityValueOf(position: { deposit: unknown; value: Money; status: string }): Money {
  if (position.status !== "ACTIVE" && position.status !== "MATURITY_DUE") return position.value;
  const { deposit } = position;
  if (deposit instanceof FixedDeposit || deposit instanceof RecurringDeposit) return deposit.maturityValue();
  if (deposit instanceof PublicProvidentFund) return deposit.schedule().maturityValue;
  return position.value;
}

/** Library gap (F.7 Recompose A): FigureCell has no gain/loss tone; applied here with tokens. */
export function signTone(value: Money): string | undefined {
  return value.isNegative ? "text-(--loss)" : value.isPositive ? "text-(--gain)" : undefined;
}

export const KIND_LABELS: Record<string, string> = {
  FIXED_DEPOSIT: "Fixed deposit",
  RECURRING_DEPOSIT: "Recurring deposit",
  PPF: "PPF",
  EPF: "EPF",
  NPS: "NPS",
};

/**
 * Every Wallet account (none hidden), as plain props for the add form's picker.
 * Unlinked first, then linked; alphabetical within each. Null when Wallet is not
 * connected or the read fails, so the form shows the "connect Wallet" message.
 */
async function loadWalletAccounts(userId: Awaited<ReturnType<typeof currentUserId>>): Promise<WalletAccountChoice[] | null> {
  try {
    const data = await services().wallet.view.execute({ userId });
    if (!data.connected) return null;
    const names = new Map(data.koshAccounts.map((account) => [account.id, account.name]));
    return data.accounts
      .map((account) => ({
        walletAccountId: account.walletAccountId,
        name: account.name,
        type: account.type,
        archived: account.archived,
        linkedTo: account.koshAccountId ? names.get(account.koshAccountId) ?? "another Kosh account" : null,
      }))
      .sort((a, b) => Number(a.linkedTo !== null) - Number(b.linkedTo !== null) || a.name.localeCompare(b.name));
  } catch {
    return null;
  }
}
