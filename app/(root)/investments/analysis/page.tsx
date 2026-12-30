import type { Metadata } from "next";
import { connection } from "next/server";
import { todayInIST } from "@/core/time/today";
import { currentUserId, ensureSeeded } from "@/infra/container";
import { InvestmentsAnalyticsFactory } from "@/infra/wiring/investments-analytics";
import { Banner } from "@/components/ui/banner";
import { InvestmentAnalyticsScreen } from "@/ui/investments/analytics/investment-analytics-view";

export const metadata: Metadata = { title: "Investment analytics" };

/** investments-v3 T-analytics: one `asOf`, one read-only analytics view. */
export default async function InvestmentAnalyticsPage() {
  await connection();
  const userId = await currentUserId();
  await ensureSeeded(userId);
  const result = await new InvestmentsAnalyticsFactory().view().execute({ userId, asOf: todayInIST() });
  if (!result.ok) {
    return (
      <Banner tone="error" role="alert" title={<h1>Analytics are unavailable</h1>}>
        <p>{result.error.message}</p>
      </Banner>
    );
  }
  if (result.value.heldCount === 0 && result.value.movers.contributors.length === 0 && result.value.movers.drags.length === 0) {
    return (
      <Banner title={<h1>No investments to analyse yet</h1>}>
        <p>Record a buy or an opening position, and returns, exposure and your investment score will appear here.</p>
      </Banner>
    );
  }
  return <InvestmentAnalyticsScreen view={result.value} />;
}
