/**
 * The fund-only facts of a holding (holding.md, phase 4): long-term units, the next
 * units to turn long-term, and the SIP strip from `contributionSchedules`.
 *
 * Folio and exit-load-free units have no source yet and are not computed here.
 */
import type { Money } from "@/core/money";
import { Quantity } from "@/core/numeric";
import type { CalendarDate } from "@/core/time";
import type { Lot } from "@/domain/lots";
import { instalments, nextInstalment, type InstalmentStatus } from "@/domain/contribution-schedule";
import type { StoredSchedule } from "@/app/investment-plans.usecases";
import type { HoldingLongTermPolicy } from "./holding-long-term-policy";

export interface FundSipCell {
  readonly dueOn: CalendarDate;
  readonly status: InstalmentStatus;
}

export interface FundSipStrip {
  readonly label: string;
  readonly amount: Money;
  readonly cadence: string;
  readonly cells: readonly FundSipCell[];
  readonly paid: number;
  readonly due: number;
  readonly missedOn: readonly CalendarDate[];
  readonly nextDueOn: CalendarDate | null;
}

export interface FundHoldingView {
  readonly longTermUnits: Quantity | null;
  readonly nextLongTerm: { readonly units: Quantity; readonly on: CalendarDate } | null;
  readonly sips: readonly FundSipStrip[];
}

const STRIP_LENGTH = 24;
const SETTLED: ReadonlySet<InstalmentStatus> = new Set(["PAID", "LATE"]);

export class FundHoldingPresenter {
  constructor(private readonly longTerm: HoldingLongTermPolicy) {}

  present(input: { openLots: readonly Lot[]; schedules: readonly StoredSchedule[]; asOf: CalendarDate }): FundHoldingView {
    const open = input.openLots.filter((lot) => !lot.isExhausted);
    let longTermUnits: Quantity | null = null;
    let nextLongTerm: FundHoldingView["nextLongTerm"] = null;
    if (this.longTerm.hasLongTerm) {
      longTermUnits = Quantity.sum(open.filter((lot) => this.longTerm.isLongTerm(lot.acquiredOn, input.asOf)).map((lot) => lot.remaining));
      const pending = open
        .map((lot) => ({ lot, from: this.longTerm.longTermFrom(lot.acquiredOn) }))
        .filter((entry): entry is { lot: Lot; from: CalendarDate } => entry.from !== null && entry.from.isAfter(input.asOf))
        .sort((a, b) => a.from.compareTo(b.from));
      const first = pending[0];
      if (first) {
        const units = Quantity.sum(pending.filter((entry) => entry.from.compareTo(first.from) === 0).map((entry) => entry.lot.remaining));
        nextLongTerm = { units, on: first.from };
      }
    }

    const sips = input.schedules.map((schedule) => {
      const past = instalments(schedule.terms, schedule.actions, input.asOf, input.asOf);
      const cells = past.slice(-STRIP_LENGTH).map((instalment) => ({ dueOn: instalment.dueOn, status: instalment.status }));
      const next = nextInstalment(schedule.terms, schedule.actions, input.asOf);
      return Object.freeze({
        label: schedule.label,
        amount: next?.expected ?? schedule.terms.amount,
        cadence: schedule.terms.cadence,
        cells: Object.freeze(cells),
        paid: past.filter((instalment) => SETTLED.has(instalment.status)).length,
        due: past.filter((instalment) => instalment.status !== "SKIPPED").length,
        missedOn: past.filter((instalment) => instalment.status === "MISSED").map((instalment) => instalment.dueOn),
        nextDueOn: next?.dueOn ?? null,
      });
    });

    return Object.freeze({ longTermUnits, nextLongTerm, sips: Object.freeze(sips) });
  }
}
