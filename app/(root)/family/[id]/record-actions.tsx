"use client";

import * as React from "react";
import { DatePicker } from "@/ui/date-picker";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import type { ActionState } from "@/ui/action-state";
import { repostFamilyAction, restoreFamilyAction, updateFamilyAction, voidFamilyAction } from "../actions";
import type { EditDefaults } from "../family-view";
import styles from "../family.module.css";

import { useKeptForm } from "@/ui/use-kept-form";
type Option = { value: string; label: string };

function Status({ state }: { state: ActionState | null }) {
  return <p role="status" aria-live="polite" className={state ? (state.ok ? styles.ok : styles.error) : undefined}>{state?.message}</p>;
}
const Hidden = ({ d }: { d: EditDefaults }) => <><input type="hidden" name="id" value={d.id} /><input type="hidden" name="updatedAt" value={d.updatedAt} /></>;

/** Register-only edit: no ledger effect. */
export function EditForm({ d, relations, kinds, today }: { d: EditDefaults; relations: readonly Option[]; kinds: readonly Option[]; today: string }) {
  const [state, action, pending] = React.useActionState<ActionState | null, FormData>(updateFamilyAction, null);
  const actionKept = useKeptForm(action, state);
  const e = state?.fieldErrors ?? {};
  const asset = d.recordType === "ASSET";
  return <form {...actionKept} className={styles.form}>
    <Hidden d={d} />
    <Field name="beneficiaryName" label="Name" required error={e.beneficiaryName?.[0]}>{(p) => <Input {...p} name="beneficiaryName" defaultValue={d.beneficiaryName} maxLength={80} required />}</Field>
    <Field name="relation" label="Relation" required>{(p) => <NativeSelect {...p} name="relation" defaultValue={d.relation}>{relations.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}</NativeSelect>}</Field>
    <Field name="minor" label="Under 18?" hint="Only a child, grandchild or sibling">{(p) => <NativeSelect {...p} name="minor" defaultValue={d.minor ? "yes" : "no"}><option value="no">No</option><option value="yes">Yes</option></NativeSelect>}</Field>
    <Field name="kind" label="Category">{(p) => <NativeSelect {...p} name="kind" defaultValue={d.kind}>{kinds.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}</NativeSelect>}</Field>
    <Field name="description" label="Description" required error={e.description?.[0]}>{(p) => <Input {...p} name="description" defaultValue={d.description} maxLength={120} required />}</Field>
    {asset && <>
      <Field name="quantity" label="Quantity" error={e.quantity?.[0]}>{(p) => <Input {...p} name="quantity" defaultValue={d.quantity} inputMode="decimal" />}</Field>
      <Field name="unit" label="Unit">{(p) => <NativeSelect {...p} name="unit" defaultValue={d.unit}><option value="">—</option><option value="GRAM">Grams</option><option value="SQFT">Sq ft</option><option value="SQM">Sq m</option><option value="ACRE">Acre</option><option value="UNIT">Units</option></NativeSelect>}</Field>
      <Field name="purity" label="Purity (per 1000)" error={e.purity?.[0]}>{(p) => <Input {...p} name="purity" defaultValue={d.purity} inputMode="numeric" maxLength={4} />}</Field>
      <Field name="valuationMode" label="Estimate">{(p) => <NativeSelect {...p} name="valuationMode" defaultValue={d.valuationMode}><option value="NONE">None</option><option value="MANUAL">My estimate</option><option value="METAL_FEED">Today&apos;s metal price</option></NativeSelect>}</Field>
      <Field name="manualValue" label="Estimated value (₹)" hint="For “My estimate”" error={e.manualValue?.[0]}>{(p) => <Input {...p} name="manualValue" defaultValue={d.manualValue} inputMode="decimal" />}</Field>
      <Field name="manualValuedOn" label="Valued on">{(p) => <DatePicker {...p} name="manualValuedOn" defaultValue={d.manualValuedOn || today} max={today} />}</Field>
    </>}
    <Field name="documentRef" label="Invoice / deed number">{(p) => <Input {...p} name="documentRef" defaultValue={d.documentRef} maxLength={64} autoComplete="off" />}</Field>
    <Field name="note" label="Note">{(p) => <Input {...p} name="note" defaultValue={d.note} maxLength={500} />}</Field>
    <div className={styles.actions + " " + styles.full}><Button type="submit" loading={pending} disabled={pending}>Save details</Button><Status state={state} /></div>
  </form>;
}

/** D3: amount, date, account or gift↔loan change = reverse the old payment, post a new one. */
export function RepostForm({ d, accounts, today }: { d: EditDefaults; accounts: readonly { id: string; name: string }[]; today: string }) {
  const [state, action, pending] = React.useActionState<ActionState | null, FormData>(repostFamilyAction, null);
  const actionKept = useKeptForm(action, state);
  const e = state?.fieldErrors ?? {};
  return <form {...actionKept} className={styles.form}>
    <Hidden d={d} />
    <Field name="purchaseDate" label="Date" required>{(p) => <DatePicker {...p} name="purchaseDate" defaultValue={d.purchaseDate} max={today} required />}</Field>
    <Field name="cost" label="Amount paid (₹)" required error={e.cost?.[0]}>{(p) => <Input {...p} name="cost" defaultValue={d.cost} inputMode="decimal" required />}</Field>
    <Field name="charges" label="Charges (₹)" error={e.charges?.[0]}>{(p) => <Input {...p} name="charges" defaultValue={d.charges} inputMode="decimal" />}</Field>
    <Field name="fundingAccountId" label="Paid from">{(p) => <NativeSelect {...p} name="fundingAccountId" defaultValue={d.fundingAccountId}>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</NativeSelect>}</Field>
    {d.recordType !== "LIABILITY"
      ? <Field name="treatment" label="Given or lent">{(p) => <NativeSelect {...p} name="treatment" defaultValue={d.treatment}><option value="GIFT">Given (family expense)</option><option value="LOAN">Lent (they will repay)</option></NativeSelect>}</Field>
      : <input type="hidden" name="treatment" value="GIFT" />}
    <Field name="expenseAccount" label="Book a gift as">{(p) => <NativeSelect {...p} name="expenseAccount" defaultValue={d.expenseAccount}><option value="Expenses:Family">Family</option><option value="Expenses:Gifts">Gifts</option></NativeSelect>}</Field>
    <p className={styles.summary}>Saving reverses the current payment and posts a corrected one, so the ledger keeps both. Switching between given and lent changes your net worth by the amount.</p>
    <div className={styles.actions + " " + styles.full}><Button type="submit" variant="outline" loading={pending} disabled={pending}>Reverse and repost</Button><Status state={state} /></div>
  </form>;
}

/** Void (tombstone + reverse) or restore (re-post), with a two-step confirm. */
export function VoidRestore({ id, removed, label }: { id: string; removed: boolean; label: string }) {
  const [state, action, pending] = React.useActionState<ActionState | null, FormData>(removed ? restoreFamilyAction : voidFamilyAction, null);
  const actionKept = useKeptForm(action, state);
  return <details className={styles.drawer}>
    <summary>{removed ? "Restore" : "Remove"}</summary>
    <form {...actionKept} className={styles.actions}>
      <input type="hidden" name="id" value={id} />
      <p className={styles.meta}>{removed ? "Restoring posts the payment again." : "Removing reverses the payment in your ledger. You can restore it later."}</p>
      <Button type="submit" variant={removed ? "outline" : "destructive"} size="sm" loading={pending} disabled={pending} aria-label={`${removed ? "Confirm restore" : "Confirm remove"} ${label}`}>{removed ? "Confirm restore" : "Confirm remove"}</Button>
      <Status state={state} />
    </form>
  </details>;
}
