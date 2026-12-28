import Link from "next/link";
import { Kpi, KpiStrip, Page, Panel } from "@/components/ui/page-shell";
import { Banner } from "@/components/ui/banner";
import { StatusBadge } from "@/components/ui/status-badge";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { JournalTabs } from "../journal-view";
import { LENT_EXPLAINER, type LentView } from "./lent-model";
import styles from "./lent.module.css";

type Row = LentView["open"][number];

function People({ rows, caption }: { rows: Row[]; caption: string }) {
  return <>
    <Table>
      <TableCaption>{caption}</TableCaption>
      <TableHeader><TableRow><TableHead>Person</TableHead><TableHead data-align="right">Lent</TableHead><TableHead data-align="right">Repaid</TableHead><TableHead data-align="right">Pending</TableHead><TableHead>Oldest open loan</TableHead></TableRow></TableHeader>
      <TableBody>{rows.map((r) => <TableRow key={r.key}>
        <TableCell><span className={styles.name}>{r.name}</span>{r.status !== "open" && <> <StatusBadge tone={r.status === "settled" ? "gain" : "warning"}>{r.status === "settled" ? "Settled" : "Overpaid"}</StatusBadge></>}</TableCell>
        <TableCell data-align="right">{r.lent}</TableCell>
        <TableCell data-align="right">{r.repaid}</TableCell>
        <TableCell data-align="right"><strong className={styles.pending}>{r.pending}</strong></TableCell>
        <TableCell>{r.since}</TableCell>
      </TableRow>)}</TableBody>
    </Table>
    {rows.map((r) => <details key={r.key} className={styles.person}>
      <summary><span className={styles.name}>{r.name}</span> <span className={styles.meta}>{r.entries.length} entries · pending {r.pending}</span></summary>
      <ul className={styles.entries}>{r.entries.map((e) => <li key={e.id}><span className={styles.meta}>{e.on} · {e.kind}</span><span className={styles.title}>{e.title}</span><span className={styles.amount}>{e.amount}</span></li>)}</ul>
    </details>)}
  </>;
}

export function LentScreen({ view }: { view: LentView }) {
  const href = "/earnings/journal/lent";
  return <Page>
    <header className={styles.head}>
      <span className={styles.eyebrow}>Journal only · not in net worth</span>
      <h1 className={styles.heading}>Lent money</h1>
      <p className={styles.subtitle}>Who owes you, from the loans and repayments you log in the journal.</p>
      <div className={styles.toolbar}><JournalTabs current="lent" /><Link className={styles.link} href={view.masked ? href : `${href}?mask=1`}>{view.masked ? "Show amounts" : "Hide amounts"}</Link></div>
    </header>
    {view.empty
      ? <Banner title="No loans logged yet"><p>Add a Major spend for the loan with the person in From/To and the tag lent; add each repayment as Money in with the same name and tag.</p><Link href="/earnings/journal#add-entry" className={styles.link}>Add a loan</Link></Banner>
      : <>
          <KpiStrip>
            <Kpi label="Still owed to you" value={view.kpis.owed} detail={`${view.kpis.openPeople} ${view.kpis.openPeople === "1" ? "person" : "people"} with open loans`} info={LENT_EXPLAINER} />
            <Kpi label="Lent, all time" value={view.kpis.lent} />
            <Kpi label="Paid back" value={view.kpis.repaid} detail={view.kpis.owedBack ? `You owe ${view.kpis.owedBack} back (overpaid)` : undefined} />
          </KpiStrip>
          {view.unnamed && <Banner tone="warning" title="Some loans have no person"><p>They are grouped as Unnamed. Edit them in the journal and fill From/To.</p></Banner>}
          <Panel title="Open loans" description="Largest first. Repayments settle the oldest loan first." info={LENT_EXPLAINER}>
            {view.open.length === 0 ? <p className={styles.meta}>Everyone has paid you back.</p> : <People rows={view.open} caption="People who still owe you" />}
          </Panel>
          {view.closed.length > 0 && <Panel title="Settled" description="Fully repaid, or paid back more than lent."><People rows={view.closed} caption="Settled people" /></Panel>}
          <p className={styles.meta}>Add a loan: Major spend, person in From/To, tag <code>lent</code>. Repayment: Money in, same name and tag. If money will not come back, edit the loan and remove the tag; it then counts as a spend. <Link href="/earnings/journal#add-entry" className={styles.link}>Add an entry</Link></p>
        </>}
  </Page>;
}
