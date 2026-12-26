"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import { Dropdown } from "@/components/ui/dropdown";
import { Field } from "@/components/ui/field";
import { setNpsFundManagerAction } from "./actions";
import { Sheet } from "./deposit-lifecycle";
import { useRowMenuItem } from "./row-menu";
import styles from "@/ui/deposits/deposit-lifecycle.module.css";

import { useKeptForm } from "@/ui/use-kept-form";
export interface NpsFundManagerOption {
  readonly id: string;
  readonly name: string;
}

/**
 * "Fund manager" in an NPS row's ⋯ menu. The PFM decides which NPS Trust NAV
 * prices the account's units (`_architecture/requirements/nps-nav-feed.md`).
 */
export function NpsFundManager({ accountId, name, pfmId, pfms, unitsPending }: {
  accountId: string;
  name: string;
  pfmId: string | null;
  /** Null when the NPS Trust file could not be read. */
  pfms: readonly NpsFundManagerOption[] | null;
  unitsPending: boolean;
}) {
  const [open, setOpen] = React.useState(false);
  const [state, formAction, pending] = React.useActionState(setNpsFundManagerAction, null);
  const formActionKept = useKeptForm(formAction, state);
  const current = pfms?.find((pfm) => pfm.id === pfmId)?.name ?? null;
  useRowMenuItem("nps-pfm", { label: pfmId ? "Fund manager" : "Set fund manager", order: 47, onSelect: () => setOpen(true) });

  return (
    <Sheet open={open} onClose={() => setOpen(false)} eyebrow="Fund manager" title={name}>
      <form {...formActionKept} className={styles.body} aria-busy={pending || undefined}>
        <input type="hidden" name="accountId" value={accountId} />
        <p className={styles.lede}>
          Your pension fund manager (on your NPS statement, e.g. SBI, HDFC, UTI) decides which daily NAV prices your units.
          Value today switches from cost to units × NAV once every payment has its units.
          {unitsPending ? " Some payments still have no units: add them from Payments or Backfill." : ""}
        </p>
        {pfms === null ? (
          <p className={styles.error} role="alert">The NPS Trust price file could not be reached. Try again later.</p>
        ) : (
          <Field name="pfmId" label="Pension fund manager" error={state?.fieldErrors?.pfmId?.[0]}>
            {(p) => (
              <Dropdown
                {...p}
                name="pfmId"
                defaultValue={pfmId ?? ""}
                options={[{ value: "", label: "Not set (show at cost)" }, ...pfms.map((pfm) => ({ value: pfm.id, label: pfm.name }))]}
              />
            )}
          </Field>
        )}
        {current && <p className={styles.lede}>Current: <strong>{current}</strong></p>}
        <div aria-live="polite">
          {state && <p className={state.ok ? styles.ok : styles.error} role={state.ok ? "status" : "alert"}>{state.message}</p>}
        </div>
        <div className={styles.footer}>
          <Button type="submit" loading={pending} disabled={pfms === null}>Save</Button>
        </div>
      </form>
    </Sheet>
  );
}
