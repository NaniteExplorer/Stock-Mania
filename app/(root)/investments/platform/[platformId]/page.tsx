import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { todayInIST } from "@/core/time/today";
import { ASSET_GROUPS, type AssetGroup } from "@/domain/asset-groups";
import accounts from "@/ui/accounts/accounts.module.css";
import { PlatformDetailView } from "@/ui/investments/platform/platform-detail-view";
import type { PlatformHoldingSort } from "@/ui/investments/platform/platform-holdings-reader";
import { UNASSIGNED_PLATFORM } from "@/ui/investments/platform/platform-ports";
import { InvestmentsPlatformWiring } from "@/infra/wiring/investments-platform";
import { db } from "@/infra/db/client";
import { DrizzleInvestmentIncomeReader } from "@/infra/investment-income-reader";
import { currentUserId, ensureSeeded, services } from "@/infra/container";

export const metadata: Metadata = { title: "Platform" };

const SORTS: readonly PlatformHoldingSort[] = ["rating", "value", "return", "name"];

/**
 * Domain › Platform (investments-v3/platform.md). `?group=` is the domain filter the
 * overview's domain cards link with; `unassigned` and `__unassigned__` both name the
 * bucket of holdings with no platform. Thin: the reader computes, the view renders.
 */
export default async function Page({ params, searchParams }: {
  params: Promise<{ platformId: string }>;
  searchParams: Promise<{ group?: string | string[]; sort?: string | string[] }>;
}) {
  await connection();
  const { platformId: raw } = await params;
  const query = await searchParams;
  const userId = await currentUserId();
  await ensureSeeded(userId);

  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;
  const groupParam = one(query.group);
  const group = groupParam && (ASSET_GROUPS as readonly string[]).includes(groupParam) ? (groupParam as AssetGroup) : null;
  const sortParam = one(query.sort);
  const sort = sortParam && (SORTS as readonly string[]).includes(sortParam) ? (sortParam as PlatformHoldingSort) : "value";
  const decoded = decodeURIComponent(raw);
  const platformId = decoded === "unassigned" ? UNASSIGNED_PLATFORM : decoded;

  const { investing, repositories } = services();
  const { holdings } = new InvestmentsPlatformWiring({
    investmentReturns: investing.investmentReturns,
    valuePortfolio: investing.valuePortfolio,
    lots: repositories.lots,
    platforms: repositories.platforms,
    incomes: new DrizzleInvestmentIncomeReader(db),
  }).build();
  const result = await holdings.execute({ userId, asOf: todayInIST(), platformId, group, sort });
  if (!result.ok) {
    if (result.error.code === "NOT_FOUND") notFound();
    throw new Error(result.error.message);
  }

  return (
    <div className={accounts.root}>
      <PlatformDetailView view={result.value} sort={sort} />
    </div>
  );
}
