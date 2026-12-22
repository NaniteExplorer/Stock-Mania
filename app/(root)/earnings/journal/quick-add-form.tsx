"use client";

import * as React from "react";
import { DatePicker } from "@/ui/date-picker";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import type { ActionState } from "@/ui/action-state";
import { createJournalEntryAction } from "./actions";
import styles from "./journal.module.css";

type Option = { value: string; label: string };

/**
 * Quick-add: date, direction, category and amount are all that is required.
 * "More details" reveals title, counterparty, TDS, deductions, in-hand, tags and note.
 * Client only for useActionState and the direction-dependent category list.
 */
export default function QuickAddForm({ today, inCategories, outCategories }: { today: string; inCategories: readonly Option[]; outCategories: readonly Option[] }) {
  const [state, action, pending] = React.useActionState<ActionState | null, FormData>(createJournalEntryAction, null);
  const [direction, setDirection] = React.useState<"IN" | "OUT">("IN");
  const errors = state?.fieldErrors ?? {};
  const categories = direction === "IN" ? inCategories : outCategories;
  return <form action={action} className={styles.form}>
    <input type="hidden" name="direction" value={direction} />
    <div className={styles.full}>
      <SegmentedControl
        aria-label="Direction"
        value={direction}
        onValueChange={(value: string) => setDirection(value === "OUT" ? "OUT" : "IN")}
        options={[{ value: "IN", label: "Money in" }, { value: "OUT", label: "Major spend" }]}
      />
    </div>
    <Field name="occurredOn" label="Date" required error={errors.occurredOn?.[0]}>{(p) => <DatePicker {...p} name="occurredOn" defaultValue={today} max={today} required />}</Field>
    <Field name="category" label="Category" required error={errors.category?.[0]}>{(p) => <NativeSelect {...p} key={direction} name="category" defaultValue={categories[0]?.value}>
      {categories.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
    </NativeSelect>}</Field>
    <Field name="gross" label={direction === "IN" ? "Gross amount (₹)" : "Amount (₹)"} required error={errors.gross?.[0]}>{(p) => <Input {...p} name="gross" inputMode="decimal" placeholder="150000" required />}</Field>
    <details className={styles.details}>
      <summary>More details</summary>
      <div className={styles.form}>
        <Field name="title" label="Title" hint="Defaults to the category." error={errors.title?.[0]}>{(p) => <Input {...p} name="title" maxLength={120} />}</Field>
        <Field name="counterparty" label={direction === "IN" ? "From" : "Paid to"} error={errors.counterparty?.[0]}>{(p) => <Input {...p} name="counterparty" maxLength={120} />}</Field>
        {direction === "IN" && <>
          <Field name="tds" label="TDS (₹)" error={errors.tds?.[0]}>{(p) => <Input {...p} name="tds" inputMode="decimal" />}</Field>
          <Field name="otherDeductions" label="Other deductions (₹)" error={errors.otherDeductions?.[0]}>{(p) => <Input {...p} name="otherDeductions" inputMode="decimal" />}</Field>
          <Field name="net" label="In-hand (₹)" hint="Blank: worked out as gross less deductions." error={errors.net?.[0]}>{(p) => <Input {...p} name="net" inputMode="decimal" />}</Field>
        </>}
        <Field name="tags" label="Tags" hint="Comma-separated, up to 10." error={errors.tags?.[0]}>{(p) => <Input {...p} name="tags" />}</Field>
        <Field name="note" label="Note" error={errors.note?.[0]}>{(p) => <Input {...p} name="note" maxLength={1000} />}</Field>
      </div>
    </details>
    <div className={styles.formActions}>
      <Button type="submit" loading={pending} disabled={pending}>Add entry</Button>
      <p role="status" aria-live="polite" className={state ? (state.ok ? styles.ok : styles.error) : undefined}>{state?.message}</p>
    </div>
  </form>;
}
