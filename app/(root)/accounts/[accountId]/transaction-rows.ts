/**
 * Server-side projection of an account's transactions into the plain-words list
 * rows the transaction list renders. Pure (no I/O) so it is unit-tested directly.
 *
 * Owner direction 2026-12-12: the list is for a non-expert — no "ledger",
 * "narration" or account paths; a category name, the payee and how the money moved.
 */
import { Money, type Currency } from "@/core/money";
import type { Account, AccountId } from "@/domain/accounts";
import type { Transaction } from "@/domain/transactions";
import { CHANNEL_LABELS, initialsOf, parseNarration, payeeLabel } from "@/domain/narration";
import { formatMoney } from "@/ui/format";

/**
 * Where a row came from. Only `manual` rows may be deleted from the list UI;
 * `statement` rows are fixed by re-importing, and `system` rows (trades, other
 * automatic entries) are left alone.
 */
export type RowSource = "statement" | "manual" | "system";

export interface TransactionRow {
  id: string;
  /** ISO date, also the day-group key. */
  date: string;
  payee: string;
  initials: string;
  /** Plain-word channel ("UPI", "Card"…) or null. */
  channel: string | null;
  category: string;
  /** Short muted line: channel · category · bank · ref tail. */
  meta: string;
  /** Unsigned en-IN amount, e.g. ₹1,490.00. */
  amount: string;
  incoming: boolean;
  source: RowSource;
  isReversal: boolean;
  /** Full bank description, shown only in the details sheet. */
  bankDescription: string;
  reference: string | null;
  bankCode: string | null;
  note: string | null;
}

export interface DayGroup {
  date: string;
  label: string;
  /** Signed en-IN net of the rows on this page for the day, e.g. "+ ₹250.00". */
  net: string;
  netIncoming: boolean;
  rows: TransactionRow[];
}

export function sourceOf(txn: Transaction): RowSource {
  const context = txn.context;
  if (context.txnSource === "IMPORT" || context.importBatchId || context.fingerprint || context.externalId) {
    return "statement";
  }
  if (context.txnSource === "TRADE") return "system";
  return "manual";
}

/** A category name for people, not an account path. */
export function categoryName(account: Account | undefined): string {
  if (!account) return "Uncategorised";
  const name = account.displayName;
  if (/uncategori[sz]ed/iu.test(name)) return "Uncategorised";
  const leaf = name.split(":").pop()?.trim();
  return leaf && leaf.length > 0 ? leaf : name;
}

const tail = (ref: string | null) => (ref && ref.length > 4 ? `…${ref.slice(-4)}` : ref);

export function projectRow(
  txn: Transaction,
  accountId: AccountId,
  byId: ReadonlyMap<string, Account>,
): TransactionRow {
  const postings = txn.postings();
  const mine = postings.find((posting) => posting.accountId.equals(accountId));
  const other = postings.find((posting) => !posting.accountId.equals(accountId));
  const parsed = parseNarration(txn.description);
  const payee = txn.isReversal ? `Reversal of ${payeeLabel(parseNarration(txn.description.replace(/^Reversal of:\s*/u, "")))}` : payeeLabel(parsed);
  const channel = CHANNEL_LABELS[parsed.channel];
  const category = categoryName(other ? byId.get(other.accountId.value) : undefined);
  const reference = parsed.reference ?? txn.context.reference ?? null;
  const meta = [channel, category, parsed.bankCode, tail(reference)].filter(Boolean).join(" · ");
  return {
    id: txn.id.value,
    date: txn.txnDate.toISO(),
    payee,
    initials: initialsOf(payee),
    channel,
    category,
    meta,
    amount: mine ? formatMoney(mine.amount.abs()) : "—",
    // A debit to an asset is money arriving; to a liability, debt paid off.
    incoming: mine?.isDebit ?? false,
    source: sourceOf(txn),
    isReversal: txn.isReversal,
    bankDescription: txn.description,
    reference,
    bankCode: parsed.bankCode,
    note: parsed.note,
  };
}

const DAY = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

export function dayLabel(iso: string, todayIso: string): string {
  const date = new Date(`${iso}T00:00:00Z`);
  const today = new Date(`${todayIso}T00:00:00Z`);
  const diff = Math.round((today.getTime() - date.getTime()) / 86_400_000);
  const base = DAY.format(date);
  if (diff === 0) return `Today · ${base}`;
  if (diff === 1) return `Yesterday · ${base}`;
  return base;
}

/** Signed en-IN money with a real minus sign; sign is always present. */
export function signed(value: Money): { text: string; incoming: boolean } {
  const incoming = !value.isNegative;
  return { text: `${incoming ? "+" : "−"} ${formatMoney(value.abs())}`, incoming };
}

/**
 * Group transactions by day, newest first (input order is preserved within a
 * day). The day net is computed in exact money over the rows on this page.
 */
export function groupByDay(
  transactions: readonly Transaction[],
  accountId: AccountId,
  currency: Currency,
  byId: ReadonlyMap<string, Account>,
  todayIso: string,
  order: "newest" | "oldest" | "flat" = "newest",
  flatLabel = "Sorted by amount",
): DayGroup[] {
  if (order === "flat") {
    let net = Money.zero(currency);
    const rows = transactions.map((txn) => {
      const mine = txn.postings().find((posting) => posting.accountId.equals(accountId));
      if (mine) net = net.plus(mine.isDebit ? mine.amount.abs() : mine.amount.abs().negated());
      return projectRow(txn, accountId, byId);
    });
    if (rows.length === 0) return [];
    const total = signed(net);
    return [{ date: "sorted", label: flatLabel, net: total.text, netIncoming: total.incoming, rows }];
  }
  const groups = new Map<string, { rows: TransactionRow[]; net: Money }>();
  for (const txn of transactions) {
    const row = projectRow(txn, accountId, byId);
    const mine = txn.postings().find((posting) => posting.accountId.equals(accountId));
    const delta = mine ? (mine.isDebit ? mine.amount.abs() : mine.amount.abs().negated()) : Money.zero(currency);
    const group = groups.get(row.date) ?? { rows: [], net: Money.zero(currency) };
    group.rows.push(row);
    group.net = group.net.plus(delta);
    groups.set(row.date, group);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => (order === "oldest" ? -1 : 1) * (a < b ? 1 : a > b ? -1 : 0))
    .map(([date, group]) => {
      const net = signed(group.net);
      return { date, label: dayLabel(date, todayIso), net: net.text, netIncoming: net.incoming, rows: group.rows };
    });
}
