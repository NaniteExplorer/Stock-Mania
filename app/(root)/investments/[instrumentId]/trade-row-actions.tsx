"use client";

import { DatePicker } from "@/ui/date-picker";
import * as React from "react";
import {
  correctTradeAction,
  voidTradeAction,
} from "../admin-actions";
import type { InvestingActionState } from "../actions";
import { Input } from "../../../../components/ui/input";
import { Dropdown } from "../../../../components/ui/dropdown";
import { FormField as Field } from "./form-field";
import { Button } from "@/components/ui/button";

import { useKeptForm } from "@/ui/use-kept-form";
export interface TradeRowAccount {
  id: string;
  label: string;
}

/**
 * Correct or undo one trade.
 *
 * Three controls, and the distinction between them is the whole point:
 *
 *   - **Edit** restates. The original is reversed and a corrected trade booked,
 *     so the statement shows both and the pair nets to zero. That is what a
 *     mistyped price deserves.
 *   - **Delete** tombstones. For the purchase you entered twice — a thing that
 *     never happened has no business appearing on a statement at all.
 *
 * The edit form opens pre-filled with what was recorded, so a user changing one
 * number does not have to retype the other five and cannot accidentally zero a
 * field by leaving it blank: blank means "unchanged", never "zero".
 */
export default function TradeRowActions({
  instrumentId,
  tradeId,
  side,
  quantity,
  pricePerUnit,
  charges,
  tradedOn,
  accounts,
  settlementAccountId,
}: {
  instrumentId: string;
  tradeId: string;
  side: "BUY" | "SELL";
  quantity: string;
  pricePerUnit: string;
  charges: string;
  tradedOn: string;
  accounts: readonly TradeRowAccount[];
  settlementAccountId: string | null;
}) {
  const [editing, setEditing] = React.useState(false);
  const [confirming, setConfirming] = React.useState(false);
  const [correctState, correct, correcting] = React.useActionState<
    InvestingActionState | null,
    FormData
  >(correctTradeAction, null);
  const correctKept = useKeptForm(correct, correctState);
  const [voidState, undo, undoing] = React.useActionState<InvestingActionState | null, FormData>(
    voidTradeAction,
    null,
  );
  const undoKept = useKeptForm(undo, voidState);

  const state = correctState ?? voidState;

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          variant="outline" size="xs"
          onClick={() => {
            setEditing((open) => !open);
            setConfirming(false);
          }}
          aria-expanded={editing}
        >
          {editing ? "Cancel" : "Edit"}
        </Button>
        <Button
          type="button"
          variant="outline" size="xs" className="text-(--loss)"
          onClick={() => {
            setConfirming((open) => !open);
            setEditing(false);
          }}
          aria-expanded={confirming}
        >
          {confirming ? "Keep it" : "Undo"}
        </Button>
      </div>

      {confirming && (
        <div className="space-y-2 border border-(--border) p-3">
          <p className="max-w-md text-xs text-(--fg-secondary)">
            Two different things, and only one of them is true. <strong>Reverse</strong> says the
            trade happened and was recorded wrongly — it posts the mirror entry and leaves both on
            the statement. <strong>Delete</strong> says it never happened, and takes it off.
          </p>
          <form {...undoKept} className="flex flex-wrap items-center gap-2">
            <input type="hidden" name="instrumentId" value={instrumentId} />
            <input type="hidden" name="tradeId" value={tradeId} />
            <Dropdown
              name="mode"
              className="h-8 w-auto py-0 text-xs"
             defaultValue="REVERSE"
              aria-label="How to undo this trade"
              options={[
              { value: "REVERSE", label: "Reverse — it happened, recorded wrongly", },
              { value: "DELETE", label: "Delete — it never happened", },
            ]} />
            <Input
              name="reason"
              className="h-8 w-48 py-0 text-xs"
              placeholder="Why (optional)"
              maxLength={200}
              aria-label="Reason"
           />
            <Button type="submit" variant="outline" size="xs" className="text-(--loss)" disabled={undoing}>
              {undoing ? "Undoing…" : "Undo the trade"}
            </Button>
          </form>
        </div>
      )}

      {editing && (
        <form {...correctKept} className="grid gap-3 border border-(--border) p-3 md:grid-cols-3">
          <input type="hidden" name="instrumentId" value={instrumentId} />
          <input type="hidden" name="tradeId" value={tradeId} />

          <Field name={`quantity-${tradeId}`} label="Units">
            {(props) => (
              <Input
                {...props}
                name="quantity"
                className="tnum"
                inputMode="decimal"
               defaultValue={quantity}
             />
            )}
          </Field>

          <Field name={`price-${tradeId}`} label="Price / unit">
            {(props) => (
              <Input
                {...props}
                name="pricePerUnit"
                className="tnum"
                inputMode="decimal"
               defaultValue={pricePerUnit}
             />
            )}
          </Field>

          <Field name={`date-${tradeId}`} label="Traded on">
            {(props) => (
              <DatePicker {...props} name="tradedOn" defaultValue={tradedOn} />
            )}
          </Field>

          <Field name={`charges-${tradeId}`} label="Charges">
            {(props) => (
              <Input
                {...props}
                name="charges"
                className="tnum"
                inputMode="decimal"
               defaultValue={charges}
             />
            )}
          </Field>

          {side === "SELL" && (
            <>
              <Field
                name={`deductible-${tradeId}`}
                label="Of which deductible"
                hint="STT never is. Left blank, the correction says so rather than guessing."
              >
                {(props) => (
                  <Input {...props} name="deductibleCharges" className="tnum" inputMode="decimal" />
                )}
              </Field>

              <Field
                name={`method-${tradeId}`}
                label="Lot method"
                hint="The original sale did not record which it used, so this re-matches."
              >
                {(props) => (
                  <Dropdown {...props} name="method" defaultValue="FIFO" options={[
                    { value: "FIFO", label: "FIFO", },
                    { value: "LIFO", label: "LIFO", },
                    { value: "HIFO", label: "HIFO", },
                    { value: "AVERAGE_COST", label: "Average cost", },
                    { value: "SPECIFIC_ID", label: "Specific id", },
                  ]} />
                )}
              </Field>
            </>
          )}

          <Field name={`account-${tradeId}`} label="Settled through">
            {(props) => (
              <Dropdown
                {...props}
                name="settlementAccountId"
                
               defaultValue={settlementAccountId ?? ""}
                options={[
                { value: "", label: "Unchanged", },
                ...accounts.map((account) => ({ value: account.id, label: account.label, })),
              ]} />
            )}
          </Field>

          <Field name={`reason-${tradeId}`} label="Why">
            {(props) => (
              <Input
                {...props}
                name="reason"
                
                placeholder="Contract note said 520"
                maxLength={200}
             />
            )}
          </Field>

          <div className="md:col-span-3">
            <Button type="submit" variant="default" size="sm" disabled={correcting}>
              {correcting ? "Correcting…" : "Save the correction"}
            </Button>
          </div>
        </form>
      )}

      {state && (
        <p
          className={state.ok ? "max-w-md text-xs text-(--gain)" : "max-w-md text-xs text-(--loss)"}
          role="status"
        >
          {state.message}
        </p>
      )}
    </div>
  );
}
