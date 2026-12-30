import { Money } from "@/core/money";
import { DatePicker } from "@/ui/date-picker";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import {
  Archive,
  ArchiveRestore,
  Save,
  Trash2,
  Upload,
} from "lucide-react";
import { CalendarDate, DateRange } from "@/core/time";
import { todayInIST } from "@/core/time/today";
import { AccountId } from "@/domain/accounts";
import type { Transaction } from "@/domain/transactions";
import { Field } from "@/components/ui/field";
import { rupee, signed } from "@/core/format";
import { Page as PageShell, Panel } from "@/components/ui/page-shell";
import { FormModal } from "@/components/ui/form-modal";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { InstitutionMark, ProviderPicker } from "@/ui/provider-picker";
import { ActionForm, SubmitButton } from "@/ui/action-form";
import type { SeriesPoint } from "@/ui/charts";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import {
  closeCashAccountAction,
  deleteCashAccountHistoryAction,
  deleteEmptyCashAccountAction,
  reopenCashAccountAction,
  updateCashAccountAction,
} from "../actions";
import BalanceChart from "./balance-chart";
import StatementPassword from "./statement-password";
import ManualEntry, { type EntryOption } from "./manual-entry";
import { AccountType } from "@/domain/accounts";
import { statementPasswordInfo } from "@/infra/statement-passwords";
import ReconcilePanel from "./reconcile-panel";
import TransactionList from "./transaction-list";
import TransactionFilters from "./transaction-filters";
import { categoryName, groupByDay } from "./transaction-rows";
import { Count } from "@/core/units";
import { gapNotice, newAccountNotice } from "./gap-notice";
import { GapNoticeView } from "./gap-notice-view";
import { HealthStrip } from "./health-strip";
import { accountMonthFlows } from "./month-flows";
import { ACCOUNT_KINDS, kindLabel } from "../kinds";
import styles from "@/ui/accounts/account-detail.module.css";
import listStyles from "@/ui/accounts/accounts.module.css";
import { FlowInsights } from "./_components/flow-insights";
import { AccountResetMenu } from "../account-reset-menu";
import { FreshnessLine } from "../freshness-line";

export const metadata: Metadata = { title: "Account" };

const PAGE_SIZE = 50;

/**
 * One account, everything about it, and every control that acts on it.
 *
 * The list screen answers "how much money do I have"; this answers "what has
 * happened to this account and what can I do about it". Splitting them is what
 * makes the list readable again — the per-row edit form, the delete buttons and
 * the reconcile panel were all competing for the same table cell.
 *
 * `asOf` and `page` live in the query string so a balance on a particular date is
 * a link someone can keep.
 */
export default async function Page({
  params,
  searchParams,
}: {
  params: Promise<{ accountId: string }>;
  searchParams: Promise<Record<string, string | undefined>>;
}) {
  await connection();

  const [{ accountId }, query] = await Promise.all([params, searchParams]);
  const userId = await currentUserId();
  await ensureSeeded(userId);

  const { banking, repositories } = services();
  const today = todayInIST();

  // A hand-edited `?asOf=` should not take the whole page down with a parse error.
  // No `?asOf=`: follow the account's last recorded transaction, not today, so the
  // tiles describe the data the user actually has (2026-12-12b).
  let asOf = await lastActivityOn(userId, accountId, today);
  if (query.asOf) {
    try {
      asOf = CalendarDate.parse(query.asOf);
    } catch {
      asOf = today;
    }
  }

  const accounts = await repositories.accounts.list(userId, { includeClosed: true });
  const account = accounts.find((candidate) => candidate.id.value === accountId);
  if (!account) notFound();

  // The list opens on the current month (owner request 2026-12-30). `?month=all`
  // shows the whole history; a malformed value falls back to the current month.
  const allMonths = query.month === "all";
  let month: string = today.toMonthKey();
  if (query.month && /^\d{4}-\d{2}$/.test(query.month)) {
    try {
      CalendarDate.parse(`${query.month}-01`);
      month = query.month;
    } catch {
      month = today.toMonthKey();
    }
  }
  const listRange = allMonths
    ? DateRange.of(CalendarDate.of(1900, 1, 1), today)
    : DateRange.monthOf(CalendarDate.parse(`${month}-01`));
  const ledgerFilter = services().accountLifecycle.ledgerFilter;
  const criteria = ledgerFilter.criteria(query);

  const page = Math.max(0, Number.parseInt(query.page ?? "0", 10) || 0);
  const window = DateRange.of(asOf.plusDays(-365), asOf);

  const [balance, balanceToday, postingCount, ledger, series, monthLedger, coverage, health] = await Promise.all([
    repositories.balances.balanceOf(userId, account.id, asOf),
    // The close action checks today's balance, so the close control does too.
    repositories.balances.balanceOf(userId, account.id, today),
    repositories.accounts.countPostings(userId, account.id),
    monthTransactions(userId, account.id, listRange, query.q || undefined),
    repositories.balances.balanceSeries(userId, account.id, window),
    // This account's own postings in the month of `asOf` — not the ledger-wide flows.
    monthTransactions(userId, account.id, DateRange.monthOf(asOf)),
    banking.coverageGaps.execute({ userId, accountId: account.id }),
    // Read-only: first month off the bank's printed balance (2026-12-12d).
    // Fails soft: a broken check must not take the account page down with it.
    banking.accountHealth.execute({ userId, accountId: account.id }).catch(() => null),
  ]);

  const byId = new Map(accounts.map((candidate) => [candidate.id.value, candidate]));
  const importSummary = (await services().accountReset.summaries(userId)).get(account.id.value);
  const minBalanceMinor = await services().accountAnalytics.minBalance(userId, account.id.value);
  const thisMonth = accountMonthFlows(monthLedger, account.id, account.currency);
  const filtered = ledgerFilter.apply(ledger, account.id, account.currency, byId, criteria, categoryName);
  const pageRows = filtered.transactions.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const totalCount = filtered.transactions.length;
  const listOrder = criteria.sort === "largest" || criteria.sort === "smallest" ? "flat" : criteria.sort;
  const insights = await services()
    .accountDetailInsights.execute({ userId, accountId: account.id.value, asOf: asOf.toISO() })
    .catch(() => null);
  const closeBlocked = services().accountLifecycle.closurePolicy.closeRefusal(account.displayName, balanceToday);

  const points: SeriesPoint[] = series.map((point) => ({
    x: point.date.toISO(),
    balance: point.balance.minor.toString(),
  }));

  const filters = (
    <TransactionFilters
      accountId={accountId}
      asOf={query.asOf}
      month={allMonths ? "all" : month}
      q={query.q}
      criteria={{ dir: criteria.direction, sort: criteria.sort, src: criteria.source, cat: criteria.category ?? "", min: query.min ?? "", max: query.max ?? "" }}
      categories={filtered.categories}
      summary={{ count: totalCount, moneyIn: rupee(filtered.moneyIn), moneyOut: rupee(filtered.moneyOut) }}
      isDefault={!query.month && !query.q && !query.dir && !query.sort && !query.src && !query.cat && !query.min && !query.max}
    />
  );

  const pageCount = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
  const canDelete = !account.isSystem && postingCount === 0;
  const canDeleteHistory = !account.isSystem && account.isClosed && postingCount > 0;

  const money = (minor: string) => rupee(Money.fromMinor(BigInt(minor), account.currency));
  const change90 = BigInt(insights?.change90 ?? "0");
  const headroom = minBalanceMinor === null ? null : balance.minor - minBalanceMinor;
  const freshness = services().accountLifecycle.freshnessPolicy.describe(importSummary, today);

  return (
    <PageShell>
      <div className={listStyles.root}>
      <header className={styles.head}>
        <div className={styles.identity}>
          <InstitutionMark institution={account.institution} />
          <div>
            <h1 className={styles.title}>{account.displayName}</h1>
            <p className={styles.meta}>
              {account.institution ?? "No institution recorded"}
              {!account.isSystem && ` · ${kindLabel(account.subtype)}`}
              {account.accountNumberSuffix ? ` · ending ${account.accountNumberSuffix}` : ""}
              {` · ${account.isClosed ? "Closed" : "Open"}`}
            </p>
            <div className={styles.status}>
              <FreshnessLine accountId={account.id.value} freshness={freshness} />
            </div>
          </div>
        </div>
        <div className={styles.actions}>
          <Link href="/accounts" className={styles.backLink}>← All accounts</Link>
          <Button asChild variant="outline" size="sm">
            <Link href={account.isClosed ? "/imports" : `/imports?account=${account.id.value}#upload`}>
              <Upload className="h-3.5 w-3.5" aria-hidden />
              {freshness.source === "sync" ? "Imports & sync" : "Import a statement"}
            </Link>
          </Button>
      {!account.isClosed && (
        <FormModal label="Reconcile" title="Reconcile against a statement" description="See the difference from your bank. Nothing is changed." closeOnSave={false}>
        <ReconcilePanel
          accountId={account.id.value}
          accountName={account.displayName}
          today={today.toISO()}
        />
        </FormModal>
      )}

      {/* ── Details ─────────────────────────────────────────────────────── */}
      {!account.isSystem && (
        <FormModal label="Edit details" title="Account details" description="Only the last four digits of an account number are ever stored.">
          <ActionForm
            action={updateCashAccountAction}
            fields={{ accountId: account.id.value }}
            className="grid gap-4 md:grid-cols-2 xl:grid-cols-3"
          >
            <>
              <Field name="name" label="Account name" required>
                {(props) => (
                  <Input
                    {...props}
                    name="name"
                    defaultValue={account.name}
                    required
                    maxLength={120}
                  />
                )}
              </Field>

              <Field name="subtype" label="Kind" required>
                {(props) => (
                  <NativeSelect
                    {...props}
                    name="subtype"
                    defaultValue={account.subtype ?? "BANK"}
                  >
                    {ACCOUNT_KINDS.map((kind) => (
                      <option key={kind.value} value={kind.value}>
                        {kind.label}
                      </option>
                    ))}
                  </NativeSelect>
                )}
              </Field>

              <Field name="institution" label="Bank or provider">
                {(props) => (
                  <ProviderPicker
                    {...props}
                    name="institution"
                    defaultValue={account.institution ?? ""}
                    kinds={["BANK", "WALLET"]}
                    placeholder="Bank or wallet name"
                  />
                )}
              </Field>

              <Field name="accountNumberSuffix" label="Last four digits">
                {(props) => (
                  <Input
                    {...props}
                    name="accountNumberSuffix"
                    className="tabular-nums"
                    defaultValue={account.accountNumberSuffix ?? ""}
                    inputMode="numeric"
                    maxLength={4}
                    placeholder="1234"
                  />
                )}
              </Field>

              <Field
                name="sortOrder"
                label="Position in the list"
                hint="Lower sorts first. Leave alone if you have no preference."
              >
                {(props) => (
                  <Input
                    {...props}
                    name="sortOrder"
                    className="tabular-nums"
                    defaultValue={account.sortOrder}
                    inputMode="numeric"
                  />
                )}
              </Field>

              {account.subtype !== "CASH" && (
                <Field
                  name="minBalance"
                  label="Minimum balance"
                  hint="Monthly average your bank requires. Blank means none."
                >
                  {(props) => (
                    <Input
                      {...props}
                      name="minBalance"
                      className="tabular-nums"
                      defaultValue={
                        minBalanceMinor === null
                          ? ""
                          : Money.fromMinor(minBalanceMinor, account.currency).toDecimalString()
                      }
                      inputMode="decimal"
                      placeholder="10000.00"
                    />
                  )}
                </Field>
              )}

              <div className="flex items-end">
                <SubmitButton icon={<Save aria-hidden />} className="h-12 w-full px-4 text-xs">
                  Save details
                </SubmitButton>
              </div>
            </>
          </ActionForm>
        </FormModal>
      )}

      {/* ── Manual entry (for accounts with no statement, e.g. Cash) ────── */}
      {!account.isSystem && account.acceptsPostings && account.type === AccountType.ASSET && (
        <FormModal label="Add entry" add title="Add an entry" description="For money with no statement, like cash. You can undo it.">
          <ManualEntry
            accountId={account.id.value}
            today={today.toISO()}
            expenses={entryOptions(accounts, (a) => a.type === AccountType.EXPENSE)}
            incomes={entryOptions(accounts, (a) => a.type === AccountType.INCOME)}
            ownAccounts={entryOptions(
              accounts,
              (a) =>
                (a.type === AccountType.ASSET || a.type === AccountType.LIABILITY) &&
                !a.isSystem &&
                !a.id.equals(account.id),
            )}
          />
        </FormModal>
      )}
          {!account.isSystem && (
            <AccountResetMenu
              target={{
                id: account.id.value,
                name: account.displayName,
                imports: Number(importSummary?.imports ?? 0),
                importedEntries: Number(importSummary?.importedEntries ?? 0),
              }}
            />
          )}
        </div>
      </header>

      {/* ── Coverage gaps: above the balance they qualify (DESIGN.md §9a) ── */}
      {coverage.firstStatementOn && (
        <GapNoticeView notice={newAccountNotice(coverage.firstStatementOn)} />
      )}
      {coverage.gaps.map((gap) => {
        const notice = gapNotice(gap);
        return notice ? <GapNoticeView key={gap.resumesOn.toISO()} notice={notice} /> : null;
      })}

      <section className={styles.hero} aria-label="Balance">
        <div className={styles.heroMain}>
          <span className={styles.eyebrow}>Balance as at {dayLabel(asOf)}</span>
          <p className={`${styles.balance} ${styles.num}`}>{rupee(balance)}</p>
          <p className={styles.sub}>
            {insights && (
              <span className={change90 < 0n ? styles.down : change90 > 0n ? styles.up : undefined}>
                {change90 > 0n ? "▲ " : change90 < 0n ? "▼ " : ""}
                {signed(Money.fromMinor(change90, account.currency))} in 90 days
              </span>
            )}
            {insights && <span>Lowest {money(insights.low90)}</span>}
            {headroom !== null && (
              <span className={headroom < 0n ? styles.down : undefined}>
                {headroom < 0n ? "Below" : "Above"} minimum by {rupee(Money.fromMinor(headroom < 0n ? -headroom : headroom, account.currency))}
              </span>
            )}
            <span className={styles.muted}>{postingCount} entries</span>
          </p>
          <form method="get" className={styles.asOf}>
        <Field name="balanceAsOf" label="Balance as at">
          {(props) => (
            <DatePicker
              {...props}
              name="asOf"
              defaultValue={asOf.toISO()}
              max={today.toISO()}
            />
          )}
        </Field>
        <Button type="submit" variant="outline">
          Show that date
        </Button>
        {query.asOf && (
          <Link href={`/accounts/${accountId}`} className="text-xs text-(--fg-secondary) hover:underline">
            Back to latest
          </Link>
        )}
      </form>
          <BalanceChart points={points} currency={account.currency.code} />
        </div>
        <ul className={styles.rail}>
          <li>
            <span className={styles.eyebrow}>Money in</span>
            <span className={`${styles.railValue} ${styles.num}`}>{rupee(thisMonth.moneyIn)}</span>
            <span className={styles.railNote}>{monthLabel(asOf)}</span>
          </li>
          <li>
            <span className={styles.eyebrow}>Money out</span>
            <span className={`${styles.railValue} ${styles.num}`}>{rupee(thisMonth.moneyOut)}</span>
            <span className={styles.railNote}>{monthLabel(asOf)}</span>
          </li>
          <li>
            <span className={styles.eyebrow}>Kept</span>
            <span className={`${styles.railValue} ${styles.num}`}>
              {insights?.current.keptShare == null ? "—" : `${Math.round(insights.current.keptShare * 100)}%`}
            </span>
            <span className={styles.railNote}>Of money in from outside</span>
          </li>
        </ul>
      </section>

      <HealthStrip accountId={account.id.value} report={health} />

      {insights && <FlowInsights insights={insights} currency={account.currency} />}

      {/* ── This account's ledger ───────────────────────────────────────── */}
      <Panel
        title="Transactions"
      >

        {pageRows.length === 0 ? (
          <>
            {filters}
            <Banner
              title={
                ledger.length > 0
                  ? "Nothing matches these filters"
                  : allMonths
                    ? "No transactions yet"
                    : `No transactions in ${monthTitle(month)}`
              }
            >
              <p>
                {!allMonths || ledger.length > 0 ? (
                  <Link href={pageHref(accountId, { asOf: query.asOf, month: "all" }, 0)} className="hover:underline">
                    Show all months, no filters
                  </Link>
                ) : (
                  "Import a statement to fill this account in."
                )}
              </p>
            </Banner>
          </>
        ) : (
          <>
            <TransactionList
              accountId={account.id.value}
              toolbar={filters}
              days={groupByDay(pageRows, account.id, account.currency, byId, today.toISO(), listOrder, criteria.sort === "largest" ? "Largest first" : "Smallest first")}
            />

            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-(--border) pt-3">
              <p className="text-xs text-(--fg-muted)">
                <span className="tabular-nums text-(--fg-secondary)">{totalCount}</span> transaction
                {totalCount === 1 ? "" : "s"} · page {page + 1} of {pageCount}
              </p>
              <div className="flex gap-2">
                {page > 0 && (
                  <Button asChild variant="ghost" size="sm">
                    <Link href={pageHref(accountId, query, page - 1)}>Previous</Link>
                  </Button>
                )}
                {page < pageCount - 1 && (
                  <Button asChild variant="ghost" size="sm">
                    <Link href={pageHref(accountId, query, page + 1)}>Next</Link>
                  </Button>
                )}
              </div>
            </div>
          </>
        )}
      </Panel>

      {/* ── Settings ────────────────────────────────────────────────────── */}
      {!account.isSystem && (
        <section className={styles.settings} aria-label="Account settings">
          <div className={styles.setting}>
            <span className={styles.eyebrow}>Account details</span>
            <dl className={styles.dl}>
              <dt>Kind</dt><dd>{kindLabel(account.subtype)}</dd>
              <dt>Provider</dt><dd>{account.institution ?? "—"}</dd>
              <dt>Ending</dt><dd>{account.accountNumberSuffix ?? "—"}</dd>
              <dt>Minimum</dt>
              <dd className={styles.num}>
                {minBalanceMinor === null ? "None set" : rupee(Money.fromMinor(minBalanceMinor, account.currency))}
              </dd>
            </dl>
          </div>
          <div className={styles.setting}>
            <span className={styles.eyebrow}>Statement password</span>
            <StatementPassword
              accountId={account.id.value}
              info={await statementPasswordInfo(userId, account.id.value)}
            />
          </div>
          <div className={`${styles.setting} ${styles.settingDanger}`}>
            <span className={styles.eyebrow}>Closing and deleting</span>
            <p className={styles.empty}>Closing can be undone. Deleting cannot, so close it first.</p>
          <div className="flex flex-wrap gap-3">
            {!account.isClosed && closeBlocked && (
              <p className="self-center text-xs text-(--fg-muted)" role="note">
                {closeBlocked}
              </p>
            )}

            {!account.isClosed && !closeBlocked && (
              <ActionForm
                action={closeCashAccountAction}
                fields={{ accountId: account.id.value }}
                confirm={{
                  title: `Close ${account.displayName}?`,
                  body: "Its balance is zero. It stops accepting new postings and disappears from the account pickers. Its history is kept, and you can reopen it at any time.",
                  confirmLabel: "Close it",
                }}
              >
                <SubmitButton icon={<Archive aria-hidden />} className="h-10 px-4 text-xs">
                  Close account
                </SubmitButton>
              </ActionForm>
            )}

            {account.isClosed && (
              <ActionForm action={reopenCashAccountAction} fields={{ accountId: account.id.value }}>
                <SubmitButton icon={<ArchiveRestore aria-hidden />} className="h-10 px-4 text-xs">
                  Reopen account
                </SubmitButton>
              </ActionForm>
            )}

            {canDelete && (
              <ActionForm
                action={deleteEmptyCashAccountAction}
                fields={{ accountId: account.id.value }}
                confirm={{
                  title: `Delete ${account.displayName}?`,
                  body: "Nothing has ever been posted to this account, so nothing is lost.",
                  confirmLabel: "Delete it",
                  tone: "danger",
                }}
              >
                <SubmitButton icon={<Trash2 aria-hidden />} tone="danger" className="h-10 px-4 text-xs">
                  Delete account
                </SubmitButton>
              </ActionForm>
            )}

            {canDeleteHistory && (
              <ActionForm
                action={deleteCashAccountHistoryAction}
                fields={{ accountId: account.id.value }}
                confirm={{
                  title: `Delete ${account.displayName} and all ${postingCount} of its postings?`,
                  body: "Every transaction touching this account is removed from your ledger and your net worth changes. This cannot be undone from the app.",
                  confirmLabel: "Delete everything",
                  tone: "danger",
                }}
              >
                <SubmitButton icon={<Trash2 aria-hidden />} tone="danger" className="h-10 px-4 text-xs">
                  Delete account and history
                </SubmitButton>
              </ActionForm>
            )}

            {!canDelete && !canDeleteHistory && (
              <p className="self-center text-xs text-(--fg-muted)">
                {postingCount} posting(s) here. Close the account first to be able to delete it
                along with its history.
              </p>
            )}
          </div>
          </div>
        </section>
      )}
      </div>
    </PageShell>
  );
}

function pageHref(
  accountId: string,
  query: Record<string, string | undefined>,
  page: number,
): string {
  const params = new URLSearchParams();
  for (const key of ["asOf", "month", "q", "dir", "sort", "src", "cat", "min", "max"]) {
    const value = query[key];
    if (value) params.set(key, value);
  }
  if (page > 0) params.set("page", String(page));
  const suffix = params.toString();
  return suffix ? `/accounts/${accountId}?${suffix}` : `/accounts/${accountId}`;
}

function monthTitle(month: string): string {
  return new Intl.DateTimeFormat("en-IN", { month: "short", year: "numeric", timeZone: "UTC" }).format(
    new Date(`${month}-01T00:00:00Z`),
  );
}

/**
 * Every transaction touching one account in a range, paged through so a busy
 * month is not cut off at the repository's default page size.
 */
async function monthTransactions(
  userId: Awaited<ReturnType<typeof currentUserId>>,
  accountId: AccountId,
  range: DateRange,
  search?: string,
): Promise<Transaction[]> {
  const { repositories } = services();
  const all: Transaction[] = [];
  const size = 500;
  for (let offset = 0; ; offset += size) {
    const batch = await repositories.journal.find(userId, {
      accountIds: [accountId],
      range,
      search,
      limit: Count(size),
      offset: Count(offset),
    });
    all.push(...batch.transactions);
    if (batch.transactions.length < size || all.length >= batch.totalCount) return all;
  }
}

/** The latest transaction date on this account on or before `today`; `today` if none. */
async function lastActivityOn(
  userId: Awaited<ReturnType<typeof currentUserId>>,
  accountId: string,
  today: CalendarDate,
): Promise<CalendarDate> {
  const { repositories } = services();
  try {
    const latest = await repositories.journal.find(userId, {
      accountIds: [AccountId.from(accountId)],
      range: DateRange.of(CalendarDate.of(1900, 1, 1), today),
      limit: Count(1),
      offset: Count(0),
    });
    return latest.transactions[0]?.txnDate ?? today;
  } catch {
    return today;
  }
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
function monthLabel(date: CalendarDate): string {
  const [year, month] = date.toMonthKey().split("-");
  return `${MONTHS[Number(month) - 1]} ${year}`;
}
function dayLabel(date: CalendarDate): string {
  const [year, month, day] = date.toISO().split("-");
  return `${Number(day)} ${MONTHS[Number(month) - 1]} ${year}`;
}

type ChartAccount = Awaited<ReturnType<ReturnType<typeof services>["repositories"]["accounts"]["list"]>>[number];

/** Postable, open accounts matching `keep`, labelled by their chart path. */
function entryOptions(accounts: readonly ChartAccount[], keep: (a: ChartAccount) => boolean): EntryOption[] {
  // Group headings (anything with a child account) are not postable choices.
  const parents = new Set(accounts.map((a) => a.parentId?.value).filter(Boolean));
  return accounts
    .filter((a) => a.acceptsPostings && !a.isClosed && !parents.has(a.id.value) && keep(a))
    .map((a) => ({ id: a.id.value, label: a.code.toString().replace(/^(Expenses|Income|Assets|Liabilities):/, "") }))
    .sort((a, b) => a.label.localeCompare(b.label));
}
