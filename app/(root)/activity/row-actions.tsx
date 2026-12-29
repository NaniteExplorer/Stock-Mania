"use client";

import * as React from "react";
import { Button } from "@/components/ui/button";
import type { ActionState } from "@/ui/action-state";
import type { VerbState } from "@/app/activity.usecases";
import { redoActivityAction, undoActivityAction } from "./actions";
import { ActivityCommandContext } from "./activity-grid";
import { ActivityLockedSource, ActivitySettingsLink } from "./_components/activity-row-badges";
import styles from "./activity.module.css";

import { useKeptForm } from "@/ui/use-kept-form";
/**
 * Undo / Redo for one row. A disabled verb is never hidden and always carries its
 * reason as visible text (DESIGN §9e). Class A undo asks once, inline.
 *
 * The grid's `Ctrl+Z` / `Ctrl+Y` (§6.1) arrive through `ActivityCommandContext` and press
 * these same controls: undo opens the inline confirmation with focus on its Undo button,
 * redo submits this row's Redo form. `Esc` or Cancel returns focus to the grid.
 *
 * A Wallet-synced row shows only its lock (RULES §11.5): no Undo, no Redo; the server
 * refuses them too. A Settings (class B) row links to Settings beside its reason.
 */
export default function RowActions({ requestId, undo, redo, sourceOwned = false, settings = false }: {
  requestId: string; undo: VerbState; redo: VerbState; sourceOwned?: boolean; settings?: boolean;
}) {
  const [undoState, undoAction, undoPending] = React.useActionState<ActionState | null, FormData>(undoActivityAction.bind(null, requestId), null);
  const undoActionKept = useKeptForm(undoAction, undoState);
  const [redoState, redoAction, redoPending] = React.useActionState<ActionState | null, FormData>(redoActivityAction, null);
  const redoActionKept = useKeptForm(redoAction, redoState);
  const [confirming, setConfirming] = React.useState(false);
  const { command, returnFocus } = React.useContext(ActivityCommandContext);
  const [dismissed, setDismissed] = React.useState<number | null>(null);
  // Stable, so React attaches it once: focus moves to Undo when the key opens the
  // confirmation, and is not pulled back on every later render.
  const focusOnMount = React.useCallback((button: HTMLButtonElement | null) => button?.focus(), []);
  const reasonId = `undo-reason-${requestId}`;
  const redoReasonId = `redo-reason-${requestId}`;
  const result = undoState ?? redoState;

  // Ctrl+Z on this row: the same inline confirmation a click opens, never a direct undo.
  const keyed = !!command && command.verb === "undo" && command.requestId === requestId && command.nonce !== dismissed;
  const showConfirm = undo.available && (confirming || keyed);
  const cancel = () => {
    setConfirming(false);
    if (command) setDismissed(command.nonce);
    if (keyed) returnFocus();
  };

  // Ctrl+Y on this row: submit the existing Redo form (redo has no confirmation, §9e).
  React.useEffect(() => {
    if (command?.verb === "redo" && command.requestId === requestId && redo.available) redoActionKept.ref.current?.requestSubmit();
  }, [command, requestId, redo.available, redoActionKept.ref]);

  if (sourceOwned) return <ActivityLockedSource />;
  if (settings && !undo.available && !redo.available) return <ActivitySettingsLink reasonId={reasonId} reason={undo.reason} />;

  return <div className={styles.verbs}>
    {undo.available
      ? showConfirm
        ? <form {...undoActionKept} className={styles.confirm}
          onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); cancel(); } }}>
          <span className={styles.note}>Undo this whole change? It is all or nothing.</span>
          <Button type="submit" size="xs" className={styles.ghostStrong} disabled={undoPending} ref={keyed ? focusOnMount : undefined}>Undo</Button>
          <Button type="button" size="xs" variant="outline" className={styles.ghost} onClick={cancel}>Cancel</Button>
        </form>
        : <Button type="button" size="xs" variant="outline" className={styles.ghost} onClick={() => setConfirming(true)}>Undo</Button>
      : <><Button type="button" size="xs" variant="outline" className={styles.ghost} disabled aria-describedby={reasonId}>Undo</Button>
        <span id={reasonId} className={styles.reason}>{undo.reason}</span></>}
    {redo.available
      ? <form {...redoActionKept}><Button type="submit" size="xs" variant="outline" className={styles.ghost} disabled={redoPending}>Redo</Button></form>
      : <span id={redoReasonId} className={styles.srOnly}>Redo: {redo.reason}</span>}
    <span aria-live="polite" className={result && !result.ok ? styles.refused : styles.ok}>{result?.message ?? ""}</span>
  </div>;
}
