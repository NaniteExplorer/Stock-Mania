"use client";

import * as React from "react";
import { Checkbox } from "../../../components/ui/checkbox";
import { Button } from "../../../components/ui/button";
import type { ActionState } from "../../../src/ui/action-state";
import styles from "./insurance.module.css";

import { useKeptForm } from "@/ui/use-kept-form";
type Action = (previous: ActionState | null, form: FormData) => Promise<ActionState>;

/**
 * Deletes one policy after an explicit tick. Flat and secondary: the only raised
 * action on the page stays "Add policy". Wallet payments are never touched.
 */
export default function DeletePolicyForm({ action, policyId, name }: { action: Action; policyId: string; name: string }) {
  const [state, submit, pending] = React.useActionState<ActionState | null, FormData>(action, null);
  const submitKept = useKeptForm(submit, state);
  const [sure, setSure] = React.useState(false);
  return <form {...submitKept} className={styles.deleteForm}>
    <input type="hidden" name="policyId" value={policyId} />
    <Checkbox name="confirm" value="yes" checked={sure} onChange={(e) => setSure(e.target.checked)}
      label={`Delete the ${name} policy`} description="Its Wallet payments stay in Wallet; they just stop counting here." />
    <Button type="submit" variant="outline" size="sm" disabled={!sure || pending} loading={pending}>Delete policy</Button>
    {state && !state.ok && <p role="alert" className={styles.error}>{state.message}</p>}
  </form>;
}
