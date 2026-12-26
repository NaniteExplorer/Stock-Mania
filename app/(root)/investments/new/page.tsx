import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { ArrowLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import { todayInIST } from "@/core/time/today";
import { CashAsset } from "@/domain/assets";
import { Masthead, Page, Panel } from "../../../../components/ui/page-shell";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import EntryLaneNav, {
  entryLane,
  normalizeEntryLane,
  type EntryLaneSearchParams,
} from "./entry-lane-nav";
import RecordInvestmentForm from "./record-investment-form";
import RecordMetalForm from "./record-metal-form";

export const metadata: Metadata = { title: "Add investment" };

const CARD_TITLE = {
  market: "Record a trade",
  metal: "Record a metal purchase",
  manual: "Record a manual holding",
} as const;

export default async function NewInvestmentPage({
  searchParams,
}: {
  searchParams: Promise<EntryLaneSearchParams>;
}) {
  await connection();

  const userId = await currentUserId();
  await ensureSeeded(userId);

  const lane = normalizeEntryLane((await searchParams).lane);
  const today = todayInIST();
  const { repositories } = services();
  const [accounts, platformRows, instruments] = await Promise.all([
    repositories.accounts.list(userId),
    repositories.platforms.list(userId),
    repositories.instruments.list(userId, { includeClosed: false }),
  ]);

  const cashAccounts = accounts
    .filter((account) => CashAsset.classify(account) !== null)
    .map((account) => ({ id: account.id.value, label: account.displayName }));
  const platforms = platformRows.map((platform) => ({
    id: platform.id.value,
    name: platform.name,
    kind: platform.kind,
  }));

  const existingMetals = instruments
    .filter((instrument) => instrument.kind === "DIGITAL_GOLD" || instrument.kind === "DIGITAL_SILVER" || instrument.kind === "DIGITAL_PLATINUM")
    .map((instrument) => ({
      instrumentId: instrument.id.value,
      kind: instrument.kind,
      symbol: instrument.symbol,
      name: instrument.name,
      platformName: platformRows.find((platform) => platform.id.equals(instrument.institutionId))?.name ?? null,
    }));

  return (
    <Page>
      <Masthead
        title="Add investment"
        side={
          <>
            <span className="text-xs text-(--fg-muted)">{entryLane(lane).label}</span>
            <Button asChild variant="outline">
              <Link href="/investments">
                <ArrowLeft className="size-4" aria-hidden />
                Investments
              </Link>
            </Button>
          </>
        }
      />
      <p className="max-w-2xl text-sm text-(--fg-muted)">
        Pick what you are adding first — each asset family is identified differently and carries different charges.
      </p>

      <EntryLaneNav activeLane={lane} />

      <Panel title={CARD_TITLE[lane]} description={entryLane(lane).hint}>
        {lane === "metal" ? (
          <RecordMetalForm
            accounts={cashAccounts}
            platforms={platforms}
            defaultDate={today.toISO()}
            existing={existingMetals}
          />
        ) : (
          <RecordInvestmentForm
            lane={lane}
            accounts={cashAccounts}
            platforms={platforms}
            defaultDate={today.toISO()}
          />
        )}
      </Panel>
    </Page>
  );
}
