"use client";

import * as React from "react";
import { Check, Eye, EyeOff } from "lucide-react";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { ActionForm, SubmitButton } from "@/ui/action-form";
import type { ActionState } from "@/ui/action-state";
import { saveStatementPasswordAction } from "../actions";

/** The ⓘ panel's form: note, password with show/hide, and an inline saved signal. */
export default function StatementPasswordForm({
  accountId,
  hint,
  hasPassword,
}: {
  accountId: string;
  hint: string | null;
  hasPassword: boolean;
}) {
  const [visible, setVisible] = React.useState(false);
  const [result, setResult] = React.useState<ActionState | null>(null);
  const onResult = React.useCallback((state: ActionState) => {
    setResult(state);
    setVisible(false);
  }, []);

  return (
    <ActionForm
      action={saveStatementPasswordAction}
      fields={{ accountId }}
      className="grid gap-3"
      onResult={onResult}
    >
      <>
        <Field
          name="hint"
          label="How the password is made"
          hint="A note for you, e.g. the bank's rule. Leave blank to keep the current note."
        >
          {(props) => (
            <Input {...props} name="hint" defaultValue={hint ?? ""} maxLength={200} placeholder="Customer ID" />
          )}
        </Field>
        <Field
          name="password"
          label="Password"
          hint={hasPassword ? "Leave blank to keep the saved one." : "Saved encrypted. Never shown again."}
        >
          {(props) => (
            <div className="relative">
              <Input
                {...props}
                name="password"
                type={visible ? "text" : "password"}
                autoComplete="new-password"
                maxLength={256}
                className="pr-11"
                onChange={() => setResult(null)}
              />
              <button
                type="button"
                onClick={() => setVisible((v) => !v)}
                aria-label={visible ? "Hide password" : "Show password"}
                aria-pressed={visible}
                className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-(--fg-muted) hover:text-(--fg) focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-(--pop-accent)"
              >
                {visible ? <EyeOff className="h-4 w-4" aria-hidden /> : <Eye className="h-4 w-4" aria-hidden />}
              </button>
            </div>
          )}
        </Field>
        {hasPassword && <Checkbox name="forget" label="Forget the saved password" />}
        <SubmitButton className="h-10 px-4 text-xs">Save</SubmitButton>
        {result && (
          <p
            role="status"
            className={
              result.ok
                ? "flex items-center gap-2 border-l-2 border-(--pop-accent) bg-(--pop-accent)/10 px-3 py-2 text-xs font-medium text-(--fg)"
                : "border-l-2 border-(--loss) bg-(--loss)/10 px-3 py-2 text-xs text-(--fg)"
            }
          >
            {result.ok && <Check className="h-3.5 w-3.5 text-(--pop-accent)" aria-hidden />}
            {result.message}
          </p>
        )}
      </>
    </ActionForm>
  );
}
