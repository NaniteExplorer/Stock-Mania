"use client";

import { DatePicker } from "@/ui/date-picker";
import * as React from "react";
import { ReceiptText } from "lucide-react";
import type { CatalogInstrumentType } from "@/domain/instrument-catalog";
import type { InstrumentKind } from "@/domain/instruments";
import { kindLabel } from "@/domain/asset-groups";
import { PlatformSelect, type PlatformOption } from "../platform-select";
import { recordInvestmentEntryAction, type InvestmentEntryActionState } from "../catalog-actions";
import { addableReference } from "../entry-identity";
import InstrumentSearch, { type ConfirmedInstrument } from "./instrument-search";
import type { EntryLane } from "./entry-lane-nav";
import { estimateInvestmentCharges, formatChargeMinor } from "./investment-charge-estimate";
import { autocalc, touch, type EntryField } from "./entry-autocalc";
import { Input } from "../../../../components/ui/input";
import { Dropdown } from "../../../../components/ui/dropdown";
import { FormField as Field } from "../[instrumentId]/form-field";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { indiaToday } from "../amount-input";
import { useIdempotentAction } from "../use-idempotent-action";

import { useKeptForm } from "@/ui/use-kept-form";
export interface AccountOption {
  id: string;
  label: string;
}

const CATALOG_KIND: Readonly<Record<CatalogInstrumentType, InstrumentKind>> = {
  EQUITY: "LISTED_EQUITY",
  ETF: "ETF",
  MUTUAL_FUND: "MUTUAL_FUND",
  BOND: "BOND",
  GOVT_SECURITY: "GOVT_SECURITY",
  REIT: "REIT",
  DERIVATIVE: "FUTURE",
  OTHER: "LISTED_EQUITY",
};

const MANUAL_KINDS: readonly InstrumentKind[] = [
  "LISTED_EQUITY",
  "ETF",
  "INDEX_FUND",
  "MUTUAL_FUND",
  "LIQUID_FUND",
  "DEBT_FUND",
  "ELSS_FUND",
  "BOND",
  "GOVT_SECURITY",
  "SOVEREIGN_GOLD_BOND",
  "REIT",
  "CRYPTO",
];

/**
 * The listed and manual lanes.
 *
 * `lane` decides how identity is established, and nothing else. In `market` the
 * combobox is the only way in and a catalogue row carries the quote key; in
 * `manual` the search is gone and the identity fields stand on their own,
 * because a holding the catalogue cannot name should not have to fail a search
 * first to be recorded. Digital metals are neither — they have their own form,
 * since their quote key is a purity slug rather than anything searchable.
 */
export default function RecordInvestmentForm({
  lane = "market",
  accounts,
  platforms,
  defaultDate,
}: {
  lane?: Exclude<EntryLane, "metal">;
  accounts: readonly AccountOption[];
  platforms: readonly PlatformOption[];
  defaultDate: string;
}) {
  const [state, action, pending] = React.useActionState<InvestmentEntryActionState | null, FormData>(
    useIdempotentAction<InvestmentEntryActionState | null>(recordInvestmentEntryAction),
    null,
  );
  const actionKept = useKeptForm(action, state);
  const [selection, setSelection] = React.useState<ConfirmedInstrument | null>(
    lane === "manual" ? { candidate: null, query: "", mode: "MANUAL" } : null,
  );
  const [side, setSide] = React.useState<"BUY" | "SELL">("BUY");
  const [tradedOn, setTradedOn] = React.useState(defaultDate);
  const [quantity, setQuantity] = React.useState("");
  const [unitPrice, setUnitPrice] = React.useState("");
  const [brokerage, setBrokerage] = React.useState("");
  // 0051 (avg-buy-price-incl-excl-tax.md): one field per component so STT stays separable.
  const [stt, setStt] = React.useState("");
  const [stampDuty, setStampDuty] = React.useState("");
  const [gst, setGst] = React.useState("");
  const [exchangeTxn, setExchangeTxn] = React.useState("");
  const [sebiFee, setSebiFee] = React.useState("");
  const [otherCharges, setOtherCharges] = React.useState("");
  const [chargesFused, setChargesFused] = React.useState(false);
  const [fusedCharges, setFusedCharges] = React.useState("");
  const [taxCredit, setTaxCredit] = React.useState("");
  const [total, setTotal] = React.useState("");
  const [editOrder, setEditOrder] = React.useState<EntryField[]>([]);
  const [segment, setSegment] = React.useState<"EQ_DELIVERY" | "EQ_INTRADAY">("EQ_DELIVERY");
  const [platformName, setPlatformName] = React.useState("");
  const [manualExchange, setManualExchange] = React.useState("");
  const [manualKind, setManualKind] = React.useState<InstrumentKind>("LISTED_EQUITY");
  const [manualCurrency, setManualCurrency] = React.useState<"INR" | "USD">("INR");
  const errors = state?.fieldErrors ?? {};
  const selected = selection?.candidate ?? null;
  const identityMode = selection?.mode ?? "MANUAL";
  const selectedKind = selected ? CATALOG_KIND[selected.instrumentType] : manualKind;
  /*
   * The same predicate the combobox greys a row with and the server action
   * refuses on. Disabling submit is a courtesy, not the gate — `resolveIdentity`
   * throws on an unpriceable listing however the POST arrives.
   */
  const reference = selected ? addableReference(selected) : null;
  const addable = selection !== null && (reference === null || reference.ok);
  const currency = selected?.listing.currency === "USD" ? "USD" : selected?.listing.currency === "INR" ? "INR" : manualCurrency;
  const exchange = selected?.listing.exchange ?? manualExchange;
  /*
   * Four linked fields: buy total = units × price + charges; sell proceeds = units × price − charges. The field
   * not among the three most recently edited is derived and marked
   * "Calculated"; typing over it makes it the owner's. Arithmetic is
   * `deriveEntry`'s — this component only shows the result.
   */
  const componentCharges = chargesFused ? [] : [stt, stampDuty, gst, exchangeTxn, sebiFee, otherCharges];
  const calc = autocalc({ total, units: quantity, price: unitPrice, brokerage: chargesFused ? fusedCharges : brokerage, otherCharges: componentCharges, currency, side }, editOrder);
  const filled = calc?.value ?? null;
  const isCalculated = (field: EntryField) => calc !== null && calc.derived === field && filled !== null;
  const shown = (field: EntryField, typed: string) => (isCalculated(field) ? (filled ?? "") : typed);
  const setters: Record<EntryField, (value: string) => void> = {
    total: setTotal,
    units: setQuantity,
    price: setUnitPrice,
    charges: chargesFused ? setFusedCharges : setBrokerage,
  };
  /** Commits the current calculated value as typed, then records the edit. */
  const edit = (field: EntryField, value: string) => {
    if (calc && filled !== null && calc.derived !== field) setters[calc.derived](filled);
    setters[field](value);
    setEditOrder((order) => touch(order, field));
  };
  const effQuantity = shown("units", quantity);
  const effUnitPrice = shown("price", unitPrice);
  const effBrokerage = shown("charges", chargesFused ? fusedCharges : brokerage);
  /** Commits a derived brokerage, then sets one of the other components. */
  const editComponent = (set: (value: string) => void) => (event: React.ChangeEvent<HTMLInputElement>) => {
    edit("charges", effBrokerage);
    set(event.target.value);
  };
  const anyChargeTyped = [brokerage, stt, stampDuty, gst, exchangeTxn, sebiFee, otherCharges, fusedCharges].some((v) => v.trim() !== "") || isCalculated("charges");
  const calculatedHint = "Calculated from the other three. Type over it to make it yours.";
  const estimate = currency === "INR" ? estimateInvestmentCharges({
    kind: selectedKind,
    side,
    segment,
    exchange,
    platformName,
    tradedOn,
    quantity: effQuantity,
    unitPrice: effUnitPrice,
  }) : null;
  const preview = cashPreviewFromStrings({ side, quantity: effQuantity, unitPrice: effUnitPrice, brokerage: effBrokerage, otherCharges: componentCharges, currency });

  return (
    <form {...actionKept} className="space-y-6">
      <section aria-labelledby="instrument-identity-title" className="space-y-4">
        <h2 id="instrument-identity-title" className="text-base font-semibold text-(--fg)">Instrument identity</h2>
        {lane === "market" && <InstrumentSearch onConfirm={setSelection} />}

        <input type="hidden" name="identityMode" value={identityMode} />
        <input type="hidden" name="selectionConfirmed" value={selection ? "yes" : ""} />
        <input type="hidden" name="catalogQuery" value={selection?.query ?? ""} />
        <input type="hidden" name="catalogInstrumentId" value={selected?.catalogInstrumentId ?? ""} />
        <input type="hidden" name="listingId" value={selected?.listing.id ?? ""} />

        {selected ? (
          <div className="border border-(--gain)/30 bg-(--gain)/[0.05] p-4">
            <p className="text-sm font-medium text-(--fg)">{selected.listing.symbol}</p>
            <p className="mt-1 text-xs text-(--fg-secondary)">{selected.name}</p>
            <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-4">
              <div><dt className="text-(--fg-muted)">Exchange</dt><dd className="text-(--fg)">{selected.listing.exchange}</dd></div>
              <div><dt className="text-(--fg-muted)">Type</dt><dd className="text-(--fg)">{selected.instrumentType}</dd></div>
              <div><dt className="text-(--fg-muted)">Currency</dt><dd className="text-(--fg)">{selected.listing.currency}</dd></div>
              <div><dt className="text-(--fg-muted)">Provider</dt><dd className="text-(--fg)">{preferredProvider(selected.providerMappings)}</dd></div>
            </dl>
            {reference?.ok ? (
              <p className="mt-3 text-xs text-(--fg-muted)">
                Quote key <span className="tnum text-(--fg-secondary)">{reference.quoteRef}</span>
                {selected.firstTradeDate ? ` · priced from ${selected.firstTradeDate}` : ""}
              </p>
            ) : (
              <p className="mt-3 text-xs text-(--warn)" role="alert">{reference?.reason}</p>
            )}
          </div>
        ) : selection?.mode === "MANUAL" ? (
          <div className="space-y-4">
            <p className="border border-(--warn)/30 bg-(--warn)/[0.05] p-3 text-xs text-(--warn)">
              Manual entry is not live-priced. No quote key is stored for it, so its value stays whatever you record —
              use it for holdings the catalogue genuinely cannot identify. Digital gold, silver and
              platinum are live-priced and belong in their own lane above, not here.
            </p>
            <div className="grid gap-4 md:grid-cols-3">
            <Field name="symbol" label="Symbol" required error={errors.symbol?.[0]}>
              {(props) => <Input {...props} name="symbol"  maxLength={40} required />}
            </Field>
            <Field name="name" label="Name" required error={errors.name?.[0]}>
              {(props) => <Input {...props} name="name"  maxLength={160} required />}
            </Field>
            <Field name="kind" label="Investment type" required error={errors.kind?.[0]}>
              {(props) => (
                <Dropdown {...props} name="kind" value={manualKind} onChange={(event) => setManualKind(event.target.value as InstrumentKind)} options={[
                  ...MANUAL_KINDS.map((kind) => ({ value: kind, label: kindLabel(kind), })),
                ]} />
              )}
            </Field>
            <Field name="isin" label="ISIN" error={errors.isin?.[0]}>
              {(props) => <Input {...props} name="isin"  maxLength={12} placeholder="INE009A01021" />}
            </Field>
            <Field name="exchange" label="Exchange" error={errors.exchange?.[0]}>
              {(props) => <Input {...props} name="exchange"  maxLength={16} placeholder="NSE" value={manualExchange} onChange={(event) => setManualExchange(event.target.value)} />}
            </Field>
            <Field name="currency" label="Currency" required error={errors.currency?.[0]}>
              {(props) => (
                <Dropdown {...props} name="currency" value={manualCurrency} onChange={(event) => setManualCurrency(event.target.value as "INR" | "USD")} options={[
                  { value: "INR", label: "INR", },
                  { value: "USD", label: "USD", },
                ]} />
              )}
            </Field>
            </div>
          </div>
        ) : (
          <p className="border border-(--border)/70 p-3 text-sm text-(--fg-muted)">
            Confirm a catalogue result or choose manual entry.
          </p>
        )}

        {selected && (
          <>
            <input type="hidden" name="symbol" value={selected.listing.symbol} />
            <input type="hidden" name="name" value={selected.name} />
            <input type="hidden" name="kind" value={selectedKind} />
            <input type="hidden" name="isin" value={selected.isin ?? ""} />
            <input type="hidden" name="exchange" value={selected.listing.exchange} />
            <input type="hidden" name="currency" value={selected.listing.currency} />
          </>
        )}
      </section>

      <section aria-labelledby="trade-entry-title" className="grid gap-4 border-t border-(--border) pt-5 md:grid-cols-4">
        <div className="md:col-span-4 flex items-center gap-2">
          <ReceiptText className="size-4 text-(--fg-muted)" aria-hidden />
          <h2 id="trade-entry-title" className="text-base font-semibold text-(--fg)">Trade details</h2>
        </div>

        <Field name="side" label="Side" required error={errors.side?.[0]}>
          {(props) => (
            <Dropdown {...props} name="side" value={side} onChange={(event) => setSide(event.target.value as "BUY" | "SELL")} options={[
              { value: "BUY", label: "Buy", },
              { value: "SELL", label: "Sell", },
            ]} />
          )}
        </Field>
        <Field name="tradedOn" label="Trade date" required error={errors.tradedOn?.[0]}>
          {(props) => <DatePicker {...props} name="tradedOn" value={tradedOn} max={indiaToday()} onChange={(event) => setTradedOn(event.target.value)} required />}
        </Field>
        {(
          <Field name="totalInvested" label={`${side === "BUY" ? "Total invested" : "Total received"} (${currency})${isCalculated("total") ? " · Calculated" : ""}`} hint={isCalculated("total") ? calculatedHint : "Fill any three of total, quantity, price and charges — the fourth is calculated."} required>
            {(props) => <Input {...props} className="tnum" inputMode="decimal" value={shown("total", total)} onChange={(event) => edit("total", event.target.value)} data-calculated={isCalculated("total") || undefined} />}
          </Field>
        )}
        <Field name="quantity" label={isCalculated("units") ? "Quantity · Calculated" : "Quantity"} hint={isCalculated("units") ? calculatedHint : undefined} required error={errors.quantity?.[0]}>
          {(props) => <Input {...props} name="quantity" className="tnum" inputMode="decimal" value={effQuantity} onChange={(event) => edit("units", event.target.value)} data-calculated={isCalculated("units") || undefined} required />}
        </Field>
        <Field name="unitPrice" label={isCalculated("price") ? `Execution price per unit (${currency}) · Calculated` : `Execution price per unit (${currency})`} hint={isCalculated("price") ? calculatedHint : "Enter the price from the trade or contract note. Market quotes are never copied into this field."} required error={errors.unitPrice?.[0]}>
          {(props) => <Input {...props} name="unitPrice" className="tnum" inputMode="decimal" value={effUnitPrice} onChange={(event) => edit("price", event.target.value)} data-calculated={isCalculated("price") || undefined} required />}
        </Field>
        {calc?.warning && (
          <p className="md:col-span-4 text-xs text-(--warn)" role="alert">{calc.warning}</p>
        )}

        <Field name="settlementAccountId" label={side === "BUY" ? "Paid from" : "Proceeds to"} required error={errors.settlementAccountId?.[0]}>
          {(props) => (
            <Dropdown {...props} name="settlementAccountId" required defaultValue="" options={[
              ...accounts.map((account) => ({ value: account.id, label: account.label, })),
            ]} placeholder={"Choose an account"} />
          )}
        </Field>
        <PlatformSelect platforms={platforms} instrumentKind={selectedKind} error={errors.institutionId?.[0] ?? errors.newPlatformName?.[0]} onPlatformNameChange={setPlatformName} />

        {(selectedKind === "LISTED_EQUITY" || selectedKind === "ETF") && (
          <Field name="segment" label="Product" hint="Delivery and intraday have different STT, stamp and brokerage rules.">
            {(props) => (
              <Dropdown {...props} name="segment" value={segment} onChange={(event) => setSegment(event.target.value as typeof segment)} options={[
                { value: "EQ_DELIVERY", label: "Delivery", },
                { value: "EQ_INTRADAY", label: "Intraday", },
              ]} />
            )}
          </Field>
        )}

        <div className="md:col-span-4">
          <Checkbox
            name="chargesFused"
            value="yes"
            checked={chargesFused}
            onChange={(event) => setChargesFused(event.target.checked)}
            label="I don't have the charge breakdown"
            description="Saves one total. Kosh then cannot separate STT for tax, and says so."
          />
        </div>

        {chargesFused ? (
          <Field name="fusedCharges" label={isCalculated("charges") ? "Total charges · Calculated" : "Total charges"} hint="Everything the contract note charged, in one figure." error={errors.fusedCharges?.[0]}>
            {(props) => <Input {...props} name="fusedCharges" className="tnum" inputMode="decimal" placeholder="0.00" value={effBrokerage} onChange={(event) => edit("charges", event.target.value)} data-calculated={isCalculated("charges") || undefined} />}
          </Field>
        ) : (
          <>
            <Field name="brokerage" label={isCalculated("charges") ? "Brokerage · Calculated" : "Brokerage"} hint={isCalculated("charges") ? "Calculated as the charges the total leaves after units × price and the other charges. Type over it to make it yours." : undefined} error={errors.brokerage?.[0]}>
              {(props) => <Input {...props} name="brokerage" className="tnum" inputMode="decimal" placeholder="0.00" value={effBrokerage} onChange={(event) => edit("charges", event.target.value)} data-calculated={isCalculated("charges") || undefined} />}
            </Field>
            <Field name="stt" label="STT" hint="A real cost, but never deductible against the gain." error={errors.stt?.[0]}>
              {(props) => <Input {...props} name="stt" className="tnum" inputMode="decimal" placeholder="0.00" value={stt} onChange={editComponent(setStt)} />}
            </Field>
            <Field name="stampDuty" label="Stamp duty" error={errors.stampDuty?.[0]}>
              {(props) => <Input {...props} name="stampDuty" className="tnum" inputMode="decimal" placeholder="0.00" value={stampDuty} onChange={editComponent(setStampDuty)} />}
            </Field>
            <Field name="gst" label="GST" error={errors.gst?.[0]}>
              {(props) => <Input {...props} name="gst" className="tnum" inputMode="decimal" placeholder="0.00" value={gst} onChange={editComponent(setGst)} />}
            </Field>
            <details className="md:col-span-4 border border-(--border)/70 p-4">
              <summary className="cursor-pointer text-xs font-medium text-(--fg-muted)">Exchange &amp; SEBI fees, DP and other charges</summary>
              <div className="mt-3 grid gap-4 md:grid-cols-3">
                <Field name="exchangeTxn" label="Exchange transaction charge" error={errors.exchangeTxn?.[0]}>
                  {(props) => <Input {...props} name="exchangeTxn" className="tnum" inputMode="decimal" placeholder="0.00" value={exchangeTxn} onChange={editComponent(setExchangeTxn)} />}
                </Field>
                <Field name="sebiFee" label="SEBI turnover fee" error={errors.sebiFee?.[0]}>
                  {(props) => <Input {...props} name="sebiFee" className="tnum" inputMode="decimal" placeholder="0.00" value={sebiFee} onChange={editComponent(setSebiFee)} />}
                </Field>
                <Field name="otherCharges" label="DP / other charges" error={errors.otherCharges?.[0]}>
                  {(props) => <Input {...props} name="otherCharges" className="tnum" inputMode="decimal" placeholder="0.00" value={otherCharges} onChange={editComponent(setOtherCharges)} />}
                </Field>
              </div>
            </details>
            {!anyChargeTyped && (
              <div className="md:col-span-4">
                <Checkbox
                  name="noCharges"
                  value="yes"
                  label="No charges"
                  description="Tick to save an explicit zero. Left blank without it, Kosh asks rather than assume."
                  aria-invalid={Boolean(errors.noCharges?.[0])}
                />
                {errors.noCharges?.[0] && <p className="mt-1 text-xs text-(--loss)" role="alert">{errors.noCharges[0]}</p>}
              </div>
            )}
          </>
        )}

        <Field name="taxCredit" label="Tax credit (TCS/TDS)" hint="Claimable against your income tax. Not a cost, not in the total." error={errors.taxCredit?.[0]}>
          {(props) => <Input {...props} name="taxCredit" className="tnum" inputMode="decimal" placeholder="0.00" value={taxCredit} onChange={(event) => setTaxCredit(event.target.value)} />}
        </Field>
        <Field name="taxCreditKind" label="Credit kind" error={errors.taxCreditKind?.[0]}>
          {(props) => (
            <Dropdown {...props} name="taxCreditKind" defaultValue="" options={[
              { value: "", label: "None" },
              { value: "TCS_LRS", label: "TCS (LRS remittance)" },
              { value: "TDS", label: "TDS" },
            ]} />
          )}
        </Field>

        {estimate && (
          <div className="border border-(--border)/70 p-4 md:col-span-4" aria-live="polite">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-xs font-medium text-(--fg-muted)">Estimated purchase / sale costs</p>
                <p className="mt-1 text-xs text-(--fg-secondary)">{estimate.note}</p>
              </div>
              {estimate.supported && (
                <Button
                  type="button"
                  variant="outline" size="sm"
                  onClick={() => {
                    // Accepting the estimate is the user's act; each line lands in its own field.
                    const part = (keys: readonly string[]) =>
                      formatChargeMinor(estimate.lines.filter((item) => keys.includes(item.key)).reduce((sum, item) => sum + item.minor, 0n));
                    setChargesFused(false);
                    edit("charges", formatChargeMinor(estimate.brokerageMinor));
                    setStt(part(["stt"]));
                    setStampDuty(part(["stamp"]));
                    setGst(part(["gst"]));
                    setExchangeTxn(part(["exchange"]));
                    setSebiFee(part(["sebi"]));
                  }}
                >
                  Use estimate
                </Button>
              )}
            </div>
            {estimate.lines.length > 0 && (
              <dl className="mt-3 grid gap-2 text-xs sm:grid-cols-2 lg:grid-cols-3">
                {estimate.lines.map((item, index) => (
                  <div key={`${item.key}-${index}`} className="flex justify-between gap-3">
                    <dt className="text-(--fg-muted)">{item.label}</dt>
                    <dd className="tnum text-(--fg)">INR {formatChargeMinor(item.minor)}</dd>
                  </div>
                ))}
                <div className="flex justify-between gap-3 font-medium">
                  <dt className="text-(--fg-secondary)">Gross cash {side === "BUY" ? "debit" : "credit"}</dt>
                  <dd className="tnum text-(--fg)">INR {formatChargeMinor(estimate.grossCashMinor)}</dd>
                </div>
              </dl>
            )}
            <p className="mt-3 text-xs text-(--warn)">
              Estimate only. Editable fields above are the actual contract-note values saved. Capital-gains income tax is calculated separately on sale, never added here.
            </p>
          </div>
        )}

        {side === "SELL" && (
          <>
            <Field name="deductibleCharges" label="Deductible charges" hint="Leave blank: everything except STT is deducted. A single total with no breakdown is deducted in full and flagged." error={errors.deductibleCharges?.[0]}>
              {(props) => <Input {...props} name="deductibleCharges" className="tnum" inputMode="decimal" placeholder="0.00" />}
            </Field>
            <Field name="method" label="Lot method">
              {(props) => (
                <Dropdown {...props} name="method" defaultValue="FIFO" options={[
                  { value: "FIFO", label: "FIFO", },
                  { value: "LIFO", label: "LIFO", },
                  { value: "HIFO", label: "HIFO", },
                  { value: "AVERAGE_COST", label: "Average cost", },
                  { value: "SPECIFIC_ID", label: "Specific lots", },
                ]} />
              )}
            </Field>
          </>
        )}

        <div className="border border-(--border)/70 p-4 md:col-span-4">
          <p className="text-xs font-medium text-(--fg-muted)">Signed cash impact</p>
          <p className={preview.ok ? "tnum mt-1 text-2xl font-semibold text-(--fg)" : "mt-1 text-sm text-(--loss)"}>
            {preview.ok ? preview.display : preview.message}
          </p>
        </div>

        <div className="md:col-span-4 flex flex-wrap items-center gap-3">
          <Button type="submit" variant="default" disabled={pending || !addable || accounts.length === 0}>
            {pending ? "Recording..." : "Record investment"}
          </Button>
          {state && (
            <p className={state.ok ? "text-sm text-(--gain)" : "text-sm text-(--loss)"} role="status">
              {state.message}
            </p>
          )}
        </div>
      </section>
    </form>
  );
}

export function cashPreviewFromStrings(input: {
  side: "BUY" | "SELL";
  quantity: string;
  unitPrice: string;
  brokerage?: string;
  /** Legacy names, still summed. A tax credit is never part of the cash identity. */
  exchangeFees?: string;
  statutoryCharges?: string;
  /** 0051: every charge component besides brokerage. */
  otherCharges?: readonly string[];
  currency?: "INR" | "USD";
}): { ok: true; display: string } | { ok: false; message: string } {
  if (!/^\d+(\.\d{1,8})?$/.test(input.quantity) || !/^\d+(\.\d{1,2})?$/.test(input.unitPrice)) {
    return { ok: false, message: "Enter quantity and price." };
  }
  const quantity = scaled(input.quantity, 8);
  const price = scaled(input.unitPrice, 2);
  if (quantity <= 0n || price <= 0n) return { ok: false, message: "Quantity and price must be positive." };
  const consideration = divideHalfUp(quantity * price, 100_000_000n);
  const costs =
    rupees(input.brokerage) +
    rupees(input.exchangeFees) +
    rupees(input.statutoryCharges) +
    (input.otherCharges ?? []).reduce((sum, part) => sum + rupees(part), 0n);
  const signed = input.side === "BUY" ? -(consideration + costs) : consideration - costs;
  return { ok: true, display: `${input.currency ?? "INR"} ${formatMinor(signed)}` };
}

function preferredProvider(mappings: readonly { provider: string; tradingSymbol: string }[]): string {
  const zerodha = mappings.find((mapping) => mapping.provider === "ZERODHA");
  const mapping = zerodha ?? mappings[0];
  return mapping ? `${mapping.provider} ${mapping.tradingSymbol}` : "None";
}

function rupees(value: string | undefined): bigint {
  if (!value) return 0n;
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return 0n;
  return scaled(value, 2);
}

function scaled(value: string, decimals: number): bigint {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole + fraction.padEnd(decimals, "0"));
}

function divideHalfUp(numerator: bigint, denominator: bigint): bigint {
  const quotient = numerator / denominator;
  const remainder = numerator % denominator;
  return remainder * 2n >= denominator ? quotient + 1n : quotient;
}

function formatMinor(value: bigint): string {
  const sign = value < 0n ? "-" : "";
  const abs = value < 0n ? -value : value;
  return `${sign}${abs / 100n}.${(abs % 100n).toString().padStart(2, "0")}`;
}
