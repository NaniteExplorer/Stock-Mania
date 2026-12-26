"use client";

import * as React from "react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import type { ActionState } from "@/ui/action-state";
import styles from "@/ui/accounts/accounts.module.css";
import local from "@/ui/accounts/account-reset.module.css";
import { clearAccountImportsAction, deleteAccountAction } from "./actions";

import { useKeptForm } from "@/ui/use-kept-form";
export type AccountResetMode = "clear" | "delete";

export interface AccountResetTarget {
  id: string;
  name: string;
  /** Live import batches and the entries they wrote. */
  imports: number;
  importedEntries: number;
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString("en-IN")} ${n === 1 ? one : many}`;

/**
 * The typed-name confirmation for "Clear imported data" and "Delete account".
 *
 * The confirm button is enabled only once the name matches, but the server
 * re-checks the name, ownership and every delete refusal — this sheet is a
 * convenience, never the gate. Destructive action is flat danger text (CRED
 * style: danger is never raised).
 */
export function AccountResetDialog({
  mode,
  target,
  open,
  onOpenChange,
  from,
}: {
  mode: AccountResetMode;
  target: AccountResetTarget;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** "detail" when opened on the account page, so a delete can leave it. */
  from?: "detail";
}) {
  const action = mode === "clear" ? clearAccountImportsAction : deleteAccountAction;
  const [state, formAction, pending] = React.useActionState<ActionState | null, FormData>(
    (previous, formData) => action(previous, formData),
    null,
  );
  const formActionKept = useKeptForm(formAction, state);
  const [typed, setTyped] = React.useState("");
  const reported = React.useRef<ActionState | null>(null);
  const inputId = React.useId();

  React.useEffect(() => {
    if (!state || reported.current === state) return;
    reported.current = state;
    if (state.ok) {
      toast.success(state.message);
      onOpenChange(false);
    }
  }, [state, onOpenChange]);

  const counts = `${plural(target.imports, "import", "imports")} · ${plural(target.importedEntries, "entry", "entries")}`;
  const matches = typed.trim().length > 0 && typed.trim() === target.name.trim();

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) setTyped("");
        onOpenChange(next);
      }}
    >
      <DialogContent className={cn("border-(--border) bg-(--bg-surface) text-(--fg)", styles.confirm)}>
        <form {...formActionKept} className={local.form}>
          <input type="hidden" name="accountId" value={target.id} />
          {from && <input type="hidden" name="from" value={from} />}
          <DialogHeader>
            <p className={local.eyebrow}>{mode === "clear" ? "Clear imported data" : "Delete account"}</p>
            <DialogTitle>{mode === "clear" ? `Clear ${target.name}'s imports?` : `Delete ${target.name}?`}</DialogTitle>
            <DialogDescription asChild>
              <div className={local.body}>
                {mode === "clear" ? (
                  target.imports === 0 ? (
                    <p>This account has no imports to clear.</p>
                  ) : (
                    <p>
                      <strong className={local.counts}>{counts}</strong> will be removed. The account, its settings and
                      the entries you added by hand stay. You can import the same statements again afterwards.
                    </p>
                  )
                ) : (
                  <p>
                    This is permanent. {target.imports > 0 ? <><strong className={local.counts}>{counts}</strong> go with it. </> : null}
                    An account with entries you added by hand, trades, or transfers to another account can&apos;t be
                    deleted — close it instead.
                  </p>
                )}
              </div>
            </DialogDescription>
          </DialogHeader>

          <label htmlFor={inputId} className={local.label}>
            Type <span className={local.name}>{target.name}</span> to confirm
          </label>
          <input
            id={inputId}
            name="confirmName"
            className={local.input}
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            autoComplete="off"
            spellCheck={false}
            aria-invalid={state && !state.ok ? true : undefined}
            aria-describedby={state && !state.ok ? `${inputId}-error` : undefined}
          />
          {state && !state.ok && (
            <p id={`${inputId}-error`} role="alert" className={local.error}>
              {state.message}
            </p>
          )}

          <DialogFooter>
            <button type="button" data-role="cancel" onClick={() => onOpenChange(false)}>
              Cancel
            </button>
            <button type="submit" data-role="danger" className={local.danger} disabled={!matches || pending}>
              {pending ? "Working…" : mode === "clear" ? "Clear imports" : "Delete account"}
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
