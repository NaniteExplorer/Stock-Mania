import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Page as PageShell, Masthead, Panel } from "@/components/ui/page-shell";
import { FilterLinks } from "@/components/ui/filter-links";
import { Banner } from "@/components/ui/banner";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import { KIND_LABELS, RECORD_TYPE_LABELS, RELATION_LABELS, clubbingNotice, type FamilyItemKind, type Relation } from "@/domain/family-held";
import { amount, quantityText } from "./family-view";
import styles from "./family.module.css";

export const metadata: Metadata = { title: "Family" };

type Search = { person?: string; kind?: string; mask?: string };
const href = (p: Search) => {
  const q = new URLSearchParams(Object.entries(p).filter(([, v]) => v) as [string, string][]).toString();
  return q ? `/family?${q}` : "/family";
};

/**
 * Family: money spent on, held by, or owed for family — categorised apart from
 * personal spend (family-held-assets-feasibility.md, Amendment 2026-12-25). None of
 * these figures is added to any worth total; estimates are shown muted and never summed.
 */
export default async function FamilyPage({ searchParams }: { searchParams: Promise<Search> }) {
  await connection();
  const params = await searchParams;
  const masked = params.mask === "1";
  const userId = await currentUserId();
  await ensureSeeded(userId);
  const view = await services().familyHeld.list(userId);
  const rows = view.rows.filter((r) => (!params.person || r.item.beneficiaryName === params.person) && (!params.kind || r.item.kind === params.kind));
  const people = [...new Set(view.rows.map((r) => r.item.beneficiaryName))];
  const kinds = [...new Set(view.rows.map((r) => r.item.kind))];

  return (
    <PageShell>
      <Masthead title="Family" subtitle="Spending on family, things they hold that you paid for, and debts you took on for them — kept apart from your own spending." />

      <section className={styles.card} aria-labelledby="family-total">
        <p className={styles.eyebrow}>Bought for family</p>
        <span className={styles.chip}>Not counted in your net worth</span>
        <p id="family-total" className={styles.hero}>Given to family · lifetime {amount(view.givenMinor, masked)}</p>
        {view.lentMinor > 0n && <p className={styles.meta}>Lent to family {amount(view.lentMinor, masked)} · repaid through Money Owed to Me</p>}
        <p className={styles.meta}>Family spend is a subset of your expenses, never added on top. A liability you took on for family is a real debt and stays in your net worth through its card or loan account.</p>
        <div className={styles.actions}>
          <Link href="/family/new" className={styles.link}>Record a family payment</Link>
          <Link href={href({ ...params, mask: masked ? undefined : "1" })} className={styles.link}>{masked ? "Show amounts" : "Hide amounts"}</Link>
          <Link href="/family/export" prefetch={false} className={styles.link}>Download CSV</Link>
        </div>
      </section>

      {view.rows.length === 0 ? (
        <Banner title="Nothing recorded yet">
          <p>Gold for a parent, a sibling&apos;s fees, an EMI for a family surgery — track it here without inflating your net worth.</p>
          <p><Link href="/family/new" className={styles.link}>Record the first one</Link></p>
        </Banner>
      ) : (
        <>
          <Panel title="Where family money went" description="Money given to family (gifts and family expenses), by person, category and month. Loans are excluded.">
            <div className={styles.grid}>
              {([["By relation", view.breakdown.byRelation.map((x) => ({ label: RELATION_LABELS[x.key], ...x }))],
                ["By category", view.breakdown.byKind.map((x) => ({ label: KIND_LABELS[x.key], ...x }))],
                ["By type", view.breakdown.byType.map((x) => ({ label: RECORD_TYPE_LABELS[x.key], ...x }))],
                ["By month", view.breakdown.byMonth.slice(0, 12).map((x) => ({ label: x.key, ...x }))]] as const).map(([title, list]) => (
                <section key={title} aria-label={title}>
                  <p className={styles.eyebrow}>{title}</p>
                  {list.length === 0 ? <p className={styles.meta}>Nothing given yet.</p> : (
                    <ul className={styles.bars}>
                      {list.map((x) => <li key={x.label}><span>{x.label} <span className={styles.muted}>· {x.count}</span></span><span className={styles.figure}>{amount(x.minor, masked)}</span></li>)}
                    </ul>
                  )}
                </section>
              ))}
            </div>
          </Panel>

          <Panel title="Records" description="Estimates are muted, marked ≈ est., and never added to anything.">
            <FilterLinks label="Filter by person" options={[{ href: href({ ...params, person: undefined }), label: "Everyone", current: !params.person }, ...people.map((p) => ({ href: href({ ...params, person: p }), label: p, current: params.person === p }))]} />
            <FilterLinks label="Filter by category" options={[{ href: href({ ...params, kind: undefined }), label: "All", current: !params.kind }, ...kinds.map((k) => ({ href: href({ ...params, kind: k }), label: KIND_LABELS[k as FamilyItemKind], current: params.kind === k }))]} />
            <ul className={styles.list} aria-label="Family records">
              {rows.map(({ item, estimate, priceUnavailable, paidFrom }) => {
                const qty = quantityText(item);
                const club = clubbingNotice(item.relation as Relation, item.beneficiaryIsMinor);
                return (
                  <li key={item.id} className={styles.row}>
                    <div className={styles.rowMain}>
                      <Link href={`/family/${item.id}${masked ? "?mask=1" : ""}`} className={styles.title}>{item.description}</Link>
                      <span className={styles.meta}>
                        <span className={styles.tag}>{RECORD_TYPE_LABELS[item.recordType]}</span>
                        <span className={styles.tag}>{item.beneficiaryName} · {RELATION_LABELS[item.relation]}{item.beneficiaryIsMinor ? " (minor)" : ""}</span>
                        {club && <span className={styles.tag}>Clubbing may apply · general information, not tax advice</span>}
                      </span>
                      <span className={styles.meta}>{KIND_LABELS[item.kind]}{qty ? ` · ${qty}` : ""} · {item.purchaseDate}{paidFrom ? ` · ${item.recordType === "LIABILITY" ? "owed on" : "from"} ${paidFrom}` : ""} · {item.treatment === "LOAN" ? "Lent" : "Given"}</span>
                    </div>
                    <div className={styles.rowSide}>
                      <span className={styles.figure}>Paid {amount(item.costMinor, masked)}{item.chargesMinor > 0n ? ` (+${amount(item.chargesMinor, masked)})` : ""}</span>
                      <span className={styles.muted} aria-label="estimated, not counted">
                        {estimate ? `≈ ${amount(estimate.minor, masked)} est. · as of ${estimate.asOf}` : priceUnavailable ? "price unavailable" : "—"}
                      </span>
                    </div>
                  </li>
                );
              })}
            </ul>
          </Panel>
        </>
      )}

      {view.removed.length > 0 && (
        <Panel title="Removed" description="Removed records had their payment reversed. Open one to restore it.">
          <ul className={styles.list}>
            {view.removed.map((i) => <li key={i.id} className={styles.row}><Link href={`/family/${i.id}`} className={styles.title}>{i.description}</Link><span className={styles.muted}>{i.beneficiaryName} · {i.purchaseDate}</span></li>)}
          </ul>
        </Panel>
      )}
    </PageShell>
  );
}
