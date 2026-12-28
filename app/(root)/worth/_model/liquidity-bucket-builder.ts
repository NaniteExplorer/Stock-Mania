/**
 * Worth screen: groups Worth lines into the four liquidity buckets (Short, Mid,
 * Long, Liabilities) with their shares. Plain TypeScript (no React) so the specs
 * can run it directly. Money stays exact (bigint paise); only display percentages
 * are derived.
 */
import type { Money } from "@/core/money";
import type { Horizon, WorthBreakdown } from "@/domain/horizon";
import type { HorizonSource, WorthLine } from "@/app/investment-plans.usecases";

export type LiquidityBucketKey = "SHORT" | "MID" | "LONG" | "LIABILITIES";
export type WorthLineKind = "ACCOUNT" | "HOLDING";

export interface LiquidityBucketLine {
  readonly key: string;
  readonly kind: WorthLineKind;
  readonly id: string;
  readonly name: string;
  readonly note: string;
  readonly value: Money;
  readonly horizon: Horizon | null;
  readonly source: HorizonSource;
}

export interface LiquidityBucket {
  readonly key: LiquidityBucketKey;
  readonly title: string;
  readonly meaning: string;
  readonly total: Money;
  /** Share of Short + Mid + Long + Liabilities, in basis points (0–10000). */
  readonly shareBasisPoints: number;
  readonly lines: readonly LiquidityBucketLine[];
}

export const LIQUIDITY_BUCKET_KEYS: readonly LiquidityBucketKey[] = ["SHORT", "MID", "LONG", "LIABILITIES"];

/** Groups Worth lines into the four buckets; lines largest first. Cards always sit with Liabilities. */
export class LiquidityBucketBuilder {
  static readonly COPY: Readonly<Record<LiquidityBucketKey, { title: string; meaning: string }>> = {
    SHORT: { title: "Short · under 1 year", meaning: "Cash you can reach now" },
    MID: { title: "Mid · 1–5 years", meaning: "Goals before retirement" },
    LONG: { title: "Long · retirement", meaning: "Counted only in Total worth" },
    LIABILITIES: { title: "Liabilities · loans and cards", meaning: "Taken off Net; a Long loan only off Total" },
  };

  build(breakdown: WorthBreakdown, lines: readonly WorthLine[]): readonly LiquidityBucket[] {
    const totals: Record<LiquidityBucketKey, Money> = {
      SHORT: breakdown.short,
      MID: breakdown.mid,
      LONG: breakdown.long,
      LIABILITIES: breakdown.nearLiabilities.plus(breakdown.longLiabilities),
    };
    const gross = LIQUIDITY_BUCKET_KEYS.reduce((sum, key) => sum + this.magnitude(totals[key]), 0n);
    return LIQUIDITY_BUCKET_KEYS.map((key) => ({
      key,
      ...LiquidityBucketBuilder.COPY[key],
      total: totals[key],
      shareBasisPoints: gross === 0n ? 0 : Number((this.magnitude(totals[key]) * 10000n) / gross),
      lines: this.sorted(lines.filter((line) => this.bucketOf(line) === key)),
    }));
  }

  /** Assets with no horizon: in no bucket, named in the banner. */
  unclassified(lines: readonly WorthLine[]): readonly LiquidityBucketLine[] {
    return this.sorted(lines.filter((line) => this.bucketOf(line) === null));
  }

  bucketOf(line: WorthLine): LiquidityBucketKey | null {
    if (line.side === "LIABILITY") return "LIABILITIES";
    // An overpaid card holds the owner's money: it sits in Short with the cash it came from, as breakdown.short counts it.
    if (line.group === "CREDIT_CARD") return line.horizon ?? "SHORT";
    return line.horizon;
  }

  private sorted(lines: readonly WorthLine[]): readonly LiquidityBucketLine[] {
    return [...lines]
      .sort((a, b) => b.value.compareTo(a.value) || a.name.localeCompare(b.name))
      .map((line) => ({
        key: `${line.kind}:${line.id}`,
        kind: line.kind,
        id: line.id,
        name: line.name,
        note: this.note(line),
        value: line.value,
        horizon: line.horizon,
        source: line.source,
      }));
  }

  private note(line: WorthLine): string {
    const parts = [line.group === "RECEIVABLE" ? "TAX REFUND DUE" : line.group.replace(/_/g, " ")];
    if (line.group === "CREDIT_CARD" && line.value.isZero) parts.push("paid off");
    if (line.group === "CREDIT_CARD" && line.side === "ASSET") parts.push("overpaid, counted in Short");
    if (line.atCost) parts.push("at cost");
    if (line.source === "OWNER") parts.push("your choice");
    return parts.join(" · ");
  }

  private magnitude(value: Money): bigint {
    return value.minor < 0n ? -value.minor : value.minor;
  }
}

/** Formats an allocation share in basis points as a whole percent ("<1%" for a non-zero sliver). */
export class AllocationShareFormatter {
  percent(basisPoints: number): string {
    if (basisPoints > 0 && basisPoints < 50) return "<1%";
    return `${Math.round(basisPoints / 100)}%`;
  }
}
