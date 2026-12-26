"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Currency, Money } from "@/core/money";
import { Quantity } from "@/core/numeric";
import { DatePicker } from "@/ui/date-picker";
import { formatMoney } from "@/ui/format";
import { Input } from "@/components/ui/input";
import { Dropdown } from "@/components/ui/dropdown";
import { Button } from "@/components/ui/button";
import { Banner } from "@/components/ui/banner";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  recordBuyAction,
  recordMetalHoldingAction,
  recordSellAction,
  type InvestingActionState,
} from "../../actions";
import { FormField as Field } from "../form-field";
import { indiaToday } from "../../amount-input";
import { useIdempotentAction } from "../../use-idempotent-action";

import { useKeptForm } from "@/ui/use-kept-form";
export interface RecordAccount {
  id: string;
  label: string;
}

type Side = "BUY" | "SELL";
type Intent = "save" | "again";
type RecordState = (InvestingActionState & { intent: Intent; side: Side }) | null;

const OPENING = "OPENING";

/** Parses user input without throwing; the server re-validates everything. */
function tryQuantity(text: string): Quantity | null {
  try {
    return text.trim() ? Quantity.fromString(text.trim()) : null;
  } catch {
    return null;
  }
}
function tryMoney(text: string, currency: Currency): Money | null {
  try {
    return text.trim() ? Money.fromRupees(text.trim(), currency) : null;
  } catch {
    return null;
  }
}

/**
 * One focused form for adding a transaction to a holding that already exists.
 *
 * It owns no financial logic: every save goes through the same server action the
 * holding page has always used (metal purchase, market buy, sell). The preview is
 * display-only and uses the core Money/Quantity types, never floats.
 *
 * Every field is controlled, so "Save & add another" can clear just the quantity
 * and amount while the date, account and charges carry over to the next entry.
 */
export default function RecordTransactionForm({
  instrumentId,
  isMetal,
  currency,
  heldQuantity,
  heldCost,
  accounts,
  defaultAccountId,
  defaultCharges,
  defaultDate,
  holdingHref,
}: {
  instrumentId: string;
  isMetal: boolean;
  currency: string;
  heldQuantity: string;
  heldCost: string;
  accounts: readonly RecordAccount[];
  defaultAccountId: string;
  defaultCharges: string;
  defaultDate: string;
  holdingHref: string;
}) {
  const router = useRouter();
  const money = Currency.of(currency);
  const unit = isMetal ? "g" : "units";

  const [side, setSide] = React.useState<Side>("BUY");
  const [date, setDate] = React.useState(defaultDate);
  const [quantity, setQuantity] = React.useState("");
  const [amount, setAmount] = React.useState("");
  const [account, setAccount] = React.useState(defaultAccountId);
  const [charges, setCharges] = React.useState(defaultCharges);
  const [deductible, setDeductible] = React.useState("");
  const [method, setMethod] = React.useState("FIFO");
  const quantityRef = React.useRef<HTMLInputElement>(null);

  const submit = useIdempotentAction<RecordState>(async (_previous, formData) => {
    const intent: Intent = formData.get("intent") === "again" ? "again" : "save";
    const chosen: Side = formData.get("side") === "SELL" ? "SELL" : "BUY";
    const run = chosen === "SELL" ? recordSellAction : isMetal ? recordMetalHoldingAction : recordBuyAction;
    const result = await run(null, formData);
    if (result.ok && intent === "save") router.push(holdingHref);
    if (result.ok && intent === "again") {
      // Keep date, account and charges for the next monthly entry; clear the rest.
      setQuantity("");
      setAmount("");
      quantityRef.current?.focus();
    }
    return { ...result, intent, side: chosen };
  });
  const [state, action, pending] = React.useActionState<RecordState, FormData>(submit, null);
  const actionKept = useKeptForm(action, state);
  // F6: no trade after today, India date.
  const today = indiaToday();


  const errors = state?.fieldErrors ?? {};
  const isBuy = side === "BUY";
  const metalBuy = isMetal && isBuy;
  const accountOptions = [
    ...accounts.map((option) => ({ value: option.id, label: option.label })),
    ...(metalBuy ? [{ value: OPENING, label: "Already owned — no payment to record" }] : []),
  ];
  // The "already owned" choice only exists for a metal purchase; a sale needs a real account.
  const effectiveAccount = !metalBuy && account === OPENING ? "" : account;

  /* ---- display-only preview ---- */
  const held = tryQuantity(heldQuantity) ?? Quantity.ZERO;
  const cost = tryMoney(heldCost, money) ?? Money.zero(money);
  const qty = tryQuantity(quantity);
  const enteredAmount = tryMoney(amount, money);
  const enteredCharges = tryMoney(charges, money) ?? Money.zero(money);
  const tradeValue = qty && enteredAmount
    ? metalBuy
      ? enteredAmount
      : qty.valueAt(enteredAmount, "HALF_EVEN").plus(isBuy ? enteredCharges : Money.zero(money))
    : null;
  const newQuantity = qty ? (isBuy ? held.plus(qty) : held.minus(qty)) : null;
  const newAverage = isBuy && qty && tradeValue && newQuantity?.isPositive
    ? newQuantity.perUnit(cost.plus(tradeValue), "HALF_EVEN")
    : null;
  const oversold = !isBuy && newQuantity?.isNegative === true;

  const amountName = metalBuy ? "invested" : "pricePerUnit";
  const amountLabel = metalBuy ? "Amount paid" : isMetal ? "Rate per gram" : "Price per unit";
  const amountHint = metalBuy ? "All-in, GST included." : undefined;

  return (
    <form {...actionKept} className="grid gap-6">
      <input type="hidden" name="instrumentId" value={instrumentId} />
      <input type="hidden" name="side" value={side} />
      {/* The two server actions name these differently; send both. */}
      <input type="hidden" name={metalBuy ? "recordedOn" : "tradedOn"} value={date} />
      <input type="hidden" name={metalBuy ? "fundingAccountId" : "accountId"} value={effectiveAccount} />
      {metalBuy && <input type="hidden" name="grams" value={quantity} />}
      {!metalBuy && <input type="hidden" name="quantity" value={quantity} />}

      <SegmentedControl
        aria-label="Transaction type"
        value={side}
        onValueChange={(value) => setSide(value === "SELL" ? "SELL" : "BUY")}
        options={[
          { value: "BUY", label: "Buy" },
          { value: "SELL", label: "Sell", disabled: !held.isPositive },
        ]}
      />

      <div className="grid gap-4 md:grid-cols-3">
        <Field name="record-date" label={isBuy ? "Bought on" : "Sold on"} required error={(errors.recordedOn ?? errors.tradedOn)?.[0]}>
          {(props) => <DatePicker {...props} value={date} max={today} onChange={(event) => setDate(event.target.value)} required />}
        </Field>
        <Field
          name="record-quantity"
          label={isMetal ? "Grams" : "Units"}
          required
          hint={isBuy ? undefined : `${heldQuantity} ${unit} held`}
          error={(errors.grams ?? errors.quantity)?.[0]}
        >
          {(props) => (
            <Input
              {...props}
              ref={quantityRef}
              className="tnum"
              inputMode="decimal"
              placeholder={isMetal ? "e.g. 0.5000" : "e.g. 10"}
              value={quantity}
              onChange={(event) => setQuantity(event.target.value)}
              required
            />
          )}
        </Field>
        <Field name="record-amount" label={amountLabel} required hint={amountHint} error={(errors.invested ?? errors.pricePerUnit)?.[0]}>
          {(props) => (
            <Input
              {...props}
              name={amountName}
              className="tnum"
              inputMode="decimal"
              placeholder="0.00"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              required
            />
          )}
        </Field>
      </div>

      <Field name="record-account" label={isBuy ? "Paid from" : "Proceeds to"} required error={(errors.fundingAccountId ?? errors.accountId)?.[0]}>
        {(props) => (
          <Dropdown
            {...props}
            value={effectiveAccount}
            onValueChange={setAccount}
            placeholder="Choose an account"
            options={accountOptions}
          />
        )}
      </Field>

      <details className="border border-(--border) bg-(--bg-subtle) px-4 py-3">
        <summary className="cursor-pointer text-xs font-semibold uppercase tracking-[0.12em] text-(--fg-secondary)">
          Charges{enteredCharges.isPositive ? ` · ${formatMoney(enteredCharges)}` : ""}
        </summary>
        <div className="mt-4 grid gap-4 md:grid-cols-3">
          <Field
            name="record-charges"
            label={metalBuy ? "Of which GST and fees" : "Charges"}
            hint={defaultCharges ? "Carried over from your last entry." : metalBuy ? "Taken out of the amount paid, not added." : "Brokerage, fees and taxes."}
            error={errors.charges?.[0]}
          >
            {(props) => (
              <Input {...props} name="charges" className="tnum" inputMode="decimal" placeholder="0.00" value={charges} onChange={(event) => setCharges(event.target.value)} />
            )}
          </Field>
          {!isBuy && (
            <Field name="record-deductible" label="Of which deductible" hint="STT never is." error={errors.deductibleCharges?.[0]}>
              {(props) => (
                <Input {...props} name="deductibleCharges" className="tnum" inputMode="decimal" placeholder="0.00" value={deductible} onChange={(event) => setDeductible(event.target.value)} />
              )}
            </Field>
          )}
          {!isBuy && (
            <Field name="record-method" label="Lot method">
              {(props) => (
                <Dropdown
                  {...props}
                  name="method"
                  value={method}
                  onValueChange={setMethod}
                  options={[
                    { value: "FIFO", label: "FIFO — the statutory default" },
                    { value: "LIFO", label: "LIFO" },
                    { value: "HIFO", label: "HIFO — least gain" },
                    { value: "AVERAGE_COST", label: "Average cost" },
                    { value: "SPECIFIC_ID", label: "Specific lots" },
                  ]}
                />
              )}
            </Field>
          )}
        </div>
      </details>

      <section aria-label="Preview" aria-live="polite" className="grid gap-4 border border-(--border) px-4 py-4 sm:grid-cols-3">
        <PreviewFigure label={isBuy ? "Total cost" : "Sale value"} value={tradeValue ? formatMoney(tradeValue) : "—"} />
        <PreviewFigure label="New holding" value={newQuantity ? `${newQuantity.toDecimalString()} ${unit}` : `${heldQuantity} ${unit}`} />
        <PreviewFigure
          label={isMetal ? "New average / gram" : "New average / unit"}
          value={newAverage ? formatMoney(newAverage) : isBuy ? "—" : "Set by lot method"}
        />
      </section>

      {oversold && (
        <Banner tone="warning" title="More than you hold">
          You hold {heldQuantity} {unit}. A sale cannot exceed the open position.
        </Banner>
      )}
      {state && (
        <Banner tone={state.ok ? "success" : "error"} role={state.ok ? "status" : "alert"} title={state.ok ? "Recorded" : "Not recorded"}>
          {state.message}
        </Banner>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" name="intent" value="save" loading={pending} disabled={oversold || accounts.length === 0 && !metalBuy}>
          {isBuy ? "Save buy" : "Save sell"}
        </Button>
        <Button type="submit" name="intent" value="again" variant="outline" disabled={pending || oversold || accounts.length === 0 && !metalBuy}>
          Save &amp; add another
        </Button>
      </div>
    </form>
  );
}

function PreviewFigure({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-(--fg-muted)">{label}</p>
      <p className="tnum mt-1 text-lg font-semibold text-(--fg)">{value}</p>
    </div>
  );
}
