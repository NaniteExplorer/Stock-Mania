import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { todayInIST } from "@/core/time/today";
import { count, rupee, type Figure } from "@/core/format";
import { Kpi, KpiStrip, Masthead, Page as PageShell, Panel } from "@/components/ui/page-shell";
import { Banner } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { InstitutionMark } from "@/ui/provider-picker";
import { currentUserId, ensureSeeded, services } from "@/infra/container";
import AddCardForm from "./add-card-form";
import { resolveMinimumDue } from "@/app/card-minimum-due.usecases";
import { cardTotals } from "./card-totals";
import UtilisationGauge from "./utilisation-gauge";
import CardFace, { shortCardName } from "@/ui/cards/card-face";

export const metadata: Metadata = { title: "Cards" };

/**
 * Credit cards.
 *
 * "Amount due" is taken from the cycle that has most recently **closed**, not
 * from the running balance: the issuer has not billed what was spent yesterday,
 * and quoting today's debt as the amount due would tell the user to pay money
 * nobody has asked for. Today's debt is shown too, separately, because both are
 * real and they are different numbers.
 */
export default async function Page() {
  await connection();

  const userId = await currentUserId();
  await ensureSeeded(userId);

  const today = todayInIST();
  const result = await services().cards.list.execute({ userId, asOf: today });
  if (!result.ok) throw new Error(result.error.message);

  const cards = result.value.cards;
  const entered = await services().cards.minimumDues.load.execute({ userId, accountIds: cards.map((summary) => summary.card.id.value) });
  if (!entered.ok) throw new Error(entered.error.message);
  const minimumOf = (summary: (typeof cards)[number]) => resolveMinimumDue(summary.statement, summary.card.id.value, entered.value);
  const totals = cardTotals(cards);
  const links = await services().cards.benefits.links(userId, cards.map((summary) => summary.card.id.value));
  const productOf = (summary: (typeof cards)[number]) => {
    const id = links.get(summary.card.id.value);
    // A confirmed match first; otherwise a name-based guess, used for the face only.
    return (id ? services().cards.benefits.catalog.find(id) : null)
      ?? services().cards.benefits.catalog.suggest(summary.card.displayName, summary.card.account.institution ?? null);
  };

  return (
    <PageShell>
      <Masthead title="Credit cards" hero={cards.length > 0 ? totals.owed : undefined} />
      <p className="text-sm text-(--fg-secondary)">
        A card balance is money you owe, so it lowers your net worth.{" "}
        <Link href="/standing#credit-health" className="underline underline-offset-2 text-(--fg)">Credit health</Link>
      </p>

      {cards.length > 0 && (
        <KpiStrip>
          <Kpi label="Cards" value={count(cards.length)} detail="Open" />
          <Kpi
            label="Due soonest"
            value={totals.dueSoonest as Figure}
            detail={totals.overdue > 0 ? `${totals.overdue} ${totals.overdue === 1 ? "card is" : "cards are"} past a due date` : "Until a due date"}
          />
          <Kpi label="Billed last cycle" value={totals.billed} detail="Across every card" />
        </KpiStrip>
      )}

      {cards.length === 0 ? (
        <Banner title="No cards yet">
          <p>Add a card with its statement day, limit and finance rate. Statements are then rebuilt from your transactions — including for months before you started.</p>
        </Banner>
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          {cards.map((summary) => (
            <Panel
              key={summary.card.id.value}
              title={summary.card.displayName}
              description={`Statement ${summary.statement.cycle.label} · ${
                summary.settled
                  ? "Paid"
                  : summary.daysToDue < 0
                  ? `Overdue by ${Math.abs(summary.daysToDue)}d`
                  : `Due in ${summary.daysToDue}d`
              }`}
              actions={
                <Button asChild variant="ghost" size="sm">
                  <Link href={`/cards/${summary.card.id.value}`}>Open</Link>
                </Button>
              }
            >
              {(() => {
                const product = productOf(summary);
                return (
                  <div className="mb-4">
                    <CardFace
                      issuer={product?.issuerName ?? summary.card.account.institution ?? null}
                      name={product ? shortCardName(product.name, product.issuerName) : summary.card.displayName}
                      network={product?.network ?? null}
                      tier={product?.tier ?? null}
                      seed={summary.card.id.value}
                    />
                  </div>
                );
              })()}
              {summary.card.account.institution ? (
                <p className="mb-3 inline-flex items-center gap-2 text-sm text-(--fg-secondary)">
                  <InstitutionMark institution={summary.card.account.institution} />
                  {summary.card.account.institution}
                </p>
              ) : undefined}
              <KpiStrip>
                <Kpi label="Owed today" value={rupee(summary.owed)} />
                <Kpi
                  label="Billed last cycle"
                  value={rupee(summary.statement.totalDue)}
                  detail={(() => {
                    const minimum = minimumOf(summary);
                    return `minimum ${rupee(minimum.statement.minimumDue)} · ${minimum.entered ? "typed from statement" : "card rule"}${minimum.refused ? " (typed figure refused)" : ""}`;
                  })()}
                />
                <Kpi label="Available" value={rupee(summary.available)} />
              </KpiStrip>
              <div className="mt-3">
                <UtilisationGauge
                  percentText={summary.utilisation.toFixed(1)}
                  percentValue={summary.utilisation.toApproximateNumber()}
                />
              </div>
            </Panel>
          ))}
        </div>
      )}

      <Panel
        title="Add a card"
        description="The terms are what every figure is computed from: statement day and grace period generate the cycles, the finance rate prices a revolved balance, and the minimum-due rule is the issuer's."
      >
        <AddCardForm />
      </Panel>
    </PageShell>
  );
}
