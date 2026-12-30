import type { Money } from "@/core/money";
import { CalendarDate } from "@/core/time";
import type { Count } from "@/core/units";

/**
 * When an account may be closed, removed or have its history purged.
 *
 * Pure rules, no I/O. The transactional store calls these *inside* the write
 * transaction, so the facts they judge (balance, posting count, state) cannot
 * change between the check and the write (RULES.md §11.3 Consistent).
 */
export class AccountClosurePolicy {
  /**
   * Why an account may not be closed, or `null` when it may.
   *
   * A closed account leaves every picker, so money still sitting in it would
   * vanish from view while still counting. Move it out first.
   */
  closeRefusal(name: string, balance: Money): string | null {
    return balance.minor === 0n
      ? null
      : `${name} still holds a balance. Move or withdraw it so the balance is zero, then close the account.`;
  }

  /** Why an account may not be deleted as empty, or `null` when it may. */
  emptyRemovalRefusal(name: string, postingCount: Count): string | null {
    return postingCount === 0
      ? null
      : `${name} has ${postingCount} posting(s). Close it and delete its history instead — deleting an account out from under its transactions would orphan them.`;
  }

  /** Purging history is allowed only once the account is closed (a deliberate, reversible first step). */
  purgeRefusal(name: string, isClosed: boolean): string | null {
    return isClosed ? null : `Close ${name} first — deleting its history is not reversible.`;
  }
}

/** The "As on" date of an opening balance: optional, real, and not after today (India). */
export class OpeningBalanceDatePolicy {
  error(value: string | undefined, today: CalendarDate): string | null {
    if (!value) return null;
    let date: CalendarDate;
    try {
      date = CalendarDate.parse(value);
    } catch {
      return "Enter a real date, like 2026-04-01.";
    }
    return date.isAfter(today) ? "The date cannot be in the future." : null;
  }
}
