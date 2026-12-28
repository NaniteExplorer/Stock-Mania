import type { ReactNode } from "react";
import { ChartPanel, Columns, Kpi, KpiStrip, Masthead, MastFigure, Page, Panel, Section } from "@/components/ui/page-shell";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { FilterLinks } from "@/components/ui/filter-links";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { StatusBadge } from "@/components/ui/status-badge";
import { UnknownFigure } from "@/components/ui/data-cell";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { FigureValue } from "@/core/format";
import { Bar, JournalFyChart, Spark } from "./journal-chart";
import { RemoveEntryButton, RestoreEntryButton } from "./entry-buttons";
import { NOT_IN_NET_WORTH, UNRECORDED_NOTE, filterHref, type JournalSearch, type JournalView } from "./journal-model";
import styles from "./journal.module.css";

function Fig({ value }: { value: FigureValue }) {
  return typeof value === "string" ? <>{value}</> : <UnknownFigure value={value} />;
}

/** Every view carries the label, so no journal figure is ever read as part of net worth (D-MJ2). */
function Scope() {
  return <p className={styles.scope}>{NOT_IN_NET_WORTH}</p>;
}

/** Journal ↔ salary cycles; plain links so it works without JavaScript. */
export function JournalTabs({ current }: { current: "journal" | "cycles" | "lent" }) {
  return <FilterLinks label="View" options={[
    { href: "/earnings/journal", label: "Journal", current: current === "journal" },
    { href: "/earnings/journal/cycles", label: "Salary cycles", current: current === "cycles" },
    { href: "/earnings/journal/lent", label: "Lent money", current: current === "lent" },
  ]} />;
}

function Filters({ view, search }: { view: JournalView; search: JournalSearch }) {
  const o = view.filterOptions;
  return <div className={styles.filters}>
    <FilterLinks label="Direction" options={[
      { href: filterHref(search, { dir: undefined, cat: undefined }), label: "All", current: !search.dir },
      { href: filterHref(search, { dir: "IN", cat: undefined }), label: "Money in", current: search.dir === "IN" },
      { href: filterHref(search, { dir: "OUT", cat: undefined }), label: "Major spends", current: search.dir === "OUT" },
    ]} />
    <form method="get" action="/earnings/journal" className={styles.filterForm} aria-label="Filter entries">
      {search.dir && <input type="hidden" name="dir" value={search.dir} />}
      <label className={styles.filterLabel}>Category
        <NativeSelect name="cat" defaultValue={search.cat ?? ""}>
          <option value="">Any</option>
          {search.dir !== "OUT" && <optgroup label="Money in">{o.inCategories.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</optgroup>}
          {search.dir !== "IN" && <optgroup label="Major spends">{o.outCategories.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</optgroup>}
        </NativeSelect>
      </label>
      <label className={styles.filterLabel}>Year
        <NativeSelect name="fy" defaultValue={search.fy ?? ""}>
          <option value="">Any</option>
          {o.fys.map((fy) => <option key={fy} value={fy}>FY {fy}</option>)}
        </NativeSelect>
      </label>
      {o.tags.length > 0 && <label className={styles.filterLabel}>Tag
        <NativeSelect name="tag" defaultValue={search.tag ?? ""}>
          <option value="">Any</option>
          {o.tags.map((t) => <option key={t} value={t}>{t}</option>)}
        </NativeSelect>
      </label>}
      <label className={styles.filterLabel}>Search
        <Input name="q" defaultValue={search.q ?? ""} placeholder="Title, from, note" maxLength={80} />
      </label>
      <Button type="submit" variant="outline" size="sm">Apply</Button>
    </form>
  </div>;
}

type CategoryView = JournalView["inCategories"][number];

function CategoryRow({ c, tone }: { c: CategoryView; tone: "in" | "out" }) {
  return <li className={styles.catRow}>
    <span className={styles.rankTop}><span>{c.label}<span className={styles.meta}> · {c.count} {c.count === 1 ? "entry" : "entries"}</span></span><span className={styles.figure}>{c.total}</span></span>
    <Bar percent={c.bar} tone={tone} />
  </li>;
}

/** Renders the Edit control for one row; supplied by the page, which holds the form's option lists. */
export type RowEditor = (row: JournalView["rows"][number]) => ReactNode;

function EntriesTable({ view, editor }: { view: JournalView; editor?: RowEditor }) {
  return <Table density="compact">
    <TableCaption>Journal entries, newest first. {NOT_IN_NET_WORTH}.</TableCaption>
    <TableHeader><TableRow>
      <TableHead>Date</TableHead><TableHead>Entry</TableHead><TableHead align="right">Amount</TableHead><TableHead>Ledger</TableHead><TableHead><span className={styles.sr}>Actions</span></TableHead>
    </TableRow></TableHeader>
    <TableBody>{view.rows.map((r) => <TableRow key={r.id}>
      <TableCell><time dateTime={r.iso} className={styles.date}>{r.on}</time><span className={styles.meta}>{r.fy}</span></TableCell>
      <TableCell>
        <span className={styles.title}>{r.title}</span>
        <span className={styles.entryMeta}><StatusBadge tone={r.direction === "IN" ? "gain" : "neutral"}>{r.direction === "IN" ? "In" : "Spend"}</StatusBadge>{r.category}{r.counterparty ? ` · ${r.counterparty}` : ""} · For {r.forWhom}</span>
        {r.tags.length > 0 && <span className={styles.meta}>{r.tags.map((t) => `#${t}`).join(" ")}</span>}
      </TableCell>
      <TableCell data-align="right">
        <span className={styles.figure}>{r.amount}</span>
        {r.gross && <span className={styles.meta}>Gross {r.gross}{r.tds ? ` · TDS ${r.tds}` : ""}</span>}
        {r.gap && <span className={styles.warnText}>Stated in-hand differs from gross less deductions by {r.gap}</span>}
      </TableCell>
      <TableCell>{r.hint ? <StatusBadge tone={r.hint.tone === "warning" ? "warning" : r.hint.tone === "info" ? "info" : "neutral"}>{r.hint.label}</StatusBadge> : null}</TableCell>
      <TableCell><span className={styles.rowActions}>{editor?.(r)}<RemoveEntryButton id={r.id} title={r.title} /></span></TableCell>
    </TableRow>)}</TableBody>
  </Table>;
}

export function JournalScreen({ view, search, form, editor }: { view: JournalView; search: JournalSearch; form: ReactNode; editor?: RowEditor }) {
  const l = view.lifetime;
  return <Page>
    <Masthead title="Money journal" subtitle={<>{NOT_IN_NET_WORTH}. Lifetime in-hand money in{l.span ? `, ${l.span}` : ""}.</>} hero={l.receivedNet} side={<>{form}
      <MastFigure label="Major spends" value={l.spentFull} />
      <MastFigure label="Left after major spends" value={l.left} />
      <MastFigure label="Recorded" value={l.entries} />
    </>} />
    <div className={styles.tabsRow}><JournalTabs current="journal" /><a href="/earnings/journal/export" className={styles.link} download>Export CSV</a></div>
    <section className={styles.split} aria-label="Money in against major spends">
      <div className={styles.splitHead}>
        <span className={styles.eyebrow}>Where the money in went</span>
        <span className={styles.splitRatio}><Fig value={l.ratio} /> <span className={styles.meta}>major-spend ratio</span></span>
      </div>
      <Bar percent={l.spentBar} tone="out" />
      <ul className={styles.legend}>
        <li><span className={styles.swatchOut} aria-hidden="true" />Major spends {l.spentFull}</li>
        <li><span className={styles.swatchTrack} aria-hidden="true" />Left {l.left}</li>
      </ul>
      <Scope />
    </section>
    <KpiStrip>
      <Kpi label="Received, gross" value={l.receivedGross} detail="Before TDS and deductions" />
      <Kpi label="TDS deducted" value={l.receivedTds} detail={`Other deductions ${l.otherDeductions}`} />
      <Kpi label="Earned in-hand" value={l.earnedNet} detail={<><Spark values={view.years.map((y) => y.earnedBar)} tone="in" />Per financial year</>} info="Money in that was earned. Refunds and reimbursements, asset sales and PF withdrawals return or convert money you already had, so they are left out." />
      <Kpi label="Major spends" value={l.spent} detail={<><Spark values={view.years.map((y) => y.spentBar)} tone="out" />Per financial year</>} info="Entries marked as major spends only. Investments such as SIPs and FDs are not spends." />
      <Kpi label="Major-spend ratio" value={l.ratio} detail="Of earned in-hand" info={`${view.ratioFormula}. This is not a savings rate: everyday spending is not in the journal.`} />
    </KpiStrip>
    {l.netGaps > 0 && <Banner tone="warning" title={`${l.netGaps} ${l.netGaps === 1 ? "entry has" : "entries have"} a stated in-hand amount that differs from gross less deductions`}><p>Both figures are kept. Lifetime in-hand uses the amount you stated.</p></Banner>}

    <Section heading="By financial year" />
    <ChartPanel
      title="Financial years"
      description={`${NOT_IN_NET_WORTH}. ${UNRECORDED_NOTE}`}
      summary={view.fySummary}
      state={view.years.length === 0
        ? { kind: "empty", reason: "Add an entry to see each financial year (April to March).", action: <a href="#add-entry" className={styles.link}>Add an entry</a> }
        : { kind: "ready", children: <>
            <JournalFyChart rows={view.years} />
            {view.unrecorded.length > 0 && <p className={styles.note}>Unrecorded: {view.unrecorded.join(", ")}. {UNRECORDED_NOTE}</p>}
            <Table density="compact">
              <TableCaption>Per financial year, with year-on-year change against the previous recorded year</TableCaption>
              <TableHeader><TableRow>
                <TableHead>Year</TableHead><TableHead align="right">Received in-hand</TableHead><TableHead align="right">Earned in-hand</TableHead><TableHead align="right">YoY</TableHead>
                <TableHead align="right">Major spends</TableHead><TableHead align="right">YoY</TableHead><TableHead align="right">Major-spend ratio</TableHead>
              </TableRow></TableHeader>
              <TableBody>{[...view.years].reverse().map((y) => <TableRow key={y.key}>
                <TableCell>{y.label}</TableCell>
                <TableCell data-align="right">{y.receivedNet}</TableCell>
                <TableCell data-align="right">{y.earnedNet}</TableCell>
                <TableCell data-align="right"><Fig value={y.earnedYoY} /></TableCell>
                <TableCell data-align="right">{y.spent}</TableCell>
                <TableCell data-align="right"><Fig value={y.spentYoY} /></TableCell>
                <TableCell data-align="right"><Fig value={y.ratio} /></TableCell>
              </TableRow>)}</TableBody>
            </Table>
          </> }}
    />

    <Section heading="By category" />
    <Columns>{[
      <Panel key="in" title="Money in by category" description={NOT_IN_NET_WORTH}>
        {view.inCategories.length === 0 ? <p className={styles.empty}>No money in recorded.</p> : <ol className={styles.ranked}>
          {view.inCategories.map((c) => <CategoryRow key={c.key} c={c} tone="in" />)}
        </ol>}
      </Panel>,
      <Panel key="out" title="Major spends by category" description={NOT_IN_NET_WORTH}>
        {view.outCategories.length === 0 ? <p className={styles.empty}>No major spends recorded.</p> : <ol className={styles.ranked}>
          {view.outCategories.map((c) => <CategoryRow key={c.key} c={c} tone="out" />)}
        </ol>}
      </Panel>,
    ] as const}</Columns>

    <Panel title="Top spends" description={`The ten largest major spends. ${NOT_IN_NET_WORTH}.`}>
      {view.topSpends.length === 0 ? <p className={styles.empty}>No major spends recorded.</p> : <ol className={styles.ranked}>
        {view.topSpends.map((s, i) => <li key={s.id} className={styles.rankRow}>
          <span className={styles.rank} aria-hidden="true">{String(i + 1).padStart(2, "0")}</span>
          <span className={styles.rankBody}>
            <span className={styles.rankTop}><span className={styles.title}>{s.title}</span><span className={styles.figure}>{s.amount}</span></span>
            <Bar percent={s.bar} tone="out" />
            <span className={styles.meta}>{s.category} · {s.on}</span>
          </span>
        </li>)}
      </ol>}
    </Panel>

    <Section heading="Entries" />
    <Filters view={view} search={search} />
    {view.hintsUnavailable && <Banner tone="warning" title="Ledger hints are unavailable"><p>The ledger could not be read, so duplicate and link hints are hidden. Your journal entries are shown in full.</p></Banner>}
    {view.rows.length === 0
      ? <Panel title="No matching entries" description={NOT_IN_NET_WORTH}><p className={styles.empty}>Nothing matches these filters. <a href="/earnings/journal" className={styles.link}>Clear filters</a></p></Panel>
      : <Panel title={view.filtered ? `${view.rows.length} of ${view.total} entries` : `${view.total} entries`} description={`${NOT_IN_NET_WORTH}. “Possible duplicate” means a ledger movement of the same amount within 3 days; nothing is merged.`} flush>
          {/* Called, not rendered as <EntriesTable/>: a flush Panel checks that its child is the library Table element itself. */}
          {EntriesTable({ view, editor })}
        </Panel>}


    {view.removed.length > 0 && <Panel title="Removed entries" description="Removed entries are kept and can be restored.">
      <ol className={styles.bars}>{view.removed.map((r) => <li key={r.id}><span>{r.title}<span className={styles.meta}> · {r.on} · {r.amount}</span></span><RestoreEntryButton id={r.id} title={r.title} /></li>)}</ol>
    </Panel>}
  </Page>;
}

export function JournalEmpty({ form, removed }: { form: ReactNode; removed: JournalView["removed"] }) {
  return <Page>
    <Masthead title="Money journal" subtitle={NOT_IN_NET_WORTH} side={form} />
    <JournalTabs current="journal" />
    <Banner title="Your journal is empty. Add your first salary, bonus or major purchase.">
      <p>It is a lifetime record kept beside the ledger. It never changes your balances or net worth.</p>
    </Banner>
    {removed.length > 0 && <Panel title="Removed entries" description="Removed entries are kept and can be restored.">
      <ol className={styles.bars}>{removed.map((r) => <li key={r.id}><span>{r.title}<span className={styles.meta}> · {r.on} · {r.amount}</span></span><RestoreEntryButton id={r.id} title={r.title} /></li>)}</ol>
    </Panel>}
  </Page>;
}
