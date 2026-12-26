"use client";

import { DatePicker } from "@/ui/date-picker";
import * as React from "react";
import {
  applyBonusAction,
  applySplitAction,
  recordBuyAction,
  recordDividendAction,
  recordSellAction,
  type InvestingActionState,
} from "../actions";
import { Input } from "../../../../components/ui/input";
import { Dropdown } from "../../../../components/ui/dropdown";
import { FormField as Field } from "./form-field";
import { Button } from "@/components/ui/button";
import { indiaToday } from "../amount-input";
import { useIdempotentAction } from "../use-idempotent-action";

import { useKeptForm } from "@/ui/use-kept-form";
export interface AccountOption {
  id: string;
  label: string;
}

/**
 * Buy, sell, and apply a split.
 *
 * The sell form asks for **charges and deductible charges separately**, which
 * looks like a nuisance and is the whole point: STT is a real cost that is never
 * deductible against a capital gain, so one combined field would make deducting it
 * the path of least resistance and overstate the deduction on every equity sale.
 */
export default function TradeForms({
  instrumentId,
  accounts,
  defaultDate,
  heldUnits,
}: {
  instrumentId: string;
  accounts: readonly AccountOption[];
  defaultDate: string;
  heldUnits: string;
}) {
  const [buyState, buyAction, buying] = React.useActionState<InvestingActionState | null, FormData>(
    useIdempotentAction<InvestingActionState | null>(recordBuyAction),
    null,
  );
  const buyActionKept = useKeptForm(buyAction, buyState);
  const [sellState, sellAction, selling] = React.useActionState<InvestingActionState | null, FormData>(
    useIdempotentAction<InvestingActionState | null>(recordSellAction),
    null,
  );
  const sellActionKept = useKeptForm(sellAction, sellState);
  // F6: nothing can be traded after today, India date.
  const today = indiaToday();
  const buyErrors = buyState?.fieldErrors ?? {};
  const sellErrors = sellState?.fieldErrors ?? {};
  const [splitState, splitAction, splitting] = React.useActionState<InvestingActionState | null, FormData>(
    applySplitAction,
    null,
  );
  const splitActionKept = useKeptForm(splitAction, splitState);

  const accountField = (name: string, label: string, error?: string) => (
    <Field name={name} label={label} required error={error}>
      {(props) => (
        <Dropdown
          {...props}
          name="accountId"
          required
          defaultValue=""
          placeholder="Choose an account"
          options={accounts.map((account) => ({ value: account.id, label: account.label }))}
        />
      )}
    </Field>
  );

  return (
    <div className="space-y-6">
      <form {...buyActionKept} className="grid gap-4 md:grid-cols-5">
        <input type="hidden" name="instrumentId" value={instrumentId} />
        {accountField("buyAccount", "Paid from", buyErrors.accountId?.[0])}

        <Field name="buyQuantity" label="Units" required error={buyErrors.quantity?.[0]}>
          {(props) => <Input {...props} name="quantity" className="tnum" inputMode="decimal" required />}
        </Field>

        <Field name="buyPrice" label="Price per unit" required error={buyErrors.pricePerUnit?.[0]}>
          {(props) => <Input {...props} name="pricePerUnit" className="tnum" inputMode="decimal" required />}
        </Field>

        <Field name="buyDate" label="Traded on" required error={buyErrors.tradedOn?.[0]}>
          {(props) => (
            <DatePicker {...props} name="tradedOn" defaultValue={defaultDate} max={today} required />
          )}
        </Field>

        <Field name="buyCharges" label="Charges" hint="Capitalised into the basis." error={buyErrors.charges?.[0]}>
          {(props) => <Input {...props} name="charges" className="tnum" inputMode="decimal" placeholder="0.00" />}
        </Field>

        <div className="md:col-span-5 flex flex-wrap items-center gap-3">
          <Button type="submit" variant="default" disabled={buying || accounts.length === 0}>
            {buying ? "Recording…" : "Record buy"}
          </Button>
          {buyState && (
            <p className={buyState.ok ? "text-sm text-(--gain)" : "text-sm text-(--loss)"} role="status">
              {buyState.message}
            </p>
          )}
        </div>
      </form>

      <form {...sellActionKept} className="grid gap-4 border-t border-(--border) pt-5 md:grid-cols-6">
        <input type="hidden" name="instrumentId" value={instrumentId} />
        {accountField("sellAccount", "Proceeds to", sellErrors.accountId?.[0])}

        <Field name="sellQuantity" label="Units" required hint={`${heldUnits} held`} error={sellErrors.quantity?.[0]}>
          {(props) => <Input {...props} name="quantity" className="tnum" inputMode="decimal" required />}
        </Field>

        <Field name="sellPrice" label="Price per unit" required error={sellErrors.pricePerUnit?.[0]}>
          {(props) => <Input {...props} name="pricePerUnit" className="tnum" inputMode="decimal" required />}
        </Field>

        <Field name="sellDate" label="Traded on" required error={sellErrors.tradedOn?.[0]}>
          {(props) => (
            <DatePicker {...props} name="tradedOn" defaultValue={defaultDate} max={today} required />
          )}
        </Field>

        <Field name="sellCharges" label="Charges" hint="Everything the broker took." error={sellErrors.charges?.[0]}>
          {(props) => <Input {...props} name="charges" className="tnum" inputMode="decimal" placeholder="0.00" />}
        </Field>

        <Field
          name="deductibleCharges"
          label="Of which deductible"
          hint="STT never is."
          error={sellErrors.deductibleCharges?.[0]}
        >
          {(props) => (
            <Input {...props} name="deductibleCharges" className="tnum" inputMode="decimal" placeholder="0.00" />
          )}
        </Field>

        <Field name="method" label="Lot method" hint="Overrides the default for this sale.">
          {(props) => (
            <Dropdown {...props} name="method" defaultValue="FIFO" options={[
              { value: "FIFO", label: "FIFO — the statutory default", },
              { value: "LIFO", label: "LIFO", },
              { value: "HIFO", label: "HIFO — least gain", },
              { value: "AVERAGE_COST", label: "Average cost", },
              { value: "SPECIFIC_ID", label: "Specific lots", },
            ]} />
          )}
        </Field>

        <div className="md:col-span-6 flex flex-wrap items-center gap-3">
          <Button type="submit" variant="outline" disabled={selling || accounts.length === 0}>
            {selling ? "Recording…" : "Record sell"}
          </Button>
          {sellState && (
            <p className={sellState.ok ? "text-sm text-(--gain)" : "text-sm text-(--loss)"} role="status">
              {sellState.message}
            </p>
          )}
        </div>
      </form>

      <form {...splitActionKept} className="grid gap-4 border-t border-(--border) pt-5 md:grid-cols-4">
        <input type="hidden" name="instrumentId" value={instrumentId} />

        <Field name="from" label="Split from" hint="1, for a 1:5 split.">
          {(props) => <Input {...props} name="from" className="tnum" inputMode="decimal" defaultValue="1" />}
        </Field>

        <Field name="to" label="Split to" hint="5, for a 1:5 split.">
          {(props) => <Input {...props} name="to" className="tnum" inputMode="decimal" defaultValue="5" />}
        </Field>

        <Field name="exDate" label="Ex-date" hint="The date it takes effect, not the announcement.">
          {(props) => <DatePicker {...props} name="exDate" defaultValue={defaultDate} />}
        </Field>

        <div className="flex items-end">
          <Button type="submit" variant="outline" disabled={splitting}>
            {splitting ? "Applying…" : "Apply split"}
          </Button>
        </div>

        {splitState && (
          <p
            className={splitState.ok ? "md:col-span-4 text-sm text-(--gain)" : "md:col-span-4 text-sm text-(--loss)"}
            role="status"
          >
            {splitState.message}
          </p>
        )}
      </form>
    </div>
  );
}

/** The split form on its own: buys and sells now live on the record route. */
export function SplitForm({ instrumentId, defaultDate }: { instrumentId: string; defaultDate: string }) {
  const [state, action, pending] = React.useActionState<InvestingActionState | null, FormData>(applySplitAction, null);
  const actionKept = useKeptForm(action, state);
  return (
    <form {...actionKept} className="grid gap-4 md:grid-cols-4">
      <input type="hidden" name="instrumentId" value={instrumentId} />
      <Field name="from" label="Split from" hint="1, for a 1:5 split.">
        {(props) => <Input {...props} name="from" className="tnum" inputMode="decimal" defaultValue="1" />}
      </Field>
      <Field name="to" label="Split to" hint="5, for a 1:5 split.">
        {(props) => <Input {...props} name="to" className="tnum" inputMode="decimal" defaultValue="5" />}
      </Field>
      <Field name="exDate" label="Ex-date" hint="The date it takes effect, not the announcement.">
        {(props) => <DatePicker {...props} name="exDate" defaultValue={defaultDate} />}
      </Field>
      <div className="flex items-end">
        <Button type="submit" variant="outline" loading={pending}>Apply split</Button>
      </div>
      {state && (
        <p className={state.ok ? "md:col-span-4 text-sm text-(--gain)" : "md:col-span-4 text-sm text-(--loss)"} role="status">
          {state.message}
        </p>
      )}
    </form>
  );
}

function ActionStatus({ state }: { state: InvestingActionState | null }) {
  if (!state) return null;
  return (
    <p className={state.ok ? "md:col-span-4 text-sm text-(--gain)" : "md:col-span-4 text-sm text-(--loss)"} role="status">
      {state.message}
    </p>
  );
}

/** A bonus issue: whole free shares at nil cost, acquired on the ex-date. */
export function BonusForm({ instrumentId, defaultDate }: { instrumentId: string; defaultDate: string }) {
  const [state, action, pending] = React.useActionState<InvestingActionState | null, FormData>(applyBonusAction, null);
  const actionKept = useKeptForm(action, state);
  const errors = state?.fieldErrors ?? {};
  return (
    <form {...actionKept} className="grid gap-4 md:grid-cols-4">
      <input type="hidden" name="instrumentId" value={instrumentId} />
      <Field name="received" label="Free shares" hint="1, for a 1:3 bonus." error={errors.received?.[0]}>
        {(props) => <Input {...props} name="received" className="tnum" inputMode="decimal" defaultValue="1" />}
      </Field>
      <Field name="held" label="For every shares held" hint="3, for a 1:3 bonus." error={errors.held?.[0]}>
        {(props) => <Input {...props} name="held" className="tnum" inputMode="decimal" defaultValue="1" />}
      </Field>
      <Field name="bonusExDate" label="Ex-date" hint="Fractions are paid as cash, not shares." error={errors.exDate?.[0]}>
        {(props) => <DatePicker {...props} name="exDate" defaultValue={defaultDate} max={indiaToday()} />}
      </Field>
      <div className="flex items-end">
        <Button type="submit" variant="outline" loading={pending}>Apply bonus</Button>
      </div>
      <ActionStatus state={state} />
    </form>
  );
}

/** A cash dividend, posted to the ledger as income. */
export function DividendForm({
  instrumentId,
  defaultDate,
  accounts,
}: {
  instrumentId: string;
  defaultDate: string;
  accounts: readonly AccountOption[];
}) {
  const [state, action, pending] = React.useActionState<InvestingActionState | null, FormData>(recordDividendAction, null);
  const actionKept = useKeptForm(action, state);
  const errors = state?.fieldErrors ?? {};
  return (
    <form {...actionKept} className="grid gap-4 md:grid-cols-5">
      <input type="hidden" name="instrumentId" value={instrumentId} />
      <Field name="dividendAccount" label="Paid into" required error={errors.accountId?.[0]}>
        {(props) => (
          <Dropdown
            {...props}
            name="accountId"
            required
            defaultValue=""
            placeholder="Choose an account"
            options={accounts.map((account) => ({ value: account.id, label: account.label }))}
          />
        )}
      </Field>
      <Field name="perUnit" label="Per unit" required error={errors.perUnit?.[0]}>
        {(props) => <Input {...props} name="perUnit" className="tnum" inputMode="decimal" required />}
      </Field>
      <Field name="tds" label="TDS withheld" hint="Leave blank if none." error={errors.tds?.[0]}>
        {(props) => <Input {...props} name="tds" className="tnum" inputMode="decimal" />}
      </Field>
      <Field name="dividendExDate" label="Ex-date" error={errors.exDate?.[0]}>
        {(props) => <DatePicker {...props} name="exDate" defaultValue={defaultDate} max={indiaToday()} />}
      </Field>
      <div className="flex items-end">
        <Button type="submit" variant="outline" loading={pending}>Record dividend</Button>
      </div>
      <ActionStatus state={state} />
    </form>
  );
}
