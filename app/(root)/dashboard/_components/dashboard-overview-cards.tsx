import Link from "next/link";
import { Button } from "../../../../components/ui/button";
import { FigureText } from "../../../../components/ui/data-cell";
import { DialogDescription, DialogHeader, DialogTitle } from "../../../../components/ui/dialog";
import { StatusBadge } from "../../../../components/ui/status-badge";
import { NO_ACTION_ITEMS } from "../_model/action-item-builder";
import { FINANCIAL_HEALTH_PANEL, type DashboardOverview } from "../_model/dashboard-overview-builder";
import type { PanelDetail } from "../_model/dashboard-panel-state";
import type { TriagedPillar } from "../_model/financial-health-triage";
import { DashboardSheet } from "./dashboard-sheet";
import styles from "./dashboard.module.css";

/** What a card needs to open its panel: the current key and the two hrefs. */
export interface PanelLinks {
  readonly current: string | null;
  readonly openHref: (key: string) => string;
  readonly closeHref: string;
}

/** The body of every dashboard panel: eyebrow title, figure, how it is computed, inputs, one primary action. */
export function PanelBody({ panel: sheet }: { panel: PanelDetail }) {
  return <div className={styles.sheetBody}>
    <DialogHeader>
      <DialogTitle className={styles.eyebrow}>{sheet.title}</DialogTitle>
      <p className={styles.sheetFigure}>{sheet.figure}</p>
      <DialogDescription>{sheet.description}</DialogDescription>
    </DialogHeader>
    {sheet.rows.length > 0 && <dl className={styles.sheetRows}>
      {sheet.rows.map((r) => <div key={r.label} className={styles.sheetRow}>
        <dt>{r.label}{r.note && <span className={styles.muted}> · {r.note}</span>}</dt>
        <dd className={styles.num}>{r.value}</dd>
      </div>)}
    </dl>}
    {sheet.note && <p className={styles.sheetNote}>{sheet.note.text} · <Link href={sheet.note.href} className={styles.textLink}>{sheet.note.linkLabel}</Link></p>}
    {(sheet.primary || sheet.secondary) && <div className={styles.sheetActions}>
      {sheet.primary && <Button asChild><Link href={sheet.primary.href}>{sheet.primary.label}</Link></Button>}
      {sheet.secondary && <Button asChild variant="ghost"><Link href={sheet.secondary.href}>{sheet.secondary.label}</Link></Button>}
    </div>}
  </div>;
}

/** Action items as summary cards: count plus one line. Each opens a panel; nothing is written here. */
export function ActionItemCards({ overview, links }: { overview: DashboardOverview; links: PanelLinks }) {
  const moves = overview.actionItems;
  return <section aria-labelledby="moves-heading" className={styles.block}>
    <h2 id="moves-heading" className={styles.eyebrow}>Your next {moves.length === 1 ? "move" : "moves"}</h2>
    {moves.length === 0
      ? <p className={styles.movesEmpty}>{NO_ACTION_ITEMS}</p>
      : <ul className={styles.cardGrid}>
        {moves.map((m) => <li key={m.key}>
          <DashboardSheet open={links.current === m.key} openHref={links.openHref(m.key)} closeHref={links.closeHref} className={styles.card}
            trigger={<>
              <span className={styles.eyebrow}>{m.eyebrow}</span>
              <span className={styles.cardValue}>{m.count}</span>
              <span className={styles.muted}>{m.line}</span>
            </>}>
            <PanelBody panel={m.panel} />
          </DashboardSheet>
        </li>)}
      </ul>}
  </section>;
}

/** The four KPIs, each with an assessment word; tap for how it is computed. */
export function KpiCards({ overview, links }: { overview: DashboardOverview; links: PanelLinks }) {
  return <ul className={styles.cardGrid} aria-label="Key figures">
    {overview.kpis.map((s) => <li key={s.key}>
      <DashboardSheet open={links.current === s.key} openHref={links.openHref(s.key)} closeHref={links.closeHref} className={styles.card}
        trigger={<>
          <span className={styles.eyebrow}>{s.label}</span>
          <span className={styles.cardValue}>{s.signed !== null ? <FigureText value={s.signed} format="compact" tone="change" /> : s.value}</span>
          <StatusBadge tone={s.assessment.tone}>{s.assessment.word}</StatusBadge>
        </>}>
        <PanelBody panel={s.panel} />
      </DashboardSheet>
    </li>)}
  </ul>;
}

/** Maps a 0–1 pillar score to a meter band and width; an unknown score draws an empty meter, never a zero. */
class PillarMeterBand {
  static of(score: number | null): "weak" | "fair" | "strong" | "unknown" {
    if (score === null) return "unknown";
    return score < 0.5 ? "weak" : score < 0.7 ? "fair" : "strong";
  }
  /** 0–20, in 5% steps: the stylesheet sizes the fill, so no inline style is needed. */
  static step(score: number | null): number {
    return score === null ? 0 : Math.round(Math.min(1, Math.max(0, score)) * 20);
  }
}

function PillarRows({ pillars }: { pillars: readonly TriagedPillar[] }) {
  return <ul className={styles.pillars}>
    {pillars.map((p) => <li key={p.name} className={styles.pillar} data-known={p.score !== null}>
      <span className={styles.pillarName}>{p.name}{p.provisional && <> <StatusBadge tone="warning">Provisional</StatusBadge></>}</span>
      <span className={styles.num}>{p.value}</span>
      <span className={styles.muted}>{p.note ?? "Scored from your records"}</span>
      <span className={styles.pillarMeter} data-band={PillarMeterBand.of(p.score)} data-step={PillarMeterBand.step(p.score)} aria-hidden="true"><span /></span>
    </li>)}
  </ul>;
}

/** Only the pillars below the bar, weakest first; the strong ones in one line; all six behind a panel. */
export function FinancialHealthAttention({ overview, links }: { overview: DashboardOverview; links: PanelLinks }) {
  const { attention, strong, all } = overview.health;
  return <section aria-labelledby="pillars-heading" className={styles.block}>
    <h2 id="pillars-heading" className={styles.eyebrow}>Needs your attention</h2>
    {attention.length === 0
      ? <p className={styles.muted}>No scored pillar is below 0.70.</p>
      : <PillarRows pillars={attention} />}
    {strong.length > 0 && <p className={styles.muted}>✓ Doing well: {strong.map((p) => `${p.name} ${p.value}`).join(" · ")}</p>}
    <DashboardSheet open={links.current === FINANCIAL_HEALTH_PANEL} openHref={links.openHref(FINANCIAL_HEALTH_PANEL)} closeHref={links.closeHref} className={styles.textButton}
      trigger={<>All {all.length} pillars →</>}>
      <div className={styles.sheetBody}>
        <DialogHeader>
          <DialogTitle className={styles.eyebrow}>Health, pillar by pillar</DialogTitle>
          <DialogDescription>Each pillar scores 0 to 1 from your own records. An unknown is never a zero.</DialogDescription>
        </DialogHeader>
        <PillarRows pillars={all} />
        <Link href="/standing" className={styles.textLink}>How the score is made →</Link>
      </div>
    </DashboardSheet>
  </section>;
}
