"use client";

import * as React from "react";
import { DatePicker } from "@/ui/date-picker";
import { ProviderMark } from "@/ui/provider-picker";
import { findFinancialProvider } from "@/ui/providers";
import { CATEGORIES, categorySpec, insurersFor, type FieldSpec, type PolicyCategory } from "@/domain/insurance-catalog";
import { Input } from "../../../components/ui/input";
import { Dropdown } from "../../../components/ui/dropdown";
import { Field } from "../../../components/ui/field";
import { Button } from "../../../components/ui/button";
import type { ActionState } from "../../../src/ui/action-state";
import { DETAIL_PREFIX, OTHER_INSURER } from "./policy-form";
import styles from "./insurance.module.css";

type Action = (previous: ActionState | null, form: FormData) => Promise<ActionState>;

const CADENCES = [
  { value: "ANNUAL", label: "Every year" }, { value: "HALF_YEARLY", label: "Every six months" },
  { value: "QUARTERLY", label: "Every quarter" }, { value: "MONTHLY", label: "Every month" },
];
const CURRENCIES = [{ value: "INR", label: "INR — Rupee" }, { value: "USD", label: "USD — Dollar" }];
const NO_LINK = "";

/**
 * Add a policy in four short steps on one form: what is insured, who insures it,
 * the cover, and where Wallet already files its premiums. The action arrives as a
 * prop so this form never imports the server container.
 *
 * Choice groups are native radios and checkboxes under a `fieldset`/`legend`, so
 * arrow keys, screen readers and form submission all work without script.
 */
export default function AddPolicyForm({ action, expenseAccounts, accountsFailed = false }: {
  action: Action;
  expenseAccounts: readonly { id: string; name: string }[];
  accountsFailed?: boolean;
}) {
  const [state, submit, pending] = React.useActionState<ActionState | null, FormData>(action, null);
  const [category, setCategory] = React.useState<PolicyCategory>("HEALTH");
  const [insurerId, setInsurerId] = React.useState<string>("");
  const errors = state?.fieldErrors ?? {};
  const error = (name: string) => errors[name]?.[0];
  const spec = categorySpec(category);
  const insurers = insurersFor(category);

  // Changing category can make the chosen insurer ineligible (no LIC for a scooter).
  const pickCategory = (next: PolicyCategory) => {
    setCategory(next);
    if (insurerId && insurerId !== OTHER_INSURER && !insurersFor(next).some((i) => i.id === insurerId)) setInsurerId("");
  };

  return <form action={submit} className={styles.form} noValidate>
    <fieldset className={styles.step}>
      <legend className={styles.eyebrow}><span className={styles.stepNo}>01</span> What is insured</legend>
      <div className={styles.categoryGrid}>
        {CATEGORIES.map((c) => (
          <label key={c.id} className={styles.choice} data-selected={c.id === category || undefined}>
            <input type="radio" name="category" value={c.id} checked={c.id === category} onChange={() => pickCategory(c.id)} className={styles.srOnly} />
            <span className={styles.choiceTitle}>{c.label}</span>
            <span className={styles.choiceMeta}>{c.blurb}</span>
          </label>
        ))}
      </div>
      {error("category") && <p className={styles.error} role="alert">{error("category")}</p>}
    </fieldset>

    <fieldset className={styles.step}>
      <legend className={styles.eyebrow}><span className={styles.stepNo}>02</span> Insurer</legend>
      <div className={styles.insurerGrid}>
        {insurers.map((insurer) => {
          const provider = findFinancialProvider(insurer.id);
          return <label key={insurer.id} className={styles.insurer} data-selected={insurer.id === insurerId || undefined}>
            <input type="radio" name="insurerId" value={insurer.id} checked={insurer.id === insurerId} onChange={() => setInsurerId(insurer.id)} className={styles.srOnly} />
            {provider && <ProviderMark provider={provider} size={28} />}
            <span className={styles.insurerName}>{insurer.name}</span>
          </label>;
        })}
        <label className={styles.insurer} data-selected={insurerId === OTHER_INSURER || undefined}>
          <input type="radio" name="insurerId" value={OTHER_INSURER} checked={insurerId === OTHER_INSURER} onChange={() => setInsurerId(OTHER_INSURER)} className={styles.srOnly} />
          <span className={styles.otherMark} aria-hidden>+</span>
          <span className={styles.insurerName}>Someone else</span>
        </label>
      </div>
      {error("insurerId") && <p className={styles.error} role="alert">{error("insurerId")}</p>}
      {insurerId === OTHER_INSURER && <div className={styles.fieldRow}>
        <Field name="insurer" id="policy-insurer" label="Insurer name" error={error("insurer")} required>
          {(p) => <Input {...p} name="insurer" maxLength={120} autoFocus />}
        </Field>
      </div>}
    </fieldset>

    <fieldset className={styles.step}>
      <legend className={styles.eyebrow}><span className={styles.stepNo}>03</span> Cover</legend>
      <div className={styles.fieldGrid}>
        <Field name="insured" id="policy-insured" label="Whom it covers" error={error("insured")} required>
          {(p) => <Input {...p} name="insured" maxLength={120} placeholder={category.startsWith("MOTOR") ? "Self" : "Self + spouse"} />}
        </Field>
        <Field name="sumInsured" id="policy-sumInsured" label={spec.sumLabel} hint="Optional. Recorded, never scored." error={error("sumInsured")}>
          {(p) => <Input {...p} name="sumInsured" inputMode="decimal" placeholder="500000" />}
        </Field>
        <Field name="premium" id="policy-premium" label="Premium each time" hint="Optional. Blank means not known." error={error("premium")}>
          {(p) => <Input {...p} name="premium" inputMode="decimal" placeholder="18500" />}
        </Field>
        <Field name="cadence" id="policy-cadence" label="Premium due" error={error("cadence")}>
          {(p) => <Dropdown {...p} name="cadence" options={CADENCES} defaultValue="ANNUAL" />}
        </Field>
        <Field name="currency" id="policy-currency" label="Currency" error={error("currency")}>
          {(p) => <Dropdown {...p} name="currency" options={CURRENCIES} defaultValue="INR" />}
        </Field>
        <Field name="startsOn" id="policy-startsOn" label="Cover started" hint="Premiums fall due from this date." error={error("startsOn")} required>
          {(p) => <DatePicker {...p} name="startsOn" required />}
        </Field>
        <Field name="endsOn" id="policy-endsOn" label="Cover ends" hint="Optional. Blank while it renews." error={error("endsOn")}>
          {(p) => <DatePicker {...p} name="endsOn" />}
        </Field>
        <Field name="cancelNoticeDays" id="policy-cancelNoticeDays" label="Notice to cancel (days)" hint="Optional. Blank is not known, not zero." error={error("cancelNoticeDays")}>
          {(p) => <Input {...p} name="cancelNoticeDays" inputMode="numeric" />}
        </Field>
      </div>
      <div className={styles.fieldGrid} key={category}>
        {spec.fields.map((field) => <DetailField key={field.key} field={field} error={error(`${DETAIL_PREFIX}${field.key}`)} />)}
      </div>
    </fieldset>

    <fieldset className={styles.step}>
      <legend className={styles.eyebrow}><span className={styles.stepNo}>04</span> Premiums from Wallet</legend>
      <p className={styles.lede}>
        Pick the Wallet insurance account (or the category) where you record these premiums. Kosh counts what is there as
        <strong> paid so far</strong>. Nothing is posted, and cover is never added to your net worth.
      </p>
      {accountsFailed && <p className={styles.error} role="alert">Your categories could not be read. You can link payments later.</p>}
      <div className={styles.fieldGrid}>
        <Field name="premiumAccountId" id="policy-premiumAccountId" label="Wallet account or category" error={error("premiumAccountId")}>
          {(p) => <Dropdown {...p} name="premiumAccountId" defaultValue={NO_LINK} searchable
            options={[{ value: NO_LINK, label: "Don't link" }, ...expenseAccounts.map((a) => ({ value: a.id, label: a.name }))]} />}
        </Field>
        <Field name="premiumKeyword" id="policy-premiumKeyword" label="Description contains" hint="Optional. Use it when several policies share one category, e.g. “Star Health”." error={error("premiumKeyword")}>
          {(p) => <Input {...p} name="premiumKeyword" maxLength={60} />}
        </Field>
      </div>
    </fieldset>

    <div className={styles.footer}>
      <Button type="submit" size="lg" loading={pending} disabled={pending}>Add policy</Button>
      {state && <p role="status" className={state.ok ? styles.ok : styles.error}>{state.message}</p>}
    </div>
  </form>;
}

/** One category field. Multi-choice is a row of square toggles; the rest use the library controls. */
function DetailField({ field, error }: { field: FieldSpec; error?: string }) {
  const name = `${DETAIL_PREFIX}${field.key}`;
  const id = `policy-d-${field.key}`;
  if (field.type === "multi") {
    return <fieldset className={styles.multi} aria-describedby={error ? `${id}-error` : undefined}>
      <legend className={styles.fieldLegend}>{field.label}</legend>
      <div className={styles.toggles}>
        {field.options.map((option) => (
          <label key={option.value} className={styles.toggle}>
            <input type="checkbox" name={name} value={option.value} className={styles.srOnly} aria-invalid={error ? true : undefined} />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
      {error && <p id={`${id}-error`} className={styles.error} role="alert">{error}</p>}
    </fieldset>;
  }
  const hint = "hint" in field ? field.hint : undefined;
  return <Field name={name} id={id} label={field.type === "integer" && field.suffix ? `${field.label} (${field.suffix})` : field.label} hint={hint} error={error}>
    {(p) => {
      switch (field.type) {
        case "choice":
          return <Dropdown {...p} name={name} defaultValue="" options={[{ value: "", label: "Not entered" }, ...field.options]} />;
        case "integer":
          return <Input {...p} name={name} inputMode="numeric" />;
        case "registration":
          return <Input {...p} name={name} autoCapitalize="characters" spellCheck={false} placeholder="MH 12 AB 1234" />;
        default:
          return <Input {...p} name={name} maxLength={field.max} placeholder={field.placeholder} />;
      }
    }}
  </Field>;
}
