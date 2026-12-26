import { rupee, unknown, type Figure, type FigureValue } from "@/core/format";
import { Money } from "@/core/money";
import { Kpi, KpiStrip, Panel } from "@/components/ui/page-shell";
import { FormModal } from "@/components/ui/form-modal";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import type { CardBenefitsView } from "@/app/card-benefits.usecases";
import type { LoungeState, LoungeStatus } from "@/domain/card-catalog";
import { LinkProductForm, LogVisitForm, RemoveVisitButton } from "./benefit-forms";

const STATE: Record<LoungeState, { tone: StatusTone; label: string }> = {
  AVAILABLE: { tone: "gain", label: "Available" },
  SPEND_SHORT: { tone: "warning", label: "Locked" },
  USED_UP: { tone: "neutral", label: "Used up" },
  UNKNOWN: { tone: "info", label: "Can't tell" },
};

const missing = unknown("Not in the catalog");
/** Text figures (counts, rates) go through the same Figure slot as money. */
const fig = (text: string): Figure => text as Figure;
const inr = (value: number | null): FigureValue => (value === null ? missing : rupee(Money.fromRupees(value)));
/** Money inside a sentence: the formatted text, or a dash. */
const inrText = (value: number | null): string => (value === null ? "—" : String(rupee(Money.fromRupees(value))));
const visitsText = (s: LoungeStatus): FigureValue =>
  s.visitsAllowed === null ? missing : fig( s.visitsAllowed === "unlimited" ? `${s.visitsUsed} used · unlimited` : `${s.visitsUsed} of ${s.visitsAllowed}`);

/**
 * Benefits of a matched card: lounge status from ledger spends and logged visits, then
 * the fee, reward and other terms as the catalog states them, with source and age.
 */
export default function BenefitsPanel({
  cardAccountId,
  view,
  linkedId,
  suggestedId,
  choices,
  today,
}: {
  cardAccountId: string;
  view: CardBenefitsView;
  linkedId: string | null;
  suggestedId: string | null;
  choices: readonly { id: string; label: string; issuer: string }[];
  today: string;
}) {
  const product = view.product;
  return (
    <>
      <Panel
        title="Card benefits"
        info="Matching this card to the catalog shows its lounge access, fees and rewards. You still set the limit and statement terms yourself."
        actions={
          <FormModal label={linkedId ? "Change card" : "Match card"} title="Which card is this?">
            <LinkProductForm cardAccountId={cardAccountId} current={linkedId} suggested={suggestedId} choices={choices} />
          </FormModal>
        }
      >
        <p className="text-sm text-(--fg-secondary)">{choices.find((choice) => choice.id === linkedId)?.label ?? "Not matched to a card yet."}</p>
      </Panel>

      {product && (
        <>
          <Panel
            title="Lounge access"
            description="Approximate: visits are only what you log, and spend gates ignore bank exclusions (fuel, rent, wallet loads)."
          >
            {product.lounges.length === 0 ? (
              <p className="text-sm text-(--fg-secondary)">The catalog lists no complimentary lounge access on this card.</p>
            ) : (
              <div className="space-y-5">
                {view.lounges.map((status) => (
                  <section key={status.term.scope} aria-label={`${status.term.scope} lounge`} className="space-y-2">
                    <div className="flex flex-wrap items-center gap-3">
                      <h3 className="text-sm font-semibold capitalize">{status.term.scope}</h3>
                      <StatusBadge tone={STATE[status.state].tone}>{STATE[status.state].label}</StatusBadge>
                      {status.term.via.length > 0 && <span className="text-xs text-(--fg-muted)">via {status.term.via.join(", ")}</span>}
                    </div>
                    <KpiStrip>
                      <Kpi label={status.period ? `Visits · ${status.period.label}` : "Visits"} value={visitsText(status)} detail={status.calendarYearAssumed ? "Counted by calendar year; your card year may differ" : undefined} />
                      {status.threshold && (
                        <Kpi
                          label={status.spendWindow ? `Spent · ${status.spendWindow.label}` : "Spend gate"}
                          value={status.spent ? rupee(status.spent) : missing}
                          detail={`Gate ${rupee(status.threshold)}${status.shortBy ? ` · short by ${rupee(status.shortBy)}` : ""}`}
                        />
                      )}
                    </KpiStrip>
                    <p className="text-sm text-(--fg-secondary)">{status.reason}</p>
                    {status.term.notes && <p className="text-xs text-(--fg-muted)">Card terms: {status.term.notes}</p>}
                  </section>
                ))}
                <FormModal label="Log a visit" add title="Log a lounge visit">
                  <LogVisitForm cardAccountId={cardAccountId} scopes={product.lounges.map((l) => l.scope)} today={today} />
                </FormModal>
                {view.uses.length > 0 && (
                  <ul className="divide-y divide-(--border-control) text-sm" aria-label="Logged visits">
                    {view.uses.map((use) => {
                      const label = `${use.quantity} ${use.benefitKey === "lounge:domestic" ? "domestic" : "international"} visit${use.quantity === 1 ? "" : "s"} on ${use.usedOn.toString()}`;
                      return (
                        <li key={use.id} className="flex flex-wrap items-center justify-between gap-3 py-2">
                          <span>{label}{use.note ? <span className="text-(--fg-muted)"> · {use.note}</span> : null}</span>
                          <RemoveVisitButton cardAccountId={cardAccountId} useId={use.id} label={label} />
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            )}
          </Panel>

          <Panel title="Fees and rewards" description="As the catalog states them. Confirm anything that matters with your bank.">
            <KpiStrip>
              <Kpi label="Annual fee" value={inr(product.fees?.annualInr ?? null)} detail={product.fees?.waiver?.spendInr ? `Waived on ${inrText(product.fees.waiver.spendInr)} ${product.fees.waiver.cycle ?? ""} spend` : product.fees?.waiver?.text ?? undefined} />
              <Kpi label="Forex markup" value={product.fees?.forexMarkupPct != null ? fig(`${product.fees.forexMarkupPct}%`) : missing} />
              <Kpi
                label="Rewards"
                value={product.rewards?.baseRate != null && product.rewards.perInr ? fig(`${product.rewards.baseRate} per ${inrText(product.rewards.perInr)}`) : missing}
                detail={product.rewards?.currencyName ?? undefined}
              />
              {product.fuel?.pct != null && <Kpi label="Fuel surcharge" value={fig(`${product.fuel.pct}% waived`)} detail={product.fuel.capPerCycleInr ? `Up to ${inrText(product.fuel.capPerCycleInr)} ${product.fuel.cycle ?? ""}` : undefined} />}
            </KpiStrip>
            {(product.milestones.length > 0 || product.other.length > 0) && (
              <ul className="mt-4 space-y-2 text-sm">
                {product.milestones.map((m, i) => (
                  <li key={`m${i}`}><span className="font-medium">Milestone{m.spendInr ? ` · ${inrText(m.spendInr)} ${m.cycle ?? ""}` : ""}:</span> <span className="text-(--fg-secondary)">{m.benefit}</span></li>
                ))}
                {product.other.map((o, i) => (
                  <li key={`o${i}`}><span className="font-medium">{o.name}:</span> <span className="text-(--fg-secondary)">{o.description}</span></li>
                ))}
              </ul>
            )}
            <p className={view.stale ? "mt-4 text-xs text-(--warn)" : "mt-4 text-xs text-(--fg-muted)"}>
              {`Terms from the open credit_cards_india dataset (MIT)${product.source.retrievedOn ? `, checked ${product.source.retrievedOn}` : ""}`}
              {view.sourceAgeDays !== null && ` (${view.sourceAgeDays} days ago)`}
              {view.stale && " — older than 90 days, so re-check with the bank"}
              {". "}
              {product.source.url && (
                <a href={product.source.url} target="_blank" rel="noopener noreferrer nofollow" className="underline">Bank&apos;s page</a>
              )}
              {` · Kosh is not affiliated with ${product.issuerName}.`}
            </p>
          </Panel>
        </>
      )}
    </>
  );
}
