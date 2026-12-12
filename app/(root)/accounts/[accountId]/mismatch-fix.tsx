"use client";

import * as React from "react";
import { Undo2 } from "lucide-react";
import { ActionForm, SubmitButton } from "@/ui/action-form";
import type { MismatchFixState } from "../actions";
import { undoMismatchFixAction } from "../actions";

type FixAction = (previous: MismatchFixState | null, formData: FormData) => Promise<MismatchFixState>;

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

  if (undoId) {
    return (
      <ActionForm
        action={undoMismatchFixAction}
        fields={{ accountId, requestId: undoId }}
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
      action={action}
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
