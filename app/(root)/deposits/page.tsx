import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Money } from "@/core/money";
import { todayInIST } from "@/core/time/today";
import { FinancialYear } from "@/core/time";
import { count, rupee, unknown, type Figure } from "@/core/format";
import { Kpi, KpiStrip, Masthead, Page as PageShell, Panel } from "@/components/ui/page-shell";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ActionCell, FigureCell, FigureText, TextCell } from "@/components/ui/data-cell";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { InstitutionMark } from "@/ui/provider-picker";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import MaturityLadder from "./maturity-ladder";
import NpsProjections from "./nps-projection";
import type { NpsPlanView } from "./nps-plan";
import { bpsToPercent, NPS_CLASSES } from "./nps-plan-schema";
import { estimatedNpsValue, NPS_ESTIMATE_RETURN_BPS, type ClassBps } from "@/domain/nps-projection";
import type { GetNpsProjectionsOutput } from "@/app/nps-projection.usecases";
import AddDepositForm, { type FundingAccount, type WalletAccountChoice } from "./add-deposit-form";
import { CashAsset } from "@/domain/assets";
import { EmployeeProvidentFund, FixedDeposit, NationalPensionSystem, PublicProvidentFund, RecurringDeposit } from "@/domain/deposits";
import { closureTermsOf } from "@/domain/deposit-closure-preview";
import { officialTimelines, rateHistory, type OfficialRateRow, type RateTimeline } from "@/domain/scheme-rate-history";
import { CalendarDate } from "@/core/time";
import { Rate } from "@/core/numeric";
import type { OfficialRateView } from "@/app/lending.usecases";
import DepositLifecycle, { DeleteDeposit, DepositStatusBadge, EditDepositButton, type DeleteSummary, type InstalmentRow } from "./deposit-lifecycle";
import { instalmentStates } from "@/domain/deposit-events";
import { RowMenu } from "./row-menu";
import { DepositHorizon } from "./deposit-horizon";
import { NpsFundManager } from "./nps-fund-manager";
import cardStyles from "@/ui/deposits/deposits-table.module.css";
import SchemeContributions, { type PpfClosureView, type RateYearView, type SchemeRowView, type SipView } from "./scheme-contributions";
import type { DepositWalletStatus } from "@/app/deposit-wallet-bridge.usecases";
import { LEGACY_ROW_PREFIX, activeSip, type SchemeRow, type SipConfig } from "@/domain/scheme-contribution";
import { describeDepositFootprint, describeReversal, describeImportCounts } from "@/domain/account-reset";

export const metadata: Metadata = { title: "Deposits" };

/**
 * Deposits and retirement schemes.
 *
 * Two figures per deposit, deliberately: what it is **worth**, computed from its
 * terms, and what the **journal has recorded**. They differ by the interest that
 * has accrued and not yet been credited, which is a real fact about a real deposit
 * rather than a discrepancy — and naming it is what stops someone "fixing" the
 * ledger to match, or the value to match the ledger.
 *
 * NPS is priced from a NAV rather than accrued. Slice 3: with no NAV here it is
 * listed at cost (money paid in) and flagged "units pending"; one with nothing
 * recorded at all stays in the "not valued" list.
 */
export default async function Page() {
  await connection();

  const userId = await currentUserId();
  await ensureSeeded(userId);

  const today = todayInIST();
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

  // "Paid from" choices: open bank, cash and wallet accounts, as the import form lists them.
  const fundingAccounts = await loadFundingAccounts(userId);
  // Phase 2: every Wallet account, for the Wallet-mode SIP picker; null = not connected or unreadable.
  const walletAccounts = await loadWalletAccounts(userId);
  const rateRowsResult = await services().lending.listSchemeRateRows.execute({ userId });
  const rateRows = rateRowsResult.ok ? rateRowsResult.value : [];
  // Phase 2 step 2: the editable official rates; the Rates sheet uses the same timeline as the maths.
  const officialResult = await services().lending.listOfficialRates.execute({ userId }).catch(() => null);
  const officialRates: readonly OfficialRateView[] | null = officialResult?.ok ? officialResult.value : null;
  const timelines = officialRates && officialRates.length > 0 ? officialTimelines(officialRates.map(officialRow)) : undefined;
  const splitsResult = await services().lending.listDepositSplits.execute({ userId });
  const splits = splitsResult.ok ? splitsResult.value : [];
  // Phase 2: which deposits are fed by a Wallet account; a failed read just hides the status line.
  const walletStatusResult = await services().lending.listDepositWalletStatus.execute({ userId }).catch(() => null);
  const walletStatus = new Map((walletStatusResult?.ok ? walletStatusResult.value : []).map((s) => [s.accountId, s]));
  // NPS plan step 6: the projection is an estimate kept apart from every total; a failure only hides it.
  const npsResult = await services().lending.npsProjections.execute({ userId, asOf: today }).catch(() => null);
  const nps: GetNpsProjectionsOutput | null = npsResult?.ok ? npsResult.value : null;
  const npsPlans = new Map((nps?.items ?? []).map((item) => [item.accountId, item.plan]));
  // Slice 2b: what Delete would remove, per deposit (account-reset preview).
  const deleteSummaries = await loadDeleteSummaries(userId, [
    ...positions.map((position) => position.deposit.account.id),
  ]);
  // 2026-12-22: interest earned = value − money put in (not − what the ledger saw).
  const earnedTotal = Money.total(positions.map(earnedOf));
  const maturing = positions
    // Closed, matured and renewed deposits have paid out; they no longer belong on the ladder.
    .filter((position) => position.maturesOn !== null && (position.status === "ACTIVE" || position.status === "MATURITY_DUE"))
    // A PPF past its date stays open and earning; it is no longer "maturing".
    .filter((position) => !(position.deposit instanceof PublicProvidentFund && (position.daysToMaturity ?? 0) < 0))
    .sort((a, b) => a.maturesOn!.compareTo(b.maturesOn!));

  return (
    <PageShell>
      <Masthead title="Deposits" hero={rupee(total)} />
      <p className="text-sm text-(--fg-secondary)">
        FDs, RDs, PPF, EPF and NPS. Each value is worked out from the deposit&apos;s own terms whenever you open this page, so it is always current.
      </p>

      <KpiStrip>
        <Kpi label="Total value" value={rupee(total)} detail="Computed today" />
        <Kpi label="Interest earned" value={rupee(earnedTotal)} detail="Value today minus money put in" />
        <Kpi label="Deposits" value={count(positions.length)}
          detail={unvalued.length > 0 ? `${count(unvalued.length)} not valued` : "All valued"}
        />
        <Kpi
          label="Next maturity"
          value={
            maturing.length > 0
              ? (`${maturing[0].daysToMaturity} days` as Figure)
              : unknown("No deposit has a maturity date")
          }
          detail={maturing.length > 0 ? maturing[0].deposit.displayName : "Nothing maturing"}
        />
      </KpiStrip>

      {maturing.length > 0 && (
        <Panel
          title="Maturity ladder"
          description="When each deposit comes due, and what it will be worth on the day."
        >
          <MaturityLadder
            rungs={maturing.map((position) => ({
              label: position.deposit.displayName,
              maturesOn: position.maturesOn!.toISO(),
              days: position.daysToMaturity ?? 0,
              // "What it will be worth on the day" (QA 2026-12-22): the maturity value,
              // not today's. PPF projects only money already paid in.
              value: maturityValueOf(position).toDecimalString(),
            }))}
            today={today.toISO()}
          />
        </Panel>
      )}

      {positions.length === 0 ? (
        <Banner title="No deposits yet">
          <p>Add a fixed or recurring deposit, or a PPF, EPF or NPS account. Maturity values are computed from the terms, so they match the certificate.</p>
        </Banner>
      ) : (
        <Panel title="Your deposits" flush>
          <Table role="table" className={cardStyles.cards} aria-label="Deposits with kind, maturity, status, value today, money invested, interest earned and actions">
            <TableHeader role="rowgroup">
              <TableRow role="row">
                <TableHead role="columnheader">Deposit</TableHead>
                <TableHead role="columnheader">Kind</TableHead>
                <TableHead role="columnheader">Matures</TableHead>
                <TableHead role="columnheader">Status</TableHead>
                <TableHead role="columnheader" className="text-right">Value today</TableHead>
                <TableHead role="columnheader" className="text-right">Invested</TableHead>
                <TableHead role="columnheader" className="text-right">Accrued</TableHead>
                <TableHead role="columnheader" className="text-right">Manage</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody role="rowgroup">
              {positions.map((position) => (
                <TableRow role="row" key={position.deposit.id.value}>
                  <TableCell role="cell" className={`${cardStyles.cell} ${cardStyles.name}`}>
                    <div className="flex items-center gap-3">
                      <InstitutionMark institution={position.deposit.account.institution} />
                      <div>
                        <p className="font-medium text-(--fg)">{position.deposit.displayName}</p>
                        {position.deposit.account.institution && (
                          <p className="text-xs text-(--fg-muted)">{position.deposit.account.institution}</p>
                        )}
                        <WalletSyncLine status={walletStatus.get(position.deposit.account.id.value)} />
                      </div>
                    </div>
                  </TableCell>
                  <TextCell role="cell" className={`${cardStyles.cell} ${cardStyles.kind}`} data-label="Kind">{KIND_LABELS[position.deposit.kind]}</TextCell>
                  <TextCell role="cell" className={`tabular-nums ${cardStyles.cell} ${cardStyles.matures}`} data-label="Matures">
                    {position.maturesOn ? position.maturesOn.toISO() : "—"}
                  </TextCell>
                  <TextCell role="cell" className={`${cardStyles.cell} ${cardStyles.status}`}><DepositStatusBadge status={position.status} /></TextCell>
                  {(() => {
                    const estimate = position.scheme?.kind === "NPS" && position.scheme.unitsPending
                      ? estimatedNpsValue(position.scheme.rows.filter((row) => row.kind === "CONTRIBUTION" || row.kind === "OPENING_BALANCE"), today)
                      : null;
                    const navDate = position.scheme?.kind === "NPS" ? position.scheme.navDate ?? null : null;
                    if (navDate) {
                      return (
                        <TableCell role="cell" className={`text-right tabular-nums ${cardStyles.cell} ${cardStyles.value}`} data-label="Value today">
                          <FigureText value={position.value} />
                          <span className="block text-xs text-(--fg-muted)">units × NAV of {navDate}</span>
                        </TableCell>
                      );
                    }
                    if (!estimate) return <FigureCell value={position.value} role="cell" className={`${cardStyles.cell} ${cardStyles.value}`} data-label="Value today" />;
                    return (
                      <TableCell role="cell" className={`text-right tabular-nums ${cardStyles.cell} ${cardStyles.value}`} data-label="Value today">
                        <FigureText value={position.value} />
                        <span className="block text-xs text-(--fg-muted)" title={`Estimate: what the money paid in might be worth at an assumed ${NPS_ESTIMATE_RETURN_BPS / 100}% a year. Not counted in any total; enter units for the real value.`}>
                          ≈ {rupee(estimate)} est. at {NPS_ESTIMATE_RETURN_BPS / 100}%/yr
                          <span className="sr-only">. Estimate only, not counted in any total; enter units for the real value.</span>
                        </span>
                      </TableCell>
                    );
                  })()}
                  <FigureCell value={position.invested} role="cell" className={`${cardStyles.cell} ${cardStyles.invested}`} data-label="Invested" />
                  <FigureCell value={earnedOf(position)} role="cell" className={`${signTone(earnedOf(position))} ${cardStyles.cell} ${cardStyles.accrued}`} data-label="Accrued" />
                  <ActionCell role="cell" className={`text-right ${cardStyles.cell} ${cardStyles.manage}`}>
                    <RowMenu name={position.deposit.displayName}>
                    {position.deposit instanceof FixedDeposit || position.deposit instanceof RecurringDeposit ? (
                      <DepositLifecycle
                        accountId={position.deposit.account.id.value}
                        name={position.deposit.displayName}
                        status={position.status}
                        actions={position.actions}
                        terms={closureTermsOf(position.deposit)}
                        maturesOn={position.maturesOn?.toISO() ?? ""}
                        maturityValue={rupee(position.deposit.maturityValue())}
                        accounts={fundingAccounts ?? []}
                        accountsFailed={fundingAccounts === null}
                        today={today.toISO()}
                        instalments={position.deposit instanceof RecurringDeposit ? instalmentRows(position.deposit, position.events, today) : undefined}
                      />
                    ) : position.scheme ? (
                      <SchemeContributions
                        accountId={position.deposit.account.id.value}
                        name={position.deposit.displayName}
                        kind={position.scheme.kind}
                        rows={position.scheme.rows.map(schemeRowView)}
                        sip={sipView(position.scheme.sip, today)}
                        unitsPending={position.scheme.unitsPending}
                        accounts={fundingAccounts ?? []}
                        accountsFailed={fundingAccounts === null}
                        today={today.toISO()}
                        ended={position.status === "CLOSED" || position.status === "MATURED" || position.status === "RENEWED"}
                        ppfClosure={position.deposit instanceof PublicProvidentFund ? ppfClosureView(position.deposit, today) : undefined}
                        npsSplit={position.deposit instanceof NationalPensionSystem && position.deposit.terms.tier === "TIER_I" ? {
                          toAccountId: splits.find((s) => s.accountId === position.deposit.account.id.value)?.toAccountId ?? null,
                          percent: (() => { const found = splits.find((s) => s.accountId === position.deposit.account.id.value); return found ? Number(found.share.toFixed(2)).toString() : null; })(),
                          tier2: positions.filter((p) => p.deposit instanceof NationalPensionSystem && p.deposit.terms.tier === "TIER_II").map((p) => ({ id: p.deposit.account.id.value, name: p.deposit.displayName })),
                        } : undefined}
                        walletAccountName={walletStatus.get(position.deposit.account.id.value)?.walletAccountName ?? null}
                        rates={position.scheme.kind === "NPS" ? undefined : withInterest(position.deposit as PublicProvidentFund | EmployeeProvidentFund, rateHistory({
                          scheme: position.scheme.kind,
                          openedOn: (position.deposit as PublicProvidentFund | EmployeeProvidentFund).terms.openedOn.toISO(),
                          today: today.toISO(),
                          shared: new Map(rateRows.filter((r) => r.schemeKey === position.scheme!.kind).map((r) => [r.financialYear, percentText(r.rate)])),
                          own: new Map(rateRows.filter((r) => r.schemeKey === position.deposit.account.id.value).map((r) => [r.financialYear, percentText(r.rate)])),
                          fallback: position.deposit instanceof PublicProvidentFund && position.deposit.terms.rate ? percentText(position.deposit.terms.rate) : null,
                          timeline: timelineFor(timelines, position.scheme.kind),
                        }))}
                        officialRates={position.scheme.kind === "NPS" ? undefined : officialRates}
                        npsPlan={position.deposit instanceof NationalPensionSystem && nps ? npsPlanView(position.deposit.terms.tier, npsPlans.get(position.deposit.account.id.value) ?? null) : undefined}
                      />
                    ) : (
                      <Button asChild variant="ghost" size="sm">
                        <Link href={`/accounts/${position.deposit.account.id.value}`}>
                          Close or correct
                        </Link>
                      </Button>
                    )}
                    <EditDepositButton
                      deposit={{
                        accountId: position.deposit.account.id.value,
                        name: position.deposit.account.name,
                        institution: position.deposit.account.institution,
                        kind: position.deposit.kind,
                        rate: position.deposit instanceof FixedDeposit || position.deposit instanceof RecurringDeposit
                          ? Number(position.deposit.terms.rate.percent.toFixed(4)).toString()
                          // PPF: its own rate, or "" when it uses the shared yearly rates (QA 2026-12-22:
                          // pre-filling the shared rate made an unchanged save convert the account).
                          : position.deposit instanceof PublicProvidentFund
                            ? (position.deposit.terms.rate ? Number(position.deposit.terms.rate.percent.toFixed(4)).toString() : "")
                            : null,
                        ratePlaceholder: position.deposit instanceof PublicProvidentFund && !position.deposit.terms.rate
                          ? (() => { const rate = position.deposit.rateFor(FinancialYear.containing(today).label); return rate ? Number(rate.percent.toFixed(4)).toString() : undefined; })()
                          : undefined,
                        maturesOn: position.deposit instanceof FixedDeposit ? position.deposit.terms.maturesOn.toISO() : null,
                        openedOn: position.deposit instanceof FixedDeposit || position.deposit instanceof RecurringDeposit ? position.deposit.terms.openedOn.toISO() : "",
                        months: position.deposit instanceof RecurringDeposit ? position.deposit.terms.months : null,
                        autoDebit: position.deposit instanceof RecurringDeposit ? position.deposit.terms.autoDebit !== false : null,
                        walletAccountName: walletStatus.get(position.deposit.account.id.value)?.walletAccountName ?? null,
                        ended: position.status === "CLOSED" || position.status === "MATURED" || position.status === "RENEWED",
                      }}
                    />
                    <DeleteDeposit
                      accountId={position.deposit.account.id.value}
                      name={position.deposit.displayName}
                      summary={deleteSummaries.get(position.deposit.account.id.value) ?? null}
                    />
                    {position.scheme?.kind === "NPS" && (
                      <NpsFundManager
                        accountId={position.deposit.account.id.value}
                        name={position.deposit.displayName}
                        pfmId={position.scheme.pfmId ?? null}
                        pfms={npsPfms}
                        unitsPending={position.scheme.unitsPending}
                      />
                    )}
                    {horizons.has(position.deposit.account.id.value) && (
                      <DepositHorizon
                        accountId={position.deposit.account.id.value}
                        name={position.deposit.displayName}
                        horizon={horizons.get(position.deposit.account.id.value)!.horizon}
                        source={horizons.get(position.deposit.account.id.value)!.source}
                      />
                    )}
                    </RowMenu>
                  </ActionCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Panel>
      )}

      {positions.some((position) => position.deposit instanceof NationalPensionSystem) && <NpsProjections data={nps} />}

      {unvalued.length > 0 && (
        <Panel
          title="Priced, not accrued"
          description="These hold units of a scheme fund. Their value is units × NAV, and without a NAV there is no value to show."
        >
          <ul className="space-y-1 text-sm text-(--fg-secondary)">
            {unvalued.map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
        </Panel>
      )}

      <Panel
        title="Add a deposit"
        description="Enter your bank's own ROI for an FD or RD. EPF uses financial-year rates; NPS uses scheme units × NAV, not an assumed ROI. The terms are the record, so computed maturity can match the certificate."
      >
        <AddDepositForm
          fundingAccounts={fundingAccounts ?? []}
          fundingFailed={fundingAccounts === null}
          walletAccounts={walletAccounts}
          today={today.toISO()}
        />
      </Panel>
    </PageShell>
  );
}

/** "Synced from Wallet · N payments · last on D MMM [· N to review]" for a linked deposit. */
function WalletSyncLine({ status }: { status: DepositWalletStatus | undefined }) {
  if (!status?.walletAccountName) return null;
  const payments = `${status.walletPayments} payment${status.walletPayments === 1 ? "" : "s"}`;
  const last = status.lastWalletOn ? ` · last on ${shortDate(status.lastWalletOn)}` : "";
  return (
    <p className="text-xs text-(--fg-muted)">
      Synced from Wallet · {payments}{last}
      {status.problems > 0 && (
        <>
          <span aria-hidden="true"> · {status.problems} to review</span>
          <span className="sr-only">, {status.problems} Wallet payment{status.problems === 1 ? "" : "s"} need review</span>
        </>
      )}
    </p>
  );
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "5 Mar" from an ISO date. */
function shortDate(iso: string): string {
  const [, m, d] = iso.slice(0, 10).split("-").map(Number);
  return `${d} ${MONTHS[m - 1] ?? ""}`;
}

/** Phase 2: each FY's estimated and actual interest from the schedule, on the rate rows. */
function withInterest(deposit: PublicProvidentFund | EmployeeProvidentFund, rates: readonly RateYearView[]): RateYearView[] {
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
function earnedOf(position: { value: Money; invested: Money; status: string }): Money {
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
function maturityValueOf(position: { deposit: unknown; value: Money; status: string }): Money {
  if (position.status !== "ACTIVE" && position.status !== "MATURITY_DUE") return position.value;
  const { deposit } = position;
  if (deposit instanceof FixedDeposit || deposit instanceof RecurringDeposit) return deposit.maturityValue();
  if (deposit instanceof PublicProvidentFund) return deposit.schedule().maturityValue;
  return position.value;
}

/** Library gap (F.7 Recompose A): FigureCell has no gain/loss tone; applied here with tokens. */
function signTone(value: Money): string | undefined {
  return value.isNegative ? "text-(--loss)" : value.isPositive ? "text-(--gain)" : undefined;
}

const KIND_LABELS: Record<string, string> = {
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
