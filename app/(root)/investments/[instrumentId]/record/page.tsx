import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { todayInIST } from "@/core/time/today";
import { InstrumentId } from "@/domain/instruments";
import { LotBook } from "@/domain/lots";
import { CashAsset } from "@/domain/assets";
import { currentUserId, services } from "@/infra/container";
import { Button } from "@/components/ui/button";
import { Masthead, Page as PageShell, Panel } from "../../../../../components/ui/page-shell";
import { formatIsoDate } from "../../display-format";
import RecordTransactionForm from "./record-transaction-form";

export const metadata: Metadata = { title: "Record transaction" };

const DIGITAL_METALS = new Set(["DIGITAL_GOLD", "DIGITAL_SILVER", "DIGITAL_PLATINUM"]);

/**
 * Record a buy or sell against a holding that already exists.
 *
 * The holding is fixed by the route, so nothing about its identity is asked
 * again. Defaults (paying account, charges) come from the most recent
 * transaction so a monthly purchase is three fields.
 */
export default async function RecordTransactionPage({ params }: { params: Promise<{ instrumentId: string }> }) {
  await connection();
  const { instrumentId } = await params;
  const userId = await currentUserId();
  const id = InstrumentId.from(instrumentId);
  const { repositories } = services();
  const instrument = await repositories.instruments.findById(userId, id);
  if (!instrument) notFound();

  const [lots, accounts, trades] = await Promise.all([
    repositories.lots.allLots(userId, id),
    repositories.accounts.list(userId),
    repositories.lots.tradesFor(userId, id),
  ]);

  const isMetal = DIGITAL_METALS.has(instrument.kind);
  const open = LotBook.openPosition(lots.filter((lot) => !lot.isExhausted), instrument.currency);
  const settlementAccounts = accounts
    // The same rule the trade use case enforces (F7): an open bank, savings,
    // wallet or cash account, and never the holding itself.
    .filter((account) => CashAsset.classify(account) !== null && !account.isClosed)
    .filter((account) => !account.id.equals(instrument.assetAccountId))
    .map((account) => ({ id: account.id.value, label: account.displayName }));

  const latest = [...trades].sort((a, b) => b.tradedOn.compareTo(a.tradedOn))[0] ?? null;
  const lastBuy = [...trades].filter((trade) => trade.side === "BUY").sort((a, b) => b.tradedOn.compareTo(a.tradedOn))[0] ?? null;
  const knownAccount = settlementAccounts.find((account) => account.id === latest?.settlementAccountId)?.id;
  const defaultAccountId = knownAccount ?? settlementAccounts[0]?.id ?? (isMetal ? "OPENING" : "");
  const defaultCharges = lastBuy && lastBuy.charges.isPositive ? lastBuy.charges.toDecimalString() : "";
  const holdingHref = `/investments/${instrumentId}?view=activity`;

  return (
    <PageShell>
      <Masthead
        title={instrument.name}
        subtitle={latest ? `Last entry ${formatIsoDate(latest.tradedOn.toISO())}` : "No transactions yet"}
        side={<Button asChild variant="outline"><Link href={`/investments/${instrumentId}`}>Back to holding</Link></Button>}
      />
      <Panel title="Record transaction" description={isMetal ? "Add a purchase or a sale of grams." : "Add a buy or a sell of units."}>
        {!isMetal && settlementAccounts.length === 0 ? (
          <p className="text-sm text-(--fg-muted)">
            Add a bank or cash account first — a trade needs an account for the money to move through.{" "}
            <Link href="/accounts" className="underline">Go to accounts</Link>
          </p>
        ) : (
          <RecordTransactionForm
            instrumentId={instrumentId}
            isMetal={isMetal}
            currency={instrument.currency.code}
            heldQuantity={open.quantity.toDecimalString()}
            heldCost={open.cost.plus(open.charges).toDecimalString()}
            accounts={settlementAccounts}
            defaultAccountId={defaultAccountId}
            defaultCharges={defaultCharges}
            defaultDate={todayInIST().toISO()}
            holdingHref={holdingHref}
          />
        )}
      </Panel>
    </PageShell>
  );
}
