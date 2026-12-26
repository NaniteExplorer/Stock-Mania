"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { FormModal } from "@/components/ui/form-modal";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Dropdown } from "@/components/ui/dropdown";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { addOfficialRateAction, removeOfficialRateAction, type DepositActionState } from "./actions";
import type { OfficialRateView } from "@/app/lending.usecases";
import styles from "@/ui/deposits/deposit-lifecycle.module.css";

import { useKeptForm } from "@/ui/use-kept-form";
/**
 * Official rates editor (deposit-wallet-sync.md Phase 2 step 2): the dated PPF/EPF
 * rates every account of that scheme uses. The list arrives from the server page
 * (null when it could not be read); add and remove go through server actions and
 * the page revalidates, so the list refreshes itself.
 */
const SCHEMES = ["PPF", "EPF"] as const;

export default function OfficialRates({ rates, defaultScheme, inSheet = false }: {
  rates: readonly OfficialRateView[] | null;
  defaultScheme: "PPF" | "EPF";
  /** A Sheet is a native modal dialog: a FormModal opened from it would sit underneath, unreachable. */
  inSheet?: boolean;
}) {
  const [adding, setAdding] = React.useState(false);
  return (
    <>
      <p className={styles.lede}>
        Used for every PPF and EPF account. A rate set on one account for a year wins. With none saved, Kosh uses its built-in table.
      </p>
      {rates === null ? (
        <p className={styles.error} role="alert">Official rates could not be loaded. Calculations are using the built-in table. Reload the page to try again.</p>
      ) : (
        SCHEMES.map((scheme) => <SchemeRates key={scheme} scheme={scheme} rates={rates.filter((r) => r.scheme === scheme)} />)
      )}
      {!inSheet ? (
        <FormModal label="Add official rate" add title="Add an official rate" description="Applies to every account of that scheme.">
          <AddOfficialRateForm defaultScheme={defaultScheme} />
        </FormModal>
      ) : adding ? (
        <>
          <AddOfficialRateForm defaultScheme={defaultScheme} />
          <Button size="sm" variant="ghost" onClick={() => setAdding(false)}>Done</Button>
        </>
      ) : (
        <Button size="sm" variant="outline" onClick={() => setAdding(true)}>Add official rate</Button>
      )}
    </>
  );
}

function SchemeRates({ scheme, rates }: { scheme: "PPF" | "EPF"; rates: readonly OfficialRateView[] }) {
  const newestFirst = [...rates].sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
  const headingId = `official-${scheme}`;
  return (
    <section aria-labelledby={headingId}>
      <h3 id={headingId} className={styles.legend}>{scheme}</h3>
      {newestFirst.length === 0 ? (
        <p className={styles.empty}>No {scheme} rates saved — the built-in table is used.</p>
      ) : (
        <Table aria-labelledby={headingId}>
          <TableHeader>
            <TableRow>
              <TableHead>Effective from</TableHead>
              <TableHead>Rate (% a year)</TableHead>
              <TableHead>Declared on</TableHead>
              <TableHead>Note</TableHead>
              <TableHead><span className={styles.srOnly}>Remove</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {newestFirst.map((rate) => (
              <TableRow key={rate.id}>
                <TableCell>{rate.effectiveFrom}</TableCell>
                <TableCell className="tabular-nums">{rate.percent}%</TableCell>
                <TableCell>{rate.declaredOn ?? "—"}</TableCell>
                <TableCell>{rate.sourceNote ?? "—"}</TableCell>
                <TableCell><RemoveOfficialRate rate={rate} /></TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </section>
  );
}

/** Two-step remove: "Remove" reveals "Confirm remove" / "Cancel", like the other destructive confirms. */
function RemoveOfficialRate({ rate }: { rate: OfficialRateView }) {
  const [confirming, setConfirming] = React.useState(false);
  const [state, formAction, pending] = React.useActionState<DepositActionState | null, FormData>(removeOfficialRateAction, null);
  const formActionKept = useKeptForm(formAction, state);
  const label = `${rate.scheme} ${rate.percent}% from ${rate.effectiveFrom}`;
  if (!confirming) {
    return (
      <Button size="sm" variant="ghost" onClick={() => setConfirming(true)} aria-label={`Remove ${label}`}>Remove</Button>
    );
  }
  return (
    <form {...formActionKept} className={styles.rowAction} aria-busy={pending || undefined}>
      <input type="hidden" name="id" value={rate.id} />
      <Button size="sm" variant="outline" type="submit" loading={pending} disabled={state?.ok} autoFocus aria-label={`Confirm remove ${label}`}>Confirm remove</Button>
      <Button size="sm" variant="ghost" type="button" onClick={() => setConfirming(false)} disabled={pending}>Cancel</Button>
      {state && <span className={state.ok ? styles.ok : styles.error} role={state.ok ? "status" : "alert"}>{state.message}</span>}
    </form>
  );
}

function AddOfficialRateForm({ defaultScheme }: { defaultScheme: "PPF" | "EPF" }) {
  const [state, formAction, pending] = React.useActionState<DepositActionState | null, FormData>(addOfficialRateAction, null);
  const formActionKept = useKeptForm(formAction, state);
  const error = (field: string) => state?.fieldErrors?.[field]?.[0];
  return (
    <form {...formActionKept} className={styles.body} aria-busy={pending || undefined} aria-label="Add an official rate" noValidate>
      <Field name="scheme" label="Scheme" required error={error("scheme")}>
        {(p) => <Dropdown {...p} name="scheme" defaultValue={defaultScheme} options={SCHEMES.map((s) => ({ value: s, label: s }))} />}
      </Field>
      <Field name="effectiveFrom" label="Effective from" required hint="PPF: the quarter's first day. EPF: 1 April of the year." error={error("effectiveFrom")}>
        {(p) => <Input {...p} name="effectiveFrom" type="date" required />}
      </Field>
      <Field name="percent" label="Rate (% a year)" required error={error("percent")}>
        {(p) => <Input {...p} name="percent" inputMode="decimal" required placeholder="7.1" className="tabular-nums" />}
      </Field>
      <Field name="declaredOn" label="Declared on" hint="Optional: when the government announced it." error={error("declaredOn")}>
        {(p) => <Input {...p} name="declaredOn" type="date" />}
      </Field>
      <Field name="sourceNote" label="Note" hint="Optional: where the rate came from." error={error("sourceNote")}>
        {(p) => <Input {...p} name="sourceNote" maxLength={200} />}
      </Field>
      <div aria-live="polite">
        {state && <p className={state.ok ? styles.ok : styles.error} role={state.ok ? "status" : "alert"}>{state.message}</p>}
      </div>
      <div className={styles.footer}>
        <Button type="submit" loading={pending}>Add rate</Button>
      </div>
    </form>
  );
}
