import type { Metadata } from "next";
import { connection } from "next/server";
import { todayInIST } from "@/core/time/today";
import { INSTITUTION_KINDS } from "@/domain/institutions";
import type { PlatformConnectionFilter } from "@/ui/investments/platform/platform-connections-reader";
import { Masthead, Page as PageShell } from "@/components/ui/page-shell";
import { FormModal } from "@/components/ui/form-modal";
import accounts from "@/ui/accounts/accounts.module.css";
import { PlatformConnectionsView } from "@/ui/investments/platform/platform-connections-view";
import { InvestmentsPlatformWiring } from "@/infra/wiring/investments-platform";
import { db } from "@/infra/db/client";
import { DrizzleInvestmentIncomeReader } from "@/infra/investment-income-reader";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import AddPlatformForm from "./add-platform-form";
import PlatformRowActions from "./platform-row-actions";

export const metadata: Metadata = { title: "Platforms" };

/**
 * Platforms as connections (investments-v3/platform.md). Every figure is the same
 * valuation and returns model the investments screens read, grouped by platform, so
 * the screens cannot disagree. Value counts held units only (P16); what a platform
 * earned you is its returns attribution. Archived platforms keep their history.
 */
export default async function Page({ searchParams }: { searchParams: Promise<{ kind?: string | string[] }> }) {
  await connection();
  const userId = await currentUserId();
  await ensureSeeded(userId);

  const raw = (await searchParams).kind;
  const kindParam = (Array.isArray(raw) ? raw[0] : raw) ?? null;
  const kind = kindParam && ([...INSTITUTION_KINDS, "OVERSEAS"] as readonly string[]).includes(kindParam) ? (kindParam as PlatformConnectionFilter) : null;

  const { investing, repositories } = services();
  const { connections } = new InvestmentsPlatformWiring({
    investmentReturns: investing.investmentReturns,
    valuePortfolio: investing.valuePortfolio,
    lots: repositories.lots,
    platforms: repositories.platforms,
    incomes: new DrizzleInvestmentIncomeReader(db),
  }).build();
  const result = await connections.execute({ userId, asOf: todayInIST(), kind });
  if (!result.ok) throw new Error(result.error.message);

  const addPlatform = (
    <FormModal label="Add platform" add variant="default" id="add-platform" title="Add a platform" description="A broker, app or vault that holds your investments.">
      <AddPlatformForm />
    </FormModal>
  );

  return (
    <PageShell>
      <div className={accounts.root}>
        <Masthead title="Platforms" />
        <PlatformConnectionsView
          view={result.value}
          slots={{
            addPlatform,
            actionsFor: (entry) => (
              <PlatformRowActions
                platformId={entry.platformId}
                name={entry.name}
                kind={entry.kind}
                sellSpread={entry.sellSpread}
                isArchived={entry.isArchived}
                canDelete={entry.canDelete}
                compact={entry.compact}
              />
            ),
          }}
        />
      </div>
    </PageShell>
  );
}
