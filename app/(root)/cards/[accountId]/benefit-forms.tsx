"use client";

import * as React from "react";
import { Field } from "@/components/ui/field";
import { useKeptForm } from "@/ui/use-kept-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dropdown } from "@/components/ui/dropdown";
import { ActionForm, SubmitButton } from "@/ui/action-form";
import { linkCardProductAction, logLoungeVisitAction, removeLoungeVisitAction, type CardActionState } from "../actions";

function Status({ state }: { state: CardActionState | null }) {
  return (
    <p role="status" aria-live="polite" className={state && !state.ok ? "text-xs text-(--loss)" : "text-xs text-(--fg-muted)"}>
      {state?.message ?? ""}
    </p>
  );
}

/** Picks which catalog card this is. The list is searchable; an empty choice clears it. */
export function LinkProductForm({
  cardAccountId,
  current,
  suggested,
  choices,
}: {
  cardAccountId: string;
  current: string | null;
  /** A name-based guess, preselected until the owner confirms or changes it. */
  suggested: string | null;
  choices: readonly { id: string; label: string; issuer: string }[];
}) {
  const [state, action, pending] = React.useActionState<CardActionState | null, FormData>(linkCardProductAction, null);
  const kept = useKeptForm(action, state);
  const options = React.useMemo(
    () => [
      { value: "", label: "Not matched" },
      ...[...choices]
        .sort((a, b) => a.issuer.localeCompare(b.issuer))
        .map((choice) => ({ value: choice.id, label: choice.label, group: choice.issuer })),
    ],
    [choices],
  );

  return (
    <form {...kept} className="grid gap-4 md:grid-cols-[1fr_auto] md:items-end">
      <input type="hidden" name="accountId" value={cardAccountId} />
      <Field name="productId" label="Which card is this?" error={state?.fieldErrors?.productId?.[0]}>
        {(props) => (
          <Dropdown {...props} name="productId" defaultValue={current ?? suggested ?? ""} options={options} searchable />
        )}
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" loading={pending}>{current ? "Change card" : "Match card"}</Button>
        <Status state={state} />
      </div>
    </form>
  );
}

/** Logs a lounge visit. Only the scopes the card actually offers are listed. */
export function LogVisitForm({
  cardAccountId,
  scopes,
  today,
}: {
  cardAccountId: string;
  scopes: readonly ("domestic" | "international")[];
  today: string;
}) {
  const [state, action, pending] = React.useActionState<CardActionState | null, FormData>(logLoungeVisitAction, null);
  const kept = useKeptForm(action, state);
  const errors = state?.fieldErrors ?? {};
  return (
    <form {...kept} className="grid gap-4 md:grid-cols-4 md:items-end">
      <input type="hidden" name="accountId" value={cardAccountId} />
      <Field name="benefitKey" label="Lounge" error={errors.benefitKey?.[0]} required>
        {(props) => (
          <Dropdown
            {...props}
            name="benefitKey"
            defaultValue={`lounge:${scopes[0] ?? "domestic"}`}
            required
            options={scopes.map((scope) => ({ value: `lounge:${scope}`, label: scope === "domestic" ? "Domestic" : "International" }))}
          />
        )}
      </Field>
      <Field name="usedOn" label="Visited on" error={errors.usedOn?.[0]} required>
        {(props) => <Input {...props} name="usedOn" type="date" max={today} defaultValue={today} required />}
      </Field>
      <Field name="quantity" label="Visits" error={errors.quantity?.[0]} required>
        {(props) => <Input {...props} name="quantity" inputMode="numeric" className="tabular-nums" defaultValue="1" required />}
      </Field>
      <Field name="note" label="Note" error={errors.note?.[0]}>
        {(props) => <Input {...props} name="note" maxLength={200} placeholder="e.g. Delhi T3" />}
      </Field>
      <div className="flex flex-wrap items-center gap-3 md:col-span-4">
        <Button type="submit" loading={pending}>Log visit</Button>
        <Status state={state} />
      </div>
    </form>
  );
}

export function RemoveVisitButton({ cardAccountId, useId, label }: { cardAccountId: string; useId: string; label: string }) {
  return (
    <ActionForm
      action={removeLoungeVisitAction}
      fields={{ accountId: cardAccountId, useId }}
      confirm={{ title: "Remove this visit?", body: `${label} will no longer count against the quota.`, confirmLabel: "Remove visit", tone: "danger" }}
    >
      <SubmitButton tone="danger">Remove</SubmitButton>
    </ActionForm>
  );
}
