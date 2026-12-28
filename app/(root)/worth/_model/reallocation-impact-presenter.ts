/**
 * Turns the server's Money-bearing reallocation impact into plain, serialisable
 * display strings for the reallocation dialog (no class instances cross to the client).
 */
import type { Money } from "@/core/money";
import { rupee } from "@/core/format";
import type { Horizon } from "@/domain/horizon";
import type { HorizonReallocationImpact, HorizonSource } from "@/app/investment-plans.usecases";

export interface ReallocationImpactView {
  readonly lineName: string;
  readonly lineValue: string;
  readonly from: Horizon | null;
  readonly to: Horizon | null;
  readonly source: HorizonSource;
  readonly defaultHorizon: Horizon | null;
  readonly expected: { readonly horizon: Horizon | null; readonly version: string };
  readonly net: { readonly before: string; readonly after: string; readonly change: string | null; readonly direction: "up" | "down" | "none" };
  readonly total: { readonly before: string; readonly after: string; readonly change: string | null; readonly direction: "up" | "down" | "none" };
}

/** ▲/▼ for signed changes. */
export class ReallocationImpactPresenter {
  present(impact: HorizonReallocationImpact): ReallocationImpactView {
    return {
      lineName: impact.line.name,
      lineValue: rupee(impact.line.value),
      from: impact.from,
      to: impact.to,
      source: impact.source,
      defaultHorizon: impact.defaultHorizon,
      expected: { horizon: impact.expected.horizon, version: impact.expected.version },
      net: this.pair(impact.net.before, impact.net.after),
      total: this.pair(impact.total.before, impact.total.after),
    };
  }

  private pair(before: Money, after: Money) {
    const delta = after.minus(before);
    const direction = delta.isZero ? "none" : delta.isPositive ? "up" : "down";
    return {
      before: rupee(before),
      after: rupee(after),
      change: delta.isZero ? null : `${direction === "up" ? "▲" : "▼"} ${rupee(delta.abs())}`,
      direction,
    } as const;
  }
}
