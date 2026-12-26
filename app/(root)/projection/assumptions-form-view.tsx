"use client";

import { DatePicker } from "@/ui/date-picker";
import * as React from "react";
import { Field } from "@/components/ui/field";
import { FormModal } from "@/components/ui/form-modal";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { Panel } from "@/components/ui/page-shell";
import type { ActionState } from "@/ui/action-state";
import { saveAssumptionsAction } from "./actions";

import { useKeptForm } from "@/ui/use-kept-form";
export interface AssumptionFieldView {
  readonly key: string;
  readonly label: string;
  readonly unit: string;
  /** The stored value as typed text; empty means unknown. */
  readonly text: string;
  /** The value as read on the page, e.g. "₹45,000.00 a month". */
  shown: string;
  /** Who said so: "Cited: …", "You", or empty when unknown. */
  readonly sourceNote: string;
}

export interface AssumptionsFormProps {
  readonly fields: readonly AssumptionFieldView[];
  /** The current age, derived from the date of birth, or null when none is given. */
  readonly currentAge: number | null;
  readonly npsVerifiedOn: string;
}

/** The stored assumptions, with the editor behind a button. */
export default function AssumptionsForm({ fields, currentAge, npsVerifiedOn }: AssumptionsFormProps) {
  return (
    <Panel title="Assumptions" info="A value you leave empty stays unknown. The projection names what is missing instead of assuming it."
      actions={<FormModal label="Edit assumptions" id="assumptions" title="Assumptions" description="Leave a field empty when you do not know it.">
        <AssumptionFields fields={fields} currentAge={currentAge} npsVerifiedOn={npsVerifiedOn} />
      </FormModal>}>
      <dl className="grid gap-x-8 gap-y-3 text-sm sm:grid-cols-2">
        <div className="flex items-baseline justify-between gap-3">
          <dt className="text-(--fg-secondary)">Current age</dt>
          <dd className="tabular-nums">{currentAge ?? "Add your date of birth in Settings"}</dd>
        </div>
        {fields.map((f) => (
          <div key={f.key} className="flex items-baseline justify-between gap-3">
            <dt className="text-(--fg-secondary)">{f.label}</dt>
            <dd className="text-right tabular-nums">
              {f.shown || "Unknown"}
              {f.text && f.sourceNote && <span className="block text-xs text-(--fg-muted)">{f.sourceNote}</span>}
            </dd>
          </div>
        ))}
        <div className="flex items-baseline justify-between gap-3">
          <dt className="text-(--fg-secondary)">NPS shares verified on</dt>
          <dd className="tabular-nums">{npsVerifiedOn || "Not verified"}</dd>
        </div>
      </dl>
    </Panel>
  );
}

/** Inside the modal so a save can close it. Empty fields are saved as unknown, never as zero. */
function AssumptionFields({ fields, currentAge, npsVerifiedOn }: AssumptionsFormProps) {
  const [state, action, pending] = React.useActionState<ActionState | null, FormData>(saveAssumptionsAction, null);
  const actionKept = useKeptForm(action, state);
  const errors = state?.fieldErrors ?? {};
  return (
    <form {...actionKept} aria-label="Assumptions" className="grid gap-4 md:grid-cols-2">
      <p className="text-sm text-(--fg-secondary) md:col-span-2">
        {currentAge === null
          ? "Current age is unknown: add your date of birth in Settings."
          : `Current age ${currentAge}, from your date of birth.`}
      </p>
      {fields.map((f) => (
        <Field key={f.key} name={f.key} label={`${f.label} (${f.unit})`} hint={f.sourceNote || "Unknown"} error={errors[f.key]?.[0]}>
          {(p) => <Input {...p} name={f.key} inputMode="decimal" defaultValue={f.text} />}
        </Field>
      ))}
      <Field name="npsVerifiedOn" label="NPS shares verified on" hint="The day you checked both against the PFRDA rules." error={errors.npsVerifiedOn?.[0]}>
        {(p) => <DatePicker {...p} name="npsVerifiedOn" defaultValue={npsVerifiedOn} />}
      </Field>
      <div className="flex items-center gap-3 md:col-span-2">
        <Button type="submit" loading={pending} disabled={pending}>Save assumptions</Button>
        <p role="status" aria-live="polite" className={state ? (state.ok ? "text-sm text-(--gain)" : "text-sm text-(--loss)") : undefined}>{state?.message}</p>
      </div>
    </form>
  );
}
