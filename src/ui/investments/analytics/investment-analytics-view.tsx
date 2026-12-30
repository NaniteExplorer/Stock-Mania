/**
 * `/investments/analysis` view (investments-v3 T-analytics, Analytics mockup).
 * Server component: every figure arrives from `ViewInvestmentAnalytics`; nothing here
 * computes finance, it only lays out and labels. No colours in TSX — classes only.
 */
import type { ReactNode } from "react";
import { InfoButton } from "@/components/ui/info-button";
import type { InvestmentAnalyticsView, RiskReturnPoint } from "@/app/investment-analytics.usecases";
import { ASSET_GROUPS, type AssetGroup } from "@/domain/asset-groups";
import type { Measured, Unavailable } from "@/domain/investment-analytics";
import { SCORE_COVERAGE_FLOOR, SCORE_GRADE_MIN_WEIGHT_COVERAGE, SCORE_GRADE_THRESHOLDS, type DimensionAssessment } from "@/domain/investment-score";
import { InvestmentAnalyticsFigureFormatter } from "./investment-analytics-figure-formatter";
import { HedgeFinder, HiddenConcentrationFinder, SINGLE_HOLDING_CONCENTRATION_LIMIT_PCT, REBALANCE_MIN_MOVE_PTS, RebalancePlanner } from "./analytics-portfolio-insights";
import s from "./investment-analytics.module.css";

const concentration = new HiddenConcentrationFinder();
const planner = new RebalancePlanner();
const hedging = new HedgeFinder();

const fmt = new InvestmentAnalyticsFigureFormatter();
const HUES = [s.hue0, s.hue1, s.hue2, s.hue3, s.hue4, s.hue5, s.hue6];
const hueOf = (group: AssetGroup) => HUES[Math.max(0, ASSET_GROUPS.indexOf(group)) % HUES.length];

/** The binding labels for every return figure (coordinator rule, phase 1 QA). */
const XIRR_HELP = {
  lifetime: "Lifetime XIRR (includes income): money-weighted over every buy, sale and instrument-linked dividend or interest since inception, plus today's value of units held. Differs from the holdings XIRR excluding dividends.",
  active: "Active XIRR: money-weighted over the lots still open only — each open lot at its cost and date, against today's value. Sold units and dividends are excluded.",
  real: "Real lifetime XIRR: lifetime XIRR deflated by the annualised change in your stored CPI series (Fisher). Unavailable without CPI covering the period.",
  realised: "Realised gain, net of all charges: every FIFO sale since inception, proceeds minus cost minus every buy and sell charge. This is not the taxable realised figure, which is on the tax pages.",
};

export function InvestmentAnalyticsScreen({ view }: { view: InvestmentAnalyticsView }) {
  return (
    <div className={s.root}>
      <header className={s.head}>
        <div>
          <span className={s.eyebrow}>Analytics · current holdings + full trade history · as of {fmt.date(view.asOf)}</span>
          <h1 className={s.title}>How the money is really doing</h1>
        </div>
        <nav className={s.jump} aria-label="Analytics sections">
          <a className={s.ghost} href="#perf">Performance</a>
          <a className={s.ghost} href="#risk">Exposure &amp; risk</a>
          <a className={s.ghost} href="#health">Health score</a>
        </nav>
      </header>

      {view.unlinkedIncome.count > 0 && (
        <p className={s.notice} role="note">
          {view.unlinkedIncome.count} dividend or interest receipt{view.unlinkedIncome.count === 1 ? "" : "s"} could not be linked to a holding.
          They are not included in any return, XIRR or total on this page. Link them in the ledger to count them.
        </p>
      )}

      <Kpis view={view} />
      <Performance view={view} />
      <Exposure view={view} />
      <Score view={view} />
    </div>
  );
}

/* ═══ KPIs ═══════════════════════════════════════════════════════════ */

function Kpis({ view }: { view: InvestmentAnalyticsView }) {
  const k = view.kpis;
  return (
    <section id="perf" className={s.kpis} aria-label="Headline returns">
      <Kpi label="Lifetime XIRR · incl. income" help={XIRR_HELP.lifetime} figure={k.lifetimeXirr} render={(v) => fmt.rate(v)} detail="All flows + linked income" />
      <Kpi label="Active XIRR · open lots" help={XIRR_HELP.active} figure={k.activeXirr} render={(v) => fmt.rate(v)} detail="Open lots only" />
      <Kpi label="Real lifetime XIRR" help={XIRR_HELP.real} figure={k.realXirr} render={(v) => fmt.rate(v.real)} detailOf={(v) => `after ${fmt.rate(v.inflation)} CPI`} />
      <Kpi label="Total returns" help="Unrealised gain on held units + realised gain (net of charges) + linked income." figure={k.totalReturn} render={(v) => fmt.signedMoney(v)} detailOf={() => k.totalReturnRate.ok ? `${fmt.rate(k.totalReturnRate.value)} of lifetime cost-in` : "Rate unavailable"} />
      <Kpi label="Realised · net of charges" help={XIRR_HELP.realised} figure={k.realisedNet} render={(v) => fmt.signedMoney(v)} detail="Not the taxable realised figure" />
      <Kpi label="Cost of units held" help="FIFO cost of the units still held, buy charges included. Sold units are not in it." figure={k.openCost} render={(v) => fmt.money(v)} detailOf={() => k.absoluteReturn.ok ? `Unrealised ${fmt.signedPoints(k.absoluteReturn.value * 100)}% on cost of units held` : `Unrealised return unavailable: ${k.absoluteReturn.code}`} />
      <Kpi label="TWR · 3Y" help="Time-weighted return: ignores the timing of your deposits." figure={k.twr} render={() => ""} />
    </section>
  );
}

function Kpi<T>({ label, help, figure, render, detail, detailOf }: { label: string; help: string; figure: Measured<T>; render: (v: T) => string; detail?: string; detailOf?: (v: T) => string }) {
  return (
    <div className={s.kpi}>
      <span className={s.kpiLabel}><span className={s.eyebrow}>{label}</span><InfoButton label={label} explanation={help} /></span>
      {figure.ok ? (
        <>
          <b className={`${s.kpiValue} ${s.num}`}>{render(figure.value)}</b>
          <span className={s.kpiDetail}>{detailOf ? detailOf(figure.value) : detail}</span>
        </>
      ) : (
        <>
          <b className={s.dash} aria-label={`${label} unavailable`}>—</b>
          <span className={s.code} title={figure.reason}>{figure.code || "UNAVAILABLE"}</span>
        </>
      )}
    </div>
  );
}

function UnavailablePanel({ figure, label }: { figure: Unavailable; label?: string }) {
  return (
    <div className={s.unavailable} role="note">
      <span className={s.code}>{figure.code || "UNAVAILABLE"}</span>
      <span className={s.t7}>{label ? `${label} unavailable. ` : ""}{figure.reason}</span>
    </div>
  );
}

function Panel({ eyebrow, title, children, id }: { eyebrow: string; title?: string; children: ReactNode; id?: string }) {
  return (
    <section className={s.panel} aria-labelledby={id}>
      <div>
        <span className={s.eyebrow} id={id}>{eyebrow}</span>
        {title && <p className={s.panelTitle}>{title}</p>}
      </div>
      {children}
    </section>
  );
}

/* ═══ Performance ════════════════════════════════════════════════════ */

function Performance({ view }: { view: InvestmentAnalyticsView }) {
  return (
    <>
      <div className={s.gridWide}>
        <Panel eyebrow="Where the returns came from" title="Attribution by asset class — held, sold and paid out" id="wf">
          <Waterfall view={view} />
          <ReturnBreakdown view={view} />
        </Panel>
        <Panel eyebrow="Top movers · by holding" title="Biggest contributors and drags, total returns" id="movers">
          <Movers view={view} />
        </Panel>
      </div>
      <div className={s.grid2}>
        <Panel eyebrow="Monthly returns · time-weighted" id="heat"><UnavailablePanel figure={view.monthlyReturns} label="Monthly heatmap" /></Panel>
        <Panel eyebrow="Rolling 1-year return" title="Does the answer depend on when you look?" id="roll"><UnavailablePanel figure={view.rollingReturn} label="Rolling return" /></Panel>
      </div>
      <LongTerm view={view} />
    </>
  );
}

function Waterfall({ view }: { view: InvestmentAnalyticsView }) {
  if (!view.waterfall.ok) return <UnavailablePanel figure={view.waterfall} label="Attribution" />;
  const { steps, total } = view.waterfall.value;
  if (steps.length === 0) return <p className={s.fine}>No returns yet — record a trade to see attribution.</p>;
  const totalN = total.toApproximateNumber();
  const bounds = steps.flatMap((step) => [step.from.toApproximateNumber(), step.to.toApproximateNumber()]);
  const lo = Math.min(0, ...bounds);
  const hi = Math.max(0, ...bounds);
  const span = hi - lo || 1;
  const pos = (a: number, b: number) => ({ bottom: `${((Math.min(a, b) - lo) / span) * 100}%`, height: `${(Math.abs(b - a) / span) * 100}%` });
  const description = `${steps.map((step) => `${step.label} ${fmt.signedMoney(step.amount)}`).join(", ")}; total ${fmt.signedMoney(total)}`;
  return (
    <>
      <div className={s.waterfall} role="img" aria-label={`Waterfall: ${description}`}>
        {steps.map((step) => {
          const a = step.from.toApproximateNumber();
          const b = step.to.toApproximateNumber();
          const p = pos(a, b);
          return (
            <div className={s.wfCol} key={step.label}>
              <div className={s.wfTrack}>
                <div className={s.zeroLine} style={{ bottom: `${((0 - lo) / span) * 100}%` }} />
                <div className={`${s.wfBar} ${b >= a ? s.gain : s.loss}`} style={p}>
                  <span className={`${s.wfValue} ${s.num}`}>{fmt.signedMoney(step.amount)}</span>
                </div>
              </div>
              <span className={s.wfLabel}>{step.label}</span>
            </div>
          );
        })}
        <div className={s.wfCol}>
          <div className={s.wfTrack}>
            <div className={s.zeroLine} style={{ bottom: `${((0 - lo) / span) * 100}%` }} />
            <div className={`${s.wfBar} ${s.total}`} style={pos(0, totalN)}>
              <span className={`${s.wfValue} ${s.num}`}>{fmt.signedMoney(total)}</span>
            </div>
          </div>
          <span className={s.wfLabel}>Total</span>
        </div>
      </div>
      <table className={s.srOnly}>
        <caption>Total returns by asset class</caption>
        <tbody>{steps.map((step) => <tr key={step.label}><th scope="row">{step.label}</th><td>{fmt.signedMoney(step.amount)}</td></tr>)}<tr><th scope="row">Total</th><td>{fmt.signedMoney(total)}</td></tr></tbody>
      </table>
    </>
  );
}

function ReturnBreakdown({ view }: { view: InvestmentAnalyticsView }) {
  const b = view.kpis.breakdown;
  if (!b.ok) return <UnavailablePanel figure={b} label="Returns breakdown" />;
  return (
    <dl className={s.breakdown} aria-label="Total returns breakdown">
      <div><dt>Market value of units held</dt><dd className={s.num}>{fmt.money(b.value.marketValue)}</dd></div>
      <div><dt>Unrealised gain</dt><dd className={s.num}>{fmt.signedMoney(b.value.unrealised)}</dd></div>
      <div><dt>Realised · net of charges</dt><dd className={s.num}>{fmt.signedMoney(b.value.realisedNet)}</dd></div>
      <div><dt>Linked income</dt><dd className={s.num}>{fmt.signedMoney(b.value.income)}</dd></div>
    </dl>
  );
}

function Movers({ view }: { view: InvestmentAnalyticsView }) {
  const { contributors, drags, unavailable } = view.movers;
  const all = [...contributors, ...drags];
  if (all.length === 0) return <p className={s.fine}>{unavailable.length ? `Returns unavailable for ${unavailable.join(", ")}.` : "No gains or losses recorded yet."}</p>;
  return (
    <>
      <ul className={s.movers}>
        {all.map((m) => {
          const gain = m.totalReturn.isPositive;
          return (
            <li className={s.mover} key={m.instrumentId}>
              <span className={s.monogram} aria-hidden>{fmt.monogram(m.label)}</span>
              <span className={s.moverName}>{m.label}{!m.isHeld && <> <span className={s.tag}>Sold</span></>}</span>
              <span className={s.moverTrack} aria-hidden><span className={`${s.moverFill} ${gain ? s.gain : s.loss}`} style={{ width: `${Math.max(2, m.magnitude * 100)}%` }} /></span>
              <b className={`${s.num} ${gain ? s.up : s.down}`}>{fmt.signedMoney(m.totalReturn)}</b>
            </li>
          );
        })}
      </ul>
      {unavailable.length > 0 && <p className={s.fine}>Left out (returns unavailable): {unavailable.join(", ")}.</p>}
    </>
  );
}

function LongTerm({ view }: { view: InvestmentAnalyticsView }) {
  const lt = view.longTerm;
  return (
    <section className={s.panel} aria-labelledby="lt">
      <div>
        <span className={s.eyebrow} id="lt">Turning long-term · next {lt.ok ? lt.value.horizonDays : 120} days</span>
        <p className={s.panelTitle}>Lots that become long-term soon — selling after this date is taxed as long-term</p>
      </div>
      {!lt.ok ? <UnavailablePanel figure={lt} label="Long-term timeline" />
        : lt.value.lots.length === 0 ? <p className={s.fine}>No open lot turns long-term in the next {lt.value.horizonDays} days.</p>
        : (
          <>
            <div className={s.timeline} role="img" aria-label={`${lt.value.lots.length} lots turn long-term: ${lt.value.lots.map((l) => `${l.label} on ${fmt.date(l.longTermOn)}`).join(", ")}`}>
              <div className={s.timelineAxis} />
              {lt.value.lots.map((lot) => (
                <div className={s.lot} key={lot.lotId} style={{ left: `${Math.min(96, Math.max(4, lot.position * 100))}%` }}>
                  <span className={s.t9}>{lot.label}</span>
                  <span className={s.lotDot} aria-hidden />
                  <span>{fmt.date(lot.longTermOn)} · cost {fmt.money(lot.openCost)}</span>
                </div>
              ))}
            </div>
            <ul className={s.lotList}>
              {lt.value.lots.map((lot) => <li key={lot.lotId}><span className={s.t9}>{lot.label}</span><span>{fmt.date(lot.longTermOn)} · {lot.daysAway}d · cost {fmt.money(lot.openCost)}</span></li>)}
            </ul>
            <p className={s.fine}>Gain at each date is not estimated: no per-lot price is stored.</p>
          </>
        )}
    </section>
  );
}

/* ═══ Exposure & risk ════════════════════════════════════════════════ */

function Exposure({ view }: { view: InvestmentAnalyticsView }) {
  return (
    <>
      <div id="risk" className={s.sectionHead}><h2 className={s.h2}>Exposure &amp; risk</h2><span>Direct holdings — funds are not looked through yet</span></div>
      <div className={s.gridWide}>
        <Panel eyebrow="Exposure · asset class › holding" title="Direct holdings by market value of units held" id="tree">
          {view.exposure.length === 0 ? <p className={s.fine}>Nothing is held, so there is no exposure.</p> : (
            <div className={s.treemap} role="img" aria-label={view.exposure.map((e) => `${e.label} ${fmt.percent(e.weightPct)}`).join(", ")}>
              {view.exposure.map((slice) => (
                <div key={slice.id} className={`${s.tile} ${hueOf(slice.id)}`} style={{ flexBasis: `${Math.max(12, slice.weightPct)}%`, flexGrow: slice.weightPct }}>
                  <b>{slice.label} {fmt.percent(slice.weightPct)}</b>
                  <span>{slice.holdings.slice(0, 3).map((h) => `${h.label} ${fmt.percent(h.weightPct)}`).join(" · ")}</span>
                </div>
              ))}
            </div>
          )}
          <HiddenConcentration view={view} />
          <UnavailablePanel figure={view.lookThrough} label="Look-through" />
          <UnavailablePanel figure={view.sector} label="Sector › issuer" />
        </Panel>
        <Panel eyebrow="Actual vs target allocation" id="drift">
          {!view.drift.ok ? <UnavailablePanel figure={view.drift} /> : (
            <div className={s.allocRows}>
              {view.drift.value.rows.map((row) => (
                <div key={row.id}>
                  <div className={s.allocHead}>
                    <span className={s.t7}>{row.label}</span>
                    <span className={s.num}>
                      <b className={s.t9}>{fmt.percent(row.weightPct)}</b> / {row.targetPct === null ? "no target" : fmt.percent(row.targetPct)}{" "}
                      {row.driftPts !== null && <b className={Math.abs(row.driftPts) > 5 ? s.driftWarn : s.driftOk}>{fmt.signedPoints(row.driftPts)}</b>}
                    </span>
                  </div>
                  <div className={s.allocTrack} aria-hidden>
                    <div className={s.allocFill} style={{ width: `${Math.min(100, row.weightPct)}%` }} />
                    {row.targetPct !== null && <span className={s.allocTarget} style={{ left: `${Math.min(100, row.targetPct)}%` }} />}
                  </div>
                </div>
              ))}
            </div>
          )}
          <RebalancePlan view={view} />
          <a className={s.ghost} href="/settings/allocation">Set target allocation</a>
        </Panel>
      </div>
      <div className={s.grid3}>
        <Panel eyebrow="Drawdown · from previous peak" id="dd"><UnavailablePanel figure={view.drawdown} label="Drawdown" /></Panel>
        <Panel eyebrow="Risk vs return · per holding" title="Volatility from stored daily bars × active XIRR" id="scatter">
          <Scatter points={view.riskReturn.points} />
          {view.riskReturn.skipped.length > 0 && <p className={s.fine}>Not plotted (too few bars or no active XIRR): {view.riskReturn.skipped.join(", ")}.</p>}
        </Panel>
        <Panel eyebrow="Correlation · daily, up to 3Y" title="Largest holdings with stored bars" id="corr">
          {!view.correlation.ok ? <UnavailablePanel figure={view.correlation} /> : <><Correlation labels={view.correlation.value.labels} cells={view.correlation.value.cells} /><p className={s.t7}>{hedging.find(view.correlation.value).sentence} · mean |correlation| under {HEDGE_LIMIT}</p></>}
        </Panel>
      </div>
    </>
  );
}

function Scatter({ points }: { points: readonly RiskReturnPoint[] }) {
  if (points.length === 0) return <p className={s.fine}>No holding has enough stored daily bars and an active XIRR to plot.</p>;
  const W = 360, H = 220, L = 34, B = 24;
  const maxX = Math.max(1, ...points.map((p) => p.volatilityPct)) * 1.1;
  const ys = points.map((p) => p.activeXirrPct);
  const minY = Math.min(0, ...ys), maxY = Math.max(1, ...ys);
  const spanY = (maxY - minY) * 1.15 || 1;
  const x = (v: number) => L + (v / maxX) * (W - L - 8);
  const y = (v: number) => H - B - ((v - minY) / spanY) * (H - B - 10);
  return (
    <svg className={s.scatter} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Holdings by volatility and active XIRR: ${points.map((p) => `${p.label} ${fmt.percent(p.volatilityPct)} volatility, ${fmt.percent(p.activeXirrPct)} active XIRR`).join("; ")}`}>
      <line className={s.axis} x1={L} y1={H - B} x2={W} y2={H - B} />
      <line className={s.axis} x1={L} y1={0} x2={L} y2={H - B} />
      <line className={s.axis} x1={L} y1={y(0)} x2={W} y2={y(0)} strokeDasharray="3 3" />
      <text className={s.axisText} x={W - 4} y={H - 6} textAnchor="end">VOLATILITY →</text>
      <text className={s.axisText} x={2} y={10}>ACTIVE XIRR ↑</text>
      {points.map((p) => (
        <g key={p.instrumentId}>
          <circle className={hueOf(p.assetGroup)} cx={x(p.volatilityPct)} cy={y(p.activeXirrPct)} r={5} />
          <text className={s.pointLabel} x={x(p.volatilityPct) + 8} y={y(p.activeXirrPct) + 3}>{p.label}</text>
        </g>
      ))}
    </svg>
  );
}

function Correlation({ labels, cells }: { labels: readonly string[]; cells: readonly (readonly (number | null)[])[] }) {
  const cols = `minmax(48px, 1fr) repeat(${labels.length}, minmax(0, 1fr))`;
  return (
    <div className={`${s.corr} ${s.num}`} style={{ gridTemplateColumns: cols }} role="table" aria-label="Correlation of daily returns">
      <span role="columnheader" />
      {labels.map((l) => <span key={l} className={s.corrHead} role="columnheader">{l}</span>)}
      {labels.map((row, i) => (
        <div key={row} role="row" style={{ display: "contents" }}>
          <span className={s.corrHead} role="rowheader">{row}</span>
          {cells[i]!.map((v, j) => (
            <span key={j} className={s.corrCell} role="cell">
              {v !== null && <span className={s.corrShade} style={{ opacity: Math.max(0.08, Math.abs(v) * 0.85) }} />}
              <span className={s.corrValue}>{v === null ? "—" : fmt.correlation(v)}</span>
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

/* ═══ Score ══════════════════════════════════════════════════════════ */

function Score({ view }: { view: InvestmentAnalyticsView }) {
  const score = view.score;
  const counted = score.dimensions.filter((d) => d.counted);
  return (
    <>
      <div id="health" className={s.sectionHead}><h2 className={s.h2}>Kosh investment score</h2><span>Seven dimensions. Every point traced to its evidence.</span></div>
      <section className={s.score} aria-label="Investment score">
        <div className={s.scoreCard}>
          {score.total === null ? (
            <UnavailablePanel
              figure={{ ok: false, code: "SCORE_NO_COUNTED_DIMENSION", reason: `No dimension reaches ${SCORE_COVERAGE_FLOOR * 100}% data coverage, so no score is given. Missing: ${score.excluded.map((d) => d.label).join(", ")}.` }}
              label="Investment score"
            />
          ) : (
            <>
              <div className={s.scoreValue}>
                <span className={`${s.scoreBig} ${s.num}`}>{score.total}</span>
                <span>/ {score.scale}</span>
                {score.grade && !score.provisional && <span className={`${s.tag} ${s.tagAccent}`}>Grade {score.grade}</span>}
              </div>
              {score.provisional ? (
                <>
                  <span className={s.tag}>Provisional · {counted.length} of {score.dimensions.length} dimensions, {Math.round(score.coverage * 100)}% of weight</span>
                  <p className={s.notice} role="note">
                    No grade: only {Math.round(score.coverage * 100)}% of the score&apos;s weight has data, under the {SCORE_GRADE_MIN_WEIGHT_COVERAGE * 100}% needed for a grade.
                    Missing: {score.excluded.map((d) => d.label).join(", ")}.
                  </p>
                </>
              ) : (
                <p className={s.fine}>Counted {counted.length} of {score.dimensions.length} dimensions ({score.countedMax} of {score.dimensions.reduce((a, d) => a + d.maxPoints, 0)} points), rescaled to {score.scale}. Weight coverage {Math.round(score.coverage * 100)}%.</p>
              )}
            </>
          )}
          <div aria-labelledby="score-history"><span className={s.eyebrow} id="score-history">Health score history</span><UnavailablePanel figure={view.scoreHistory} label="Score history" /></div>
          <div className={s.grades} aria-label="Grade thresholds">
            {[...SCORE_GRADE_THRESHOLDS].reverse().map((t) => (
              <span key={t.grade} className={`${s.grade} ${score.grade === t.grade ? s.gradeActive : ""}`}>{t.grade}<br />{t.from === 0 ? "<450" : t.from}</span>
            ))}
          </div>
          <p className={s.fine}>Grade thresholds and weights are a first proposal; they need validating on real portfolios before release.</p>
        </div>
        <div className={s.dims} role="table" aria-label="Score dimensions">
          <div className={s.dimHead} role="row"><span role="columnheader">Dimension</span><span role="columnheader" className={s.right}>Score</span><span role="columnheader">How it&apos;s measured · your evidence</span><span role="columnheader">Benchmark</span><span role="columnheader" className={s.right}>Data</span></div>
          {score.dimensions.map((d) => <Dimension key={d.id} d={d} />)}
        </div>
      </section>
      <section className={s.panel} aria-labelledby="evidence">
        <div><span className={s.eyebrow} id="evidence">How it&apos;s measured · your evidence</span><p className={s.panelTitle}>Each dimension&apos;s formula, the inputs it read, and its weight</p></div>
        <dl className={s.breakdown}>
          {score.dimensions.map((d) => (
            <div key={d.id}><dt><b className={s.t9}>{d.label}</b> · up to {d.maxPoints} pts</dt><dd>{d.measure} Inputs: {d.evidence || "none stored"}. Data {Math.round(d.coverage * 100)}%{d.counted ? "" : " — not counted"}.</dd></div>
          ))}
        </dl>
      </section>
      <section className={s.methods} aria-label="Methodology">
        <Panel eyebrow="Portfolio score" title={`0–${score.scale} · seven dimensions`}>
          <p className={s.fine}>Recomputed on each visit from current holdings and full trade history. A dimension with under {SCORE_COVERAGE_FLOOR * 100}% data coverage is shown greyed and not counted; the total is rescaled over the rest.</p>
        </Panel>
        <Panel eyebrow="Holding rating" title="Per holding · on the holding page">
          <p className={s.fine}>Stock and fund scorecards differ by asset class; one equity rubric is never applied to funds, gold or fixed income.</p>
        </Panel>
        <Panel eyebrow="Platform reliability" title="Operational, not returns">
          <p className={s.fine}>Price freshness, reconciliation coverage and missing-transaction checks. Says nothing about returns.</p>
        </Panel>
      </section>
    </>
  );
}

function Dimension({ d }: { d: DimensionAssessment }) {
  const share = d.points === null ? 0 : d.points / d.maxPoints;
  return (
    <div className={`${s.dim} ${d.counted ? "" : s.dimExcluded}`} role="row">
      <span role="cell">
        <b className={s.t9}>{d.label}</b>{!d.counted && <> <span className={s.tag}>Not counted</span></>}
        <span className={s.dimBar} aria-hidden style={{ display: "block" }}><span className={s.dimFill} style={{ width: `${share * 100}%` }} /></span>
      </span>
      <b role="cell" className={`${s.num} ${s.t9} ${s.right}`}>{d.points === null ? "—" : d.points}/{d.maxPoints}</b>
      <span role="cell" className={s.t7}>{d.measure} <span className={s.t9}>{d.evidence}</span>{d.reason && <span className={s.fine}> {d.reason}</span>}</span>
      <span role="cell">{d.benchmark}</span>
      <span role="cell" className={`${s.num} ${s.right} ${d.coverage >= SCORE_COVERAGE_FLOOR ? s.up : s.down}`}>{Math.round(d.coverage * 100)}%</span>
    </div>
  );
}

const HEDGE_LIMIT = "0.3";

function HiddenConcentration({ view }: { view: InvestmentAnalyticsView }) {
  const top = concentration.find(view.exposure);
  if (top.length === 0) return <p className={s.fine}><span className={s.tag}>Hidden concentration</span> Nothing is held.</p>;
  const lead = top[0]!;
  return (
    <p className={s.fine}>
      <span className={s.tag}>Hidden concentration</span>{" "}
      <span className={s.t7}>
        {lead.label} is your largest single holding at {fmt.percent(lead.weightPct)}{lead.overLimit ? `, over the ${SINGLE_HOLDING_CONCENTRATION_LIMIT_PCT}% single-holding line` : ""}. Ranked per instrument — instruments from the same issuer are not combined.
        {top.length > 1 && <> Next: {top.slice(1).map((h) => `${h.label} ${fmt.percent(h.weightPct)}`).join(" · ")}.</>}
        {" "}Fund holdings cannot be added: there is no fund look-through source, so exposure through funds is not counted.
      </span>
    </p>
  );
}

function RebalancePlan({ view }: { view: InvestmentAnalyticsView }) {
  const plan = planner.plan(view.drift.ok ? view.drift.value : null, view.exposure, view.riskReturn.points);
  return (
    <div aria-labelledby="rebalance">
      <span className={s.eyebrow} id="rebalance">Plan a rebalance</span>
      {plan === null ? (
        <p className={s.fine}>No target allocation is set, and fewer than two asset classes have measured volatility, so no equal-risk default can be proposed.</p>
      ) : (
        <>
          <p className={s.fine}>{plan.basis === "TARGET" ? "Against your stored target allocation." : "No target is set, so this uses an equal-risk default: each asset class weighted by 1 ÷ its measured volatility. It is a starting point, not advice."}</p>
          <ul className={s.lotList}>
            {plan.steps.filter((st) => Math.abs(st.movePts) >= REBALANCE_MIN_MOVE_PTS).map((st) => (
              <li key={st.label}><span className={s.t9}>{st.movePts > 0 ? "Add to" : "Trim"} {st.label}</span><span className={s.num}>{fmt.percent(st.weightPct)} → {fmt.percent(st.targetPct)} ({fmt.signedPoints(st.movePts)})</span></li>
            ))}
          </ul>
          {plan.steps.every((st) => Math.abs(st.movePts) < REBALANCE_MIN_MOVE_PTS) && <p className={s.fine}>Every class is within {REBALANCE_MIN_MOVE_PTS} pt of its target — nothing to do.</p>}
          {plan.leftOut.length > 0 && <p className={s.fine}>Left out (no measured volatility): {plan.leftOut.join(", ")}.</p>}
        </>
      )}
    </div>
  );
}
