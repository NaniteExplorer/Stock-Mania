import type { Metadata } from "next";
import { connection } from "next/server";
import { todayInIST } from "@/core/time/today";
import { currentUserId, ensureSeeded } from "@/infra/container";
import { InvestmentsGainsWiring } from "@/infra/wiring/investments-gains";
import { GlobalHoldingsView, type GlobalCurrencyLens } from "@/ui/investments/gains/global-holdings-view";

export const metadata: Metadata = { title: "Global investments" };

/** Foreign-currency holdings: asset growth, currency move and the combined INR return. */
export default async function Page({ searchParams }: { searchParams: Promise<{ ccy?: string }> }) {
  await connection();
  const { ccy } = await searchParams;
  const userId = await currentUserId();
  await ensureSeeded(userId);

  const view = await InvestmentsGainsWiring.fromContainer().globalHoldings.execute({ userId, asOf: todayInIST() });
  if (!view.ok) throw new Error(view.error.message);

  const lens: GlobalCurrencyLens = ccy === "USD" || ccy === "INR" ? ccy : "BOTH";
  return <GlobalHoldingsView view={view.value} lens={lens} />;
}
