/**
 * Pairs the legs parked in `Assets:Transfers in Transit` back into transfers
 * between the owner's own accounts (earned-income-and-wallet-reclassification.md,
 * amendment 2026-12-29).
 *
 * A Wallet record tagged with a transfer *category* (no Wallet transfer link) posts
 * one leg against transit. Two such legs — money out of one account, the same money
 * into another within a few days — are one transfer. A lone leg whose counterpart
 * account already records the same movement as a real transfer is a duplicate.
 * Everything else stays unmatched; nothing here guesses.
 *
 * Pure: no I/O, no clock, money in integer minor units.
 */

export type LedgerDirection = "DEBIT" | "CREDIT";

/** One transit leg: a live transaction between transit and one real account. */
export interface TransitLeg {
  readonly transactionId: string;
  /** ISO calendar date, YYYY-MM-DD. */
  readonly date: string;
  /** Positive amount in minor units. */
  readonly amountMinor: bigint;
  /** DEBIT: money left the counterpart into transit. CREDIT: transit paid the counterpart. */
  readonly transitDirection: LedgerDirection;
  /** The real account on the other side of the transit posting. */
  readonly counterpartAccountId: string;
}

/** A non-transit posting of a transfer already recorded between two real accounts. */
export interface ExistingTransferPosting {
  readonly transactionId: string;
  readonly accountId: string;
  readonly direction: LedgerDirection;
  readonly amountMinor: bigint;
  readonly date: string;
}

export interface TransitPair {
  /** Transit DEBIT: the account the money left. */
  readonly outgoing: TransitLeg;
  /** Transit CREDIT: the account the money reached. */
  readonly incoming: TransitLeg;
  readonly gapDays: number;
}

export interface TransitDuplicate {
  readonly leg: TransitLeg;
  readonly existingTransactionId: string;
}

export interface TransitMatchResult {
  readonly pairs: readonly TransitPair[];
  readonly duplicates: readonly TransitDuplicate[];
  readonly unmatched: readonly TransitLeg[];
}

const DAY_MS = 86_400_000;

export class TransitTransferMatcher {
  static readonly MAX_GAP_DAYS = 5;

  constructor(private readonly maxGapDays: number = TransitTransferMatcher.MAX_GAP_DAYS) {}

  match(legs: readonly TransitLeg[], existing: readonly ExistingTransferPosting[] = []): TransitMatchResult {
    const pairs = this.pair(legs);
    const paired = new Set(pairs.flatMap((pair) => [pair.outgoing.transactionId, pair.incoming.transactionId]));
    const rest = this.ordered(legs.filter((leg) => !paired.has(leg.transactionId)));
    const duplicates: TransitDuplicate[] = [];
    const unmatched: TransitLeg[] = [];
    const claimed = new Set<string>();
    for (const leg of rest) {
      const found = this.existingFor(leg, existing, claimed);
      if (found) {
        claimed.add(found.transactionId);
        duplicates.push({ leg, existingTransactionId: found.transactionId });
      } else unmatched.push(leg);
    }
    return { pairs, duplicates, unmatched };
  }

  /** Days between two ISO dates, absolute. */
  gapDays(a: string, b: string): number {
    return Math.abs(Math.round((this.epochDay(a) - this.epochDay(b)) / DAY_MS));
  }

  /** Globally closest candidates first; ties: earlier pair date, then ids. */
  private pair(legs: readonly TransitLeg[]): TransitPair[] {
    const outgoing = legs.filter((leg) => leg.transitDirection === "DEBIT");
    const incoming = legs.filter((leg) => leg.transitDirection === "CREDIT");
    const candidates: TransitPair[] = [];
    for (const out of outgoing) {
      for (const into of incoming) {
        if (out.amountMinor !== into.amountMinor || out.amountMinor <= BigInt(0)) continue;
        if (out.counterpartAccountId === into.counterpartAccountId) continue;
        const gap = this.gapDays(out.date, into.date);
        if (gap > this.maxGapDays) continue;
        candidates.push({ outgoing: out, incoming: into, gapDays: gap });
      }
    }
    candidates.sort((a, b) =>
      a.gapDays - b.gapDays ||
      this.compare(this.earlier(a), this.earlier(b)) ||
      this.compare(a.outgoing.transactionId, b.outgoing.transactionId) ||
      this.compare(a.incoming.transactionId, b.incoming.transactionId),
    );
    const used = new Set<string>();
    const chosen: TransitPair[] = [];
    for (const candidate of candidates) {
      if (used.has(candidate.outgoing.transactionId) || used.has(candidate.incoming.transactionId)) continue;
      used.add(candidate.outgoing.transactionId);
      used.add(candidate.incoming.transactionId);
      chosen.push(candidate);
    }
    return chosen.sort((a, b) => this.compare(this.earlier(a), this.earlier(b)) || this.compare(a.outgoing.transactionId, b.outgoing.transactionId));
  }

  /**
   * The counterpart posting of a transit leg moves the counterpart account the
   * opposite way to transit: transit DEBIT ⇒ counterpart CREDIT. An existing transfer
   * that moves the same account the same way, by the same amount, within the window,
   * already records this movement. Closest date first, then id.
   */
  private existingFor(leg: TransitLeg, existing: readonly ExistingTransferPosting[], claimed: ReadonlySet<string>): ExistingTransferPosting | null {
    const direction: LedgerDirection = leg.transitDirection === "DEBIT" ? "CREDIT" : "DEBIT";
    let best: ExistingTransferPosting | null = null;
    let bestGap = Number.POSITIVE_INFINITY;
    for (const posting of existing) {
      if (claimed.has(posting.transactionId) || posting.transactionId === leg.transactionId) continue;
      if (posting.accountId !== leg.counterpartAccountId || posting.direction !== direction || posting.amountMinor !== leg.amountMinor) continue;
      const gap = this.gapDays(posting.date, leg.date);
      if (gap > this.maxGapDays) continue;
      if (gap < bestGap || (gap === bestGap && best !== null && this.compare(posting.transactionId, best.transactionId) < 0)) {
        best = posting;
        bestGap = gap;
      }
    }
    return best;
  }

  private ordered(legs: readonly TransitLeg[]): TransitLeg[] {
    return [...legs].sort((a, b) => this.compare(a.date, b.date) || this.compare(a.transactionId, b.transactionId));
  }

  private earlier(pair: TransitPair): string {
    return pair.outgoing.date < pair.incoming.date ? pair.outgoing.date : pair.incoming.date;
  }

  private compare(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
  }

  private epochDay(iso: string): number {
    const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
    return Date.UTC(y, m - 1, d);
  }
}
