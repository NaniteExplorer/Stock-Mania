import { Currency, Money } from "@/core/money";
import { Months } from "@/core/units";
import type { StateSnapshot } from "@/domain/scoring/badges";
import type { Measurement } from "@/domain/scoring/composite";

/** One open credit card, as far as the "no balance carried" badge needs it. */
export interface CardStanding {
  readonly settled: boolean;
  /** Negative once the due date has passed. */
  readonly daysToDue: number;
  readonly statement: { readonly opening: Money; readonly payments: Money; readonly refunds: Money; readonly totalDue: Money };
}

export interface LoanStanding {
  readonly id: string;
  readonly name: string;
  readonly isClosed: boolean;
  /** Ever had an entry. A loan opened by mistake and closed was not repaid. */
  readonly used: boolean;
  /** Positive means still owed. */
  readonly outstanding: Money;
}

/**
 * The states badges are read from (DESIGN §9f.4). Anything the records cannot
 * show stays unknown, and unknown earns nothing.
 */
export function stateSnapshot(input: {
  readonly measurements: ReadonlyMap<string, Measurement>;
  /** Null when any open card cannot be judged from recorded facts. */
  readonly cards: readonly CardStanding[] | null;
  readonly loans: readonly LoanStanding[];
}): StateSnapshot {
  const runway = input.measurements.get("runway-months");
  return Object.freeze({
    runway: runway?.state === "measured" ? Months(runway.value) : null,
    healthCover: coverState(input.measurements.get("health-cover-present")),
    termCover: coverState(input.measurements.get("term-cover-present")),
    loansClosed: Object.freeze(input.loans
      .filter((loan) => loan.isClosed && loan.used && !loan.outstanding.isPositive)
      .map(({ id, name }) => Object.freeze({ id, name }))),
    revolvingCardDebt: input.cards === null || input.cards.length === 0 ? null : carried(input.cards),
  });
}

function coverState(measurement: Measurement | undefined): StateSnapshot["healthCover"] {
  if (measurement?.state === "measured") return "covered";
  return measurement?.state === "declared-absent" ? "declared-absent" : "unknown";
}

/** What was billed and not paid by its due date, across every card. */
function carried(cards: readonly CardStanding[]): Money | null {
  let total = Money.zero(Currency.reporting);
  for (const { settled, daysToDue, statement } of cards) {
    if (settled) continue;
    // Past due: all of it. Not due yet: only what the previous statement left unpaid.
    const owed = daysToDue < 0 ? statement.totalDue : statement.opening.minus(statement.payments).minus(statement.refunds);
    if (!owed.isPositive) continue;
    if (!owed.currency.equals(total.currency)) return null;
    total = total.plus(owed);
  }
  return total;
}
