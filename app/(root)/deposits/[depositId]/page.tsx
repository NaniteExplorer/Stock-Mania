import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { rupee, unknown, type Figure } from "@/core/format";
import { todayInIST } from "@/core/time/today";
import { Kpi, KpiStrip, Masthead, Page as PageShell, Panel } from "@/components/ui/page-shell";
import { FilterLinks } from "@/components/ui/filter-links";
import { Button } from "@/components/ui/button";
import { currentUserId, ensureSeeded } from "@/infra/container";
import { FixedDeposit, NationalPensionSystem, RecurringDeposit } from "@/domain/deposits";
import type { DepositPosition } from "@/app/lending.usecases";
import DepositLifecycle, { DeleteDeposit, DepositStatusBadge, EditDepositButton } from "../deposit-lifecycle";
import SchemeContributions, { SchemeHistoryPanel, SchemePlanPanel, SchemeRatesPanel } from "../scheme-contributions";
import NpsProjections from "../nps-projection";
import { NpsFundManager } from "../nps-fund-manager";
import { DepositHorizon } from "../deposit-horizon";
import { RowMenu } from "../row-menu";
import { earnedOf, editableDeposit, KIND_LABELS, lifecycleProps, loadDepositsContext, maturityValueOf, schemeProps, signTone, type DepositsContext } from "../deposit-data";
import { dayLabel, percentLabel } from "../format";

export const metadata: Metadata = { title: "Deposit" };

const VIEWS = [
  { id: "overview", label: "Overview" },
  { id: "contributions", label: "Contributions" },
  { id: "rates", label: "Rates" },
  { id: "plan", label: "Plan" },
] as const;
type View = (typeof VIEWS)[number]["id"];

const EVENT_LABEL: Record<string, string> = {
  CLOSED_EARLY: "Closed early",
  MATURED: "Matured",
  RENEWED: "Renewed",
  INSTALMENT_PAID: "Instalment paid",
  INSTALMENT_MISSED: "Instalment missed",
  RENEWAL_PENDING: "Renewal started",
};

/** Which tabs a deposit has: schemes get contributions; PPF/EPF rates; NPS a plan. */
function viewsFor(position: DepositPosition): readonly View[] {
  const kind = position.scheme?.kind;
  if (!kind) return ["overview"];
  return kind === "NPS" ? ["overview", "contributions", "plan"] : ["overview", "contributions", "rates"];
}

/**
 * One deposit (UI-consistency audit, workstream D): a summary header and tabbed
 * sections (`?view=`). Unknown ids — and ids that belong to another user, since
 * the list is user-scoped — are a 404.
 */
export default async function DepositPage({
  params,
  searchParams,
}: {
  params: Promise<{ depositId: string }>;
  searchParams: Promise<{ view?: string | string[] }>;
}) {
  await connection();
  const { depositId } = await params;
  const requested = (await searchParams).view;
  const userId = await currentUserId();
  await ensureSeeded(userId);
  const today = todayInIST();
  const ctx = await loadDepositsContext(userId, today, depositId);
  const position = ctx.positions.find((p) => p.deposit.account.id.value === depositId);
  if (!position) notFound();

  const views = viewsFor(position);
  const candidate = Array.isArray(requested) ? requested[0] : requested;
  const view: View = views.includes(candidate as View) ? (candidate as View) : "overview";
  const { deposit } = position;
  const lifecycle = lifecycleProps(position, ctx);
  const scheme = schemeProps(position, ctx);
  const horizon = ctx.horizons.get(depositId);
  const base = `/deposits/${depositId}`;
  const earned = earnedOf(position);

  return (
    <PageShell>
      <nav aria-label="Breadcrumb" className="text-xs text-(--fg-muted)">
        <Link href="/deposits" className="focus-brand hover:text-(--fg)">← All deposits</Link>
      </nav>
      <Masthead
        title={deposit.displayName}
        hero={rupee(position.value)}
        subtitle={<span className="flex flex-wrap items-center gap-2">
          <span>{KIND_LABELS[deposit.kind]}{deposit.account.institution ? ` · ${deposit.account.institution}` : ""}</span>
          <DepositStatusBadge status={position.status} />
        </span>}
      />

      <KpiStrip>
        <Kpi label="Value today" value={rupee(position.value)} detail="Computed from the terms" />
        <Kpi label="Invested" value={rupee(position.invested)} detail="Money put in" />
        <Kpi label="Accrued" value={rupee(earned)} detail={earned.isNegative ? "Below money put in" : "Value today minus money put in"} />
        <Kpi
          label="Matures"
          value={position.maturesOn ? (dayLabel(position.maturesOn.toISO()) as Figure) : unknown("No maturity date")}
          detail={position.maturesOn && position.daysToMaturity !== null
            ? position.daysToMaturity >= 0 ? `In ${position.daysToMaturity} days · ${rupee(maturityValueOf(position))}` : `${-position.daysToMaturity} days ago`
            : "Open-ended"}
        />
      </KpiStrip>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <RowMenu name={deposit.displayName}>
          {lifecycle ? <DepositLifecycle {...lifecycle} /> : scheme ? <SchemeContributions {...scheme} /> : (
            <Button asChild variant="ghost" size="sm"><Link href={`/accounts/${depositId}`}>Close or correct</Link></Button>
          )}
          <EditDepositButton deposit={editableDeposit(position, ctx)} />
          <DeleteDeposit accountId={depositId} name={deposit.displayName} summary={ctx.deleteSummaries.get(depositId) ?? null} />
          {position.scheme?.kind === "NPS" && (
            <NpsFundManager accountId={depositId} name={deposit.displayName} pfmId={position.scheme.pfmId ?? null} pfms={ctx.npsPfms} unitsPending={position.scheme.unitsPending} />
          )}
          {horizon && <DepositHorizon accountId={depositId} name={deposit.displayName} horizon={horizon.horizon} source={horizon.source} />}
        </RowMenu>
        <Link href={`/accounts/${depositId}`} className="focus-brand text-xs text-(--fg-muted) hover:text-(--fg)">Funding account →</Link>
      </div>

      {views.length > 1 && (
        <FilterLinks
          label="Deposit sections"
          options={VIEWS.filter((v) => views.includes(v.id)).map((v) => ({
            label: v.label,
            href: v.id === "overview" ? base : `${base}?view=${v.id}`,
            current: v.id === view,
          }))}
        />
      )}

      {view === "overview" && <Overview position={position} ctx={ctx} />}
      {view === "contributions" && scheme && (
        <Panel title="Contributions" description="Every payment, newest first. Assumed SIP payments can be edited or skipped.">
          <SchemeHistoryPanel {...scheme} />
        </Panel>
      )}
      {view === "rates" && scheme && (
        <Panel title="Rates" description="The rate each financial year earned, and the official rates behind them.">
          <SchemeRatesPanel {...scheme} />
        </Panel>
      )}
      {view === "plan" && scheme && deposit instanceof NationalPensionSystem && (
        <>
          <Panel title="Plan" description="How your NPS money is invested and split between tiers.">
            <SchemePlanPanel {...scheme} />
          </Panel>
          <NpsProjections data={ctx.nps ? { ...ctx.nps, items: ctx.nps.items.filter((item) => item.accountId === depositId) } : null} />
        </>
      )}
    </PageShell>
  );
}

function Overview({ position, ctx }: { position: DepositPosition; ctx: DepositsContext }) {
  const { deposit } = position;
  const wallet = ctx.walletStatus.get(deposit.account.id.value);
  const terms: [string, string][] = [];
  if (deposit instanceof FixedDeposit) {
    terms.push(["Principal", rupee(deposit.terms.principal)], ["Rate", `${percentLabel(deposit.terms.rate.percent.toString())} a year`],
      ["Opened", dayLabel(deposit.terms.openedOn.toISO())], ["Matures", dayLabel(deposit.terms.maturesOn.toISO())], ["Maturity value", rupee(deposit.maturityValue())]);
  } else if (deposit instanceof RecurringDeposit) {
    terms.push(["Monthly instalment", rupee(deposit.terms.instalment)], ["Rate", `${percentLabel(deposit.terms.rate.percent.toString())} a year`],
      ["Opened", dayLabel(deposit.terms.openedOn.toISO())], ["Instalments", `${deposit.terms.months}`], ["Auto-debit", deposit.terms.autoDebit !== false ? "On" : "Off"],
      ["Maturity value", rupee(deposit.maturityValue())]);
  } else {
    terms.push(["Invested", rupee(position.invested)]);
    if (position.maturesOn) terms.push(["Matures", dayLabel(position.maturesOn.toISO())]);
    if (position.scheme?.sip) terms.push(["Regular contribution", "Set up"]);
  }
  if (wallet?.walletAccountName) {
    terms.push(["Synced from Wallet", `${wallet.walletPayments} payment${wallet.walletPayments === 1 ? "" : "s"}${wallet.lastWalletOn ? ` · last on ${dayLabel(wallet.lastWalletOn)}` : ""}`]);
    if (wallet.problems > 0) terms.push(["To review", `${wallet.problems} Wallet payment${wallet.problems === 1 ? "" : "s"}`]);
  }
  const events = [...position.events].sort((a, b) => b.effectiveOn.compareTo(a.effectiveOn));
  const earned = earnedOf(position);
  return (
    <>
      <Panel title="Terms" description="The record the value is computed from.">
        <dl className="grid grid-cols-1 gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
          {terms.map(([label, value]) => (
            <div key={label} className="flex items-baseline justify-between gap-4 border-b border-(--border) pb-2">
              <dt className="text-xs uppercase tracking-[0.12em] text-(--fg-muted)">{label}</dt>
              <dd className="tabular-nums text-(--fg)">{value}</dd>
            </div>
          ))}
          <div className="flex items-baseline justify-between gap-4 border-b border-(--border) pb-2">
            <dt className="text-xs uppercase tracking-[0.12em] text-(--fg-muted)">Accrued</dt>
            <dd className={`tabular-nums ${signTone(earned) ?? "text-(--fg)"}`}>{earned.isPositive ? "+" : ""}{rupee(earned)}</dd>
          </div>
        </dl>
      </Panel>
      <Panel title="History" description="What has happened to this deposit, newest first.">
        {events.length === 0 ? (
          <p className="text-sm text-(--fg-muted)">Nothing recorded yet.</p>
        ) : (
          <ul className="divide-y divide-(--border) text-sm" aria-label="Deposit events, newest first">
            {events.map((event) => (
              <li key={event.id} className="flex items-baseline justify-between gap-4 py-2">
                <span className="text-(--fg)">
                  {EVENT_LABEL[event.kind] ?? event.kind}{event.instalmentNo !== null ? ` · No. ${event.instalmentNo}` : ""}
                  <span className="block text-xs text-(--fg-muted)">{dayLabel(event.effectiveOn.toISO())}</span>
                </span>
                {event.amount && <span className="tabular-nums text-(--fg-secondary)">{rupee(event.amount)}</span>}
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}
