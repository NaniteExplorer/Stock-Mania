"use client";

import { useActionState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import type { ScheduleFormState } from "./actions";
import styles from "@/components/ui/schedule-board.module.css";

import { useKeptForm } from "@/ui/use-kept-form";
/**
 * A server-action form that reports the action's validation error or success
 * in a polite live region. Fields are rendered by the server page as children.
 */
export function ActionForm({ action, submit, variant = "outline", children, className }: {
  action: (previous: ScheduleFormState | null, form: FormData) => Promise<ScheduleFormState>;
  submit: string;
  variant?: "default" | "outline" | "destructive";
  children?: ReactNode;
  className?: string;
}) {
  const [state, formAction, pending] = useActionState(action, null);
  const formActionKept = useKeptForm(formAction, state);
  return (
    <form {...formActionKept} className={className ?? styles.form} aria-busy={pending}>
      {children}
      <Button type="submit" variant={variant} size="sm" disabled={pending}>{pending ? "Saving…" : submit}</Button>
      <p className={state?.error ? styles.error : styles.status} role="status" aria-live="polite">
        {state?.error ?? state?.message ?? ""}
      </p>
    </form>
  );
}
