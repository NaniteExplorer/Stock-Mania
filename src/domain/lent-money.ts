/**
 * Lent money (lent-money-and-gadgets.md D-LG1): who owes the owner what, from journal
 * entries tagged `lent` only. Money out is a loan, money in a repayment; the person is
 * the entry's counterparty. Repayments settle that person's oldest open loan first.
 * Pure: reads nothing else, and nothing in net worth reads it.
 */
import { Money } from "@/core/money";
import type { CalendarDate } from "@/core/time";
import { JOURNAL_CURRENCY, effectiveNet, type MoneyJournalEntry } from "./money-journal";
import { LENT_TAG } from "./normal-spend";

export const UNNAMED = "Unnamed";

export interface OpenLoan {
  readonly entry: MoneyJournalEntry;
  /** Still unpaid of this loan after FIFO settlement. */
  readonly remaining: Money;
}

export interface LentPerson {
  /** Display name, as first written. */
  readonly name: string;
  readonly lent: Money;
  readonly repaid: Money;
  /** lent − repaid; negative means the person paid back more (the owner owes them). */
  readonly pending: Money;
  readonly open: readonly OpenLoan[];
  /** Date of the oldest loan not yet fully repaid, or null when settled. */
  readonly oldestOpenOn: CalendarDate | null;
  readonly lastOn: CalendarDate;
  /** Newest first. */
  readonly entries: readonly MoneyJournalEntry[];
}

export interface LentBook {
  readonly people: readonly LentPerson[];
  readonly lent: Money;
  readonly repaid: Money;
  /** Sum of positive pendings only: what is still owed to the owner. */
  readonly owed: Money;
  /** Sum of negative pendings, as a positive amount: what the owner owes back. */
  readonly owedBack: Money;
}

export const isLent = (e: MoneyJournalEntry): boolean => e.tags.includes(LENT_TAG);

const personKey = (e: MoneyJournalEntry) => (e.counterparty?.trim().replace(/\s+/g, " ") || UNNAMED).toLowerCase();

const zero = () => Money.zero(JOURNAL_CURRENCY);

function person(entries: MoneyJournalEntry[]): LentPerson {
  const ordered = [...entries].sort((a, b) => a.occurredOn.compareTo(b.occurredOn));
  const loans: { entry: MoneyJournalEntry; remaining: Money }[] = [];
  let lent = zero();
  let repaid = zero();
  let credit = zero(); // repayment not yet matched to a loan
  for (const e of ordered) {
    const amount = effectiveNet(e);
    if (e.direction === "OUT") {
      lent = lent.plus(amount);
      let remaining = amount;
      if (credit.isPositive) {
        const used = credit.isGreaterThan(remaining) ? remaining : credit;
        remaining = remaining.minus(used);
        credit = credit.minus(used);
      }
      loans.push({ entry: e, remaining });
    } else {
      repaid = repaid.plus(amount);
      let left = amount;
      for (const loan of loans) {
        if (!left.isPositive) break;
        if (!loan.remaining.isPositive) continue;
        const used = left.isGreaterThan(loan.remaining) ? loan.remaining : left;
        loan.remaining = loan.remaining.minus(used);
        left = left.minus(used);
      }
      credit = credit.plus(left);
    }
  }
  const open = loans.filter((l) => l.remaining.isPositive).map((l) => Object.freeze({ entry: l.entry, remaining: l.remaining }));
  const first = ordered[0]!;
  return Object.freeze({
    name: first.counterparty?.trim() || UNNAMED,
    lent,
    repaid,
    pending: lent.minus(repaid),
    open: Object.freeze(open),
    oldestOpenOn: open[0]?.entry.occurredOn ?? null,
    lastOn: ordered.at(-1)!.occurredOn,
    entries: Object.freeze([...ordered].reverse()),
  });
}

/** People with money still owed come first (largest first), then the rest by latest activity. */
export function lentBook(entries: readonly MoneyJournalEntry[]): LentBook {
  const groups = new Map<string, MoneyJournalEntry[]>();
  for (const e of entries) {
    if (!isLent(e)) continue;
    const k = personKey(e);
    const g = groups.get(k);
    if (g) g.push(e); else groups.set(k, [e]);
  }
  const people = [...groups.values()].map(person).sort((a, b) => {
    const ao = a.pending.isPositive, bo = b.pending.isPositive;
    if (ao !== bo) return ao ? -1 : 1;
    if (ao) return b.pending.compareTo(a.pending);
    return b.lastOn.compareTo(a.lastOn);
  });
  const sum = (f: (p: LentPerson) => Money) => people.reduce((t, p) => t.plus(f(p)), zero());
  return Object.freeze({
    people: Object.freeze(people),
    lent: sum((p) => p.lent),
    repaid: sum((p) => p.repaid),
    owed: sum((p) => (p.pending.isPositive ? p.pending : zero())),
    owedBack: sum((p) => (p.pending.isNegative ? p.pending.negated() : zero())),
  });
}
