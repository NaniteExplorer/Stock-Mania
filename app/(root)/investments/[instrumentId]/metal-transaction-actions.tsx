"use client";

import { DatePicker } from "@/ui/date-picker";
import * as React from "react";
import { deleteMetalHoldingAction, updateMetalHoldingAction, type InvestingActionState } from "../actions";
import { Input } from "../../../../components/ui/input";
import { Dropdown } from "../../../../components/ui/dropdown";
import { FormField as Field } from "./form-field";
import { Button } from "@/components/ui/button";

import { useKeptForm } from "@/ui/use-kept-form";
export default function MetalTransactionActions({
  instrumentId,
  tradeId,
  grams,
  invested,
  charges,
  recordedOn,
  accounts,
  fundingAccountId,
}: {
  instrumentId: string;
  tradeId: string;
  grams: string;
  invested: string;
  charges: string;
  recordedOn: string;
  accounts: readonly { id: string; label: string }[];
  /**
   * The account this purchase was settled from, so an edit re-books it against
   * the same one. `null` for a position that was opened as already-owned — and
   * it stays that way unless the user changes it, because silently attaching a
   * bank account to it would invent a payment that never happened.
   */
  fundingAccountId: string | null;
}) {
  const [editing, setEditing] = React.useState(false);
  const [confirming, setConfirming] = React.useState(false);
  const [updateState, update, updating] = React.useActionState<InvestingActionState | null, FormData>(updateMetalHoldingAction, null);
  const updateKept = useKeptForm(update, updateState);
  const [deleteState, remove, deleting] = React.useActionState<InvestingActionState | null, FormData>(deleteMetalHoldingAction, null);
  const removeKept = useKeptForm(remove, deleteState);
  const state = updateState ?? deleteState;
  return (
    <div className="space-y-2">
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" size="xs" onClick={() => { setEditing(!editing); setConfirming(false); }}>{editing ? "Cancel" : "Edit"}</Button>
        <Button type="button" variant="outline" size="xs" className="text-(--loss)" onClick={() => { setConfirming(!confirming); setEditing(false); }}>{confirming ? "Cancel" : "Delete"}</Button>
      </div>
      {editing && <form {...updateKept} className="grid min-w-80 gap-3 border border-(--border) p-3 sm:grid-cols-3">
        <input type="hidden" name="instrumentId" value={instrumentId} /><input type="hidden" name="tradeId" value={tradeId} />
        <Field name={`grams-${tradeId}`} label="Grams">{(props) => <Input {...props} name="grams" className="tnum" inputMode="decimal" defaultValue={grams} required />}</Field>
        <Field name={`invested-${tradeId}`} label="Invested">{(props) => <Input {...props} name="invested" className="tnum" inputMode="decimal" defaultValue={invested} required />}</Field>
        <Field name={`charges-${tradeId}`} label="GST and fees">{(props) => <Input {...props} name="charges" className="tnum" inputMode="decimal" defaultValue={charges} />}</Field>
        <Field name={`funding-${tradeId}`} label="Paid from">{(props) => <Dropdown {...props} name="fundingAccountId" defaultValue={fundingAccountId ?? "OPENING"} required options={[
   ...accounts.map((account) => ({ value: account.id, label: account.label, })),
   { value: "OPENING", label: "Already owned — no payment to record", },
 ]} />}</Field>
        <Field name={`date-${tradeId}`} label="Date">{(props) => <DatePicker {...props} name="recordedOn" defaultValue={recordedOn} required />}</Field>
        <div className="sm:col-span-3"><Button type="submit" variant="default" size="sm" disabled={updating}>{updating ? "Saving…" : "Save changes"}</Button></div>
      </form>}
      {confirming && <form {...removeKept} className="flex items-center justify-end gap-2 border border-(--loss)/30 p-3">
        <input type="hidden" name="instrumentId" value={instrumentId} /><input type="hidden" name="tradeId" value={tradeId} />
        <span className="text-xs text-(--fg-secondary)">Permanently remove this investment?</span><Button type="submit" variant="outline" size="xs" className="text-(--loss)" disabled={deleting}>{deleting ? "Deleting…" : "Confirm delete"}</Button>
      </form>}
      {state && <p className={state.ok ? "text-xs text-(--gain)" : "text-xs text-(--loss)"} role="status">{state.message}</p>}
    </div>
  );
}
