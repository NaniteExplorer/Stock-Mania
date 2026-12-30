import type { Metadata } from "next";
import { connection } from "next/server";
import { FinancialYear } from "@/core/time";
import { todayInIST } from "@/core/time/today";
import { ASSET_GROUPS, type AssetGroup } from "@/domain/asset-groups";
import type { LedgerFilter, LedgerKindFilter } from "@/app/investment-gains.usecases";
import type { Disposal } from "@/domain/lots";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import { unconvertedSalesView } from "../../history/unconverted-sales";
import { UnconvertedSalesBanner } from "../../history/unconverted-sales-banner";
import { InvestmentsGainsWiring } from "@/infra/wiring/investments-gains";
import { RealisedGainsView } from "@/ui/investments/gains/realised-gains-view";

export const metadata: Metadata = { title: "Realised gains" };

type Search = { fy?: string; q?: string; domain?: string; platform?: string; type?: string };

/** Realised gains, tax planner and ledger for one financial year. Thin: logic lives in the gains use cases. */
export default async function Page({ searchParams }: { searchParams: Promise<Search> }) {
  await connection();
  const params = await searchParams;
  const userId = await currentUserId();
  await ensureSeeded(userId);

  const asOf = todayInIST();
  const financialYear = parseYear(params.fy) ?? FinancialYear.containing(asOf);
  const filter = parseFilter(params);
  const gains = InvestmentsGainsWiring.fromContainer();

  const [workspace, ledger] = await Promise.all([
    gains.realisedWorkspace.execute({ userId, financialYear, asOf }),
    gains.ledger.execute({ userId, financialYear, asOf, filter }),
  ]);
  if (!workspace.ok) throw new Error(workspace.error.message);
  if (!ledger.ok) throw new Error(ledger.error.message);

  /* Foreign sales left out of realised totals for want of an FX rate are named, never silently dropped. */
  const history = await services().investing.realisedHistory.execute({ userId, financialYear, asOf });
  const unconvertedSales = history.ok ? await loadUnconvertedSales(userId, history.value.unconverted) : null;

  return (
    <>
      <UnconvertedSalesBanner view={unconvertedSales} />
      <RealisedGainsView workspace={workspace.value} ledger={ledger.value} filter={filter} />
    </>
  );
}

async function loadUnconvertedSales(userId: Awaited<ReturnType<typeof currentUserId>>, unconverted: readonly Disposal[]) {
  if (unconverted.length === 0) return null;
  const instruments = await services().repositories.instruments.list(userId, { includeClosed: true });
  const names = new Map(instruments.map((instrument) => [instrument.id.value, instrument.name]));
  return unconvertedSalesView(unconverted, (id) => names.get(id));
}

/** A malformed `?fy=` is ignored rather than thrown on: it is a URL, not a form. */
function parseYear(value: string | undefined): FinancialYear | null {
  if (!value) return null;
  try {
    return FinancialYear.parse(value);
  } catch {
    return null;
  }
}

const KINDS: readonly LedgerKindFilter[] = ["TRADES", "BUY", "SELL", "INCOME"];

function parseFilter(p: Search): LedgerFilter {
  const search = p.q?.trim().slice(0, 80) || undefined;
  const assetGroup = ASSET_GROUPS.includes(p.domain as AssetGroup) ? (p.domain as AssetGroup) : undefined;
  const kind = KINDS.includes(p.type as LedgerKindFilter) ? (p.type as LedgerKindFilter) : undefined;
  const platform = p.platform?.trim().slice(0, 120) || undefined;
  return { search, assetGroup, kind, platform };
}
