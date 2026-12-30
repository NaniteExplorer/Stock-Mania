import type { Metadata } from "next";
import { isListedAccount } from "@/ui/accounts/visible-accounts";
import Link from "next/link";
import { AlertTriangle, Download } from "lucide-react";
import { connection } from "next/server";
import { CalendarDate, DateRange } from "@/core/time";
import { todayInIST } from "@/core/time/today";
import { Money } from "@/core/money";
import { SystemClock } from "@/core/kernel";
import { Masthead, Page as PageShell } from "@/components/ui/page-shell";
import { formatMoney } from "@/ui/format";
import { InstitutionMark } from "@/ui/provider-picker";
import styles from "@/ui/accounts/accounts.module.css";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import AccountCards, { type AccountGroupView } from "./_components/account-cards";
import { AccountsHero } from "./_components/accounts-hero";
import { AccountsToolbar } from "./accounts-toolbar";
import { AddAccountButton, AddAccountProvider, AddAccountStatus } from "./add-account-sheet";
import { groupByKind } from "./accounts-view";
import { ACCOUNT_KINDS, kindLabel, totalsByCurrency } from "./kinds";
import { buildAccountsAnalytics, parseRange } from "@/app/account-analytics.usecases";
import { AccountsAnalytics } from "./analytics-sections";
import type { TrackedCommitment } from "./recurring-commitment";

// Display serif (--font-pop-display) is loaded by app/(root)/layout.tsx.

export const metadata: Metadata = { title: "Accounts" };

/**
 * Accounts.
 *
 * Every balance on this page is a `SUM` over postings computed at request time.
 * There is no balance column in the schema, so there is nothing here that can be
 * stale — which is the specific v1 failure this screen exists to not repeat.
 *
 * The group accounts of the seeded chart (`Assets:Bank`, `Assets:Cash`,
 * `Assets:Wallets`) are cash-like too, and are shown only when something has been
 * posted directly to them: they are legitimate accounts, but listing three empty
 * rows above the real ones would read as clutter rather than as information.
 *
 * Editing lives on `/accounts/[accountId]` rather than in a table cell. Eight
 * inputs and four destructive buttons per row made the one question this page
 * exists to answer — how much money is where — the hardest thing on it.
 */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; kind?: string; status?: string; sort?: string; range?: string }>;
}) {
  await connection();

  const filters = await searchParams;
  const userId = await currentUserId();
  await ensureSeeded(userId);

  const { banking, repositories } = services();
  const today = CalendarDate.parse(new SystemClock().today());
  const monthRange = DateRange.monthOf(today);

  const [result, flows, pendingRows, postingCounts, lastPosted, importSummaries, analytics, commitments] = await Promise.all([
    banking.listCashPositions.execute({ userId, asOf: today, includeClosed: true }),
    repositories.balances.monthlyFlows(userId, monthRange),
    repositories.imports.pendingRowCounts(userId),
    repositories.accounts.countPostingsByAccount(userId),
    repositories.accounts.lastPostingDatesByAccount(userId),
    services().accountReset.summaries(userId),
    // Bank + cash analytics (accounts-analytics.md); range lives in the URL.
    // A failing analytics build must not take the accounts list down with it.
    buildAccountsAnalytics(services().accountAnalytics, userId, today.toISO(), parseRange(filters.range)).catch((error: unknown) => {
      console.error("accounts analytics failed", error);
      return null;
    }),
    // Ended ones do not count as tracked: the payment is still being taken.
    repositories.commitments.list(userId).then((all) => all
      .filter((commitment) => commitment.endsOn === null || !commitment.endsOn.isBefore(today))
      .map((commitment): TrackedCommitment => ({
        name: commitment.name, cadence: commitment.schedule.cadence,
        priceMinor: commitment.price.on(today)?.minor.toString() ?? null,
      }))).catch(() => null),
  ]);
  const todayIst = todayInIST();

  if (!result.ok) throw new Error(result.error.message);

  // Empty seeded buckets are hidden; one holding live entries is listed so the
  // list, the total and the month's in/out all count the same accounts.
  const positions = result.value.positions.filter((position) =>
    isListedAccount(
      position.asset.account.code.toString(),
      Number(postingCounts.get(position.asset.account.id.value) ?? 0),
    ),
  );
  const openPositions = positions.filter((position) => !position.asset.account.isClosed);
  // INR is summed; any other currency is shown beside it, never converted.
  const totals = totalsByCurrency(openPositions.map((position) => position.balance));
  const totalOpen = totals.primary;
  const thisMonth = flows.find((flow) => flow.month === today.toMonthKey());

  /*
   * Staged rows that never reached the ledger, named by their account.
   *
   * This exists because the balances here were correct and misleading at the same
   * time: 96 of 719 statement rows sat in review, their net was −₹6,05,125, and
   * the account showed a figure six lakh healthier than the bank's. Arithmetically
   * right, and the wrong answer to the question being asked.
   */
  const pendingImports = pendingRows
    .map((pending) => {
      const position = positions.find(
        (candidate) => candidate.asset.id.value === pending.accountId,
      );
      return position
        ? {
            ...pending,
            label: position.asset.displayName,
            institution: position.asset.account.institution,
          }
        : null;
    })
    .filter((pending): pending is NonNullable<typeof pending> => pending !== null);

  const needle = (filters.q ?? "").trim().toLowerCase();
  const freshnessPolicy = services().accountLifecycle.freshnessPolicy;
  const freshnessOf = (accountId: string) => freshnessPolicy.describe(importSummaries.get(accountId), todayIst);
  const rows = positions
    .filter((position) => {
      const account = position.asset.account;
      if (filters.status === "open" && account.isClosed) return false;
      if (filters.status === "closed" && !account.isClosed) return false;
      if (filters.kind && account.subtype !== filters.kind) return false;
      if (
        needle &&
        !account.displayName.toLowerCase().includes(needle) &&
        !(account.institution?.toLowerCase().includes(needle) ?? false) &&
        !account.code.toString().toLowerCase().includes(needle)
      ) {
        return false;
      }
      return true;
    })
    .map((position) => {
      const account = position.asset.account;
      return {
        id: account.id.value,
        name: position.asset.displayName,
        code: account.code.toString(),
        institution: account.institution,
        suffix: account.accountNumberSuffix,
        kind: kindLabel(account.subtype),
        currency: position.asset.currency.code,
        isClosed: account.isClosed,
        isSystem: account.isSystem,
        postingCount: Number(postingCounts.get(account.id.value) ?? 0),
        lastPostedOn: lastPosted.get(account.id.value)?.toISO() ?? null,
        balance: formatMoney(position.balance),
        imports: Number(importSummaries.get(account.id.value)?.imports ?? 0),
        importedEntries: Number(importSummaries.get(account.id.value)?.importedEntries ?? 0),
        freshness: freshnessOf(account.id.value),
        daysBehind: freshnessOf(account.id.value).daysBehind,
        sparkline: analytics?.sparklines[account.id.value],
        change: analytics?.sparkChange[account.id.value],
        // Used for grouping and subtotals on the server; never sent to the client.
        subtype: account.subtype ?? null,
        balanceMoney: position.balance,
        // Kept off the row type; used only for the sort below.
        sortKey: account.sortOrder,
        balanceMinor: position.balance.minor,
      };
    })
    .sort((a, b) => {
      switch (filters.sort) {
        case "balance":
          return a.balanceMinor === b.balanceMinor ? 0 : a.balanceMinor > b.balanceMinor ? -1 : 1;
        case "name":
          return a.name.localeCompare(b.name);
        case "postings":
          return b.postingCount - a.postingCount;
        default:
          return a.sortKey - b.sortKey || a.name.localeCompare(b.name);
      }
    })
    .map(({ sortKey: _sortKey, balanceMinor: _balanceMinor, ...row }) => row);

  const groups: AccountGroupView[] = groupByKind(rows).map((group) => ({
    kind: group.kind,
    label: group.label,
    subtotal: group.subtotal,
    rows: group.rows.map(({ balanceMoney: _balanceMoney, ...row }) => row),
  }));
  // The open account furthest behind on statements, once past the stale line.
  const attention = rows
    .filter((row) => !row.isClosed && row.freshness.stale && row.daysBehind !== null)
    .sort((a, b) => (b.daysBehind ?? 0) - (a.daysBehind ?? 0))
    .map((row) => ({ accountId: row.id, name: row.name, daysBehind: row.daysBehind ?? 0 }))[0] ?? null;
  const moneyIn = thisMonth?.income ?? Money.zero();
  const moneyOut = thisMonth?.expense ?? Money.zero();
  const todayIso = todayInIST().toISO();

  const accountList = (
    <>
      <div className={styles.listHead}>
        <h2 className={styles.listTitle}>Your accounts</h2>
        <span className={styles.listSub}>{openPositions.length} open</span>
      </div>
      <AccountsToolbar
        key={filters.q ?? ""}
        filters={filters}
        kinds={[{ value: "", label: "Any kind" }, ...ACCOUNT_KINDS]}
      />
      {groups.length === 0 ? (
        <section className={styles.empty}>
          <h2>Nothing matches</h2>
          <p>No account fits these filters.</p>
          <div className={styles.emptyActions}>
            <Link href="/accounts" className={styles.ghostBtn}>
              Clear filters
            </Link>
            <AddAccountButton />
          </div>
        </section>
      ) : (
        <AccountCards groups={groups} />
      )}
    </>
  );

  return (
    <PageShell>
      <div className={styles.root}>
        <AddAccountProvider today={todayIso}>
          <Masthead
            title="Accounts"
            subtitle="Every bank account, wallet and cash balance, in one place."
            side={
              <div className={styles.actions}>
                <a href="/accounts/export" download className={styles.linkBtn}>
                  <Download size={14} aria-hidden />
                  Export CSV
                </a>
                <AddAccountButton />
              </div>
            }
          />
          <AddAccountStatus />

          <AccountsHero
            total={totalOpen}
            othersLabel={totals.others.length > 0 ? totals.others.map((money) => formatMoney(money)).join(" · ") : null}
            openCount={openPositions.length}
            moneyIn={moneyIn}
            moneyOut={moneyOut}
            net={analytics ? { thisMonth: analytics.thisMonth.net, lastMonth: analytics.thisMonth.lastMonthNet } : null}
            shares={analytics?.accounts.map((a) => ({ id: a.id, name: a.name, balance: a.balance, share: a.share })) ?? []}
            healthScore={analytics?.health.score ?? null}
            attention={attention}
            idleCash={analytics?.insights.idleCash ?? null}
          />

          {pendingImports.length > 0 && (
            <section className={styles.notice}>
              <h2>Part of an import is still waiting for review</h2>
              <p>Until these rows are added, the balances below leave them out.</p>
              <ul>
                {pendingImports.map((pending) => (
                  <li key={pending.accountId}>
                    <InstitutionMark institution={pending.institution} />
                    <span className={styles.name}>{pending.label}</span>
                    <span>
                      — <span className={styles.num}>{pending.rows}</span> row
                      {pending.rows === 1 ? "" : "s"} waiting
                      {pending.batches > 1 ? ` across ${pending.batches} imports` : ""}
                    </span>
                    <Link href="/imports">Review them</Link>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {result.value.anomalies.length > 0 && (
            <section className={styles.notice}>
              <h2>Worth a look</h2>
              <p>These balances are possible on paper but not in the world.</p>
              <ul>
                {result.value.anomalies.map((anomaly) => (
                  <li key={anomaly}>
                    <AlertTriangle size={16} className="shrink-0 text-(--warn)" aria-hidden />
                    <span>{anomaly}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {positions.length > 0 && !analytics && (
            <p className={styles.analyticsUnavailable} role="status">Analytics are unavailable right now. Your accounts below are unaffected.</p>
          )}

          {positions.length === 0 ? (
            <section className={styles.empty}>
              <h2>No accounts yet</h2>
              <p>Add a bank account, wallet or cash, then import a statement to fill it in.</p>
              <div className={styles.emptyActions}>
                <AddAccountButton big />
              </div>
            </section>
          ) : analytics ? (
            <AccountsAnalytics view={analytics} query={filters} commitments={commitments} accountsSlot={accountList} />
          ) : (
            accountList
          )}
        </AddAccountProvider>
      </div>
    </PageShell>
  );
}
