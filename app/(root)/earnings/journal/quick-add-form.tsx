"use client";

import * as React from "react";
import { DatePicker } from "@/ui/date-picker";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import type { ActionState } from "@/ui/action-state";
import { createJournalEntryAction, updateJournalEntryAction } from "./actions";
import type { EntryDraft } from "./journal-model";
import styles from "./journal.module.css";

import { useKeptForm } from "@/ui/use-kept-form";
type Option = { value: string; label: string };
export type Suggestion = { name: string; relation: string; label: string };

/**
 * Quick-add: date, direction, category and amount are all that is required.
 * "More details" reveals title, counterparty, TDS, deductions, in-hand, tags and note.
 * Client only for useActionState and the direction-dependent category list.
 * With `draft` it is the Edit form: every field starts at the entry's value, and the
 * entry's links ride along as hidden fields so an edit never drops them.
 */
export default function QuickAddForm({ today, inCategories, outCategories, relations, suggestions, draft }: {
  today: string; inCategories: readonly Option[]; outCategories: readonly Option[]; relations: readonly Option[]; suggestions: readonly Suggestion[]; draft?: EntryDraft;
}) {
  const [state, action, pending] = React.useActionState<ActionState | null, FormData>(draft ? updateJournalEntryAction : createJournalEntryAction, null);
  const actionKept = useKeptForm(action, state);
  const [direction, setDirection] = React.useState<"IN" | "OUT">(draft?.direction ?? "IN");
  const [forWhom, setForWhom] = React.useState<"SELF" | "FAMILY">(draft?.forWhom ?? "SELF");
  const [relation, setRelation] = React.useState(draft?.beneficiaryRelation ?? "");
  const listId = React.useId();
  // Picking a suggested name pre-fills its relation (the owner can still change it).
  const onName = (event: React.ChangeEvent<HTMLInputElement>) => {
    const folded = event.target.value.trim().toLocaleLowerCase("en-IN");
    const match = suggestions.find((s) => s.name.toLocaleLowerCase("en-IN") === folded);
    if (match) setRelation(match.relation);
  };
  const errors = state?.fieldErrors ?? {};
  const categories = direction === "IN" ? inCategories : outCategories;
  // The entry's own category stays the default until the direction is switched away from it.
  const categoryDefault = draft && draft.direction === direction ? draft.category : categories[0]?.value;
  return <form {...actionKept} className={styles.form}>
    <input type="hidden" name="direction" value={direction} />
    {draft && <>
      <input type="hidden" name="id" value={draft.id} />
      <input type="hidden" name="postingId" value={draft.postingId} />
      <input type="hidden" name="incomeStreamId" value={draft.incomeStreamId} />
      <input type="hidden" name="physicalAssetId" value={draft.physicalAssetId} />
    </>}
    <div className={styles.full}>
      <SegmentedControl
        aria-label="Direction"
        value={direction}
        onValueChange={(value: string) => setDirection(value === "OUT" ? "OUT" : "IN")}
        options={[{ value: "IN", label: "Money in" }, { value: "OUT", label: "Major spend" }]}
      />
    </div>
    <Field name="occurredOn" label="Date" required error={errors.occurredOn?.[0]}>{(p) => <DatePicker {...p} name="occurredOn" defaultValue={draft?.occurredOn ?? today} max={today} required />}</Field>
    <Field name="category" label="Category" required error={errors.category?.[0]}>{(p) => <NativeSelect {...p} key={direction} name="category" defaultValue={categoryDefault}>
      {categories.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
    </NativeSelect>}</Field>
    <input type="hidden" name="forWhom" value={forWhom} />
    <div className={styles.full}>
      <SegmentedControl
        aria-label="For whom"
        value={forWhom}
        onValueChange={(value: string) => setForWhom(value === "FAMILY" ? "FAMILY" : "SELF")}
        options={[{ value: "SELF", label: "For self" }, { value: "FAMILY", label: "For family" }]}
      />
    </div>
    {forWhom === "FAMILY" && <>
      <Field name="beneficiaryName" label="Family member" required hint={suggestions.length > 0 ? "Type or pick a name you have used before." : "Their name, as you call them."} error={errors.beneficiaryName?.[0]}>{(p) => <Input {...p} name="beneficiaryName" list={listId} defaultValue={draft?.beneficiaryName} maxLength={60} autoComplete="off" onChange={onName} required />}</Field>
      <datalist id={listId}>{suggestions.map((s) => <option key={`${s.name}|${s.relation}`} value={s.name} label={s.label} />)}</datalist>
      <Field name="beneficiaryRelation" label="Relation" required error={errors.beneficiaryRelation?.[0]}>{(p) => <NativeSelect {...p} name="beneficiaryRelation" value={relation} onChange={(e: React.ChangeEvent<HTMLSelectElement>) => setRelation(e.target.value)} required>
        <option value="" disabled>Choose a relation</option>
        {relations.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
      </NativeSelect>}</Field>
    </>}
    <Field name="gross" label={direction === "IN" ? "Gross amount (₹)" : "Amount (₹)"} required error={errors.gross?.[0]}>{(p) => <Input {...p} name="gross" defaultValue={draft?.gross} inputMode="decimal" placeholder="150000" required />}</Field>
    <details className={styles.details} open={draft ? true : undefined}>
      <summary>More details</summary>
      <div className={styles.form}>
        <Field name="title" label="Title" hint="Defaults to the category." error={errors.title?.[0]}>{(p) => <Input {...p} name="title" defaultValue={draft?.title} maxLength={120} />}</Field>
        <Field name="counterparty" label={direction === "IN" ? "From" : "Paid to"} error={errors.counterparty?.[0]}>{(p) => <Input {...p} name="counterparty" defaultValue={draft?.counterparty} maxLength={120} />}</Field>
        {direction === "IN" && <>
          <Field name="tds" label="TDS (₹)" error={errors.tds?.[0]}>{(p) => <Input {...p} name="tds" defaultValue={draft?.tds} inputMode="decimal" />}</Field>
          <Field name="otherDeductions" label="Other deductions (₹)" error={errors.otherDeductions?.[0]}>{(p) => <Input {...p} name="otherDeductions" defaultValue={draft?.otherDeductions} inputMode="decimal" />}</Field>
          <Field name="net" label="In-hand (₹)" hint="Blank: worked out as gross less deductions." error={errors.net?.[0]}>{(p) => <Input {...p} name="net" defaultValue={draft?.net} inputMode="decimal" />}</Field>
        </>}
        <Field name="tags" label="Tags" hint={draft ? "Comma-separated, up to 10. Add normal or major to choose how a spend counts in salary cycles, family-funded when family paid for it, or lent for money you lent or got back." : "Comma-separated, up to 10."} error={errors.tags?.[0]}>{(p) => <Input {...p} name="tags" defaultValue={draft?.tags} />}</Field>
        <Field name="note" label="Note" error={errors.note?.[0]}>{(p) => <Input {...p} name="note" defaultValue={draft?.note} maxLength={1000} />}</Field>
      </div>
    </details>
    <div className={styles.formActions}>
      <Button type="submit" loading={pending} disabled={pending}>{draft ? "Save changes" : "Add entry"}</Button>
      <p role="status" aria-live="polite" className={state ? (state.ok ? styles.ok : styles.error) : undefined}>{state?.message}</p>
    </div>
  </form>;
}
