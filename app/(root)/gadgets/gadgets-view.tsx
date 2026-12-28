import Link from "next/link";
import { Kpi, KpiStrip, Page, Panel } from "@/components/ui/page-shell";
import { FormModal } from "@/components/ui/form-modal";
import { Banner } from "@/components/ui/banner";
import { StatusBadge } from "@/components/ui/status-badge";
import { CostForm, GadgetForm, RemoveButton, type CategoryOption } from "./gadget-forms";
import { FUND_EXPLAINER, LIFE_EXPLAINER, type GadgetsScreenView } from "./gadgets-model";
import styles from "./gadgets.module.css";

type Item = GadgetsScreenView["active"][number];

function Card({ g, view, categories }: { g: Item; view: GadgetsScreenView; categories: readonly CategoryOption[] }) {
  return <article className={styles.card} aria-labelledby={`g-${g.id}`}>
    <header className={styles.cardHead}>
      <div>
        <span className={styles.eyebrow}>{g.category}</span>
        <h3 id={`g-${g.id}`} className={styles.cardTitle}>{g.name}</h3>
        <p className={styles.meta}>{g.bought}</p>
      </div>
      <StatusBadge tone={g.band.tone}>{g.band.label}</StatusBadge>
    </header>
    {g.active && <div className={styles.lifeBar} role="meter" aria-label={g.lifeUsedLabel} aria-valuemin={0} aria-valuemax={100} aria-valuenow={g.lifeUsed}>
      <span className={styles[`fill${g.band.label === "Healthy" ? "Ok" : g.band.label === "Replace soon" ? "Soon" : "Due"}`]} style={{ width: `${g.lifeUsed}%` }} />
    </div>}
    <p className={styles.meta}>{g.lifeUsedLabel} · {g.life} · {g.monthsLeft}</p>
    <dl className={styles.figures}>
      <div><dt>Set aside</dt><dd className={styles.big}>{g.setAside}</dd></div>
      <div><dt>Replacement</dt><dd>{g.replacementCost}</dd></div>
      <div><dt>Total cost</dt><dd>{g.totalCost}</dd></div>
      <div><dt>Cost of use</dt><dd>{g.costPerMonth}</dd></div>
      <div><dt>Accessories</dt><dd>{g.accessories}</dd></div>
      <div><dt>Repairs</dt><dd>{g.repairs}</dd></div>
    </dl>
    {g.warranty && <p className={styles.meta}>{g.warranty}</p>}
    {g.advice && <p className={styles.advice}>{g.advice}</p>}
    {g.note && <p className={styles.meta}>{g.note}</p>}
    {g.costs.length > 0 && <details className={styles.costs}><summary>{g.costs.length} {g.costs.length === 1 ? "cost" : "costs"}</summary>
      <ul>{g.costs.map((c) => <li key={c.id}><span>{c.label}</span><span className={styles.amount}>{c.amount}</span><RemoveButton id={c.id} kind="cost" label={`Remove ${c.label}`} /></li>)}</ul>
    </details>}
    <div className={styles.actions}>
      <FormModal label="Add accessory or repair" variant="outline" size="xs" title={`Cost for ${g.name}`} description="Accessories and repairs add to what this gadget really cost."><CostForm gadgetId={g.id} purchasedOn={g.purchasedOn} today={view.today} /></FormModal>
      <FormModal label="Edit" variant="ghost" size="xs" triggerLabel={`Edit ${g.name}`} title={`Edit ${g.name}`} description="Retire it or mark it sold when you replace it."><GadgetForm today={view.today} categories={categories} draft={g.draft} /></FormModal>
      <RemoveButton id={g.id} kind="gadget" label={`Remove ${g.name}`} />
    </div>
  </article>;
}

export function GadgetsScreen({ view, categories }: { view: GadgetsScreenView; categories: readonly CategoryOption[] }) {
  const add = <FormModal label="Add gadget" add variant="default" id="add-gadget" title="Add a gadget" description="Name, category, date and price are enough."><GadgetForm today={view.today} categories={categories} /></FormModal>;
  return <Page>
    <header className={styles.head}>
      <span className={styles.eyebrow}>Own register · not in net worth</span>
      <h1 className={styles.heading}>Gadgets</h1>
      <p className={styles.subtitle}>Every gadget wears out. See what each one really costs and what to put aside so its replacement is paid for in time.</p>
      <div className={styles.toolbar}>{add}<Link className={styles.link} href={view.masked ? "/gadgets" : "/gadgets?mask=1"}>{view.masked ? "Show amounts" : "Hide amounts"}</Link></div>
    </header>
    {view.empty
      ? <Banner title="No gadgets yet"><p>Add your phone, laptop or fridge. The expected life starts from a researched default you can change.</p></Banner>
      : <>
          <KpiStrip>
            <Kpi label="Set aside each month" value={view.fund.perMonth} detail={`Across ${view.fund.active} gadgets in use`} info={FUND_EXPLAINER} />
            <Kpi label="Due now" value={view.fund.dueNow} detail={view.fund.hasDue ? "Past their expected life" : "Nothing past its life"} />
            <Kpi label="Due in 12 months" value={view.fund.next12} detail="Replacement cost" />
            <Kpi label="Spent on gadgets" value={view.fund.spent} detail="Price + accessories + repairs − resale" />
          </KpiStrip>
          <Panel title="In use" description="Closest to the end of their life first." info={LIFE_EXPLAINER}>
            {view.active.length === 0 ? <p className={styles.meta}>Nothing in use.</p> : <div className={styles.grid}>{view.active.map((g) => <Card key={g.id} g={g} view={view} categories={categories} />)}</div>}
          </Panel>
          {view.retired.length > 0 && <Panel title="Retired and sold" description="What each one cost per month of use."><div className={styles.grid}>{view.retired.map((g) => <Card key={g.id} g={g} view={view} categories={categories} />)}</div></Panel>}
        </>}
  </Page>;
}
