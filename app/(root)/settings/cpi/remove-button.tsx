"use client";

import * as React from "react";
import { Button } from "../../../../components/ui/button";
import type { ActionState } from "@/ui/action-state";
import styles from "./cpi.module.css";

import { useKeptForm } from "@/ui/use-kept-form";
type Action = (previous: ActionState | null, formData: FormData) => Promise<ActionState>;

/** Tombstones one month after an explicit confirm (CPI-001); a refusal is shown beside the button. */
export default function RemoveCpiButton({ action, month, label }: { action: Action; month: string; label: string }) {
  const [state, formAction, pending] = React.useActionState<ActionState | null, FormData>(action, null);
  const formActionKept = useKeptForm(formAction, state);
  const [confirming, setConfirming] = React.useState(false);
  return <form {...formActionKept} className={styles.inline}>
    <input type="hidden" name="month" value={month} />
    {confirming
      ? <span role="group" aria-label={`Confirm removing CPI for ${label}`} className={styles.inline}>
        <span>Remove {label}?</span>
        <Button type="submit" variant="destructive" size="sm" loading={pending}>Yes, remove</Button>
        <Button type="button" variant="outline" size="sm" onClick={() => setConfirming(false)}>Cancel</Button>
      </span>
      : <Button type="button" variant="outline" size="sm" aria-label={`Remove CPI for ${label}`} onClick={() => setConfirming(true)}>Remove</Button>}
    {state && !state.ok ? <span role="alert" className={styles.error}>{state.message}</span> : null}
  </form>;
}
