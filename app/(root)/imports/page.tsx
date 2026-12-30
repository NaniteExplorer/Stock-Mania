import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { CashAsset } from "@/domain/assets";
import type { CoverageMonthState, ImportBatchStats, ImportBatchStatus } from "@/domain/banking";
import { Count, Ordinal } from "@/core/units";
import { Masthead, Page as PageShell, Panel } from "../../../components/ui/page-shell";
import { FormModal } from "@/components/ui/form-modal";
import { Banner } from "../../../components/ui/banner";
import { Button } from "../../../components/ui/button";
import { ActionForm, SubmitButton } from "@/ui/action-form";
import { FilterBar } from "@/ui/filter-bar";
import { count } from "@/core/format";
import { InstitutionMark } from "@/ui/provider-picker";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import { eraseUndoneBatchAction, smartReviewAndPostAction, undoBatchAction } from "./actions";
import { todayInIST } from "@/core/time/today";
import UploadForm, { type AccountOption } from "./upload-form";
import { preselectedAccountId } from "./preselect";
import css from "@/ui/imports/imports.module.css";

export const metadata: Metadata = { title: "Import" };

const PAGE_SIZE = Count(25);
const CELL_CLASS: Record<CoverageMonthState, string> = {
  imported: css.cellOn,
  synced: css.cellSynced,
  syncedQuiet: css.cellQuiet,
  staged: css.cellPending,
  missing: css.cellOff,
};
const CELL_GLYPH: Record<CoverageMonthState, string> = {
  imported: "■",
  synced: "✓",
  syncedQuiet: "–",
  staged: "◩",
  missing: "□",
};
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const STATUSES: readonly ImportBatchStatus[] = ["COMPLETED", "PARTIAL", "FAILED", "UNDONE"];
const STATUS_LABELS: Record<ImportBatchStatus, string> = {
  COMPLETED: "Added",
  PARTIAL: "Needs a look",
  FAILED: "Didn't go in",
  UNDONE: "Undone",
};
const GROUP_CODES = new Set(["Assets:Bank", "Assets:Cash", "Assets:Wallets"]);

type Search = {
  q?: string;
  account?: string;
  status?: string;
  month?: string;
  year?: string;
  /** `o<cursor>` = older than, `n<cursor>` = newer than. Named `page` so FilterBar drops it on a filter change. */
  page?: string;
};

/**
 * Import: drop a statement in, and see at a glance which months of which
 * account are already covered. The log below is filtered and paged in the
 * database (25 at a time, no ceiling), so fifteen years of monthly statements
 * cost the same to show as one.
 */
export default async function Page({ searchParams }: { searchParams: Promise<Search> }) {
  await connection();
  const filters = await searchParams;
  const userId = await currentUserId();
  await ensureSeeded(userId);
  const { repositories } = services();

  // The reporting calendar is IST, whatever the server's clock says.
  const today = todayInIST();
  const thisYear = today.year;
  const inRange = (y: number) => Number.isInteger(y) && y > 1900 && y <= thisYear;
  const yearParam = Number.parseInt(filters.year ?? "", 10);
  const monthMatch = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(filters.month ?? "");
  const monthParam = monthMatch && inRange(Number(monthMatch[1])) ? filters.month! : undefined;
  const year = inRange(yearParam) ? yearParam : monthParam ? Number(monthParam.slice(0, 4)) : thisYear;
  const status = STATUSES.find((s) => s === filters.status);
  const page = filters.page ?? "";
  const before = page.startsWith("o") ? page.slice(1) : undefined;
  const after = page.startsWith("n") ? page.slice(1) : undefined;

  const [accounts, history, cells] = await Promise.all([
    repositories.accounts.list(userId, { includeClosed: true }),
    repositories.imports.pageBatches(userId, {
      q: filters.q,
      status,
      accountId: filters.account || undefined,
      month: monthParam,
      before,
      after,
      limit: PAGE_SIZE,
    }),
    repositories.imports.coverage(userId, Ordinal(year)),
  ]);
  const { freshnessPolicy, coverageMonths } = services().accountLifecycle;
  const importSummaries = await services().accountReset.summaries(userId);
  const cellByKey = new Map(cells.map((c) => [`${c.accountId}:${c.month}`, c]));
  const stats = new Map<string, ImportBatchStats>(
    (await repositories.imports.batchStats(userId, history.batches.map((b) => b.id))).map((s) => [s.batchId, s]),
  );

  const byId = new Map(accounts.map((account) => [account.id.value, account]));
  const cashAccounts = accounts.filter(
    (account) => CashAsset.classify(account) !== null && !GROUP_CODES.has(account.code.toString()),
  );
  const options: AccountOption[] = cashAccounts
    .filter((account) => !account.isClosed)
    .map((account) => ({
      id: account.id.value,
      label: account.institution ? `${account.displayName} — ${account.institution}` : account.displayName,
      institution: account.institution,
    }));

  // Covered = rows really in your transactions; staged rows waiting in review are shown apart (D5).
  const covered = new Map(cells.map((c) => [`${c.accountId}:${c.month}`, c.rows]));
  const waiting = new Map(cells.map((c) => [`${c.accountId}:${c.month}`, c.staged]));
  const synced = new Map(cells.map((c) => [`${c.accountId}:${c.month}`, c.synced]));
  const gridAccounts = cashAccounts.filter(
    (account) => !account.isClosed || cells.some((c) => c.accountId === account.id.value),
  );
  const isFuture = (month: number) =>
    year > today.year || (year === today.year && month > today.month);

  const filtered = Boolean(filters.q || status || filters.account || monthParam);
  const href = (patch: Partial<Search>) => {
    const next = { ...filters, ...patch };
    const entries = Object.entries(next).filter(([, v]) => typeof v === "string" && v !== "") as [string, string][];
    const query = new URLSearchParams(entries).toString();
    return query ? `/imports?${query}` : "/imports";
  };

  return (
    <PageShell>
      <Masthead title="Imports" side={options.length > 0 && (
        <FormModal label="Import a statement" add variant="default" id="upload" title="Import a statement" description="Anything you already have is skipped." closeOnSave={false}>
          <UploadForm accounts={options} defaultAccountId={preselectedAccountId(filters.account, options)} />
        </FormModal>
      )} />

      {options.length === 0 && (
          <Banner title="Open an account first">
            <p>A statement belongs to an account, so there has to be one to import into.</p>
            <Button asChild variant="outline" size="sm">
              <Link href="/accounts">Open an account</Link>
            </Button>
          </Banner>
      )}

      <Panel
        title="What's covered"
        description="One square per month. Pick a gap to fill it."
        actions={
          <nav className={css.yearNav} aria-label="Choose year">
            <Link className={css.linkAction} href={href({ year: String(year - 1), page: undefined })} aria-label={`Show ${year - 1}`}>
              ‹ {year - 1}
            </Link>
            <span className={css.yearNow} aria-current="page">{year}</span>
            {year < thisYear && (
              <Link className={css.linkAction} href={href({ year: String(year + 1), page: undefined })} aria-label={`Show ${year + 1}`}>
                {year + 1} ›
              </Link>
            )}
          </nav>
        }
      >
        {gridAccounts.length === 0 ? (
          <p className={css.empty}>Open an account and its months will appear here.</p>
        ) : (
          <>
            <div className={css.gridScroll}>
              <table className={css.grid}>
                <caption className="sr-only">Months imported per account in {year}</caption>
                <thead>
                  <tr>
                    <th scope="col" className={css.gridAccount}>Account</th>
                    {MONTHS.map((m) => <th key={m} scope="col">{m}</th>)}
                  </tr>
                </thead>
                <tbody>
                  {gridAccounts.map((account) => (
                    <tr
                      key={account.id.value}
                      id={`coverage-${account.id.value}`}
                      aria-current={account.id.value === preselectedAccountId(filters.account, options) ? "true" : undefined}
                      className={account.id.value === preselectedAccountId(filters.account, options) ? "bg-(--bg-subtle)" : undefined}
                    >
                      <th scope="row" className={css.gridAccount}><span className={css.accountName}><InstitutionMark institution={account.institution} />{account.displayName}</span></th>
                      {MONTHS.map((label, index) => {
                        const month = index + 1;
                        const rows = covered.get(`${account.id.value}:${month}`) ?? 0;
                        const staged = waiting.get(`${account.id.value}:${month}`) ?? 0;
                        const viaSync = synced.get(`${account.id.value}:${month}`) ?? 0;
                        const state = coverageMonths.classify(
                          cellByKey.get(`${account.id.value}:${month}`),
                          Ordinal(year),
                          Ordinal(month),
                          freshnessPolicy.syncSpan(importSummaries.get(account.id.value)),
                        );
                        const key = `${year}-${String(month).padStart(2, "0")}`;
                        if (isFuture(month)) {
                          return <td key={label}><span className={css.cellFuture} aria-label={`${label} ${year}: not yet`}>·</span></td>;
                        }
                        const selected = monthParam === key && filters.account === account.id.value;
                        return (
                          <td key={label}>
                            <Link
                              href={`${href({ account: account.id.value, month: key, page: undefined, status: undefined, q: undefined })}#log`}
                              className={`${css.cell} ${CELL_CLASS[state]} ${selected ? css.cellSelected : ""}`}
                              aria-label={`${account.displayName}, ${label} ${year}: ${
                                state === "imported"
                                  ? `imported, ${count(rows, rows === 1 ? "transaction" : "transactions")}${staged > 0 ? `, ${count(staged)} more waiting in review` : ""}`
                                  : state === "synced"
                                    ? `synced from Wallet, ${count(viaSync, viaSync === 1 ? "transaction" : "transactions")}${staged > 0 ? `, ${count(staged)} more waiting in review` : ""}`
                                  : state === "syncedQuiet"
                                    ? "synced from Wallet, no entries this month"
                                  : state === "staged"
                                    ? `waiting for review: ${count(staged, staged === 1 ? "row" : "rows")} read from a statement, not added to your transactions yet`
                                    : "missing"
                              }`}
                              aria-current={selected ? "true" : undefined}
                            >
                              <span aria-hidden>{CELL_GLYPH[state]}</span>
                            </Link>
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className={css.legend}>
              <span><span aria-hidden className={css.cellOn}>■</span> Imported</span>
              <span><span aria-hidden className={css.cellSynced}>✓</span> Synced from Wallet</span>
              <span><span aria-hidden className={css.cellQuiet}>–</span> Synced, no entries</span>
              <span><span aria-hidden className={css.cellPending}>◩</span> Waiting for review</span>
              <span><span aria-hidden className={css.cellOff}>□</span> Missing</span>
              <span><span aria-hidden className={css.cellFuture}>·</span> Not yet</span>
            </p>
          </>
        )}
      </Panel>

      <section id="log" className={css.log} aria-labelledby="log-title">
        <p className={css.eyebrow}>History</p>
        <h2 id="log-title" className={css.title}>Past imports</h2>
        <p className={css.sub}>Every import can be undone.</p>

        <FilterBar
          searchPlaceholder="Search by file name"
          filters={[
            {
              name: "status",
              label: "Status",
              options: [{ value: "", label: "Any status" }, ...STATUSES.map((s) => ({ value: s, label: STATUS_LABELS[s] }))],
            },
            {
              name: "account",
              label: "Account",
              options: [
                { value: "", label: "Any account" },
                ...cashAccounts.map((account) => ({ value: account.id.value, label: account.displayName })),
              ],
            },
          ]}
        />
        {monthParam && (
          <p className={css.chipRow}>
            <span className={css.chip}>
              {MONTHS[Number(monthParam.slice(5, 7)) - 1]} {monthParam.slice(0, 4)}
            </span>
            <Link className={css.linkAction} href={href({ month: undefined, page: undefined })}>Show all months</Link>
          </p>
        )}

        {history.batches.length === 0 ? (
          filtered || page ? (
            <p className={css.empty}>
              No imports match. <Link className={css.linkAction} href="/imports">Clear filters</Link>
            </p>
          ) : (
            <p className={css.empty}>
              Nothing imported yet. <a className={css.linkAction} href="#upload">Import your first statement</a>
            </p>
          )
        ) : (
          <ul className={css.list}>
            {history.batches.map((batch) => {
              const s = stats.get(batch.id);
              const remaining = Number(s?.remaining ?? 0);
              const account = batch.accountId ? byId.get(batch.accountId.value) : undefined;
              const period = periodLabel(s?.firstDate ?? null, s?.lastDate ?? null);
              const parts = [
                account?.displayName,
                period,
                batch.rowsImported > 0 ? `${count(batch.rowsImported, batch.rowsImported === 1 ? "transaction" : "transactions")} added` : null,
                batch.rowsDuplicate > 0 ? `${count(batch.rowsDuplicate)} already there` : null,
                remaining > 0 && batch.status !== "UNDONE" ? `${count(remaining)} to check` : null,
                batch.rowsFailed > 0 ? `${count(batch.rowsFailed)} couldn't be read` : null,
              ].filter(Boolean);
              const canBulkReview = batch.status === "PARTIAL" && remaining > 0;
              const canUndo = batch.rowsImported > 0 && batch.status !== "UNDONE";
              const canErase = batch.status === "UNDONE";
              return (
                <li key={batch.id} className={css.item}>
                  <div className={css.itemMain}>
                    <p className={css.itemLine}>{parts.join(" · ") || "Empty file"}</p>
                    <p className={css.itemFile}>{batch.fileName}</p>
                  </div>
                  <span className={`${css.tag} ${batch.status === "PARTIAL" ? css.tagAccent : ""}`}>
                    {STATUS_LABELS[batch.status]}
                  </span>
                  <div className={css.actions}>
                    <Link className={css.linkAction} href={`/imports/${batch.id}`} aria-label={`Open ${batch.fileName}`}>Open</Link>
                    {canBulkReview && (
                      <ActionForm
                        action={smartReviewAndPostAction}
                        fields={{ batchId: batch.id }}
                        confirm={{
                          title: "Add the rest?",
                          body: "Every transaction we can sort on our own is added. Anything we're unsure about waits for you. You can undo the whole import afterwards.",
                          confirmLabel: "Add them",
                        }}
                      >
                        <SubmitButton className={css.linkAction} aria-label={`Add the rest of ${batch.fileName}`}>Add the rest</SubmitButton>
                      </ActionForm>
                    )}
                    {canUndo && (
                      <ActionForm
                        action={undoBatchAction}
                        fields={{ batchId: batch.id }}
                        confirm={{
                          title: "Undo this import?",
                          body: `All ${count(batch.rowsImported, batch.rowsImported === 1 ? "transaction" : "transactions")} it added are removed, and the file can be imported again.`,
                          confirmLabel: "Undo the import",
                          tone: "danger",
                        }}
                      >
                        <SubmitButton className={css.linkAction} aria-label={`Undo ${batch.fileName}`}>Undo</SubmitButton>
                      </ActionForm>
                    )}
                    {canErase && (
                      <ActionForm
                        action={eraseUndoneBatchAction}
                        fields={{ batchId: batch.id }}
                        confirm={{
                          title: "Remove this from the history?",
                          body: "Your transactions don't change — this import was already undone.",
                          confirmLabel: "Remove it",
                          tone: "danger",
                        }}
                      >
                        <SubmitButton className={css.linkAction} aria-label={`Remove ${batch.fileName} from history`}>Remove</SubmitButton>
                      </ActionForm>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}

        {(history.newerCursor || history.olderCursor) && (
          <nav className={css.pager} aria-label="Import history pages">
            {history.newerCursor ? (
              <Link className={css.linkAction} href={`${href({ page: `n${history.newerCursor}` })}#log`}>‹ Newer</Link>
            ) : <span />}
            {history.olderCursor && (
              <Link className={css.linkAction} href={`${href({ page: `o${history.olderCursor}` })}#log`}>Older ›</Link>
            )}
          </nav>
        )}
      </section>
    </PageShell>
  );
}

/** "May–Dec 2025", "Dec 2024–Feb 2025", "Mar 2025", or null for a file with no dated rows. */
function periodLabel(first: string | null, last: string | null): string | null {
  if (!first || !last) return null;
  const [fy, fm] = [first.slice(0, 4), Number(first.slice(5, 7))];
  const [ly, lm] = [last.slice(0, 4), Number(last.slice(5, 7))];
  const f = MONTHS[fm - 1];
  const l = MONTHS[lm - 1];
  if (!f || !l) return null;
  if (fy === ly) return fm === lm ? `${f} ${fy}` : `${f}–${l} ${fy}`;
  return `${f} ${fy}–${l} ${ly}`;
}
