/**
 * The Worth screen's URL state: `worth` (basis), `panel` (open bucket),
 * `reallocate` (`<kind>:<id>` of the line in the reallocation dialog), plus kept params.
 */
import { LIQUIDITY_BUCKET_KEYS, type LiquidityBucketKey, type WorthLineKind } from "./liquidity-bucket-builder";

export type WorthBasis = "net" | "total";
export type WorthPanel = LiquidityBucketKey | "NONE";

export interface ReallocationTarget {
  readonly kind: WorthLineKind;
  readonly id: string;
}

export class WorthViewState {
  constructor(
    readonly basis: WorthBasis,
    readonly panel: WorthPanel | null,
    readonly reallocation: ReallocationTarget | null,
    private readonly kept: Readonly<Record<string, string | undefined>>,
    private readonly base = "/worth",
  ) {}

  static parse(params: Readonly<Record<string, string | string[] | undefined>>): WorthViewState {
    const one = (key: string) => {
      const value = params[key];
      return typeof value === "string" ? value : undefined;
    };
    const basis: WorthBasis = one("worth") === "total" ? "total" : "net";
    const rawPanel = one("panel")?.toUpperCase();
    const panel = rawPanel && (LIQUIDITY_BUCKET_KEYS as readonly string[]).concat("NONE").includes(rawPanel) ? (rawPanel as WorthPanel) : null;
    const reallocation = panel ? WorthViewState.parseTarget(one("reallocate")) : null;
    return new WorthViewState(basis, panel, reallocation, { basis: one("basis"), range: one("range"), worth: one("worth") });
  }

  static parseTarget(raw: string | undefined): ReallocationTarget | null {
    if (!raw) return null;
    const at = raw.indexOf(":");
    const kind = raw.slice(0, at);
    const id = raw.slice(at + 1).trim();
    if (at < 0 || (kind !== "ACCOUNT" && kind !== "HOLDING") || !id || id.length > 200) return null;
    return { kind, id };
  }

  basisHref(basis: WorthBasis): string {
    return this.href({ worth: basis });
  }

  panelHref(panel: WorthPanel | null): string {
    return this.href(panel ? { panel } : {});
  }

  reallocateHref(panel: WorthPanel, target: ReallocationTarget): string {
    return this.href({ panel, reallocate: `${target.kind}:${target.id}` });
  }

  private href(set: Readonly<Record<string, string>>): string {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries({ ...this.kept, ...set })) if (value) query.set(key, value);
    const text = query.toString();
    return text ? `${this.base}?${text}` : this.base;
  }
}
