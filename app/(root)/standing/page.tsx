import type { Metadata } from "next";
import { connection } from "next/server";
import { CalendarDate } from "@/core/time";
import { currentUserId, services } from "@/infra/container";
import { StandingMeasurements, standingSourcesFrom } from "@/app/standing.usecases";
import { scoreCard } from "@/domain/scoring/score-card";
import { buildStandingView } from "./standing-model";
import { StandingEmpty, StandingScreen } from "./standing-view";
import { placementRows } from "./placement-section";
import { REFERENCE_DISTRIBUTIONS } from "@/domain/scoring/percentile-references";
import type { CreditRecords } from "@/infra/credit-health-store";
import { buildCreditPanel } from "./credit-health-model";
import { composite } from "@/domain/scoring/composite";
import { CreditHealthSubRow } from "./credit-health-panel";
import { AccessTierSection } from "./access-tier-section";
import { AccessTierHistorySection, type AccessTierHistoryData } from "./access-tier-history-section";

export const metadata: Metadata = { title: "Standing" };

const GROUP_CODES = new Set(["Assets:Bank", "Assets:Cash", "Assets:Wallets"]);

/**
 * The scoring dashboard (DESIGN §9f). Every indicator is measured from the owner's
 * own records by `StandingMeasurements`; one the records cannot support is unknown
 * with its reason, and the composite refuses naming those pillars. Nothing is
 * fabricated to fill a gap. Tier history is not persisted, so `previous` is null.
 */
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  await connection();
  const userId = await currentUserId();
  const { banking, clock, repositories, creditHealth, plans } = services();
  const today = CalendarDate.parse(clock.today());

  const positions = await banking.listCashPositions.execute({ userId, asOf: today, includeClosed: false });
  if (!positions.ok) throw new Error(positions.error.message);
  if (!positions.value.positions.some((p) => !GROUP_CODES.has(p.asset.account.code.toString()))) return <StandingEmpty />;

  // Built here rather than in the container, which another task owns; the sources are the container's repositories.
  // Credit health (CH.4) is supplementary: if its records cannot be read, the rest of the screen still renders and the panel shows the error.
  let credit: CreditRecords | null = null;
  let creditError: string | null = null;
  try {
    credit = await creditHealth.reader.records(userId);
  } catch (error) {
    console.error("credit health records unavailable", error instanceof Error ? error.name : "unknown");
    creditError = "Credit health could not be loaded.";
  }
  const records = credit;
  // Access tier (P8b): only products the owner linked count; a suggested match is never used.
  const { benefits } = services().cards;
  const accessProducts = async (_: typeof userId, accountIds: readonly string[]) => {
    const links = await benefits.links(userId, accountIds);
    const out = new Map<string, { name: string; tier: string | null; annualFeeInr: number | null }>();
    for (const [accountId, productId] of links) {
      const product = benefits.catalog.find(productId);
      if (product) out.set(accountId, { name: product.name, tier: product.tier, annualFeeInr: product.fees?.annualInr ?? null });
    }
    return out;
  };
  const sources = standingSourcesFrom({ ...repositories, worth: plans.worth, accessProducts, ...(records ? { credit: { records: async () => records } } : {}) });
  const result = await new StandingMeasurements(sources).execute({ userId, today });
  if (!result.ok) throw new Error(result.error.message);
  const { measurements, facts, previous, oldestInput, limitations, methodChanges } = result.value;
  const creditPanel = buildCreditPanel(result.value.creditHealth ?? null, records, composite(measurements).pillars.find((p) => p.pillar === "DEBT") ?? null);

  const card = scoreCard(measurements, facts, previous);
  // Placement (3.8): no owner income/net-worth figure is wired to it yet, and no reference table is transcribed; every scale refuses with its reason.
  const placement = placementRows(REFERENCE_DISTRIBUTIONS, null, null, "Your income and net worth are not yet wired to placement.");
  const catalogCurrent = params.catalog === "current";
  const masked = params.mask === "1";
  const history = await loadAccessTierHistory(userId, today, catalogCurrent);
  return <StandingScreen view={buildStandingView({ card, measurements, previous, oldestInput, today, limitations, methodChanges })} placement={placement} credit={<CreditHealthSubRow model={creditPanel} error={creditError} />} access={<><AccessTierSection access={result.value.accessTier ?? null} /><AccessTierHistorySection data={history} masked={masked} catalogCurrent={catalogCurrent} today={today.toISO()} /></>} />;
}

/** Access tier history (step 6) is supplementary: a failure shows its own error state and the rest of Standing renders. */
async function loadAccessTierHistory(userId: Awaited<ReturnType<typeof currentUserId>>, asOf: CalendarDate, catalogCurrent: boolean): Promise<AccessTierHistoryData> {
  try {
    const { accessTierHistory, cards } = services();
    const [view, proposals] = await Promise.all([
      accessTierHistory.view.execute({ userId, asOf, catalogMode: catalogCurrent ? "current" : "point-in-time" }),
      accessTierHistory.proposeBackfill.execute({ userId }),
    ]);
    if (!view.ok) return { status: "error", message: "Access tier history could not be loaded." };
    return { status: "ok", view: view.value, proposals: proposals.ok ? proposals.value : [], choices: cards.benefits.catalog.choices() };
  } catch (error) {
    console.error("access tier history unavailable", error instanceof Error ? error.name : "unknown");
    return { status: "error", message: "Access tier history could not be loaded." };
  }
}
