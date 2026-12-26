"use client";

import * as React from "react";
import { Button } from "./button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "./dialog";
import { Dropdown } from "./dropdown";
import { Field } from "./field";
import { Input } from "./input";
import styles from "./manual-scheme-contributions.module.css";

import { useKeptForm } from "@/ui/use-kept-form";
const EXTERNAL_FUNDING = "__external__";

/** getRandomValues also works on LAN HTTP, where randomUUID is unavailable. */
function newRequestKey(): string {
  if (typeof globalThis.crypto.randomUUID === "function") return globalThis.crypto.randomUUID();
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export interface ManualContributionState {
  readonly ok: boolean;
  readonly message: string;
  readonly fieldErrors?: Record<string, string[]>;
}

export interface ManualSchemeContributionsProps {
  readonly accountId: string;
  readonly name: string;
  readonly kind: "PPF" | "EPF" | "NPS";
  readonly openedOn: string;
  readonly today: string;
  readonly accounts: readonly { readonly id: string; readonly label: string }[];
  readonly accountsFailed: boolean;
  readonly action: (previous: ManualContributionState | null, data: FormData) => Promise<ManualContributionState>;
}

/** Manual contributions only: the caller supplies its authenticated Server Action. */
export function ManualSchemeContributions(props: ManualSchemeContributionsProps) {
  const [open, setOpen] = React.useState(false);
  const [session, setSession] = React.useState("");
  return (
    <Dialog open={open} onOpenChange={(next) => {
      if (next) setSession(newRequestKey());
      setOpen(next);
    }}>
      <DialogTrigger asChild><Button size="sm" variant="outline">Add contribution</Button></DialogTrigger>
      {open && <ContributionForm key={session} {...props} initialRequestKey={session} onClose={() => setOpen(false)} />}
    </Dialog>
  );
}

function ContributionForm(props: ManualSchemeContributionsProps & { initialRequestKey: string; onClose: () => void }) {
  const [requestKey, setRequestKey] = React.useState(props.initialRequestKey);
  const emptyValues = { on: props.today, amount: "", employee: "", employer: "", voluntary: "", fromAccountId: "", npsScheme: "", units: "", nav: "" };
  const [values, setValues] = React.useState(emptyValues);
  const change = (name: keyof typeof values, value: string) => setValues((current) => ({ ...current, [name]: value }));
  const [state, formAction, pending] = React.useActionState(async (previous: ManualContributionState | null, data: FormData) => {
    const fundingSelection = data.get("fundingSelection");
    if (typeof fundingSelection !== "string" || fundingSelection === "") {
      return {
        ok: false,
        message: "Choose where this payment came from.",
        fieldErrors: { fromAccountId: ["Choose a tracked account or explicitly select Outside Kosh / salary deduction."] },
      };
    }
    data.set("fromAccountId", fundingSelection === EXTERNAL_FUNDING ? "" : fundingSelection);
    const result = await props.action(previous, data);
    if (result.ok) {
      setRequestKey(newRequestKey());
      setValues(emptyValues);
    }
    return result;
  }, null);
  const formActionKept = useKeptForm(formAction, state);
  const error = (name: string) => state?.fieldErrors?.[name]?.[0];
  const fieldId = (name: string) => `manual_${props.accountId}_${name}`;
  const amountField = (name: "amount" | "employee" | "employer" | "voluntary", label: string, required = false, hint?: string) => (
    <Field key={name} name={name} id={fieldId(name)} label={label} error={error(name)} required={required} hint={hint}>
      {(control) => <Input {...control} name={name} value={values[name]} onChange={(event) => change(name, event.target.value)} inputMode="decimal" required={required} placeholder="0.00" />}
    </Field>
  );
  return (
    <DialogContent className={styles.sheet} showCloseButton={!pending}
      onEscapeKeyDown={(event) => { if (pending) event.preventDefault(); }}
      onInteractOutside={(event) => { if (pending) event.preventDefault(); }}>
      <DialogHeader>
        <p className={styles.eyebrow}>Manual contribution · {props.kind}</p>
        <DialogTitle>{props.name}</DialogTitle>
        <DialogDescription>Only payments you record count. Enter the amount and date you actually paid.</DialogDescription>
      </DialogHeader>
      <form {...formActionKept} aria-busy={pending} className={styles.form}>
        <input type="hidden" name="accountId" value={props.accountId} />
        <input type="hidden" name="kind" value="CONTRIBUTION" />
        <input type="hidden" name="requestKey" value={requestKey} />
        <input type="hidden" name="fromAccountId" value={values.fromAccountId === EXTERNAL_FUNDING ? "" : values.fromAccountId} />
        <fieldset disabled={pending} className={styles.fields}>
          <Field name="on" id={fieldId("on")} label="Payment date" error={error("on")} required>
            {(control) => <Input {...control} type="date" name="on" value={values.on} onChange={(event) => change("on", event.target.value)} min={props.openedOn || undefined} max={props.today} required />}
          </Field>
          {props.kind === "EPF" ? <>
            {amountField("employee", "Employee contribution", true)}
            {amountField("employer", "Employer EPF contribution", false, "Enter the EPF portion only. This does not debit your funding account.")}
            {amountField("voluntary", "Voluntary contribution (VPF)")}
          </> : amountField("amount", "Amount paid", true)}
          <Field name="fromAccountId" id={fieldId("fromAccountId")} label="Paid from" error={error("fromAccountId")} required
            hint={props.kind === "EPF" ? "A tracked account pays only the employee and VPF portions." : "Choose an account only if this payment should reduce its balance."}>
            {(control) => <Dropdown {...control} name="fundingSelection" value={values.fromAccountId} onValueChange={(value) => change("fromAccountId", value)} disabled={pending} required
              options={[{ value: "", label: "Choose payment source", disabled: true }, { value: EXTERNAL_FUNDING, label: "Outside Kosh / salary deduction" }, ...(!props.accountsFailed ? props.accounts.map((account) => ({ value: account.id, label: account.label })) : [])]} />}
          </Field>
          {props.accountsFailed ? <p className={styles.error} role="alert">Funding accounts could not be loaded. Reload to choose one, or explicitly record an outside-Kosh payment.</p>
            : props.accounts.length === 0 && <p className={styles.note}>No tracked funding accounts are available. Select Outside Kosh / salary deduction if that is how you paid.</p>}
          {props.kind === "NPS" && <>
            <Field name="npsScheme" id={fieldId("npsScheme")} label="Scheme (optional)" error={error("npsScheme")}>
              {(control) => <Dropdown {...control} name="npsScheme" value={values.npsScheme} onValueChange={(value) => change("npsScheme", value)} disabled={pending} options={[
                { value: "", label: "Not entered" }, { value: "E", label: "E — Equity" }, { value: "C", label: "C — Corporate bonds" },
                { value: "G", label: "G — Government securities" }, { value: "A", label: "A — Alternatives" },
              ]} />}
            </Field>
            <Field name="units" id={fieldId("units")} label="Units (optional)" error={error("units")}>
              {(control) => <Input {...control} name="units" value={values.units} onChange={(event) => change("units", event.target.value)} inputMode="decimal" />}
            </Field>
            <Field name="nav" id={fieldId("nav")} label="NAV (optional)" error={error("nav")} hint="Without units, this contribution is tracked at cost until you add them.">
              {(control) => <Input {...control} name="nav" value={values.nav} onChange={(event) => change("nav", event.target.value)} inputMode="decimal" />}
            </Field>
          </>}
        </fieldset>
        <div aria-live="polite">
          {state && <p role={state.ok ? "status" : "alert"} className={state.ok ? styles.success : styles.error}>{state.message}</p>}
        </div>
        <div className={styles.footer}>
          <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save contribution"}</Button>
          <Button type="button" variant="ghost" disabled={pending} onClick={props.onClose}>Close</Button>
        </div>
      </form>
    </DialogContent>
  );
}
