import Link from "next/link";
import { dayLabel } from "./format";
import { rupee } from "@/core/format";
import type { CalendarDate } from "@/core/time";
import { Banner } from "@/components/ui/banner";
import { Panel } from "@/components/ui/page-shell";
import { npsAgeOn, roundToNearestThousand, type ExitSplit } from "@/domain/nps-projection";
import type { GetNpsProjectionsOutput, NpsProjectionItem } from "@/app/nps-projection.usecases";
import { NPS_CHOICE_LABEL } from "./nps-plan-schema";
import styles from "@/ui/deposits/deposit-lifecycle.module.css";

const DOB_HREF = "/settings#bornOn";
const RULE_LABEL: Record<ExitSplit["rule"], string> = {
  FULL_LUMP_SUM: "Corpus up to ₹8 lakh: all of it as a lump sum",
  FIXED_6_LAKH: "Corpus ₹8–12 lakh: ₹6 lakh lump sum, the rest in an annuity",
  PERCENT_80_20: "Non-government: up to 80% lump sum, at least 20% in an annuity",
  PERCENT_60_40: "Government: up to 60% lump sum, at least 40% in an annuity",
};
const thousand = (money: Parameters<typeof roundToNearestThousand>[0]) => rupee(roundToNearestThousand(money), 0);

/**
 * NPS projection (plan step 6). An estimate from assumed returns: never added to
 * a total, net worth or the ledger. `data` null = the use case failed.
 */
export default function NpsProjections({ data }: { data: GetNpsProjectionsOutput | null }) {
  return (
    <Panel title="NPS projection" description="Estimate — assumed returns, not earned. Not part of any total above or of net worth.">
      {data === null ? (
        <Banner tone="error" title="The NPS projection could not be worked out">Your deposits are unaffected. Reload the page to try again.</Banner>
      ) : (
        <div className={styles.body}>
          {data.items.map((item) => <Item key={item.accountId} item={item} bornOn={data.bornOn} />)}
        </div>
      )}
    </Panel>
  );
}

function Item({ item, bornOn }: { item: NpsProjectionItem; bornOn: CalendarDate | null }) {
  const tier = item.tier === "TIER_I" ? "Tier I" : "Tier II";
  const p = item.projection;
  return (
    <section aria-label={`${item.name} projection`} className={styles.body}>
      <div className={styles.head}>
        <div>
          <p className={styles.eyebrow}>{tier}{item.plan ? ` · ${NPS_CHOICE_LABEL[item.plan.choice]}` : ""}</p>
          <h3 className={styles.title}>{item.name}</h3>
        </div>
        <span className={styles.stateTag}>Estimate</span>
      </div>
      {p.status === "no-plan" && (
        <p className={styles.empty}>No investment plan yet. Open <strong>⋯ → Investment plan</strong> on this account&rsquo;s row to see a projection.</p>
      )}
      {p.status === "needs-dob" && (
        <p className={styles.empty}>The projection needs your date of birth. <Link href={DOB_HREF}>Add it in Settings</Link>.</p>
      )}
      {p.status === "past-horizon" && (
        <p className={styles.empty}>The projection horizon ({dayLabel(p.horizon.toISO())}) has passed, so there is nothing left to project.</p>
      )}
      {p.status === "ok" && (
        <>
          <p className={styles.lede}>
            Estimate — assumed returns, not earned. At {dayLabel(p.horizon.toISO())}{bornOn ? ` (age ${npsAgeOn(bornOn, p.horizon)})` : ""}, from {rupee(item.currentValue, 0)} today
            {item.monthlySip.isPositive ? ` plus ${rupee(item.monthlySip, 0)} a month` : " with no further contributions"}.
          </p>
          <dl className={styles.breakdown}>
            <dt>Low</dt><dd>{thousand(p.scenarios.low.corpus)}</dd>
            <dt className={styles.total}>Expected</dt><dd className={styles.total}>{thousand(p.scenarios.expected.corpus)}</dd>
            <dt>High</dt><dd>{thousand(p.scenarios.high.corpus)}</dd>
          </dl>
          {p.scenarios.expected.exit && (
            <dl className={styles.breakdown} aria-label="Exit split on the expected corpus">
              <dt>Lump sum (expected)</dt><dd>{thousand(p.scenarios.expected.exit.lumpSum)}</dd>
              <dt>Annuity (expected)</dt><dd>{thousand(p.scenarios.expected.exit.annuity)}</dd>
            </dl>
          )}
          {p.scenarios.expected.exit && (
            <p className={styles.warn}>
              {RULE_LABEL[p.scenarios.expected.exit.rule]} — rules as of PFRDA 19 Dec 2025{p.scenarios.expected.exit.verified ? "" : " (UNVERIFIED)"}.
            </p>
          )}
          {p.glide && (
            <p className={styles.warn}>Auto-choice glide path: {p.glide.version}{p.glide.verified ? "" : " (UNVERIFIED)"}.</p>
          )}
        </>
      )}
    </section>
  );
}
