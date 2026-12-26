"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import type { ActionState } from "@/ui/action-state";
import { removeJournalEntryAction, restoreJournalEntryAction } from "./actions";
import styles from "./journal.module.css";

import { useKeptForm } from "@/ui/use-kept-form";
/** Remove is a tombstone, undone from "Removed entries", so it needs no typed confirmation (DESIGN §7) — just an armed two-step confirm. */
export function RemoveEntryButton({ id, title }: { id: string; title: string }) {
  const [armed, setArmed] = React.useState(false);
  const [state, action, pending] = React.useActionState<ActionState | null, FormData>(removeJournalEntryAction, null);
  const actionKept = useKeptForm(action, state);
  if (!armed) return <Button type="button" variant="ghost" size="xs" onClick={() => setArmed(true)} aria-label={`Remove ${title}`}>Remove</Button>;
  return <form {...actionKept} className={styles.inlineForm}>
    <input type="hidden" name="id" value={id} />
    <Button type="submit" variant="destructive" size="xs" loading={pending} disabled={pending} aria-label={`Confirm remove ${title}`}>Confirm remove</Button>
    <Button type="button" variant="ghost" size="xs" onClick={() => setArmed(false)}>Keep</Button>
    {state && !state.ok && <span role="status" className={styles.error}>{state.message}</span>}
  </form>;
}

export function RestoreEntryButton({ id, title }: { id: string; title: string }) {
  const [state, action, pending] = React.useActionState<ActionState | null, FormData>(restoreJournalEntryAction, null);
  const actionKept = useKeptForm(action, state);
  return <form {...actionKept} className={styles.inlineForm}>
    <input type="hidden" name="id" value={id} />
    <Button type="submit" variant="outline" size="xs" loading={pending} disabled={pending} aria-label={`Restore ${title}`}>Restore</Button>
    {state && <span role="status" className={state.ok ? styles.ok : styles.error}>{state.message}</span>}
  </form>;
}
