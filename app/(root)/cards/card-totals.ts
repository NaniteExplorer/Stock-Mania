import { Money } from "@/core/money";
import { rupee, unknown, type FigureValue } from "@/core/format";

/** The slice of a card summary the headline figures need. */
export interface CardTotalsInput {
  readonly owed: Money;
  readonly statement: { readonly totalDue: Money };
  readonly daysToDue: number;
}

export interface CardTotals {
  /** Owed today, across every card. */
  readonly owed: FigureValue;
  /** Billed on each card's last closed statement, summed. */
  readonly billed: FigureValue;
  /** "N days overdue", "0 days" or "N days": always carries digits, because it is shown as a figure. */
  readonly dueSoonest: string;
  readonly overdue: number;
}

/**
 * Headline totals for the cards page. Only like is added to like: cards billed in
 * more than one currency get an explained gap, never a sum of unlike amounts
 * (the same rule as income-model.ts).
 */
export function cardTotals(cards: readonly CardTotalsInput[]): CardTotals {
  const none = unknown("No cards yet");
  if (cards.length === 0) return { owed: none, billed: none, dueSoonest: "—", overdue: 0 };
  const mixed = new Set(cards.map((card) => card.owed.currency.code)).size > 1;
  const gap = unknown("Cards are billed in more than one currency; no single total is shown");
  const soonest = Math.min(...cards.map((card) => card.daysToDue));
  return {
    owed: mixed ? gap : rupee(Money.total(cards.map((card) => card.owed))),
    billed: mixed ? gap : rupee(Money.total(cards.map((card) => card.statement.totalDue))),
    dueSoonest: soonest < 0 ? `${-soonest} ${soonest === -1 ? "day" : "days"} overdue` : `${soonest} ${soonest === 1 ? "day" : "days"}`,
    overdue: cards.filter((card) => card.daysToDue < 0).length,
  };
}
