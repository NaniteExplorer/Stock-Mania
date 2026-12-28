import { Kpi, KpiStrip, Masthead, Page, Panel } from "../../../components/ui/page-shell";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../../components/ui/table";
import { UnknownFigure } from "../../../components/ui/data-cell";
import { Banner } from "../../../components/ui/banner";
import type { FigureValue } from "@/core/format";
import type { Badge } from "@/domain/scoring/badges";
import { AXIS_STATUS_LABEL, DATA_STATE_LABEL, PROVENANCE_STATUS_LABEL, type StandingView } from "./standing-model";
import { GuessFirst } from "./guess-first";
import { PlacementPanel, type PlacementRow } from "./placement-section";
import { ExternalLink } from "lucide-react";
import styles from "./standing.module.css";
import type { ReactNode } from "react";

/** The credit-health sub-row (DESIGN §9f.3), rendered by the page so this view stays free of server actions. */
export type CreditSlot = ReactNode;

function Value({ value, reasonId }: { value: FigureValue; reasonId: string }) {
  return typeof value === "string" ? <>{value}</> : <UnknownFigure value={value} reasonId={reasonId} />;
}

/** STD-007: an outbound source link, marked as leaving the app. */
function SourceLink({ href, children }: { href: string; children: string }) {
  return <a href={href} target="_blank" rel="noopener noreferrer">{children}<ExternalLink className="ml-1 inline h-3 w-3" aria-hidden="true" /><span className="sr-only"> (opens in a new tab)</span></a>;
}

/** STD-005: the weights and each pillar's contribution, only once the score is shown. */
function HowCalculated({ view }: { view: StandingView }) {
  if (view.breakdown === null) return null;
  return <Panel flush title="How the score is calculated"
    description="One weak pillar pulls the whole score down."
    info="Each indicator scores 0–100 against its benchmark; a pillar averages its indicators. The standing score is the geometric mean of the pillars that apply, equally weighted. Factors multiply to the score.">
      <Table>
        <TableHeader><TableRow><TableHead>Pillar</TableHead><TableHead align="right">Weight</TableHead><TableHead align="right">Pillar score (0–100)</TableHead><TableHead align="right">Factor (score ^ weight)</TableHead></TableRow></TableHeader>
        <TableBody>
          {view.breakdown.map((row) => <TableRow key={row.pillar}>
            <TableCell>{row.pillar}</TableCell>
            <TableCell className={styles.figure}>{row.weight}</TableCell>
            <TableCell className={styles.figure}>{row.score}</TableCell>
            <TableCell className={styles.figure}>{row.factor}</TableCell>
          </TableRow>)}
        </TableBody>
      </Table>
  </Panel>;
}

function Measures({ view, credit }: { view: StandingView; credit?: CreditSlot }) {
  return <>
    <KpiStrip>
      <Kpi label="Coverage" value={view.coverage} detail="Share of indicators measured" />
      <Kpi label="Range" value={view.range} detail={view.rangeDetail} />
    </KpiStrip>
    <Panel title="Pillars" description="A pillar with any unknown indicator is unknown; it is never counted as zero.">
      <ul className={styles.list}>
        {view.pillars.map((p) => <li key={p.pillar}>{p.label}: <span className={styles.figure}><Value value={p.score} reasonId={`pillar-${p.pillar}`} /></span>
          {p.pillar === "DEBT" && credit}</li>)}
      </ul>
    </Panel>
    <Panel flush title="Indicators" description="Every threshold shows where it comes from.">
        <Table>
        <TableHeader><TableRow><TableHead>Indicator</TableHead><TableHead>Pillar</TableHead><TableHead>Data state</TableHead><TableHead>Score</TableHead><TableHead>Threshold</TableHead><TableHead>Source</TableHead></TableRow></TableHeader>
        <TableBody>
          {view.indicators.map((row) => <TableRow key={row.id}>
            <TableCell>{row.name}<br /><span className={styles.note}>{row.formula}</span></TableCell>
            <TableCell>{row.pillar}</TableCell>
            <TableCell>{DATA_STATE_LABEL[row.state]}</TableCell>
            <TableCell><Value value={row.score} reasonId={`indicator-${row.id}`} /></TableCell>
            <TableCell>{row.threshold}</TableCell>
            <TableCell>{row.sourceUrl ? <SourceLink href={row.sourceUrl}>{row.source}</SourceLink> : row.source}</TableCell>
          </TableRow>)}
        </TableBody>
      </Table>
    </Panel>
    <Panel title="Benchmark disagreements" description="How much each disputed benchmark moves the score.">
      <ul className={styles.list}>
        {view.axes.map((axis, i) => <li key={axis.label}>{axis.label} ({AXIS_STATUS_LABEL[axis.status]}): <span className={styles.figure}><Value value={axis.range} reasonId={`axis-${i}`} /></span> <span className={styles.note}>{axis.note}</span></li>)}
      </ul>
    </Panel>
    <Panel flush title="Level rules" description="Every threshold the level reads, and where it comes from.">
        <Table>
        <TableHeader><TableRow><TableHead>Rule</TableHead><TableHead>Value</TableHead><TableHead>Status</TableHead><TableHead>Source</TableHead></TableRow></TableHeader>
        <TableBody>
          {view.thresholds.map((row) => <TableRow key={row.id}>
            <TableCell>{row.name}</TableCell>
            <TableCell>{row.shown}</TableCell>
            <TableCell>{PROVENANCE_STATUS_LABEL[row.status]}</TableCell>
            <TableCell>{row.sourceUrl ? <SourceLink href={row.sourceUrl}>{row.source}</SourceLink> : row.source}</TableCell>
          </TableRow>)}
        </TableBody>
      </Table>
    </Panel>
    <Panel title="Limitations" description="What these measurements knowingly leave out.">
      <ul className={styles.list}>
        {view.limitations.length === 0
          ? <li>None stated.</li>
          : view.limitations.map((text) => <li key={text}>{text}</li>)}
      </ul>
    </Panel>
  </>;
}

/** Short-history inputs: the score is real but provisional, and firms up as months are recorded. */
function Provisional({ view }: { view: StandingView }) {
  if (view.provisional.length === 0) return null;
  return <Banner tone="info" title="Provisional score">
    <p>Some pillars are measured over a shorter history than their full window. The level is shown now and firms up as more months are recorded; provisional levels are not kept in your level history.</p>
    <ul className={styles.list}>{view.provisional.map((text) => <li key={text}>{text}</li>)}</ul>
  </Banner>;
}

/** Pending owner decisions in use: shown before any guess, and they reveal nothing about the level. */
function Pending({ view }: { view: StandingView }) {
  if (view.pending.length === 0) return null;
  return <Banner tone="warning" title="Some benchmarks are provisional">
    <ul className={styles.list}>{view.pending.map((text) => <li key={text}>{text}</li>)}</ul>
  </Banner>;
}

/** §9f.4: a quiet list. No count, no next badge, no praise; one no longer met is simply absent. */
function Badges({ badges }: { badges: readonly Badge[] | null }) {
  return <Panel title="Badges" description="States your records show today.">
    {badges === null
      ? <p className={styles.line} role="status">Badges could not be loaded.</p>
      : badges.length === 0
        ? <p className={styles.line}>None that your records can show yet.</p>
        : <ul className={styles.list}>{badges.map((badge) => <li key={badge.id}><strong>{badge.title}</strong><br /><span className={styles.note}>{badge.meaning}</span></li>)}</ul>}
  </Panel>;
}

export function StandingScreen({ view, placement = [], badges, credit, access, rank }: { view: StandingView; placement?: readonly PlacementRow[]; badges?: readonly Badge[] | null; credit?: CreditSlot; access?: ReactNode; rank?: ReactNode }) {
  const c = view.composite;
  return <Page>
    <Masthead title="Standing" />
    {view.stale && <Banner tone="warning" title="Stale input">{view.stale}</Banner>}
    {view.methodNotes.length > 0 && <Banner tone="info" title="Method updated">
      <ul className={styles.list}>{view.methodNotes.map((text) => <li key={text}>{text}</li>)}</ul>
    </Banner>}
    <Provisional view={view} />
    <Pending view={view} />
    {c.state === "refused"
      ? <>
        <Banner tone="info" title={c.reason}>
          <p>{c.action}</p>
        </Banner>
        <KpiStrip><Kpi label="Standing score" value={c.hero} detail="Scale 0–100 · refused, not zero" /></KpiStrip>
        <Measures view={view} credit={credit} />
        {badges !== undefined && <Badges badges={badges} />}
        {placement.length > 0 && <PlacementPanel rows={placement} revealed={false} />}
      </>
      : <GuessFirst options={view.guessOptions} actual={c.tier}>
        <KpiStrip>
          <Kpi label="Standing score" value={c.hero} detail={`${c.tierLabel} · scale 0–100`} />
        </KpiStrip>
        <p className={styles.line}>{c.next}</p>
        {c.held && <p className={styles.line}>{c.held}</p>}
        {view.change && <p className={styles.line}>{view.change}</p>}
        {rank}
        <HowCalculated view={view} />
        <Measures view={view} credit={credit} />
        {badges !== undefined && <Badges badges={badges} />}
        {placement.length > 0 && <PlacementPanel rows={placement} revealed />}
      </GuessFirst>}
    {access}
  </Page>;
}

export function StandingEmpty() {
  return <Page>
    <Masthead title="Standing" />
    <Banner title="Nothing to measure yet. Add accounts and statements to start measuring." />
  </Page>;
}
