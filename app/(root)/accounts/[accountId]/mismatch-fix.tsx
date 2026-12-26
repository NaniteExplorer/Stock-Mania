"use client";

import * as React from "react";
import { Undo2 } from "lucide-react";
import { toast } from "sonner";
import { ActionForm, SubmitButton } from "@/ui/action-form";
import type { MismatchFixState } from "../actions";
import { undoMismatchFixAction } from "../actions";

type FixAction = (previous: MismatchFixState | null, formData: FormData) => Promise<MismatchFixState>;

/** One message at a time: an older fix cannot be undone once a newer one has run. */
const FIX_TOAST = "mismatch-fix";
/** The message and the strip can both offer Undo, so only one may run. */
let undoing = false;

async function undoFix(accountId: string, requestId: string): Promise<MismatchFixState> {
  if (undoing) return { ok: false, message: "Undo is already running." };
  undoing = true;
  try {
    const data = new FormData();
    data.set("accountId", accountId);
    data.set("requestId", requestId);
    return await undoMismatchFixAction(null, data);
  } catch {
    return { ok: false, message: "Undo did not go through. Check your connection and try again." };
  } finally {
    undoing = false;
  }
}

/**
 * Announced here, not by the form: a fix that settles the strip removes the
 * component before its own toast or Undo button could show.
 */
function announce(message: string, accountId: string, requestId: string | undefined, onUndone: () => void): void {
  if (!requestId) {
    toast.success(message, { id: FIX_TOAST });
    return;
  }
  const action = {
    label: "Undo",
    onClick: (event: React.MouseEvent) => {
      // The message stays until the answer is in, so a failed Undo can be tried again.
      event.preventDefault();
      if (undoing) return;
      void undoFix(accountId, requestId).then((undone) => {
        if (undone.ok) {
          toast.success(undone.message, { id: FIX_TOAST, duration: 5_000, action: undefined });
          onUndone();
        } else toast.error(undone.message, { id: FIX_TOAST, duration: 15_000, action });
      });
    },
  };
  toast.success(message, { id: FIX_TOAST, duration: 15_000, action });
}

/**
 * One confirmed fix on the bank-check strip (amendment 2026-12-12e), and its
 * Undo once it has run. The submit button carries `decision=CONFIRM`, which the
 * server requires — the dialog alone is not the guard.
 */
export function MismatchFix({
  accountId,
  action,
  fields,
  label,
  confirm,
  icon,
}: {
  accountId: string;
  action: FixAction;
  fields: Record<string, string>;
  label: string;
  confirm: { title: string; body: string; confirmLabel: string; tone?: "danger" | "normal" };
  icon?: React.ReactNode;
}) {
  const [undoId, setUndoId] = React.useState<string | null>(null);

  const run: FixAction = async (previous, data) => {
    const result = await action(previous, data);
    if (result.ok) announce(result.message, accountId, result.requestId, () => setUndoId(null));
    return result;
  };

  if (undoId) {
    return (
      <ActionForm
        quiet
        action={async () => {
          const result = await undoFix(accountId, undoId);
          if (result.ok) toast.success(result.message, { id: FIX_TOAST, duration: 5_000, action: undefined });
          return result;
        }}
        onResult={(state) => {
          if (state.ok) setUndoId(null);
        }}
      >
        <SubmitButton icon={<Undo2 aria-hidden />} className="h-10 px-4 text-xs">
          Undo
        </SubmitButton>
      </ActionForm>
    );
  }

  return (
    <ActionForm
      quiet
      action={run}
      fields={{ accountId, ...fields }}
      confirm={confirm}
      onResult={(state) => {
        const { requestId } = state as MismatchFixState;
        if (state.ok && requestId) setUndoId(requestId);
      }}
    >
      <SubmitButton name="decision" value="CONFIRM" icon={icon} className="h-10 px-4 text-xs">
        {label}
      </SubmitButton>
    </ActionForm>
  );
}
