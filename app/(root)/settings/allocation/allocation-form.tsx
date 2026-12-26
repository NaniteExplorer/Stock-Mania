"use client";

import * as React from "react";
import { Input } from "../../../../components/ui/input";
import { Button } from "../../../../components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "../../../../components/ui/table";
import type { ActionState } from "@/ui/action-state";
import { shareField, totalOf, type SleeveRow } from "./allocation-model";
import styles from "./allocation.module.css";

import { useKeptForm } from "@/ui/use-kept-form";
type Action = (previous: ActionState | null, formData: FormData) => Promise<ActionState>;

function Status({ state }: { state: ActionState | null }) {
  return <p role="status" aria-live="polite" className={state && !state.ok ? styles.error : styles.hint}>{state?.message ?? ""}</p>;
}

/**
 * ALLOC-001: a destructive submit that asks first. The first press only reveals
 * the question; the form posts from the second, explicit button.
 */
function ConfirmSubmit({ label, question, confirmLabel, loading }: { label: string; question: string; confirmLabel: string; loading: boolean }) {
  const [confirming, setConfirming] = React.useState(false);
  if (!confirming) return <Button type="button" variant="outline" onClick={() => setConfirming(true)}>{label}</Button>;
  return <span role="group" aria-label={question} className={styles.inline}>
    <span>{question}</span>
    <Button type="submit" variant="destructive" loading={loading}>{confirmLabel}</Button>
    <Button type="button" variant="outline" onClick={() => setConfirming(false)}>Cancel</Button>
  </span>;
}

/** Whole-allocation entry: one share per holding; the exact running total is shown live. */
export function AllocationForm({ rows, action, removeAction, hasStored }: { rows: readonly SleeveRow[]; action: Action; removeAction: Action; hasStored: boolean }) {
  const [state, formAction, pending] = React.useActionState<ActionState | null, FormData>(action, null);
  const formActionKept = useKeptForm(formAction, state);
  const [removeState, removeFormAction, removing] = React.useActionState<ActionState | null, FormData>(removeAction, null);
  const removeFormActionKept = useKeptForm(removeFormAction, removeState);
  const [shares, setShares] = React.useState<Record<string, string>>(() => Object.fromEntries(rows.map((r) => [r.id, r.share])));
  const total = totalOf(rows.map((r) => ({ id: r.id, share: shares[r.id] ?? "" })));
  const errors = state?.fieldErrors ?? {};
  const totalText = total.kind === "invalid" ? "some shares are not numbers" : `${total.text}% of 100%`;
  const complete = total.kind === "total" && total.complete;

  return <>
    <form {...formActionKept} id="allocation-entry" className={styles.loading}>
      <p id="allocation-help" className={styles.hint}>Enter each holding&apos;s share as a percent from 0 to 100, up to six decimals. For example, 60 for an equity fund and 40 for a debt fund adds up to 100. Leave a holding blank for no target.</p>
      <div className={styles.scroll}>
      <Table aria-label="Target share per holding">
        <TableHeader><TableRow><TableHead>Holding</TableHead><TableHead className={styles.figure}>Target share (%)</TableHead></TableRow></TableHeader>
        <TableBody>
          {rows.map((row) => {
            const name = shareField(row.id);
            const error = errors[name]?.[0];
            return <TableRow key={row.id}>
              <TableCell><label htmlFor={name}>{row.name}</label></TableCell>
              <TableCell className={styles.figure}>
                <Input id={name} name={name} type="number" min={0} max={100} step="any" inputMode="decimal" placeholder="0" className={styles.share}
                  aria-invalid={error ? true : undefined} aria-describedby={error ? `${name}-error` : "allocation-help"}
                  value={shares[row.id] ?? ""} onChange={(event) => { const value = event.target.value; setShares((s) => ({ ...s, [row.id]: value })); }} />
                {error ? <span id={`${name}-error`} className={styles.error}>{error}</span> : null}
              </TableCell>
            </TableRow>;
          })}
        </TableBody>
      </Table>
      </div>
      <div className={styles.footer}>
        <output aria-live="polite" className={complete ? styles.base : styles.error}>Total: {totalText}</output>
        <Button type="submit" loading={pending} disabled={!complete}>Save target allocation</Button>
        {!complete && <span className={styles.hint}>Save unlocks when the total is exactly 100%.</span>}
        <Status state={state} />
      </div>
    </form>
    {hasStored ? <form {...removeFormActionKept} className={styles.inline}>
      <ConfirmSubmit label="Clear target allocation" question="Clear the whole target allocation?" confirmLabel="Yes, clear it" loading={removing} />
      <Status state={removeState} />
    </form> : null}
  </>;
}

/** The owner's band: both figures typed, no pre-fill. Wider than 5 points / 25% (rule 6.2). */
export function BandForm({ initial, action, removeAction }: { initial: { absolute: string; relative: string } | null; action: Action; removeAction: Action }) {
  const [state, formAction, pending] = React.useActionState<ActionState | null, FormData>(action, null);
  const formActionKept = useKeptForm(formAction, state);
  const [removeState, removeFormAction, removing] = React.useActionState<ActionState | null, FormData>(removeAction, null);
  const removeFormActionKept = useKeptForm(removeFormAction, removeState);
  const errors = state?.fieldErrors ?? {};
  const aria = (name: string) => ({
    id: name, name, required: true, inputMode: "decimal" as const, "aria-invalid": errors[name] ? true : undefined,
    "aria-describedby": errors[name] ? `${name}-error` : `${name}-hint`,
  });
  return <>
    <form {...formActionKept} className={styles.form} id="band-entry">
      <label className={styles.field} htmlFor="absolute">
        <span>Absolute band (percentage points)</span>
        <Input {...aria("absolute")} type="number" min={0} max={100} step="any" defaultValue={initial?.absolute} />
        {errors.absolute ? <span id="absolute-error" className={styles.error}>{errors.absolute[0]}</span>
          : <span id="absolute-hint" className={styles.hint}>Must be wider than 5 points, for example 6 or 7.5.</span>}
      </label>
      <label className={styles.field} htmlFor="relative">
        <span>Relative band (% of the target)</span>
        <Input {...aria("relative")} type="number" min={0} max={100} step="any" defaultValue={initial?.relative} />
        {errors.relative ? <span id="relative-error" className={styles.error}>{errors.relative[0]}</span>
          : <span id="relative-hint" className={styles.hint}>Must be wider than 25%, for example 30. The narrower of the two applies to each holding.</span>}
      </label>
      <div className={styles.footer}>
        <Button type="submit" loading={pending}>{initial ? "Save band" : "Record band"}</Button>
        <Status state={state} />
      </div>
    </form>
    {initial ? <form {...removeFormActionKept} className={styles.inline}>
      <ConfirmSubmit label="Clear band" question="Clear the rebalancing band? The board returns to unknown." confirmLabel="Yes, clear it" loading={removing} />
      <Status state={removeState} />
    </form> : null}
  </>;
}
