import type { Money } from "@/core/money";
import type { Percentage } from "@/core/numeric";
import { Kpi, KpiStrip } from "../../../../components/ui/page-shell";
import { StatusBadge } from "../../../../components/ui/status-badge";
import { FigureText } from "@/components/ui/data-cell";
import { rupee, signed, unknown } from "@/core/format";
import { formatPercent } from "@/ui/format";
import {
  PL_LABELS,
  PL_TOOLTIPS,
  chargesNotRecordedTag,
  chargesNotRecordedTooltip,
} from "@/domain/pl-labels";

/**
 * Average cost two ways and P/L two ways (avg-buy-price-incl-excl-tax.md, AC1–AC5).
 *
 * Every figure arrives computed — `costViews` / `realisedViews` in `src/domain/cost-views.ts`
 * on the server. Nothing here does arithmetic. Labels come from `pl-labels.ts` (D1).
 * An unknown is an em-dash with its reason, never a zero (RULES §3.1).
 */
export interface HoldingCostViews {
  readonly avgAllIn: Money | null;
  readonly avgPrice: Money | null;
  /** Foreign holdings: the same two averages in the instrument's own currency. */
  readonly native: { readonly avgAllIn: Money | null; readonly avgPrice: Money | null } | null;
  readonly unrealisedNet: Money | null;
  readonly unrealisedGross: Money | null;
  readonly netReturn: Percentage | null;
  readonly grossReturn: Percentage | null;
  readonly realisedNet: Money | null;
  readonly realisedGross: Money | null;
  readonly unknownChargeLots: number;
  readonly fusedChargeLots: number;
  readonly holdsUnits: boolean;
  readonly priced: boolean;
  /** Non-zero charge components across this holding's trades, in display order. */
  readonly chargesPaid: readonly { readonly label: string; readonly amount: Money }[];
  /** TCS/TDS recorded on this holding's trades, INR. Null when none. */
  readonly taxCredit: Money | null;
}

function pl(value: Money | null, whyMissing: string) {
  return value ? signed(value) : unknown(whyMissing);
}

export default function CostViewsPanel({ views }: { views: HoldingCostViews }) {
  const priceMissing = views.holdsUnits && !views.priced ? PL_LABELS.priceUnavailable : "Needs a priced open position";
  const avgMissing = PL_LABELS.noUnitsHeld;

  return (
    <div className="mt-4 space-y-4" aria-label="Average cost and profit, with and without charges">
      <KpiStrip>
        <Kpi
          label={PL_LABELS.avgAllIn}
          info={PL_TOOLTIPS.avgAllIn}
          value={views.avgAllIn ? rupee(views.avgAllIn) : unknown(avgMissing)}
          detail={views.native?.avgAllIn ? <>Native <FigureText value={views.native.avgAllIn} /></> : PL_LABELS.avgAllInSr}
        />
        <Kpi
          label={PL_LABELS.avgPrice}
          info={PL_TOOLTIPS.avgPrice}
          value={views.avgPrice ? rupee(views.avgPrice) : unknown(avgMissing)}
          detail={views.native?.avgPrice ? <>Native <FigureText value={views.native.avgPrice} /></> : PL_LABELS.avgPriceSr}
        />
        <Kpi
          label={PL_LABELS.netPl}
          info={PL_TOOLTIPS.net}
          value={pl(views.unrealisedNet, priceMissing)}
          detail={
            <>
              {views.netReturn ? `${formatPercent(views.netReturn)} on all-in cost` : "Unrealised"}
              {views.unknownChargeLots > 0 && (
                <span className="ml-2" title={chargesNotRecordedTooltip(views.unknownChargeLots)}>
                  <StatusBadge tone="warning">{chargesNotRecordedTag(views.unknownChargeLots)}</StatusBadge>
                </span>
              )}
            </>
          }
        />
        <Kpi
          label={PL_LABELS.grossPl}
          info={PL_TOOLTIPS.gross}
          value={pl(views.unrealisedGross, priceMissing)}
          detail={views.grossReturn ? `${formatPercent(views.grossReturn)} on price-only cost` : "Unrealised"}
        />
      </KpiStrip>

      {(views.realisedNet || views.realisedGross) && (
        <KpiStrip>
          <Kpi label={`Realised · ${PL_LABELS.netPl}`} value={pl(views.realisedNet, "Not converted")} detail="Every buy and sell charge deducted, STT included" />
          <Kpi label={`Realised · ${PL_LABELS.grossPl}`} value={pl(views.realisedGross, "Not converted")} detail="Proceeds minus price-only cost" />
        </KpiStrip>
      )}

      <div className="border border-(--border)/70 p-4">
        <h3 className="text-xs font-medium text-(--fg-muted)">{PL_LABELS.chargesPaid}</h3>
        {views.chargesPaid.length === 0 ? (
          <p className="mt-1 text-xs text-(--fg-secondary)">No charges recorded on this holding&apos;s trades.</p>
        ) : (
          <dl className="mt-2 grid gap-2 text-xs sm:grid-cols-2 lg:grid-cols-4">
            {views.chargesPaid.map((item) => (
              <div key={item.label} className="flex justify-between gap-3">
                <dt className="text-(--fg-muted)">{item.label}</dt>
                <dd className="tnum text-(--fg)"><FigureText value={item.amount} /></dd>
              </div>
            ))}
          </dl>
        )}
        {views.fusedChargeLots > 0 && (
          <p className="mt-2 text-xs text-(--warn)" title={PL_TOOLTIPS.breakdownUnknown}>
            {PL_LABELS.breakdownUnknown}: {views.fusedChargeLots} open lot{views.fusedChargeLots === 1 ? "" : "s"} saved one charge total, so the STT inside cannot be separated for tax.
          </p>
        )}
        {views.taxCredit && (
          <p className="mt-2 text-xs text-(--fg-secondary)">
            Tax credit (TCS/TDS) <FigureText value={views.taxCredit} className="text-(--fg)" /> — claimable, {PL_LABELS.taxCredit.toLowerCase()}.
          </p>
        )}
      </div>
    </div>
  );
}
