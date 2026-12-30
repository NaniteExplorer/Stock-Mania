/**
 * InvestmentOverviewInsightPresenter — the Overview's score, mirror, Real XIRR, score
 * breakdown and signals panels (mockup Main board, right rail and lower sections).
 *
 * Every panel is always present. A source that returned nothing renders the same panel
 * with a one-line reason; nothing is invented ("stronger than X% of mixes" has no
 * peer data, so that clause is left out).
 */
import type { AppError, Result } from "@/core/kernel";
import { compact } from "@/core/format";
import type { CpiPoint } from "@/domain/cpi-series";
import type { BenchmarkMirror } from "@/domain/benchmark-mirror";
import { RealXirrCalculator } from "@/domain/real-xirr";
import type { InvestmentScore } from "@/domain/investment-score";
import type { InvestmentAnalyticsView } from "@/app/investment-analytics.usecases";
import type { InvestmentReturnsView } from "@/app/investment-returns.usecases";
import type { InvestmentOverviewFigureFormatter, OverviewFigure, OverviewTone } from "./investment-overview-figure-formatter";

export interface OverviewInsightSources {
  readonly analytics: Result<InvestmentAnalyticsView, AppError> | null;
  readonly mirror: Result<BenchmarkMirror, AppError> | null;
  readonly cpi: Result<readonly CpiPoint[], AppError> | null;
}

export interface OverviewQuickItem {
  readonly key: "score" | "mirror" | "realXirr";
  readonly label: string;
  readonly hint: string;
  readonly href: string;
  readonly figure: OverviewFigure;
  /** "/900" after the score. */
  readonly suffix: string | null;
}

export interface OverviewMirrorPoint {
  readonly on: string;
  /** Display-only numbers for the SVG path. */
  readonly mirror: number;
  readonly invested: number;
}

export type OverviewMirrorPanel =
  | {
      readonly ok: true;
      readonly points: readonly OverviewMirrorPoint[];
      readonly you: number;
      readonly youText: string;
      readonly mirrorText: string;
      readonly investedText: string;
      readonly alphaText: string;
      readonly alphaTone: "gain" | "loss" | "neutral";
      readonly note: string | null;
    }
  | { readonly ok: false; readonly reason: string };

export interface OverviewScoreRow {
  readonly id: string;
  readonly label: string;
  readonly scoreText: string;
  /** 0–100, bar width. */
  readonly widthPct: number;
  readonly counted: boolean;
  readonly reason: string | null;
}

export type OverviewScorePanel =
  | { readonly ok: true; readonly totalText: string; readonly gradeText: string; readonly ratio: number; readonly rows: readonly OverviewScoreRow[]; readonly note: string }
  | { readonly ok: false; readonly reason: string };

export interface OverviewSignal {
  readonly key: "longTerm" | "concentration" | "drift" | "stale";
  readonly tag: string;
  readonly tone: "gain" | "accent" | "warn" | "loss";
  readonly value: string;
  readonly detail: string;
  readonly action: string;
  readonly href: string;
}

export interface OverviewInsights {
  readonly quick: readonly OverviewQuickItem[];
  readonly mirror: OverviewMirrorPanel;
  readonly scoreBreakdown: OverviewScorePanel;
  readonly signals: readonly OverviewSignal[];
}

const NOT_LOADED = "Not loaded for this view.";
const plain = (text: string, tone: OverviewTone, exact: string | null): OverviewFigure => Object.freeze({ text, tone, unavailable: null, exact });
const pct = (fraction: number, digits = 1) => `${(fraction * 100).toFixed(digits)}%`;

export class InvestmentOverviewInsightPresenter {
  constructor(
    private readonly figures: InvestmentOverviewFigureFormatter,
    private readonly realXirr: RealXirrCalculator = new RealXirrCalculator(),
  ) {}

  present(view: InvestmentReturnsView, sources: OverviewInsightSources | null): OverviewInsights {
    const analytics = sources?.analytics ?? null;
    const score = analytics?.ok ? analytics.value.score : null;
    const analyticsReason = analytics === null ? NOT_LOADED : analytics.ok ? "" : analytics.error.message;
    return Object.freeze({
      quick: Object.freeze([
        this.scoreItem(score, analyticsReason),
        this.mirrorItem(sources?.mirror ?? null),
        this.realXirrItem(view, sources?.cpi ?? null),
      ]),
      mirror: this.mirrorPanel(sources?.mirror ?? null),
      scoreBreakdown: score ? this.scorePanel(score) : ({ ok: false, reason: analyticsReason } satisfies OverviewScorePanel),
      signals: this.signals(view, analytics),
    });
  }

  private scoreItem(score: InvestmentScore | null, reason: string): OverviewQuickItem {
    const base = { key: "score", label: "Kosh investment score", href: "/investments/analysis#health" } as const;
    if (!score) return Object.freeze({ ...base, hint: "Seven dimensions, with evidence", figure: this.figures.unavailable(reason), suffix: null });
    if (score.total === null) {
      const why = "No dimension has 80% data coverage yet, so no score is given.";
      return Object.freeze({ ...base, hint: "Seven dimensions, with evidence", figure: this.figures.unavailable(why), suffix: null });
    }
    const counted = score.dimensions.length - score.excluded.length;
    const hint = score.grade ? `Grade ${score.grade}` : `Provisional · ${counted} of ${score.dimensions.length} dimensions counted`;
    return Object.freeze({ ...base, hint, figure: plain(String(score.total), "neutral", null), suffix: `/${score.scale}` });
  }

  private mirrorItem(mirror: Result<BenchmarkMirror, AppError> | null): OverviewQuickItem {
    const base = { key: "mirror", label: "Alpha vs Nifty mirror", hint: "Same cash flows, put in Nifty 50", href: "#mirror", suffix: null } as const;
    if (!mirror) return Object.freeze({ ...base, figure: this.figures.unavailable(NOT_LOADED) });
    if (!mirror.ok) return Object.freeze({ ...base, figure: this.figures.unavailable(mirror.error.message) });
    return Object.freeze({ ...base, figure: this.figures.gain(mirror.value.alpha, { compact: true }) });
  }

  private realXirrItem(view: InvestmentReturnsView, cpi: Result<readonly CpiPoint[], AppError> | null): OverviewQuickItem {
    const base = { key: "realXirr", label: "Real XIRR", href: "/investments/analysis", suffix: null } as const;
    const active = view.activeXirr;
    const nominal = active.ok ? { ok: true as const, value: active.rate.percent.toApproximateNumber() / 100 } : { ok: false as const, reason: active.because };
    if (!cpi || !cpi.ok) {
      const reason = !cpi ? NOT_LOADED : cpi.error.message;
      return Object.freeze({ ...base, hint: "Active XIRR minus CPI", figure: this.figures.unavailable(reason) });
    }
    const reading = this.realXirr.compute(nominal, cpi.value);
    if (!reading.ok) return Object.freeze({ ...base, hint: "Active XIRR minus CPI", figure: this.figures.unavailable(reading.reason) });
    return Object.freeze({
      ...base,
      hint: `${pct(reading.nominal)} minus ${pct(reading.inflation)} CPI`,
      figure: plain(pct(reading.real), reading.real < 0 ? "loss" : "neutral", `CPI year-on-year to ${reading.cpiMonth}`),
    });
  }

  private mirrorPanel(mirror: Result<BenchmarkMirror, AppError> | null): OverviewMirrorPanel {
    if (!mirror) return { ok: false, reason: NOT_LOADED };
    if (!mirror.ok) return { ok: false, reason: mirror.error.message };
    const m = mirror.value;
    const last = m.points[m.points.length - 1]!;
    const perYear = m.alphaPerYear === null ? "" : ` · ${m.alphaPerYear >= 0 ? "+" : "−"}${pct(Math.abs(m.alphaPerYear))} a year`;
    const alphaFigure = this.figures.gain(m.alpha, { compact: true });
    return Object.freeze({
      ok: true,
      points: Object.freeze(m.points.map((p) => Object.freeze({ on: p.on.toISO(), mirror: p.mirrorValue.toApproximateNumber(), invested: p.netInvested.toApproximateNumber() }))),
      you: m.yourValue.toApproximateNumber(),
      youText: compact(m.yourValue),
      mirrorText: compact(m.mirrorValue),
      investedText: compact(last.netInvested),
      alphaText: `Alpha ${alphaFigure.text}${perYear}`,
      alphaTone: alphaFigure.tone === "loss" ? "loss" : alphaFigure.tone === "gain" ? "gain" : "neutral",
      note: m.shortfalls > 0 ? `${m.shortfalls} sale(s) were larger than the mirror's holding; the mirror sold everything it had.` : null,
    });
  }

  private scorePanel(score: InvestmentScore): OverviewScorePanel {
    if (score.total === null) return { ok: false, reason: "No dimension has 80% data coverage yet, so no score is given." };
    const counted = score.dimensions.length - score.excluded.length;
    return Object.freeze({
      ok: true,
      totalText: String(score.total),
      gradeText: score.grade ? `Grade ${score.grade}` : "Provisional",
      ratio: Math.max(0, Math.min(1, score.total / score.scale)),
      note: `${counted} of ${score.dimensions.length} dimensions counted; the rest lack 80% data coverage.`,
      rows: Object.freeze(score.dimensions.map((d) => Object.freeze({
        id: d.id,
        label: d.label,
        scoreText: d.counted && d.points !== null ? `${d.points}/${d.maxPoints}` : "Not counted",
        widthPct: d.counted && d.points !== null ? Math.round((d.points / d.maxPoints) * 100) : 0,
        counted: d.counted,
        reason: d.reason,
      }))),
    });
  }

  private signals(view: InvestmentReturnsView, analytics: Result<InvestmentAnalyticsView, AppError> | null): readonly OverviewSignal[] {
    const reason = analytics === null ? NOT_LOADED : analytics.ok ? "" : analytics.error.message;
    const a = analytics?.ok ? analytics.value : null;

    let longTerm: OverviewSignal = { key: "longTerm", tag: "Long-term soon", tone: "gain", value: "—", detail: reason, action: "See lots", href: "/investments/history" };
    if (a && !a.longTerm.ok) longTerm = { ...longTerm, detail: a.longTerm.reason };
    if (a && a.longTerm.ok) {
      const lots = a.longTerm.value.lots;
      const first = [...lots].sort((x, y) => x.daysAway - y.daysAway)[0];
      longTerm = {
        ...longTerm,
        value: `${lots.length} lot${lots.length === 1 ? "" : "s"}`,
        detail: first
          ? `${first.label} turns long-term in ${first.daysAway} days. Selling before then is taxed as short-term.`
          : `No open lot turns long-term in the next ${a.longTerm.value.horizonDays} days.`,
      };
    }

    let concentration: OverviewSignal = { key: "concentration", tag: "Concentration", tone: "accent", value: "—", detail: reason, action: "Analytics", href: "/investments/analysis" };
    if (a) {
      const top = a.exposure.flatMap((slice) => slice.holdings).sort((x, y) => y.weightPct - x.weightPct)[0];
      concentration = top
        ? { ...concentration, value: `${top.weightPct.toFixed(1)}%`, detail: `${top.label} is your largest holding by value.` }
        : { ...concentration, detail: "No held position has a value today." };
    }

    let drift: OverviewSignal = { key: "drift", tag: "Drift", tone: "warn", value: "—", detail: reason, action: "Rebalance", href: "/investments/analysis" };
    if (a && !a.drift.ok) drift = { ...drift, detail: a.drift.reason, action: "Set target", href: "/settings" };
    if (a && a.drift.ok) {
      const worst = [...a.drift.value.rows].filter((r) => r.driftPts !== null).sort((x, y) => Math.abs(y.driftPts!) - Math.abs(x.driftPts!))[0];
      drift = worst
        ? { ...drift, value: `${worst.driftPts! >= 0 ? "+" : "−"}${Math.abs(worst.driftPts!).toFixed(1)} pts`, detail: `${worst.label} is ${worst.weightPct.toFixed(1)}% against a ${worst.targetPct!.toFixed(1)}% target.` }
        : { ...drift, value: "0 pts", detail: "Every sleeve is on its target." };
    }

    const unpriced = view.byInstrument.filter((p) => p.isHeld && !p.statement.ok);
    const firstUnpriced = unpriced[0];
    const stale: OverviewSignal = {
      key: "stale",
      tag: "Stale",
      tone: unpriced.length > 0 ? "loss" : "gain",
      value: `${unpriced.length} holding${unpriced.length === 1 ? "" : "s"}`,
      detail: firstUnpriced && !firstUnpriced.statement.ok
        ? `${firstUnpriced.label}: ${firstUnpriced.statement.error.message}`
        : `Every holding has a price for ${view.asOf.toISO()}.`,
      action: "Refresh",
      href: "/platforms",
    };
    return Object.freeze([longTerm, concentration, drift, stale].map((s) => Object.freeze(s)));
  }
}
