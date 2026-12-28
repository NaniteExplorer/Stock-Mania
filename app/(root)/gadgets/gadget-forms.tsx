"use client";

import * as React from "react";
import { DatePicker } from "@/ui/date-picker";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { useKeptForm } from "@/ui/use-kept-form";
import type { ActionState } from "@/ui/action-state";
import { addCostAction, removeCostAction, removeGadgetAction, saveGadgetAction } from "./actions";
import styles from "./gadgets.module.css";

export type CategoryOption = { value: string; label: string; years: string };
export type GadgetDraft = { id: string; name: string; category: string; purchasedOn: string; price: string; lifeYears: string; warrantyUntil: string; status: string; retiredOn: string; resale: string; note: string };

function Status({ state }: { state: ActionState | null }) {
  return <p role="status" aria-live="polite" className={state ? (state.ok ? styles.ok : styles.error) : undefined}>{state?.message}</p>;
}

/** Add or edit a gadget. Expected life starts at the category default; the owner can change it. */
export function GadgetForm({ today, categories, draft }: { today: string; categories: readonly CategoryOption[]; draft?: GadgetDraft }) {
  const [state, action, pending] = React.useActionState<ActionState | null, FormData>(saveGadgetAction, null);
  const kept = useKeptForm(action, state);
  const [category, setCategory] = React.useState(draft?.category ?? categories[0]!.value);
  const [status, setStatus] = React.useState(draft?.status ?? "ACTIVE");
  const def = categories.find((c) => c.value === category)?.years ?? "";
  const e = state?.fieldErrors ?? {};
  return <form {...kept} className={styles.form}>
    {draft && <input type="hidden" name="id" value={draft.id} />}
    <Field name="name" label="Name" required error={e.name?.[0]}>{(p) => <Input {...p} name="name" defaultValue={draft?.name} maxLength={80} placeholder="Vivo T4" required />}</Field>
    <Field name="category" label="Category" required error={e.category?.[0]}>{(p) => <NativeSelect {...p} name="category" value={category} onChange={(ev: React.ChangeEvent<HTMLSelectElement>) => setCategory(ev.target.value)}>
      {categories.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
    </NativeSelect>}</Field>
    <Field name="purchasedOn" label="Purchase date" required error={e.purchasedOn?.[0]}>{(p) => <DatePicker {...p} name="purchasedOn" defaultValue={draft?.purchasedOn ?? today} max={today} required />}</Field>
    <Field name="price" label="Price (₹)" required error={e.price?.[0]}>{(p) => <Input {...p} name="price" defaultValue={draft?.price} inputMode="decimal" placeholder="15999" required />}</Field>
    <Field name="lifeYears" label="Expected life (years)" hint={`Blank uses the ${def}-year default for this category.`} error={e.lifeYears?.[0]}>{(p) => <Input {...p} name="lifeYears" defaultValue={draft?.lifeYears} inputMode="decimal" placeholder={def} />}</Field>
    <Field name="warrantyUntil" label="Warranty until" error={e.warrantyUntil?.[0]}>{(p) => <DatePicker {...p} name="warrantyUntil" defaultValue={draft?.warrantyUntil} />}</Field>
    <Field name="status" label="Status" error={e.status?.[0]}>{(p) => <NativeSelect {...p} name="status" value={status} onChange={(ev: React.ChangeEvent<HTMLSelectElement>) => setStatus(ev.target.value)}>
      <option value="ACTIVE">In use</option><option value="RETIRED">Retired / replaced</option><option value="SOLD">Sold / given away</option>
    </NativeSelect>}</Field>
    {status !== "ACTIVE" && <Field name="retiredOn" label="Left service on" required error={e.retiredOn?.[0]}>{(p) => <DatePicker {...p} name="retiredOn" defaultValue={draft?.retiredOn} max={today} required />}</Field>}
    {status === "SOLD" && <Field name="resale" label="Sold for (₹)" error={e.resale?.[0]}>{(p) => <Input {...p} name="resale" defaultValue={draft?.resale} inputMode="decimal" />}</Field>}
    <Field name="note" label="Note" error={e.note?.[0]}>{(p) => <Input {...p} name="note" defaultValue={draft?.note} maxLength={500} />}</Field>
    <div className={styles.formActions}><Button type="submit" loading={pending} disabled={pending}>{draft ? "Save changes" : "Add gadget"}</Button><Status state={state} /></div>
  </form>;
}

export function CostForm({ gadgetId, purchasedOn, today }: { gadgetId: string; purchasedOn: string; today: string }) {
  const [state, action, pending] = React.useActionState<ActionState | null, FormData>(addCostAction, null);
  const kept = useKeptForm(action, state);
  const e = state?.fieldErrors ?? {};
  return <form {...kept} className={styles.form}>
    <input type="hidden" name="gadgetId" value={gadgetId} />
    <Field name="kind" label="Type" required error={e.kind?.[0]}>{(p) => <NativeSelect {...p} name="kind" defaultValue="ACCESSORY"><option value="ACCESSORY">Accessory</option><option value="REPAIR">Repair / service</option></NativeSelect>}</Field>
    <Field name="on" label="Date" required error={e.on?.[0]}>{(p) => <DatePicker {...p} name="on" defaultValue={today} min={purchasedOn} max={today} required />}</Field>
    <Field name="amount" label="Amount (₹)" required error={e.amount?.[0]}>{(p) => <Input {...p} name="amount" inputMode="decimal" placeholder="999" required />}</Field>
    <Field name="note" label="What was it?" error={e.note?.[0]}>{(p) => <Input {...p} name="note" maxLength={500} placeholder="Case, screen guard, battery…" />}</Field>
    <div className={styles.formActions}><Button type="submit" loading={pending} disabled={pending}>Add cost</Button><Status state={state} /></div>
  </form>;
}

/** A small confirm-free remove button (the row stays recoverable: tombstoned, not deleted). */
export function RemoveButton({ id, kind, label }: { id: string; kind: "gadget" | "cost"; label: string }) {
  const [state, action, pending] = React.useActionState<ActionState | null, FormData>(kind === "gadget" ? removeGadgetAction : removeCostAction, null);
  return <form action={action} className={styles.inline}>
    <input type="hidden" name="id" value={id} />
    <Button type="submit" variant="ghost" size="xs" disabled={pending} aria-label={label}>Remove</Button>
    {state && !state.ok && <span className={styles.error}>{state.message}</span>}
  </form>;
}
