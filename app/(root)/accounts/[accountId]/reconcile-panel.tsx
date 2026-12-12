"use client";

import { DatePicker } from "@/ui/date-picker";
import * as React from "react";
import { Scale } from "lucide-react";
import { Field } from "@/components/ui/field";
import { Panel } from "@/components/ui/page-shell";
import { Input } from "@/components/ui/input";
import { ActionForm, SubmitButton } from "@/ui/action-form";
import type { ActionState } from "@/ui/action-state";
import { reconcileAccountAction } from "../actions";

/**
 * Reconciliation against a typed closing balance. Reports only: the frozen
 * "book the difference" button was removed in amendment 2026-12-12e in favour of
 * the self-healing balance adjustment on the bank-check strip.
 *
 * This control existed as a server action for the whole of Phase 2 with nothing
 * on any screen calling it. The reason it needs a client component is the
 * two-step shape: reconciling *reports* a difference and changes nothing, and
 * only once the user has seen that report does booking an adjustment make sense
 * as an offer. A single form could not do that without either hiding the report
 * or posting something nobody asked for.
 *
 * The date and closing balance are lifted into state so the second form submits
 * the same two values the first was told about, without the user retyping them.
 */
export default function ReconcilePanel({
  accountId,
  today,
}: {
  accountId: string;
  accountName: string;
  today: string;
}) {
  const [report, setReport] = React.useState<ActionState | null>(null);
  const [asOf, setAsOf] = React.useState(today);
  const [closing, setClosing] = React.useState("");

  const settled = report?.ok === true;
  const differs = report !== null && !report.ok && closing !== "";

  return (
    <Panel
      title="Reconcile against a statement"
      description="Type the closing balance your bank prints. Nothing is changed — you are told the difference, and what to do about it."
    >
      <ActionForm
        action={reconcileAccountAction}
        fields={{ accountId }}
        quiet
        className="grid gap-4 md:grid-cols-3"
        onResult={setReport}
      >
        <>
          <Field name="asOf" label="Statement date" required>
            {(props) => (
              <DatePicker
                {...props}
                name="asOf"
                value={asOf}
                max={today}
                onChange={(event) => setAsOf(event.target.value)}
                required
              />
            )}
          </Field>

          <Field
            name="statementClosing"
            label="Closing balance"
            hint="As printed, without the currency symbol."
            required
          >
            {(props) => (
              <Input
                {...props}
                name="statementClosing"
                className="tabular-nums"
                inputMode="decimal"
                placeholder="48250.75"
                value={closing}
                onChange={(event) => setClosing(event.target.value)}
                required
              />
            )}
          </Field>

          <div className="flex items-end">
            <SubmitButton icon={<Scale aria-hidden />} className="h-12 w-full px-4 text-xs">
              Check the difference
            </SubmitButton>
          </div>
        </>
      </ActionForm>

      {report && (
        <div
          className={
            settled
              ? "mt-4 rounded-xl border border-(--gain)/30 bg-(--gain)/5 p-4"
              : "mt-4 rounded-xl border border-(--warn)/30 bg-(--warn)/5 p-4"
          }
          role="status"
        >
          <p className={settled ? "text-sm text-(--gain)" : "text-sm text-(--warn)"}>
            {report.message}
          </p>

          {differs && (
            <p className="mt-3 border-t border-(--border-subtle) pt-3 text-xs text-(--fg-secondary)">
              To fix a difference, use the bank check at the top of this page: it finds extra copies
              and missing rows first, and only then offers a balance adjustment that updates itself.
            </p>
          )}
        </div>
      )}
    </Panel>
  );
}
