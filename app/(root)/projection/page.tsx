import { rupee } from "@/core/format";
import type { Metadata } from "next";
import type { Money } from "@/core/money";
import type { Assumption } from "@/domain/projection/assumptions";
import { CalendarDate } from "@/core/time";
import { todayInIST } from "@/core/time/today";
import type { AccountBalance } from "@/domain/transactions";
import { services } from "@/infra/container";
import { Banner } from "@/components/ui/banner";
import { FORM_FIELDS, percentText } from "./assumptions-form";
import AssumptionsForm, { type AssumptionFieldView } from "./assumptions-form-view";
import { buildProjectionView } from "./projection-model";
import { ProjectionScreen } from "./projection-view";
import { buildRetirementView, fundOf, parsePick, parseSpan, type FundBalance } from "./retirement-model";
import { RetirementGrowth } from "./retirement-view";

/** Past year-ends drawn as the solid "so far" line. */
const HISTORY_YEARS = 6;

/** Retirement-subtype balances, grouped into named funds by account name/code. */
function fundRows(rows: readonly AccountBalance[]): Map<string, { id: FundBalance["id"]; name: string; value: Money }> {
  const out = new Map<string, { id: FundBalance["id"]; name: string; value: Money }>();
  for (const r of rows) {
    if (r.type !== "ASSET" || r.subtype !== "RETIREMENT" || r.balance.isZero) continue;
    out.set(r.accountId.value, { id: fundOf(`${r.name} ${r.code}`), name: r.name, value: r.balance });
  }
  return out;
}

export const metadata: Metadata = { title: "Retirement" };

const UNITS: Record<string, string> = { years: "years", percent: "%", rupees: "₹ a month", count: "years" };

function fieldText(a: Assumption, kind: string): string {
  if (a.value === null) return "";
  if (kind === "percent") return percentText(a.value as number);
  if (kind === "rupees") return (a.value as Money).toDecimalString();
  return String(a.value);
}

function shownText(a: Assumption, kind: string): string {
  if (a.value === null) return "";
  if (kind === "rupees") return `${rupee(a.value as Money)} a month`;
  return `${fieldText(a, kind)} ${UNITS[kind]}`;
}

function sourceNote(a: Assumption): string {
  const s = a.source;
  if (s === null) return "";
  const who = s.kind === "OWNER" ? "You" : s.kind === "CITED" ? `Cited: ${s.citation.title}` : s.kind === "VENDOR" ? `Vendor: ${s.vendor}` : s.kind === "DEFAULT" ? s.policy : s.method;
  if (!a.regulatory) return who;
  return a.verifiedOn ? `${who} · verified ${a.verifiedOn.toString()}` : `${who} · not verified`;
}

/**
 * Corpus against age as a fan of replayed scenarios (DESIGN §8.2).
 *
 * The assumption set is loaded from storage for the signed-in owner. The gate
 * measurements, the returns series and the target are still not persisted
 * (follow-up), so the model keeps refusing and names each cause; it never draws
 * a fan with a default substituted.
 */
export default async function Page({ searchParams }: { searchParams: Promise<{ fund?: string; span?: string }> }) {
  const params = await searchParams;
  const { userId, load } = await services().projection();
  const today = todayInIST();
  const { balances } = services().repositories;
  const ends = Array.from({ length: HISTORY_YEARS }, (_, i) => today.year - HISTORY_YEARS + i);
  const [loaded, nowRows, ...pastRows] = await Promise.all([
    load.execute({ userId }),
    balances.balanceSheet(userId, today),
    ...ends.map((year) => balances.balanceSheet(userId, CalendarDate.parse(`${year}-12-31`))),
  ]);
  if (!loaded.ok) throw loaded.error;
  const { assumptions, saved, dropped } = loaded.value;

  const view = buildProjectionView({
    assumptions,
    assumptionsSaved: saved,
    gate: null,
    hasInvestments: true,
    startWealth: null,
    returns: [],
    target: null,
    assumptionsChanged: false,
  });
  const current = fundRows(nowRows);
  const funds: FundBalance[] = [...current.entries()].map(([accountId, f]) => ({
    id: f.id, name: f.name, now: f.value,
    history: ends.flatMap((year, i) => {
      const past = fundRows(pastRows[i]!).get(accountId);
      return past ? [{ year, value: past.value }] : [];
    }),
  }));
  const pick = parsePick(params.fund);
  const span = parseSpan(params.span);
  const growth = buildRetirementView({
    funds,
    currentAge: assumptions.get("currentAge").value,
    retirementAge: assumptions.get("retirementAge").value,
    monthlyContribution: assumptions.get("monthlyContribution").value,
    thisYear: today.year,
    pick,
    span,
  });
  const fields: AssumptionFieldView[] = FORM_FIELDS.map((f) => {
    const a = assumptions.get(f.key);
    return { key: f.key, label: a.label, unit: UNITS[f.kind], text: fieldText(a, f.kind), shown: shownText(a, f.kind), sourceNote: sourceNote(a) };
  });
  const nps = assumptions.get("npsAnnuityShareNonGovt").verifiedOn ?? assumptions.get("npsAnnuityShareGovt").verifiedOn;

  return (
    <ProjectionScreen view={view} lead={<RetirementGrowth view={growth} pick={pick} span={span} />}>
      {dropped.length > 0 && (
        <Banner tone="warning" role="alert" title="These stored values no longer fit and are treated as unknown:">
          <ul className="list-disc pl-5">{dropped.map((d) => <li key={d}>{d}</li>)}</ul>
        </Banner>
      )}
      <AssumptionsForm fields={fields} currentAge={assumptions.get("currentAge").value} npsVerifiedOn={nps?.toString() ?? ""} />
    </ProjectionScreen>
  );
}
