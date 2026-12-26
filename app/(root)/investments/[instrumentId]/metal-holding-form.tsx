"use client";

import { DatePicker } from "@/ui/date-picker";
import * as React from "react";
import { recordMetalHoldingAction, type InvestingActionState } from "../actions";
import { Input } from "../../../../components/ui/input";
import { Dropdown } from "../../../../components/ui/dropdown";
import { FormField as Field } from "./form-field";
import { Button } from "@/components/ui/button";

import { useKeptForm } from "@/ui/use-kept-form";
export interface FundingAccount {
  id: string;
  label: string;
}

/**
 * Records grams bought, and where the money came from.
 *
 * The funding account is the field that makes this honest. Buying gold is a
 * *swap*: rupees leave the bank, metal arrives, and you are no richer for having
 * done it. Booking it without the cash leg leaves the bank still showing money it
 * no longer has, with the gold sitting beside it — net worth up by the purchase
 * price, for buying something.
 *
 * "Already owned" is the one case where there is no cash leg to record, because
 * the payment happened before the ledger existed. It is deliberately not the
 * default once there is an account to choose.
 */
export default function MetalHoldingForm({
  instrumentId,
  defaultDate,
  accounts,
}: {
  instrumentId: string;
  defaultDate: string;
  accounts: readonly FundingAccount[];
}) {
  const [state, action, pending] = React.useActionState<InvestingActionState | null, FormData>(
    recordMetalHoldingAction,
    null,
  );
  const actionKept = useKeptForm(action, state);
  const errors = state?.fieldErrors ?? {};

  return (
    <form {...actionKept} className="grid gap-4 md:grid-cols-3">
      <input type="hidden" name="instrumentId" value={instrumentId} />
      {errors.instrumentId?.[0] && (
        <p className="text-sm text-(--loss) md:col-span-3" role="alert">
          {errors.instrumentId[0]}
        </p>
      )}
      <Field
        name="grams"
        label="Grams acquired"
       required
        hint="Full current grams for first setup; only new grams for a later purchase."
        error={errors.grams?.[0]}
      >
        {(props) => (
          <Input
            {...props}
            name="grams"
            className="tnum"
            inputMode="decimal"
            placeholder="e.g. 5.2500"
           required
         />
        )}
      </Field>
      <Field
        name="invested"
        label="Amount invested"
       required
        hint="The total that actually left your account, GST included."
        error={errors.invested?.[0]}
      >
        {(props) => (
          <Input
            {...props}
            name="invested"
            className="tnum"
            inputMode="decimal"
            placeholder="e.g. 35000.00"
           required
         />
        )}
      </Field>
      <Field
        name="charges"
        label="Of which GST and fees"
        error={errors.charges?.[0]}
        hint="Optional. Taken out of the amount above, not added to it — so a gram's real rate stays visible."
      >
        {(props) => (
          <Input
            {...props}
            name="charges"
            className="tnum"
            inputMode="decimal"
            placeholder="e.g. 1050.00"
         />
        )}
      </Field>
      <Field
        name="fundingAccountId"
        label="Paid from"
       required
        error={errors.fundingAccountId?.[0]}
        hint="The account the money left. Buying gold does not change your net worth — it moves it."
      >
        {(props) => (
          <Dropdown
            {...props}
            name="fundingAccountId"
            
           defaultValue={accounts[0]?.id ?? "OPENING"}
           required
            options={[
            ...accounts.map((account) => ({ value: account.id, label: account.label, })),
            { value: "OPENING", label: "Already owned — no payment to record", },
          ]} />
        )}
      </Field>
      <Field name="recordedOn" label="As of" required error={errors.recordedOn?.[0]}>
        {(props) => (
          <DatePicker
            {...props}
            name="recordedOn"
            
           defaultValue={defaultDate}
           required
         />
        )}
      </Field>
      <div className="flex items-center gap-3 md:col-span-3">
        <Button type="submit" variant="default" disabled={pending}>
          {pending ? "Recording…" : "Add investment"}
        </Button>
        {state && (
          <p className={state.ok ? "text-sm text-(--gain)" : "text-sm text-(--loss)"} role="status">
            {state.message}
          </p>
        )}
      </div>
    </form>
  );
}
