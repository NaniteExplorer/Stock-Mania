import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Money } from "@/core/money";
import { todayInIST } from "@/core/time/today";
import { count, rupee, unknown, type Figure } from "@/core/format";
import { Kpi, KpiStrip, Masthead, Page as PageShell, Panel } from "@/components/ui/page-shell";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ActionCell, FigureCell, FigureText, TextCell } from "@/components/ui/data-cell";
import { Banner } from "@/components/ui/banner";
import { InstitutionMark } from "@/ui/provider-picker";
import { currentUserId, ensureSeeded } from "@/infra/container";
import MaturityLadder from "./maturity-ladder";
import { estimatedNpsValue, NPS_ESTIMATE_RETURN_BPS } from "@/domain/nps-projection";
import AddDepositForm from "./add-deposit-form";
import { PublicProvidentFund } from "@/domain/deposits";
import { DeleteDeposit, DepositStatusBadge, EditDepositButton } from "./deposit-lifecycle";
import { OpenRowMenuItem, RowMenu } from "./row-menu";
import cardStyles from "@/ui/deposits/deposits-table.module.css";
import type { DepositWalletStatus } from "@/app/deposit-wallet-bridge.usecases";
import type { DepositPosition } from "@/app/lending.usecases";
import { earnedOf, editableDeposit, KIND_LABELS, loadDepositsContext, maturityValueOf, signTone } from "./deposit-data";
import { dayLabel } from "./format";

export const metadata: Metadata = { title: "Deposits" };

/**
 * Deposits and retirement schemes — the summary list.
 *
 * Two figures per deposit, deliberately: what it is **worth**, computed from its
 * terms, and what the **journal has recorded**. Each row is a compact summary that
 * opens /deposits/[depositId], where the lifecycle, contributions, rates and plan
 * workflows live (UI-consistency audit, workstream D). The row menu keeps only
 * Open, Edit and Delete.
 */
export default async function Page() {
  await connection();

  const userId = await currentUserId();
  await ensureSeeded(userId);

  const today = todayInIST();
  const ctx = await loadDepositsContext(userId, today);
  const { positions, total, unvalued, walletStatus, deleteSummaries, fundingAccounts, walletAccounts } = ctx;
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
              value: String(rupee(maturityValueOf(position))),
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
              {positions.map((position) => {
                const id = position.deposit.account.id.value;
                const href = `/deposits/${id}`;
                return (
                  <TableRow role="row" key={position.deposit.id.value}>
                    <TableCell role="cell" className={`${cardStyles.cell} ${cardStyles.name}`}>
                      <div className="flex items-center gap-3">
                        <InstitutionMark institution={position.deposit.account.institution} />
                        <div>
                          <Link href={href} className="focus-brand font-medium text-(--fg) hover:underline">{position.deposit.displayName}</Link>
                          {position.deposit.account.institution && (
                            <p className="text-xs text-(--fg-muted)">{position.deposit.account.institution}</p>
                          )}
                          <WalletSyncLine status={walletStatus.get(id)} />
                        </div>
                      </div>
                    </TableCell>
                    <TextCell role="cell" className={`${cardStyles.cell} ${cardStyles.kind}`} data-label="Kind">{KIND_LABELS[position.deposit.kind]}</TextCell>
                    <TextCell role="cell" className={`tabular-nums ${cardStyles.cell} ${cardStyles.matures}`} data-label="Matures">
                      {position.maturesOn ? dayLabel(position.maturesOn.toISO()) : "—"}
                    </TextCell>
                    <TextCell role="cell" className={`${cardStyles.cell} ${cardStyles.status}`}><DepositStatusBadge status={position.status} /></TextCell>
                    <ValueCell position={position} today={today} />
                    <FigureCell value={position.invested} role="cell" className={`${cardStyles.cell} ${cardStyles.invested}`} data-label="Invested" />
                    <FigureCell value={earnedOf(position)} role="cell" className={`${signTone(earnedOf(position))} ${cardStyles.cell} ${cardStyles.accrued}`} data-label="Accrued" />
                    <ActionCell role="cell" className={`text-right ${cardStyles.cell} ${cardStyles.manage}`}>
                      <RowMenu name={position.deposit.displayName}>
                        <OpenRowMenuItem href={href} />
                        <EditDepositButton deposit={editableDeposit(position, ctx)} />
                        <DeleteDeposit accountId={id} name={position.deposit.displayName} summary={deleteSummaries.get(id) ?? null} />
                      </RowMenu>
                    </ActionCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Panel>
      )}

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

/** Value today; NPS shows its NAV date or, with units pending, a labelled estimate. */
function ValueCell({ position, today }: { position: DepositPosition; today: ReturnType<typeof todayInIST> }) {
  const estimate = position.scheme?.kind === "NPS" && position.scheme.unitsPending
    ? estimatedNpsValue(position.scheme.rows.filter((row) => row.kind === "CONTRIBUTION" || row.kind === "OPENING_BALANCE"), today)
    : null;
  const navDate = position.scheme?.kind === "NPS" ? position.scheme.navDate ?? null : null;
  const cls = `text-right tabular-nums ${cardStyles.cell} ${cardStyles.value}`;
  if (navDate) {
    return (
      <TableCell role="cell" className={cls} data-label="Value today">
        <FigureText value={position.value} />
        <span className="block text-xs text-(--fg-muted)">Units × NAV of {dayLabel(navDate)}</span>
      </TableCell>
    );
  }
  if (!estimate) return <FigureCell value={position.value} role="cell" className={`${cardStyles.cell} ${cardStyles.value}`} data-label="Value today" />;
  return (
    <TableCell role="cell" className={cls} data-label="Value today">
      <FigureText value={position.value} />
      <span className="block text-xs text-(--fg-muted)" title={`Estimate: what the money paid in might be worth at an assumed ${NPS_ESTIMATE_RETURN_BPS / 100}% a year. Not counted in any total; enter units for the real value.`}>
        ≈ {rupee(estimate)} estimated at {NPS_ESTIMATE_RETURN_BPS / 100}% a year
        <span className="sr-only">. Estimate only, not counted in any total; enter units for the real value.</span>
      </span>
    </TableCell>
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
