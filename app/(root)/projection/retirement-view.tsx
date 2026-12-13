import Link from "next/link";
import { Banner } from "../../../components/ui/banner";
import { FilterLinks } from "../../../components/ui/filter-links";
import { CAVEAT, hrefFor, type FundPick, type RetirementView, type Span } from "./retirement-model";
import styles from "./retirement.module.css";

/** Groww-style growth chart: solid = so far, dashed = carried forward, shaded = conservative to ideal. */
export function RetirementGrowth({ view, pick, span }: { view: RetirementView; pick: FundPick; span: Span }) {
  const fundPicker = view.funds.length > 0 && <FilterLinks label="Fund" options={view.funds.map((f) => ({
    href: hrefFor(f.value, span), label: f.now ? `${f.label} · ${f.now}` : f.label, current: f.current,
  }))} />;
  if (view.kind === "refused") {
    return <section aria-labelledby="growth-heading" className={styles.wrap}>
      <h2 id="growth-heading" className={styles.eyebrow}>Retirement growth</h2>
      {fundPicker}
      <Banner tone="warning" title="We can't draw the growth line yet — fix these:">
        <ul className={styles.reasons}>{view.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
        <Link href="#assumptions">Edit assumptions</Link>
      </Banner>
    </section>;
  }
  const c = view.chart;
  return <section aria-labelledby="growth-heading" className={styles.wrap}>
    <h2 id="growth-heading" className={styles.srOnly}>Retirement growth</h2>
    {fundPicker}
    <div className={styles.grid}>
      <div className={styles.main}>
        <div className={styles.head}>
          <div>
            <p className={styles.eyebrow}>{view.eyebrow}</p>
            <p className={styles.headline}>{view.headline}</p>
            <p className={styles.range}>{view.range}</p>
          </div>
          <FilterLinks label="Chart range" options={view.spans.map((s) => ({ href: hrefFor(pick, s.value), label: s.label, current: s.current }))} />
        </div>
        <svg viewBox={`0 0 ${c.width} ${c.height}`} className={styles.chart} role="img" aria-label={view.chartLabel}>
          <line x1={0} x2={c.width} y1={c.baseY} y2={c.baseY} className={styles.base} />
          {c.grid.map((g) => <line key={g} x1={0} x2={c.width} y1={g} y2={g} className={styles.gridLine} />)}
          <path d={c.band} className={styles.band} />
          <path d={c.projected} className={styles.projected} />
          <path d={c.actual} className={styles.actual} />
          <line x1={c.todayX} x2={c.todayX} y1={10} y2={c.baseY} className={styles.today} />
          <text x={c.todayX + 6} y={22} className={styles.todayText}>TODAY</text>
          {c.marks.map((m) => <g key={m.label}>
            <circle cx={m.x} cy={m.y} r={5} className={styles.mark} />
            <text x={Math.max(4, m.x - 70)} y={m.y - 12} className={styles.markText}>{m.label}</text>
          </g>)}
        </svg>
        <p className={styles.ends}><span>{c.startLabel}</span><span>{c.endLabel}</span></p>
        <ul className={styles.legend} aria-label="Legend">
          <li><span className={styles.keyActual} aria-hidden /> What you have</li>
          <li><span className={styles.keyProjected} aria-hidden /> If contributions continue at today&apos;s rate</li>
          <li><span className={styles.keyBand} aria-hidden /> Conservative to ideal</li>
        </ul>
        <details className={styles.details}>
          <summary>Year by year</summary>
          <table className={styles.table}>
            <thead><tr><th scope="col">Age</th><th scope="col">Conservative</th><th scope="col">Stated rate</th><th scope="col">Ideal</th></tr></thead>
            <tbody>{view.table.map((r) => <tr key={r.age}><th scope="row">{r.age}</th><td>{r.low}</td><td>{r.mid}</td><td>{r.high}</td></tr>)}</tbody>
          </table>
        </details>
      </div>
      <aside className={styles.aside}>
        <div className={styles.card}>
          <p className={styles.eyebrow}>Assumptions · editable</p>
          <dl className={styles.rows}>
            {view.rows.map((r) => <div key={r.label} className={styles.row}><dt>{r.label}</dt><dd>{r.value}</dd></div>)}
          </dl>
          <Link href="#assumptions" className={styles.textLink}>Edit assumptions</Link>
        </div>
        <div className={styles.card}>
          <p className={styles.eyebrow}>At {view.retirementAge}, of the total</p>
          <dl className={styles.rows}>
            <div className={styles.row}><dt>You put in</dt><dd>{view.putIn}</dd></div>
            <div className={styles.row}><dt>Growth</dt><dd>{view.growth}</dd></div>
          </dl>
          <p className={styles.caveat}>{CAVEAT}</p>
        </div>
      </aside>
    </div>
  </section>;
}
