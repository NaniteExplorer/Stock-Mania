import type { Metadata } from "next";
import { connection } from "next/server";
import { todayInIST } from "@/core/time/today";
import { currentUserId, ensureSeeded } from "@/infra/container";
import { InvestmentsOverviewFactory } from "@/infra/wiring/investments-overview";
import { InvestmentOverviewShell, InvestmentOverviewState, InvestmentOverviewView, AddInvestmentLink } from "@/ui/investments/overview/investment-overview-view";

export const metadata: Metadata = { title: "Investments" };

/**
 * Investments Overview (investments-v3 Phase 2, Main/Tablet/Mobile boards).
 *
 * Worth here is the market value of units still held (P16). Realised gain and
 * income are profit tracking: they appear only in Total returns, the
 * "Who earned you what" table and Past holdings. Every figure comes from one
 * `ViewInvestmentReturns` call for one `asOf`.
 */
export default async function Page() {
  await connection();
  const userId = await currentUserId();
  await ensureSeeded(userId);

  const state = await new InvestmentsOverviewFactory().loader().load(userId, todayInIST());

  if (state.kind === "ERROR") {
    return (
      <InvestmentOverviewShell>
        <InvestmentOverviewState title="Returns could not be loaded" body={state.message} />
      </InvestmentOverviewShell>
    );
  }
  if (state.kind === "EMPTY") {
    return (
      <InvestmentOverviewShell>
        <InvestmentOverviewState
          title="Nothing invested yet"
          body="Add your first investment through the platform you bought it on — Groww, Zerodha, SafeGold or your bank. Each domain and platform then shows here with its returns."
        />
        <div><AddInvestmentLink /></div>
      </InvestmentOverviewShell>
    );
  }
  return <InvestmentOverviewView model={state.model} />;
}
