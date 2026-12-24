"use client";

import * as React from "react";
import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Plus,
  SlidersHorizontal,
  Undo2,
  Wand2,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import { count } from "@/core/format";
import { Panel } from "../../../../components/ui/page-shell";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "../../../../components/ui/table";
import { Input } from "../../../../components/ui/input";
import { Label } from "../../../../components/ui/label";
import { Dropdown, type DropdownOption } from "../../../../components/ui/dropdown";
import { SearchInput } from "../../../../components/ui/search-input";
import { Button } from "../../../../components/ui/button";
import { Checkbox } from "../../../../components/ui/checkbox";
import { ActionForm, SubmitButton } from "@/ui/action-form";
import {
  bulkReviewRowsAction,
  createCounterAccountAction,
  createRuleFromRowAction,
  reviewRowAction,
} from "../actions";
import { counterAccountKinds } from "../counter-accounts";

export interface AccountOption {
  id: string;
  label: string;
  /**
   * True for the seeded chart's parent buckets (`Assets:Bank`,
   * `Liabilities:Credit Cards`, …) rather than an account the user opened.
   * They are still selectable — posting to a parent is legal — but they are
   * shown apart, because a list where every option is a bucket looks answerable
   * while having no right answer in it.
   */
  isGroup: boolean;
}

/**
 * One staged row, flattened for the client.
 *
 * `amountMinor` is a **string** of minor units, not a number: it is here so the
 * table can sort by amount, and `Number("12345678901234")` is exactly the kind of
 * quiet precision loss the rest of this codebase goes to some length to avoid.
 * Sorting compares it as a `BigInt`; nothing on the client ever does arithmetic
 * on a money value.
 */
export interface ReviewRow {
  id: string;
  date: string;
  description: string;
  reference: string | null;
  because: string;
  amount: string;
  amountMinor: string;
  direction: "DEBIT" | "CREDIT";
  status: "DRAFT" | "PARSED" | "MATCHED" | "CONFIRMED" | "REJECTED";
  /** True once this row's transaction is actually in the ledger. */
  posted: boolean;
  /** Recognised as already in the ledger (a transaction with this exact fingerprint exists). */
  recognised: boolean;
  /** Why this row is not going in on "Add all", in plain words; null when it is. */
  note: string | null;
  proposedAccountId: string | null;
  proposedLabel: string | null;
  intent: "SPEND" | "RECEIPT" | "TRANSFER" | "INVESTMENT";
  rejectedReason: string | null;
  balanceAfter: string | null;
  raw: string;
}

type Lens = "all" | "ready" | "choice" | "familiar" | "confirmed" | "skipped" | "posted" | "recorded";

const LENSES: { key: Lens; label: string }[] = [
  { key: "all", label: "All" },
  { key: "ready", label: "Ready" },
  { key: "choice", label: "Needs choice" },
  { key: "familiar", label: "Looks familiar" },
  { key: "confirmed", label: "Confirmed" },
  { key: "posted", label: "Added" },
  { key: "recorded", label: "Already recorded" },
  { key: "skipped", label: "Skipped" },
];

function matchesLens(row: ReviewRow, lens: Lens): boolean {
  switch (lens) {
    case "all":
      return true;
    case "ready":
      return row.status === "PARSED" && row.proposedAccountId !== null;
    case "choice":
      return row.status === "PARSED" && row.proposedAccountId === null;
    case "familiar":
      return row.status === "MATCHED" && !row.recognised;
    case "recorded":
      return row.recognised;
    case "confirmed":
      return row.status === "CONFIRMED" && !row.posted;
    case "posted":
      return row.posted;
    case "skipped":
      return row.status === "REJECTED";
  }
}

/**
 * `PARSED` reads two ways, and the difference is the whole point of the screen:
 * with a proposed account it is ready to confirm, without one it is waiting for
 * the user. Labelling both "Ready" put "Ready" in the status column of every row
 * under the "Needs choice" filter, which is precisely backwards.
 */
function statusLabel(row: ReviewRow): string {
  switch (row.status) {
    case "DRAFT":
      return "Draft";
    case "PARSED":
      return row.proposedAccountId ? "Ready" : "Needs choice";
    case "MATCHED":
      return row.recognised ? "Already recorded" : "Looks familiar";
    case "CONFIRMED":
      return "Confirmed";
    case "REJECTED":
      return "Skipped";
  }
}

/**
 * The review table.
 *
 * A client component because everything that makes a 400-row statement workable
 * — ticking rows, filtering to just the ones that need a decision, paging — is
 * selection state, and pushing that through the URL would mean a server round
 * trip per checkbox.
 *
 * The decisions themselves are still server actions on real `<form>`s. Nothing
 * here mutates anything; it only chooses which rows the form submits.
 */
export default function ReviewTable({
  batchId,
  rows,
  categories,
  transferTargets,
}: {
  batchId: string;
  rows: readonly ReviewRow[];
  categories: readonly AccountOption[];
  transferTargets: readonly AccountOption[];
}) {
  const [lens, setLens] = React.useState<Lens>("all");
  const [query, setQuery] = React.useState("");
  const [sort, setSort] = React.useState<"index" | "date" | "amount" | "description">("index");
  const [pageSize, setPageSize] = React.useState(50);
  const [page, setPage] = React.useState(0);
  const [selected, setSelected] = React.useState<ReadonlySet<string>>(new Set());
  const [expanded, setExpanded] = React.useState<string | null>(null);
  const [ruleFor, setRuleFor] = React.useState<string | null>(null);
  const [newFor, setNewFor] = React.useState<string | null>(null);
  const [bulkAccount, setBulkAccount] = React.useState("");

  const filtered = React.useMemo(() => {
    const needle = query.trim().toLowerCase();
    const kept = rows.filter((row) => {
      if (!matchesLens(row, lens)) return false;
      if (!needle) return true;
      return (
        row.description.toLowerCase().includes(needle) ||
        (row.reference?.toLowerCase().includes(needle) ?? false) ||
        (row.proposedLabel?.toLowerCase().includes(needle) ?? false)
      );
    });

    if (sort === "index") return kept;
    return [...kept].sort((a, b) => {
      if (sort === "date") return a.date.localeCompare(b.date);
      if (sort === "description") return a.description.localeCompare(b.description);
      const left = BigInt(a.amountMinor);
      const right = BigInt(b.amountMinor);
      return left === right ? 0 : left > right ? -1 : 1;
    });
  }, [rows, lens, query, sort]);

  // A filter change can strand the viewer on page 9 of a 2-page result.
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const safePage = Math.min(page, pageCount - 1);
  const visible = filtered.slice(safePage * pageSize, safePage * pageSize + pageSize);

  // Selecting a row then filtering it away would silently include it in the next
  // bulk action, so the selection is always intersected with what is on screen.
  const selectable = React.useMemo(
    () => filtered.filter((row) => !row.posted).map((row) => row.id),
    [filtered],
  );
  const selectableSet = React.useMemo(() => new Set(selectable), [selectable]);
  const effective = React.useMemo(
    () => selectable.filter((id) => selected.has(id)),
    [selectable, selected],
  );

  const allSelected = selectable.length > 0 && effective.length === selectable.length;
  const someSelected = effective.length > 0 && !allSelected;

  function toggleRow(id: string) {
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    setSelected(allSelected ? new Set() : new Set(selectable));
  }

  const counts = React.useMemo(() => {
    const tally = {} as Record<Lens, number>;
    for (const { key } of LENSES) tally[key] = rows.filter((row) => matchesLens(row, key)).length;
    return tally;
  }, [rows]);

  // Accounts the user actually opened, as opposed to the seeded chart's buckets.
  // Zero of these is the whole reason a transfer row can look unanswerable.
  const ownTransferTargets = React.useMemo(
    () => transferTargets.filter((option) => !option.isGroup).length,
    [transferTargets],
  );

  return (
    <>
      {/* ── Why the transfer rows are stuck ─────────────────────────────── */}
      {counts.choice > 0 && ownTransferTargets === 0 && (
        <div className="mb-4 rounded-2xl border border-(--warn)/30 bg-(--warn)/5 px-4 py-3">
          <p className="text-sm font-medium text-(--warn)">
            {counts.choice} row{counts.choice === 1 ? "" : "s"} need the *other* account, and you
            have not opened one yet.
          </p>
          <p className="mt-1 text-xs text-(--fg-secondary)">
            These are transfers and investments — money that moved between two accounts you own, so
            neither side is a spending category. The only account you have is the one this statement
            came from, and a transfer to itself is not a transfer. Two ways forward: use{" "}
            <span className="text-(--fg-secondary)">The other account is not in the list</span> on a row to
            open the missing account and confirm in one step, or pick{" "}
            <span className="text-(--fg-secondary)">Treat as a category</span> if the money really did leave
            your accounts.
          </p>
        </div>
      )}

      {/* ── Lenses, search, sort ───────────────────────────────────────── */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <div className="flex flex-wrap gap-1 rounded-none border border-(--border) bg-(--bg-surface)/60 p-1">
          {LENSES.map((option) => (
            <Button
              key={option.key}
              type="button"
              variant={lens === option.key ? "secondary" : "ghost"}
              size="sm"
              onClick={() => {
                setLens(option.key);
                setPage(0);
              }}
              aria-pressed={lens === option.key}
            >
              {option.label}
              <span className="tnum ml-1.5 text-(--fg-muted)">{counts[option.key]}</span>
            </Button>
          ))}
        </div>

        <SearchInput
            wrapperClassName="min-w-52 flex-1"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setPage(0);
            }}
            placeholder="Search narration, reference or category"
            aria-label="Search staged rows"
            className="h-10 w-full text-xs"
          />

        <Dropdown
          className="h-10 text-xs"
          value={sort}
          onChange={(event) => setSort(event.target.value as typeof sort)}
          aria-label="Sort rows"
          options={[
            { value: "index", label: "File order" },
            { value: "date", label: "Date" },
            { value: "amount", label: "Amount, largest first" },
            { value: "description", label: "Narration A–Z" },
          ]}
        />

        <Dropdown
          className="h-10 text-xs"
          value={String(pageSize)}
          onChange={(event) => {
            setPageSize(Number(event.target.value));
            setPage(0);
          }}
          aria-label="Rows per page"
          options={[25, 50, 100, 250].map((size) => ({ value: String(size), label: `${size} per page` }))}
        />
      </div>

      {/* ── Bulk bar ───────────────────────────────────────────────────── */}
      {effective.length > 0 && (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-2xl border border-brand-500/30 bg-brand-500/5 px-4 py-3">
          <SlidersHorizontal className="h-4 w-4 text-brand-300" aria-hidden />
          <p className="text-xs font-medium text-(--fg)">
            {effective.length} row{effective.length === 1 ? "" : "s"} selected
          </p>

          <Dropdown
            className="h-9 text-xs"
            value={bulkAccount}
            onChange={(event) => setBulkAccount(event.target.value)}
            aria-label="Category to apply to the selected rows"
            options={[
              { value: "", label: "Keep each row\u2019s own category" },
              ...categories.map((option) => ({ value: option.id, label: option.label, group: "Categories" })),
              ...transferTargets
                .filter((option) => !option.isGroup)
                .map((option) => ({ value: option.id, label: option.label, group: "Move to / from one of your accounts" })),
              ...transferTargets
                .filter((option) => option.isGroup)
                .map((option) => ({ value: option.id, label: option.label, group: "Chart groups (not a real account)" })),
            ]}
          />

          <BulkButton
            batchId={batchId}
            rowIds={effective}
            decision="CONFIRM"
            accountId={bulkAccount}
            icon={<Check aria-hidden />}
            label={bulkAccount ? "Recategorise & confirm" : "Confirm selected"}
            onDone={() => setSelected(new Set())}
          />
          <BulkButton
            batchId={batchId}
            rowIds={effective}
            decision="REJECT"
            icon={<X aria-hidden />}
            label="Skip selected"
            onDone={() => setSelected(new Set())}
          />
          <BulkButton
            batchId={batchId}
            rowIds={effective}
            decision="RESET"
            icon={<Undo2 aria-hidden />}
            label="Reopen selected"
            confirmSpec={{
              title: `Reopen ${count(effective.length, effective.length === 1 ? "row" : "rows")}?`,
              body: "Their decisions are cleared and they go back to waiting for review. Rows already added to your transactions are left alone.",
              confirmLabel: "Reopen them",
            }}
            onDone={() => setSelected(new Set())}
          />

          <Button
            type="button"
            variant="link"
            size="sm"
            className="ml-auto"
            onClick={() => setSelected(new Set())}
          >
            Clear selection
          </Button>
        </div>
      )}

      {/* ── Table ──────────────────────────────────────────────────────── */}
      <Panel title="Staged rows">
          <Table aria-label="Staged rows">
            <TableCaption className="sr-only">
              Staged rows with date, narration, proposed category, amount and status
            </TableCaption>
            <TableHeader>
              <TableRow>
                <TableHead>
                  <Checkbox
                    checked={allSelected}
                    indeterminate={someSelected}
                    onChange={toggleAll}
                    disabled={selectable.length === 0}
                    label={<span className="sr-only">{`Select all ${selectable.length} rows in this view`}</span>}
                  />
                </TableHead>
                <TableHead>Date</TableHead>
                <TableHead>Narration</TableHead>
                <TableHead>Category</TableHead>
                <TableHead className="text-right">Amount</TableHead>
                <TableHead>Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {visible.map((row) => {
                const decided = row.status === "CONFIRMED" || row.status === "REJECTED";
                // The categoriser's intent decides which list is offered *first*,
                // not which list is offered. It is a guess made from narration —
                // "UPI/P2M/IndMoney" reads as an investment, but for someone
                // without an IndMoney account it is simply money going out — and
                // the review screen exists to let a guess be overruled. Showing
                // only one list turned a wrong guess into a dead end.
                const transfersFirst = row.intent === "TRANSFER" || row.intent === "INVESTMENT";
                const isOpen = expanded === row.id;

                return (
                  <React.Fragment key={row.id}>
                    <TableRow
                      className={cn(
                        "border-b border-(--border)/50 align-top",
                        selectableSet.has(row.id) && selected.has(row.id) && "bg-brand-500/5",
                      )}
                    >
                      <TableCell className="whitespace-normal!">
                        <Checkbox
                          checked={selected.has(row.id)}
                          onChange={() => toggleRow(row.id)}
                          disabled={row.posted}
                          label={<span className="sr-only">{`Select ${row.description}`}</span>}
                        />
                      </TableCell>
                      <TableCell className="tnum text-(--fg-secondary)">{row.date}</TableCell>
                      <TableCell className="whitespace-normal!">
                        <button
                          type="button"
                          onClick={() => setExpanded(isOpen ? null : row.id)}
                          className="flex items-start gap-1.5 text-left"
                          aria-expanded={isOpen}
                        >
                          <ChevronDown
                            className={cn(
                              "mt-1 h-3.5 w-3.5 shrink-0 text-(--fg-muted) transition-transform",
                              isOpen && "rotate-180",
                            )}
                            aria-hidden
                          />
                          <span>
                            <span className="block font-medium text-(--fg)">{row.description}</span>
                            <span className="mt-0.5 block max-w-md text-xs text-(--fg-muted)">
                              {row.because}
                            </span>
                          </span>
                        </button>
                      </TableCell>
                      <TableCell className="whitespace-normal!">
                        {row.posted || row.recognised ? (
                          <span className="text-(--fg-secondary)">{row.proposedLabel ?? "—"}</span>
                        ) : decided ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-(--fg-secondary)">{row.proposedLabel ?? "—"}</span>
                            <ActionForm
                              action={reviewRowAction}
                              fields={{ batchId, rowId: row.id, decision: "RESET" }}
                              className="inline"
                            >
                              <SubmitButton icon={<Undo2 aria-hidden />} className="h-8 px-2.5 text-xs">
                                Reopen
                              </SubmitButton>
                            </ActionForm>
                          </div>
                        ) : (
                          <ActionForm
                            action={reviewRowAction}
                            fields={{ batchId, rowId: row.id }}
                            className="flex flex-wrap items-center gap-2"
                          >
                            <>
                              <AccountSelect
                                label={`Account or category for ${row.description}`}
                                defaultValue={row.proposedAccountId ?? ""}
                                transferTargets={transferTargets}
                                categories={categories}
                                transfersFirst={transfersFirst}
                              />
                              <SubmitButton
                                name="decision"
                                value="CONFIRM"
                                className="h-9 px-3 text-xs"
                              >
                                Confirm
                              </SubmitButton>
                              <SubmitButton
                                name="decision"
                                value="REJECT"
                                className="h-9 px-3 text-xs"
                              >
                                Skip
                              </SubmitButton>
                            </>
                          </ActionForm>
                        )}

                        {!row.posted && !row.recognised && !decided && transfersFirst && (
                          newFor === row.id ? (
                            <div className="mt-2 rounded-xl border border-(--border) bg-(--bg-canvas)/40 p-3">
                              <NewAccountForm
                                batchId={batchId}
                                row={row}
                                onDone={() => setNewFor(null)}
                              />
                            </div>
                          ) : (
                            <Button
                              type="button"
                              variant="link"
                              size="sm"
                              onClick={() => setNewFor(row.id)}
                              className="mt-2"
                            >
                              <Plus className="mr-1 inline h-3 w-3" aria-hidden />
                              The other account is not in the list
                            </Button>
                          )
                        )}
                      </TableCell>
                      <TableCell
                        className={cn(
                          "tnum text-right font-medium",
                          row.direction === "DEBIT" ? "text-(--loss)" : "text-(--gain)",
                        )}
                      >
                        {row.direction === "DEBIT" ? "−" : "+"}
                        {row.amount}
                      </TableCell>
                      <TableCell className="whitespace-normal!">
                        <span className="text-xs text-(--fg-secondary)">
                          {statusLabel(row)}
                          {row.posted ? " · added" : ""}
                        </span>
                        {row.rejectedReason && (
                          <p className="text-xs text-(--fg-muted)">{row.rejectedReason}</p>
                        )}
                        {row.note && (
                          <p className="text-xs text-(--fg-muted)">{row.note}</p>
                        )}
                      </TableCell>
                    </TableRow>

                    {isOpen && (
                      <TableRow className="border-b border-(--border)/50 bg-(--bg-surface)/40">
                        <TableCell />
                        <TableCell colSpan={5} className="whitespace-normal!">
                          <dl className="grid gap-x-6 gap-y-2 text-xs sm:grid-cols-2 lg:grid-cols-4">
                            <Detail label="Bank reference" value={row.reference ?? "—"} />
                            <Detail label="Balance after" value={row.balanceAfter ?? "—"} />
                            <Detail label="Direction" value={row.direction === "DEBIT" ? "Money out" : "Money in"} />
                            <Detail label="Intent" value={row.intent} />
                          </dl>

                          <p className="mt-4 text-xs text-(--fg-muted)">The line as your bank wrote it</p>
                          <pre className="mt-1 overflow-x-auto rounded-lg border border-(--border) bg-(--bg-canvas)/60 p-3 text-xs text-(--fg-secondary)">
                            {row.raw}
                          </pre>

                          {ruleFor === row.id ? (
                            <div className="mt-4 rounded-xl border border-(--border) bg-(--bg-canvas)/40 p-4">
                              <RuleForm
                                batchId={batchId}
                                row={row}
                                categories={categories}
                                onDone={() => setRuleFor(null)}
                              />
                            </div>
                          ) : (
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              onClick={() => setRuleFor(row.id)}
                              className="mt-4"
                            >
                              <Wand2 className="h-3.5 w-3.5" aria-hidden />
                              Make a rule from this row
                            </Button>
                          )}
                        </TableCell>
                      </TableRow>
                    )}
                  </React.Fragment>
                );
              })}
            </TableBody>
          </Table>

        {filtered.length === 0 && (
          <p className="px-5 py-10 text-center text-sm text-(--fg-muted)">
            No rows match this filter.
          </p>
        )}

        {/* ── Pagination ───────────────────────────────────────────────── */}
        {filtered.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-(--border) px-5 py-3">
            <p className="text-xs text-(--fg-muted)">
              Showing{" "}
              <span className="tnum text-(--fg-secondary)">
                {safePage * pageSize + 1}–{Math.min(filtered.length, (safePage + 1) * pageSize)}
              </span>{" "}
              of <span className="tnum text-(--fg-secondary)">{filtered.length}</span>
              {filtered.length !== rows.length && ` (of ${rows.length} in the file)`}
            </p>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setPage(safePage - 1)}
                disabled={safePage === 0}
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden />
                Previous
              </Button>
              <span className="tnum text-xs text-(--fg-secondary)">
                {safePage + 1} / {pageCount}
              </span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setPage(safePage + 1)}
                disabled={safePage >= pageCount - 1}
              >
                Next
                <ChevronRight className="h-3.5 w-3.5" aria-hidden />
              </Button>
            </div>
          </div>
        )}
      </Panel>
    </>
  );
}

/**
 * The one dropdown, holding both halves of the answer.
 *
 * A staged row is either a movement between two of your accounts or a category
 * of spending, and which one it is is a *guess* until the user says. Offering
 * only the guessed half is what left 96 transfer rows unanswerable: the only
 * cash account their owner had was the account being imported, which is
 * correctly excluded from its own transfer list, so every remaining option was a
 * chart bucket.
 */
function AccountSelect({
  label,
  defaultValue,
  transferTargets,
  categories,
  transfersFirst,
}: {
  label: string;
  defaultValue: string;
  transferTargets: readonly AccountOption[];
  categories: readonly AccountOption[];
  transfersFirst: boolean;
}) {
  const own = transferTargets.filter((option) => !option.isGroup);
  const buckets = transferTargets.filter((option) => option.isGroup);

  const transfers: DropdownOption[] = [
    ...own.map((option) => ({ value: option.id, label: option.label, group: "Move to / from one of your accounts" })),
    ...buckets.map((option) => ({ value: option.id, label: option.label, group: "Chart groups (not a real account)" })),
  ];
  const spending: DropdownOption[] = categories.map((option) => ({
    value: option.id,
    label: option.label,
    group: "Treat as a category",
  }));

  return (
    <Dropdown
      name="accountId"
      className="h-9 min-w-52 text-xs"
      defaultValue={defaultValue}
      aria-label={label}
      options={[{ value: "", label: "Choose…" }, ...(transfersFirst ? [...transfers, ...spending] : [...spending, ...transfers])]}
    />
  );
}

/**
 * Opens the counter-account this row needs, without leaving the review.
 *
 * The name is prefilled from the narration because the narration is where it
 * came from: `UPI/P2M/.../IndMoney /Accoun/Kotak Mahindra Bank` is the user
 * telling you, in their bank's words, that an IndMoney account exists.
 */
function NewAccountForm({
  batchId,
  row,
  onDone,
}: {
  batchId: string;
  row: ReviewRow;
  onDone: () => void;
}) {
  const suggestion = React.useMemo(() => guessAccountName(row.description), [row.description]);

  return (
    <ActionForm
      action={createCounterAccountAction}
      fields={{ batchId, rowId: row.id, confirmRow: "1" }}
      className="grid gap-2 sm:grid-cols-3"
      onResult={(state) => {
        if (state.ok) onDone();
      }}
    >
      <>
        <Label className="flex-col items-start gap-1 text-xs text-(--fg-muted)">
          Account name
          <Input
            name="name"
            className="mt-1 h-9 w-full text-xs"
            defaultValue={suggestion}
            required
            maxLength={120}
          />
        </Label>

        <Label className="flex-col items-start gap-1 text-xs text-(--fg-muted)">
          Kind
          <Dropdown
            name="kind"
            className="mt-1 h-9 w-full text-xs"
            defaultValue={row.intent === "INVESTMENT" ? "BROKERAGE" : "BANK"}
            options={counterAccountKinds.map((kind) => ({ value: kind.value, label: kind.label }))}
          />
        </Label>

        <div className="flex items-end gap-2">
          <SubmitButton icon={<Plus aria-hidden />} className="h-9 px-3 text-xs">
            Create &amp; confirm
          </SubmitButton>
          <Button type="button" variant="link" size="sm" onClick={onDone}>
            Cancel
          </Button>
        </div>
      </>
    </ActionForm>
  );
}

/**
 * A usable account name out of a bank narration.
 *
 * Bank references are noise (`UPI`, `P2A`, `517362116631`), so digits-only and
 * known protocol tokens are dropped and the longest remaining word wins.
 */
function guessAccountName(description: string): string {
  const NOISE = new Set(["UPI", "P2A", "P2M", "NEFT", "IMPS", "RTGS", "REF", "SELF", "ACCOUN"]);
  const words = description
    .split(/[^A-Za-z]+/)
    .filter((word) => word.length >= 3 && !NOISE.has(word.toUpperCase()))
    .sort((a, b) => b.length - a.length);
  return words[0] ?? description.slice(0, 24);
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs text-(--fg-muted)">{label}</dt>
      <dd className="mt-0.5 text-(--fg-secondary)">{value}</dd>
    </div>
  );
}

function BulkButton({
  batchId,
  rowIds,
  decision,
  accountId,
  icon,
  label,
  confirmSpec,
  onDone,
}: {
  batchId: string;
  rowIds: readonly string[];
  decision: "CONFIRM" | "REJECT" | "RESET";
  accountId?: string;
  icon: React.ReactNode;
  label: string;
  confirmSpec?: { title: string; body: string; confirmLabel: string };
  onDone: () => void;
}) {
  return (
    <ActionForm
      action={bulkReviewRowsAction}
      fields={{ batchId, decision, accountId: accountId || undefined }}
      confirm={confirmSpec}
      className="inline"
      onResult={(state) => {
        if (state.ok) onDone();
      }}
    >
      <>
        {rowIds.map((id) => (
          <input key={id} type="hidden" name="rowId" value={id} />
        ))}
        <SubmitButton icon={icon} className="h-9 px-3 text-xs">
          {label}
        </SubmitButton>
      </>
    </ActionForm>
  );
}

/**
 * "This narration always means groceries" — captured as a rule.
 *
 * The pattern defaults to the longest run of letters in the narration rather
 * than the whole line, because a bank narration usually carries a reference
 * number that will never repeat: seeding the field with
 * `UPI/DR/402913/SWIGGY/...` would create a rule that matches exactly one
 * transaction, forever.
 */
function RuleForm({
  batchId,
  row,
  categories,
  onDone,
}: {
  batchId: string;
  row: ReviewRow;
  categories: readonly AccountOption[];
  onDone: () => void;
}) {
  const suggestion = React.useMemo(() => guessPattern(row.description), [row.description]);

  return (
    <ActionForm
      action={createRuleFromRowAction}
      fields={{ batchId }}
      className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
      onResult={(state) => {
        if (state.ok) onDone();
      }}
    >
      <>
        <Label className="flex-col items-start gap-1 text-xs text-(--fg-muted)">
          When the narration
          <Dropdown
            name="matchType"
            className="mt-1 h-9 w-full text-xs"
            defaultValue="CONTAINS"
            options={[
              { value: "CONTAINS", label: "contains" },
              { value: "STARTS_WITH", label: "starts with" },
              { value: "EXACT", label: "is exactly" },
            ]}
          />
        </Label>

        <Label className="flex-col items-start gap-1 text-xs text-(--fg-muted)">
          This text
          <Input
            name="pattern"
            className="mt-1 h-9 w-full text-xs"
            defaultValue={suggestion}
            required
            minLength={2}
            maxLength={120}
          />
        </Label>

        <Label className="flex-col items-start gap-1 text-xs text-(--fg-muted)">
          Post it to
          <Dropdown
            name="accountId"
            className="mt-1 h-9 w-full text-xs"
            defaultValue={row.proposedAccountId ?? ""}
            required
            options={[
              { value: "", label: "Choose a category…" },
              ...categories.map((option) => ({ value: option.id, label: option.label })),
            ]}
          />
        </Label>

        <Label className="flex-col items-start gap-1 text-xs text-(--fg-muted)">
          Applies to
          <Dropdown
            name="appliesTo"
            className="mt-1 h-9 w-full text-xs"
            defaultValue={row.direction}
            options={[
              { value: "ANY", label: "Money in or out" },
              { value: "DEBIT", label: "Money out only" },
              { value: "CREDIT", label: "Money in only" },
            ]}
          />
        </Label>

        <div className="flex items-center gap-2 sm:col-span-2 lg:col-span-4">
          <SubmitButton icon={<Wand2 aria-hidden />} className="h-9 px-3 text-xs">
            Save rule
          </SubmitButton>
          <Button type="button" variant="link" size="sm" onClick={onDone}>
            Cancel
          </Button>
          <p className="text-xs text-(--fg-muted)">
            Applies to future imports. This row keeps whatever you choose above.
          </p>
        </div>
      </>
    </ActionForm>
  );
}

function guessPattern(description: string): string {
  const words = description
    .split(/[^A-Za-z]+/)
    .filter((word) => word.length >= 4)
    .sort((a, b) => b.length - a.length);
  return words[0] ?? description.slice(0, 24);
}
