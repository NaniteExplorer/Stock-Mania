/** View model for Lent money: figures as strings (or the mask), no maths beyond formatting. */
import { rupee, signed, unknown, type FigureValue } from "@/core/format";
import type { CalendarDate } from "@/core/time";
import type { LentBook } from "@/domain/lent-money";
import { effectiveNet } from "@/domain/money-journal";
import { humanDate } from "../journal-model";

export const MASK = "₹ ••••";
export const LENT_EXPLAINER = "Built only from journal entries tagged lent: money out is a loan, money in is a repayment, and the person is the entry's From/To name. Repayments settle that person's oldest open loan first. Nothing here touches Wallet, accounts or net worth.";

const date = humanDate;

export function buildLentView(book: LentBook, asOf: CalendarDate, masked: boolean) {
  const m = (v: Parameters<typeof rupee>[0]): string => (masked ? MASK : rupee(v, 0));
  const kpi = (v: Parameters<typeof rupee>[0]): FigureValue => (masked ? unknown("Hidden while amounts are hidden.") : rupee(v, 0));
  const rows = book.people.map((p) => ({
    key: p.name.toLowerCase(),
    name: p.name,
    lent: m(p.lent),
    repaid: m(p.repaid),
    pending: masked ? MASK : p.pending.isNegative ? `${rupee(p.pending.negated(), 0)} back to them` : rupee(p.pending, 0),
    status: p.pending.isPositive ? "open" as const : p.pending.isNegative ? "overpaid" as const : "settled" as const,
    since: p.oldestOpenOn ? `${date(p.oldestOpenOn)} · ${p.oldestOpenOn.daysUntil(asOf)} days` : "—",
    entries: p.entries.map((e) => ({
      id: e.id,
      on: date(e.occurredOn),
      kind: e.direction === "OUT" ? "Lent" : "Repaid",
      title: e.title,
      amount: masked ? MASK : signed(e.direction === "OUT" ? effectiveNet(e).negated() : effectiveNet(e), { fractionDigits: 0 }),
    })),
  }));
  return {
    masked,
    empty: rows.length === 0,
    unnamed: book.people.some((p) => p.name === "Unnamed"),
    kpis: {
      owed: kpi(book.owed),
      lent: kpi(book.lent),
      repaid: kpi(book.repaid),
      openPeople: String(rows.filter((r) => r.status === "open").length),
      owedBack: book.owedBack.isPositive ? m(book.owedBack) : null,
    },
    open: rows.filter((r) => r.status === "open"),
    closed: rows.filter((r) => r.status !== "open"),
  };
}
export type LentView = ReturnType<typeof buildLentView>;
