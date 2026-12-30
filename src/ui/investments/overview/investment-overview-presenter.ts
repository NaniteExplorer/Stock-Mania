/**
 * InvestmentOverviewPresenter — one `InvestmentReturnsView` → the Overview screen model.
 *
 * Worth counts open units only (P16): the hero is `heldMarketValue`. Realised gain and
 * income appear only inside Total returns. Every table row and the totals row come from
 * phase 1 statements, so the rows reconcile to the hero exactly (AC4). Nothing here reads
 * a database; nothing is invented — a missing source is an `unavailable` figure.
 */
import { Money } from "@/core/money";
import { Percentage } from "@/core/numeric";
import { figureParts, rupee } from "@/core/format";
import type { CalendarDate } from "@/core/time";
import { ASSET_GROUPS, groupLabel, type AssetGroup } from "@/domain/asset-groups";
import type { AttributionRow, InvestmentReturnError, InvestmentReturnStatement } from "@/domain/investment-returns";
import type { Result } from "@/core/kernel";
import type { InvestmentReturnsView } from "@/app/investment-returns.usecases";
import type { InvestmentOverviewFigureFormatter, OverviewFigure } from "./investment-overview-figure-formatter";
import { InvestmentOverviewInsightPresenter, type OverviewInsights, type OverviewInsightSources } from "./investment-overview-insight-presenter";

/** Same key the platform route uses for holdings with no platform (portfolio-model UNASSIGNED). */
const UNASSIGNED = "unassigned";

export interface OverviewHeroValue {
  readonly figure: OverviewFigure;
  /** "₹23,67,825" and ".40" for the serif hero, or null when unavailable. */
  readonly whole: string | null;
  readonly fraction: string | null;
}

export interface OverviewStripItem {
  readonly key: "invested" | "unrealised" | "realised" | "income" | "total";
  readonly label: string;
  readonly figure: OverviewFigure;
  readonly note: string;
}

export interface OverviewCompositionSlice {
  readonly group: AssetGroup;
  readonly label: string;
  readonly value: OverviewFigure;
  readonly weight: OverviewFigure;
  /** 0–100, display only (bar width). */
  readonly weightRatio: number;
  readonly hue: number;
}

export interface OverviewPlatformLink {
  readonly id: string;
  readonly name: string;
  readonly href: string;
}

export interface OverviewDomainCard {
  readonly group: AssetGroup;
  readonly label: string;
  readonly href: string;
  readonly value: OverviewFigure;
  readonly weight: OverviewFigure;
  readonly totalReturn: OverviewFigure;
  readonly totalReturnRate: OverviewFigure;
  readonly holdings: number;
  readonly platforms: readonly OverviewPlatformLink[];
  readonly hue: number;
}

export interface OverviewPlatformReturnRow {
  readonly id: string;
  readonly name: string;
  readonly href: string;
  readonly domains: string;
  readonly current: OverviewFigure;
  readonly unrealised: OverviewFigure;
  readonly realised: OverviewFigure;
  readonly income: OverviewFigure;
  readonly total: OverviewFigure;
  readonly xirr: OverviewFigure;
}

export interface OverviewPastHoldingRow {
  readonly instrumentId: string;
  readonly label: string;
  readonly href: string;
  readonly platformName: string;
  readonly detail: string;
  readonly totalReturn: OverviewFigure;
  readonly xirr: OverviewFigure;
}

export interface OverviewSourcePending {
  readonly key: "today";
  readonly label: string;
  readonly hint: string;
  readonly href: string;
  readonly figure: OverviewFigure;
}

export interface InvestmentOverviewModel {
  readonly asOf: string;
  readonly scope: string;
  readonly hero: OverviewHeroValue;
  readonly heroNote: string;
  readonly strip: readonly OverviewStripItem[];
  readonly composition: readonly OverviewCompositionSlice[];
  /** "Today" change beside the hero. */
  readonly today: OverviewSourcePending;
  /** Score, mirror, Real XIRR, breakdown and signals — always present, a reason when blank. */
  readonly insights: OverviewInsights;
  readonly domains: readonly OverviewDomainCard[];
  readonly platformReturns: {
    readonly rows: readonly OverviewPlatformReturnRow[];
    readonly totals: OverviewPlatformReturnRow;
  };
  readonly pastHoldings: readonly OverviewPastHoldingRow[];
  readonly pastHoldingsWorth: OverviewFigure;
  readonly dataQuality: readonly string[];
}

const PLATFORM_XIRR_PENDING = "Per-platform XIRR is not computed yet; see the lifetime XIRR on the totals row.";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;

type Statement = Result<InvestmentReturnStatement, InvestmentReturnError>;

export class InvestmentOverviewPresenter {
  constructor(
    private readonly figures: InvestmentOverviewFigureFormatter,
    private readonly insightPresenter: InvestmentOverviewInsightPresenter = new InvestmentOverviewInsightPresenter(figures),
  ) {}

  present(view: InvestmentReturnsView, sources: OverviewInsightSources | null = null): InvestmentOverviewModel {
    const statement = view.statement;
    const total = statement.ok ? statement.value : null;
    const reason = statement.ok ? "" : statement.error.message;
    const heldInstruments = view.byInstrument.filter((position) => position.isHeld);
    const platformNames = new Map(view.byPlatform.map((row) => [this.platformId(row.key), row.label]));
    const heldGroups = new Set(heldInstruments.map((position) => position.assetGroup));
    const heldPlatforms = new Set(heldInstruments.map((position) => position.platformId));

    return Object.freeze({
      asOf: view.asOf.toISO(),
      scope: `Portfolio · ${heldGroups.size} domain${heldGroups.size === 1 ? "" : "s"} · ${heldPlatforms.size} platform${heldPlatforms.size === 1 ? "" : "s"}`,
      hero: this.hero(total, reason),
      heroNote: "Current holdings only — sold units and dividends already sit in your bank balance",
      strip: this.strip(view, total, reason),
      composition: this.composition(view, total),
      today: this.source("today", "Today", "Change since the previous close", "/investments/holdings", "No previous-close valuation is stored, so the day's change is not known."),
      insights: this.insightPresenter.present(view, sources),
      domains: this.domains(view, total),
      platformReturns: this.platformReturns(view, statement),
      pastHoldings: view.pastHoldings.map((past) => Object.freeze({
        instrumentId: past.instrumentId,
        label: past.label,
        href: `/investments/${encodeURIComponent(past.instrumentId)}`,
        platformName: platformNames.get(this.platformId(past.platformId)) ?? "No platform",
        detail: this.period(past.firstBuyOn, past.lastSellOn),
        totalReturn: this.figures.gain(past.totalReturn, { compact: true }),
        xirr: this.figures.xirr(past.lifetimeXirr),
      })),
      pastHoldingsWorth: this.figures.amount(Money.total(view.pastHoldings.map((past) => past.worthContribution))),
      dataQuality: this.dataQuality(view),
    });
  }

  private hero(total: InvestmentReturnStatement | null, reason: string): OverviewHeroValue {
    if (!total) return Object.freeze({ figure: this.figures.unavailable(reason), whole: null, fraction: null });
    const text = rupee(total.heldMarketValue);
    const parts = figureParts(text);
    const dot = parts.amount.lastIndexOf(".");
    const whole = dot < 0 ? text : `${parts.sign}${parts.currency}${parts.amount.slice(0, dot)}`;
    const fraction = dot < 0 ? null : parts.amount.slice(dot);
    return Object.freeze({ figure: this.figures.amount(total.heldMarketValue), whole, fraction });
  }

  private strip(view: InvestmentReturnsView, total: InvestmentReturnStatement | null, reason: string): readonly OverviewStripItem[] {
    const sells = view.pastHoldings.length;
    const blank = this.figures.unavailable(reason);
    const xirrNote = `XIRR ${this.xirrText(view.activeXirr)} active · ${this.xirrText(view.lifetimeXirr)} lifetime`;
    const absolute = total?.absoluteReturn ?? null;
    return Object.freeze([
      { key: "invested", label: "Invested · open", figure: total ? this.figures.amount(total.openCost) : blank, note: "FIFO cost of units held" },
      {
        key: "unrealised",
        label: "Unrealised",
        figure: total ? this.figures.gain(total.unrealisedGain) : blank,
        note: absolute ? `${this.figures.rate(absolute, "").text} on invested` : "On units still held",
      },
      { key: "realised", label: "+ Realised · life", figure: total ? this.figures.gain(total.realisedGain) : blank, note: `Net of charges · ${sells} exited` },
      {
        key: "income",
        label: "+ Dividends · interest",
        figure: total ? this.figures.gain(total.income) : blank,
        note: view.dataQuality.unlinkedIncome.length > 0 ? `${view.dataQuality.unlinkedIncome.length} unlinked, not counted` : "Linked to a holding",
      },
      { key: "total", label: "= Total returns", figure: total ? this.figures.gain(total.totalReturn, { accent: true }) : blank, note: xirrNote },
    ] satisfies OverviewStripItem[]);
  }

  private composition(view: InvestmentReturnsView, total: InvestmentReturnStatement | null): readonly OverviewCompositionSlice[] {
    if (!total) return [];
    return this.heldGroupRows(view).flatMap((row) => {
      if (!row.statement.ok) return [];
      const held = row.statement.value.heldMarketValue;
      const weight = Percentage.ratio(held, total.heldMarketValue);
      return [Object.freeze({
        group: row.key,
        label: row.label,
        value: this.figures.compactAmount(held),
        weight: this.figures.weight(weight),
        weightRatio: Math.max(0, Math.min(100, weight.toApproximateNumber())),
        hue: this.hueOf(row.key),
      })];
    });
  }

  private domains(view: InvestmentReturnsView, total: InvestmentReturnStatement | null): readonly OverviewDomainCard[] {
    const rowsByPlatform = new Map(view.byPlatform.map((row) => [this.platformId(row.key), row]));
    return this.heldGroupRows(view).map((row) => {
      const members = view.byInstrument.filter((position) => position.isHeld && position.assetGroup === row.key);
      const platformIds = [...new Set(members.map((position) => this.platformId(position.platformId)))];
      const platforms = platformIds.map((id) => Object.freeze({
        id,
        name: rowsByPlatform.get(id)?.label ?? "No platform",
        href: `/investments/platform/${encodeURIComponent(id)}?group=${row.key}`,
      }));
      const reason = row.statement.ok ? "" : row.statement.error.message;
      const statement = row.statement.ok ? row.statement.value : null;
      return Object.freeze({
        group: row.key,
        label: row.label,
        href: platforms[0]?.href ?? "/investments",
        value: statement ? this.figures.amount(statement.heldMarketValue) : this.figures.unavailable(reason),
        weight: statement && total ? this.figures.weight(Percentage.ratio(statement.heldMarketValue, total.heldMarketValue)) : this.figures.unavailable(reason || "Portfolio total unavailable"),
        totalReturn: statement ? this.figures.gain(statement.totalReturn, { compact: true, accent: false }) : this.figures.unavailable(reason),
        totalReturnRate: statement ? this.figures.rate(statement.totalReturnRate, "No cost on record") : this.figures.unavailable(reason),
        holdings: members.length,
        platforms,
        hue: this.hueOf(row.key),
      });
    });
  }

  private platformReturns(view: InvestmentReturnsView, statement: Statement): InvestmentOverviewModel["platformReturns"] {
    const ranked = [...view.byPlatform]
      .sort((a, b) => this.totalOf(b) - this.totalOf(a))
      .map((row) => this.platformRow(view, row));
    const totals = this.statementRow(
      "all",
      `All ${ranked.length}`,
      "/investments",
      "Reconciles with the hero",
      statement,
      this.figures.xirr(view.lifetimeXirr),
    );
    return Object.freeze({ rows: Object.freeze(ranked), totals });
  }

  private platformRow(view: InvestmentReturnsView, row: AttributionRow<string | null>): OverviewPlatformReturnRow {
    const id = this.platformId(row.key);
    const groups = new Set(view.byInstrument.filter((position) => row.instrumentIds.includes(position.instrumentId)).map((position) => position.assetGroup));
    const domains = ASSET_GROUPS.filter((group) => groups.has(group)).map(groupLabel).join(" · ");
    return this.statementRow(id, row.label, `/investments/platform/${encodeURIComponent(id)}`, domains, row.statement, this.figures.unavailable(PLATFORM_XIRR_PENDING));
  }

  private statementRow(id: string, name: string, href: string, domains: string, statement: Statement, xirr: OverviewFigure): OverviewPlatformReturnRow {
    if (!statement.ok) {
      const blank = this.figures.unavailable(statement.error.message);
      return Object.freeze({ id, name, href, domains, current: blank, unrealised: blank, realised: blank, income: blank, total: blank, xirr });
    }
    const value = statement.value;
    return Object.freeze({
      id,
      name,
      href,
      domains,
      current: this.figures.compactAmount(value.heldMarketValue),
      unrealised: this.figures.gain(value.unrealisedGain, { compact: true }),
      realised: this.figures.gain(value.realisedGain, { compact: true }),
      income: this.figures.gain(value.income, { compact: true }),
      total: this.figures.gain(value.totalReturn, { compact: true, accent: id === "all" }),
      xirr,
    });
  }

  private source(key: OverviewSourcePending["key"], label: string, hint: string, href: string, reason: string): OverviewSourcePending {
    return Object.freeze({ key, label, hint, href, figure: this.figures.unavailable(reason) } satisfies OverviewSourcePending);
  }

  private dataQuality(view: InvestmentReturnsView): readonly string[] {
    const notes: string[] = [];
    const unlinked = view.dataQuality.unlinkedIncome.length;
    if (unlinked > 0) notes.push(`${unlinked} dividend or interest receipt${unlinked === 1 ? " is" : "s are"} not linked to a holding, so ${unlinked === 1 ? "it is" : "they are"} left out of income rather than guessed.`);
    const unconverted = view.dataQuality.unconvertedIncome.length;
    if (unconverted > 0) notes.push(`${unconverted} income receipt${unconverted === 1 ? "" : "s"} could not be converted to rupees on ${unconverted === 1 ? "its" : "their"} own date.`);
    if (!view.statement.ok) notes.push(view.statement.error.message);
    return Object.freeze(notes);
  }

  /** Groups that still hold something, in display order. */
  private heldGroupRows(view: InvestmentReturnsView): readonly AttributionRow<AssetGroup>[] {
    const held = new Set(view.byInstrument.filter((position) => position.isHeld).map((position) => position.assetGroup));
    return ASSET_GROUPS.flatMap((group) => view.byAssetGroup.filter((row) => row.key === group && held.has(group)));
  }

  /** Sort order only (largest total first, unavailable last); never displayed. */
  private totalOf(row: AttributionRow<string | null>): number {
    return row.statement.ok ? row.statement.value.totalReturn.toApproximateNumber() : Number.NEGATIVE_INFINITY;
  }

  private platformId(key: string | null): string {
    return key ?? UNASSIGNED;
  }

  private hueOf(group: AssetGroup): number {
    return ASSET_GROUPS.indexOf(group) % 5;
  }

  private xirrText(xirr: InvestmentReturnsView["activeXirr"]): string {
    return xirr.ok ? this.figures.xirr(xirr).text : "n/a";
  }

  private period(first: CalendarDate | null, last: CalendarDate | null): string {
    const label = (date: CalendarDate | null) => {
      if (!date) return "?";
      const [year, month] = date.toISO().split("-");
      return `${MONTHS[Number(month) - 1]} ${year.slice(2)}`;
    };
    return `${label(first)} → exited ${label(last)}`;
  }
}
