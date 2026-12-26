"use client";

import * as React from "react";
import { WalletSettingsLink } from "./wallet-settings-link";
import Link from "next/link";
import { rupee } from "@/core/format";
import {
  describeTenure,
  maturityFromTenure,
  parseDate,
  parseTenure,
  previewFixedDeposit,
  previewRecurringDeposit,
  tenureBetween,
  type DepositPreview,
} from "@/domain/deposit-entry";
import type { CompoundingFrequency } from "@/domain/deposits";
import { DatePicker } from "@/ui/date-picker";
import { ProviderPicker } from "@/ui/provider-picker";
import { Field } from "@/components/ui/field";
import { useReportToModal } from "@/ui/form-modal-context";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Dropdown } from "@/components/ui/dropdown";
import { Checkbox } from "@/components/ui/checkbox";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { openDepositAction, type DepositActionState } from "./actions";
import type { DepositKindValue } from "./deposit-schema";
import styles from "@/ui/deposits/deposit-form.module.css";
import { formatIsoDate } from "../investments/display-format";

/** An account a new deposit can be paid from. */
export interface FundingAccount {
  id: string;
  label: string;
}

/** A Wallet account the new deposit can be linked to. Every account is listed. */
export interface WalletAccountChoice {
  walletAccountId: string;
  name: string;
  type: string;
  archived: boolean;
  /** Name of the Kosh account it is already linked to, or null. */
  linkedTo: string | null;
}

const NO_WALLET_LINK = "";

/** PPF rate notified for the current quarter (MoF). Pre-fill only; the user can change it. */
const PPF_CURRENT_RATE = "7.1";

const KINDS: readonly { id: DepositKindValue; title: string; meta: string }[] = [
  { id: "FIXED_DEPOSIT", title: "Fixed deposit", meta: "Lump sum, fixed tenure" },
  { id: "RECURRING_DEPOSIT", title: "Recurring deposit", meta: "Same amount every month" },
  { id: "PPF", title: "PPF", meta: "15-year public provident fund" },
  { id: "EPF", title: "EPF", meta: "Employer provident fund" },
  { id: "NPS", title: "NPS", meta: "National pension system" },
];

const COMPOUNDING = [
  { value: "QUARTERLY", label: "Quarterly (Indian bank default)" },
  { value: "MONTHLY", label: "Monthly" },
  { value: "HALF_YEARLY", label: "Half-yearly" },
  { value: "ANNUALLY", label: "Annually" },
  { value: "DAILY", label: "Daily" },
  { value: "AT_MATURITY", label: "At maturity" },
];

const NOT_FUNDED = "";

type Mode = "NEW" | "EXISTING";
type Term = "TENURE" | "DATE";

/**
 * Add a deposit, kind first.
 *
 * The earlier form showed all fifteen fields for every kind, on the theory that
 * hiding the instalment box would make someone think RDs were unsupported. In use
 * it did the opposite: an EPF holder was asked for a principal, a maturity date and
 * a compounding frequency, none of which exist for EPF. Picking the kind first and
 * then showing only its fields replaces that decision (see the plan,
 * `_architecture/requirements/deposits-entry-redesign.md`).
 *
 * Derived values are shown, never typed twice: an FD takes a tenure *or* a maturity
 * date and displays the other; an RD's maturity date follows from its months. The
 * preview asks the domain's own deposit classes for the figure, so it matches what
 * the deposits page computes afterwards.
 */
export default function AddDepositForm({
  fundingAccounts,
  fundingFailed = false,
  walletAccounts = null,
  today,
}: {
  fundingAccounts: readonly FundingAccount[];
  fundingFailed?: boolean;
  /** Null when Wallet is not connected or could not be read. */
  walletAccounts?: readonly WalletAccountChoice[] | null;
  /** Today in IST, ISO — the default opening date for a deposit opened just now. */
  today: string;
}) {
  const [formKey, setFormKey] = React.useState(0);
  const [state, submit, pending] = React.useActionState<DepositActionState | null, FormData>(
    async (previous, form) => {
      const result = await openDepositAction(previous, form);
      if (result.ok) setFormKey((key) => key + 1);
      return result;
    },
    null,
  );
  useReportToModal(state, { pending });

  return (
    <div className={styles.form}>
      <DepositFields
        key={formKey}
        submit={submit}
        pending={pending}
        state={state}
        fundingAccounts={fundingAccounts}
        fundingFailed={fundingFailed}
        walletAccounts={walletAccounts}
        today={today}
      />
    </div>
  );
}

function DepositFields({
  submit,
  pending,
  state,
  fundingAccounts,
  fundingFailed,
  walletAccounts,
  today,
}: {
  submit: (form: FormData) => void;
  pending: boolean;
  state: DepositActionState | null;
  fundingAccounts: readonly FundingAccount[];
  fundingFailed: boolean;
  walletAccounts: readonly WalletAccountChoice[] | null;
  today: string;
}) {
  const [kind, setKind] = React.useState<DepositKindValue>("FIXED_DEPOSIT");
  const [mode, setMode] = React.useState<Mode>("NEW");
  const [term, setTerm] = React.useState<Term>("TENURE");
  // Controlled, so a failed submission keeps what the user typed.
  // Slice 3c: one idempotency key per mount of this form (it remounts after a
  // success), so a double click, retry or resend saves one deposit. Minted on the
  // first submit, in the browser, so server and client markup never differ.
  const idempotencyKey = React.useRef<string | null>(null);
  // By hand, not `action=`: React resets uncontrolled fields after an action, refusals included.
  const submitOnce = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    idempotencyKey.current ??= crypto.randomUUID();
    form.set("idempotencyKey", idempotencyKey.current);
    React.startTransition(() => submit(form));
  };
  const [values, setValues] = React.useState<Record<string, string>>({
    name: "",
    openedOn: today,
    rate: "",
    principal: "",
    tenureYears: "",
    tenureMonths: "",
    tenureDays: "",
    maturesOn: "",
    instalment: "",
    months: "",
    prematurePenalty: "1",
    payout: "CUMULATIVE",
    compounding: "QUARTERLY",
    accrualBasis: "COMPOUND",
    npsTier: "TIER_I",
    fundedFromAccountId: NOT_FUNDED,
    // Slice 3b: optional SIP (PPF / EPF / NPS).
    sip_amount: "",
    sip_frequency: "MONTHLY",
    sip_from: today,
    sip_mode: "AUTO",
    sip_employee: "",
    sip_employer: "",
    sip_voluntary: "",
    sip_fromAccountId: NOT_FUNDED,
    walletAccountId: NO_WALLET_LINK,
    rdPaymentMode: "AUTO",
    schemeWalletSync: "",
    sip_modeBefore: "",
  });
  const [sipOn, setSipOn] = React.useState(false);
  const set = (name: string) => (value: string) => setValues((current) => ({ ...current, [name]: value }));
  const onInput = (name: string) => (event: React.ChangeEvent<HTMLInputElement>) => set(name)(event.target.value);

  const errors = state && !state.ok ? state.fieldErrors ?? {} : {};
  const error = (name: string) => errors[name]?.find((message) => message.length > 0);

  const opened = parseDate(values.openedOn);
  const tenure = parseTenure(values.tenureYears, values.tenureMonths, values.tenureDays);
  const typedMaturity = parseDate(values.maturesOn);
  const fdMaturity = term === "TENURE" ? (opened && tenure ? maturityFromTenure(opened, tenure) : null) : typedMaturity;
  const derivedTenure = term === "DATE" && opened && typedMaturity ? tenureBetween(opened, typedMaturity) : null;
  const compounding = values.compounding as CompoundingFrequency;

  const preview: DepositPreview | null = (() => {
    if (!opened) return null;
    if (kind === "FIXED_DEPOSIT" && fdMaturity) {
      return previewFixedDeposit({
        principal: values.principal,
        rate: values.rate,
        openedOn: opened,
        maturesOn: fdMaturity,
        interestType: values.accrualBasis as "SIMPLE" | "COMPOUND",
        compounding,
        payout: values.payout as "CUMULATIVE" | "PERIODIC_PAYOUT",
      });
    }
    if (kind === "RECURRING_DEPOSIT") {
      return previewRecurringDeposit({
        instalment: values.instalment,
        rate: values.rate,
        months: values.months,
        openedOn: opened,
        compounding,
      });
    }
    return null;
  })();

  const showFunding = mode === "NEW" && kind === "FIXED_DEPOSIT";
  const isBankDeposit = kind === "FIXED_DEPOSIT" || kind === "RECURRING_DEPOSIT";

  return (
    <form onSubmit={submitOnce} className={styles.form} noValidate aria-busy={pending || undefined}>
      <input type="hidden" name="kind" value={kind} />
      <input type="hidden" name="mode" value={mode} />

      <fieldset className={styles.step}>
        <legend className={styles.eyebrow}>
          <span className={styles.stepNo}>01</span> What kind
        </legend>
        <div className={styles.kindGrid}>
          {KINDS.map((option) => (
            <label key={option.id} className={styles.choice}>
              <input
                type="radio"
                name="kindChoice"
                value={option.id}
                checked={kind === option.id}
                onChange={() => {
                  setKind(option.id);
                  // PPF pre-fills the current government rate; the user can change it.
                  if (option.id === "PPF") setValues((current) => (current.rate ? current : { ...current, rate: PPF_CURRENT_RATE }));
                }}
                className={styles.srOnly}
              />
              <span className={styles.choiceTitle}>{option.title}</span>
              <span className={styles.choiceMeta}>{option.meta}</span>
            </label>
          ))}
        </div>
        {error("kind") && <p className={styles.error} role="alert">{error("kind")}</p>}

        <fieldset className={styles.toggles}>
          <legend className={styles.srOnly}>Is this new?</legend>
          <label className={styles.toggle}>
            <input type="radio" name="modeChoice" value="NEW" checked={mode === "NEW"} onChange={() => setMode("NEW")} className={styles.srOnly} />
            <span>Opened just now</span>
          </label>
          <label className={styles.toggle}>
            <input type="radio" name="modeChoice" value="EXISTING" checked={mode === "EXISTING"} onChange={() => setMode("EXISTING")} className={styles.srOnly} />
            <span>Already have it</span>
          </label>
        </fieldset>
        <p className={styles.lede}>
          {mode === "NEW"
            ? "A new deposit is usually paid from one of your accounts. That moves money; it does not add to your net worth."
            : "An existing deposit is booked against your opening balances, because the money left your accounts before Kosh."}
        </p>
      </fieldset>

      <fieldset className={styles.step}>
        <legend className={styles.eyebrow}>
          <span className={styles.stepNo}>02</span> Details
        </legend>
        <div className={styles.fieldGrid}>
          <Field name="institution" label={isBankDeposit ? "Bank" : "Held with"} hint="Optional." error={error("institution")}>
            {(p) => (
              <ProviderPicker
                {...p}
                name="institution"
                kinds={isBankDeposit ? ["BANK", "SAVINGS"] : kind === "PPF" ? ["SAVINGS", "BANK"] : ["RETIREMENT"]}
                placeholder={isBankDeposit ? "HDFC Bank" : kind === "PPF" ? "Post office or bank" : kind === "EPF" ? "EPFO" : "NPS"}
              />
            )}
          </Field>
          <Field name="name" label="Name" hint="Optional. Blank uses the bank and kind." error={error("name")}>
            {(p) => <Input {...p} name="name" value={values.name} onChange={onInput("name")} maxLength={120} placeholder="HDFC FD 3yr" />}
          </Field>
          <Field name="openedOn" label="Opened on" required error={error("openedOn")}>
            {(p) => <DatePicker {...p} name="openedOn" required value={values.openedOn} onChange={(e) => set("openedOn")(e.target.value)} />}
          </Field>

          {kind === "FIXED_DEPOSIT" && (
            <>
              <Field name="principal" label="Amount deposited" required error={error("principal")}>
                {(p) => <Input {...p} name="principal" value={values.principal} onChange={onInput("principal")} className="tabular-nums" inputMode="decimal" placeholder="100000" />}
              </Field>
              <Field name="rate" label="Rate (% a year)" required hint="As printed on the receipt." error={error("rate")}>
                {(p) => <Input {...p} name="rate" value={values.rate} onChange={onInput("rate")} className="tabular-nums" inputMode="decimal" placeholder="7.25" />}
              </Field>
            </>
          )}

          {kind === "RECURRING_DEPOSIT" && (
            <>
              <Field name="instalment" label="Monthly instalment" required error={error("instalment")}>
                {(p) => <Input {...p} name="instalment" value={values.instalment} onChange={onInput("instalment")} className="tabular-nums" inputMode="decimal" placeholder="5000" />}
              </Field>
              <Field name="months" label="Months" required error={error("months")}>
                {(p) => <Input {...p} name="months" value={values.months} onChange={onInput("months")} className="tabular-nums" inputMode="numeric" placeholder="24" />}
              </Field>
              <Field name="rate" label="Rate (% a year)" required error={error("rate")}>
                {(p) => <Input {...p} name="rate" value={values.rate} onChange={onInput("rate")} className="tabular-nums" inputMode="decimal" placeholder="6.8" />}
              </Field>
              <input type="hidden" name="autoDebitShown" value="1" />
              <input type="hidden" name="rdPaymentMode" value={values.rdPaymentMode} />
              {values.rdPaymentMode === "AUTO" && <input type="hidden" name="autoDebit" value="on" />}
              <div className={styles.step}>
                <p className={styles.fieldLegend}>Payments</p>
                <SegmentedControl
                  aria-label="How RD instalments are counted"
                  options={[{ value: "AUTO", label: "Auto-debit" }, { value: "MANUAL", label: "Manual" }, { value: "WALLET", label: "Wallet" }]}
                  value={values.rdPaymentMode}
                  onValueChange={set("rdPaymentMode")}
                />
                <p className={styles.lede}>
                  {values.rdPaymentMode === "AUTO"
                    ? "On: every instalment up to today counts as paid (auto · assumed) unless you mark it missed."
                    : values.rdPaymentMode === "WALLET"
                      ? "Counts only instalments synced from your linked Wallet account. Each Wallet payment must equal the monthly instalment."
                      : "Only instalments you record count; the rest show as overdue."}
                </p>
                {values.rdPaymentMode === "WALLET" && (
                  <WalletAccountPicker accounts={walletAccounts} value={values.walletAccountId} onChange={set("walletAccountId")} error={error("walletAccountId")} />
                )}
              </div>
            </>
          )}

          {kind === "NPS" && (
            <Field name="npsTier" label="Tier" error={error("npsTier")}>
              {(p) => (
                <Dropdown
                  {...p}
                  name="npsTier"
                  value={values.npsTier}
                  onValueChange={set("npsTier")}
                  options={[
                    { value: "TIER_I", label: "Tier I (locked to 60)" },
                    { value: "TIER_II", label: "Tier II (withdrawable)" },
                  ]}
                />
              )}
            </Field>
          )}
        </div>

        {kind === "FIXED_DEPOSIT" && (
          <>
            <input type="hidden" name="term" value={term} />
            <fieldset className={styles.toggles}>
              <legend className={styles.fieldLegend}>Tenure</legend>
              <label className={styles.toggle}>
                <input type="radio" name="termChoice" value="TENURE" checked={term === "TENURE"} onChange={() => setTerm("TENURE")} className={styles.srOnly} />
                <span>Years, months, days</span>
              </label>
              <label className={styles.toggle}>
                <input type="radio" name="termChoice" value="DATE" checked={term === "DATE"} onChange={() => setTerm("DATE")} className={styles.srOnly} />
                <span>Maturity date</span>
              </label>
            </fieldset>

            {term === "TENURE" ? (
              <div className={styles.tenure}>
                <Field name="tenureYears" label="Years" error={error("tenureYears")}>
                  {(p) => <Input {...p} name="tenureYears" value={values.tenureYears} onChange={onInput("tenureYears")} className="tabular-nums" inputMode="numeric" placeholder="3" />}
                </Field>
                <Field name="tenureMonths" label="Months">
                  {(p) => <Input {...p} name="tenureMonths" value={values.tenureMonths} onChange={onInput("tenureMonths")} className="tabular-nums" inputMode="numeric" placeholder="6" />}
                </Field>
                <Field name="tenureDays" label="Days">
                  {(p) => <Input {...p} name="tenureDays" value={values.tenureDays} onChange={onInput("tenureDays")} className="tabular-nums" inputMode="numeric" placeholder="0" />}
                </Field>
              </div>
            ) : (
              <div className={styles.fieldGrid}>
                <Field name="maturesOn" label="Matures on" error={error("maturesOn")}>
                  {(p) => <DatePicker {...p} name="maturesOn" value={values.maturesOn} onChange={(e) => set("maturesOn")(e.target.value)} />}
                </Field>
              </div>
            )}
            <p className={styles.derived} aria-live="polite">
              {term === "TENURE"
                ? fdMaturity
                  ? <>Matures on <strong>{formatIsoDate(fdMaturity.toISO())}</strong></>
                  : "Enter the tenure from your receipt; the maturity date is worked out for you."
                : derivedTenure
                  ? <>Tenure <strong>{describeTenure(derivedTenure)}</strong></>
                  : "Pick the maturity date from your receipt; the tenure is worked out for you."}
            </p>

            <fieldset className={styles.toggles}>
              <legend className={styles.fieldLegend}>Interest</legend>
              <input type="hidden" name="payout" value={values.payout} />
              <label className={styles.toggle}>
                <input type="radio" name="payoutChoice" checked={values.payout === "CUMULATIVE"} onChange={() => set("payout")("CUMULATIVE")} className={styles.srOnly} />
                <span>Added to the deposit</span>
              </label>
              <label className={styles.toggle}>
                <input type="radio" name="payoutChoice" checked={values.payout === "PERIODIC_PAYOUT"} onChange={() => set("payout")("PERIODIC_PAYOUT")} className={styles.srOnly} />
                <span>Paid out to me</span>
              </label>
            </fieldset>
          </>
        )}

        {kind === "RECURRING_DEPOSIT" && (
          <p className={styles.derived} aria-live="polite">
            {preview ? <>Matures on <strong>{formatIsoDate(preview.maturesOn.toISO())}</strong></> : "The maturity date follows from the months."}
          </p>
        )}

        {kind === "PPF" && (
          <div className={styles.fieldGrid}>
            <Field name="rate" label="Rate (% a year)" required hint={`Currently ${PPF_CURRENT_RATE}%. Past years use the official rates.`} error={error("rate")}>
              {(p) => <Input {...p} name="rate" value={values.rate} onChange={onInput("rate")} className="tabular-nums" inputMode="decimal" placeholder={PPF_CURRENT_RATE} />}
            </Field>
          </div>
        )}
        {(kind === "PPF" || kind === "EPF") && (
          <details className={styles.advanced}>
            <summary>{`How ${kind} works in Kosh`}</summary>
            <p className={styles.lede}>
              {kind === "PPF"
                ? "PPF runs 15 years from the end of the financial year it opened. Interest is counted monthly on the lowest balance after the 5th and credited each 31 March. Add one-off or past payments with Add entry once it is created."
                : "EPF earns the rate declared each financial year, so no rate or maturity is asked here. Add a passbook year or past entries with Add entry once it is created."}
            </p>
          </details>
        )}
        {kind === "NPS" && (
          <p className={styles.lede}>Shows at cost until you enter units.</p>
        )}
        {(kind === "PPF" || kind === "EPF" || kind === "NPS") && mode !== "NEW" && (
          <fieldset className={styles.step}>
            <legend className={styles.eyebrow}>Opening balance</legend>
            <p className={styles.lede}>What it already holds, from the passbook. Optional.</p>
            <div className={styles.fieldGrid}>
              <Field name="openingBalance" label="Balance (₹)" error={error("openingBalance")}>
                {(p) => <Input {...p} name="openingBalance" inputMode="decimal" placeholder="0" />}
              </Field>
              <Field name="openingBalanceOn" label="As on" error={error("openingBalanceOn")}>
                {(p) => <Input {...p} type="date" name="openingBalanceOn" max={today} defaultValue={today} />}
              </Field>
            </div>
          </fieldset>
        )}

        {(kind === "PPF" || kind === "EPF" || kind === "NPS") && (
          <fieldset className={styles.step}>
            <legend className={styles.eyebrow}>Sync from Wallet</legend>
            {values.schemeWalletSync === "on" && <input type="hidden" name="schemeWalletSync" value="on" />}
            <Checkbox
              checked={values.schemeWalletSync === "on"}
              onChange={(event) => {
                const on = event.target.checked;
                // Remember the SIP mode chosen before ticking, and give it back on untick.
                setValues((current) => on
                  ? { ...current, schemeWalletSync: "on", sip_modeBefore: current.sip_mode, sip_mode: "WALLET" }
                  : { ...current, schemeWalletSync: "", sip_mode: current.sip_modeBefore === "MANUAL" ? "MANUAL" : "AUTO" });
              }}
              label="Sync payments from a Wallet account"
              description="Payments synced from Wallet are recorded for you, like your linked RD. No SIP needed."
            />
            {values.schemeWalletSync === "on" && (
              <WalletAccountPicker accounts={walletAccounts} value={values.walletAccountId} onChange={set("walletAccountId")} error={error("walletAccountId")} />
            )}
          </fieldset>
        )}

        {(kind === "PPF" || kind === "EPF" || kind === "NPS") && (
          <SipSection
            walletSync={values.schemeWalletSync === "on"}
            kind={kind}
            on={sipOn}
            onToggle={setSipOn}
            values={values}
            set={set}
            onInput={onInput}
            error={error}
            fundingAccounts={fundingAccounts}
            fundingFailed={fundingFailed}
            today={today}
          />
        )}

        {isBankDeposit && (
          <details className={styles.advanced}>
            <summary>Advanced</summary>
            <div className={styles.fieldGrid}>
              <Field name="compounding" label="Compounding" error={error("compounding")}>
                {(p) => <Dropdown {...p} name="compounding" value={values.compounding} onValueChange={set("compounding")} options={COMPOUNDING} />}
              </Field>
              <Field name="accrualBasis" label="Interest basis" error={error("accrualBasis")}>
                {(p) => (
                  <Dropdown
                    {...p}
                    name="accrualBasis"
                    value={values.accrualBasis}
                    onValueChange={set("accrualBasis")}
                    options={[{ value: "COMPOUND", label: "Compound" }, { value: "SIMPLE", label: "Simple" }]}
                  />
                )}
              </Field>
              {kind === "FIXED_DEPOSIT" && (
                <Field name="prematurePenalty" label="Break penalty (%)" hint="A cut to the rate if you close early. 1% is typical." error={error("prematurePenalty")}>
                  {(p) => <Input {...p} name="prematurePenalty" value={values.prematurePenalty} onChange={onInput("prematurePenalty")} className="tabular-nums" inputMode="decimal" placeholder="1" />}
                </Field>
              )}
            </div>
          </details>
        )}
      </fieldset>

      {showFunding && (
        <fieldset className={styles.step}>
          <legend className={styles.eyebrow}>
            <span className={styles.stepNo}>03</span> Paid from
          </legend>
          {fundingFailed ? (
            <p className={styles.error} role="alert">Your accounts could not be loaded. Leave this blank and the deposit is booked against opening balances.</p>
          ) : fundingAccounts.length === 0 ? (
            <p className={styles.lede}>
              You have no bank or cash accounts yet, so this deposit is booked against opening balances.{" "}
              <Link href="/accounts">Add an account</Link> first if the money came from one.
            </p>
          ) : (
            <div className={styles.fieldGrid}>
              <Field name="fundedFromAccountId" label="Account" hint="Blank books it against opening balances." error={error("fundedFromAccountId")}>
                {(p) => (
                  <Dropdown
                    {...p}
                    name="fundedFromAccountId"
                    value={values.fundedFromAccountId}
                    onValueChange={set("fundedFromAccountId")}
                    searchable
                    options={[{ value: NOT_FUNDED, label: "Not from a tracked account" }, ...fundingAccounts.map((a) => ({ value: a.id, label: a.label }))]}
                  />
                )}
              </Field>
            </div>
          )}
        </fieldset>
      )}

      {isBankDeposit && (
        <section aria-label="Maturity preview" aria-live="polite">
          {preview ? (
            <dl className={styles.preview}>
              <div>
                <dt>{kind === "RECURRING_DEPOSIT" ? "You put in" : "Deposited"}</dt>
                <dd>{rupee(preview.invested)}</dd>
              </div>
              <div>
                <dt>{preview.paysOut ? "Value at maturity" : "Maturity value"}</dt>
                <dd>{rupee(preview.maturityValue)}</dd>
              </div>
              <div>
                <dt>{preview.paysOut ? "Interest" : "Interest earned"}</dt>
                <dd>{preview.paysOut ? "Paid out" : rupee(preview.interest)}</dd>
              </div>
              <div>
                <dt>Matures on</dt>
                <dd>{formatIsoDate(preview.maturesOn.toISO())}</dd>
              </div>
            </dl>
          ) : (
            <p className={styles.previewEmpty}>Fill in the amount, rate and tenure to see what it matures to.</p>
          )}
        </section>
      )}

      <div className={styles.footer}>
        <Button type="submit" size="lg" loading={pending} disabled={pending}>
          {pending ? "Adding…" : "Add deposit"}
        </Button>
        {state && (
          <p role={state.ok && !state.warning ? "status" : "alert"} className={state.ok && !state.warning ? styles.ok : styles.error}>
            {state.message}
          </p>
        )}
      </div>
    </form>
  );
}

const SIP_FREQUENCIES = [
  { value: "MONTHLY", label: "Monthly" },
  { value: "QUARTERLY", label: "Quarterly" },
  { value: "HALF_YEARLY", label: "Half-yearly" },
  { value: "YEARLY", label: "Yearly" },
];

/**
 * Slice 3b: an optional regular contribution set up with the deposit. Collapsed
 * until asked for. Its inputs are named `sip_*` and parsed on the server by the
 * SIP sheet's own schema; the deposit and the SIP are saved in one transaction.
 */
function SipSection({
  kind, on, onToggle, values, set, onInput, error, fundingAccounts, fundingFailed, today, walletSync = false,
}: {
  /** DUI.5: payments sync from Wallet (chosen above), so the SIP is Wallet-only and the picker lives above. */
  walletSync?: boolean;
  kind: "PPF" | "EPF" | "NPS";
  on: boolean;
  onToggle: (on: boolean) => void;
  values: Record<string, string>;
  set: (name: string) => (value: string) => void;
  onInput: (name: string) => (event: React.ChangeEvent<HTMLInputElement>) => void;
  error: (name: string) => string | undefined;
  fundingAccounts: readonly FundingAccount[];
  fundingFailed: boolean;
  today: string;
}) {
  // Wallet is chosen only in the "Sync from Wallet" section, never here.
  const walletMode = walletSync;
  return (
    <fieldset className={styles.step}>
      <legend className={styles.eyebrow}>Regular contribution (SIP)</legend>
      {on && <input type="hidden" name="sipEnabled" value="on" />}
      <Checkbox
        checked={on}
        onChange={(event) => onToggle(event.target.checked)}
        label="Set up a SIP now"
        description="Optional. You can also set or change it later from the deposit."
      />
      {on && (
        <>
          <input type="hidden" name="sip_mode" value={walletSync ? "WALLET" : values.sip_mode === "WALLET" ? "AUTO" : values.sip_mode} />
          {!walletSync && (
            <SegmentedControl
              aria-label="How SIP payments are counted"
              options={[{ value: "AUTO", label: "Auto" }, { value: "MANUAL", label: "Manual" }]}
              value={values.sip_mode === "WALLET" ? "AUTO" : values.sip_mode}
              onValueChange={set("sip_mode")}
            />
          )}
          {error("sip_mode") && <p className={styles.error} role="alert">{error("sip_mode")}</p>}
          <p className={styles.lede}>
            {walletSync
              ? "Only payments from your linked Wallet account count."
              : values.sip_mode === "MANUAL"
                ? "Manual counts only the entries you add."
                : "Auto counts every payment due up to today as paid."}
          </p>
          <div className={styles.fieldGrid}>
            {kind === "EPF" ? (
              <>
                <Field name="sip_employee" label="Employee (₹)" error={error("sip_employee")}>
                  {(p) => <Input {...p} name="sip_employee" value={values.sip_employee} onChange={onInput("sip_employee")} className="tabular-nums" inputMode="decimal" placeholder="1800" />}
                </Field>
                <Field name="sip_employer" label="Employer (₹)" error={error("sip_employer")}>
                  {(p) => <Input {...p} name="sip_employer" value={values.sip_employer} onChange={onInput("sip_employer")} className="tabular-nums" inputMode="decimal" placeholder="550" />}
                </Field>
                <Field name="sip_voluntary" label="VPF (₹)" hint="Optional." error={error("sip_voluntary")}>
                  {(p) => <Input {...p} name="sip_voluntary" value={values.sip_voluntary} onChange={onInput("sip_voluntary")} className="tabular-nums" inputMode="decimal" placeholder="0" />}
                </Field>
              </>
            ) : (
              <Field name="sip_amount" label="Amount (₹)" required error={error("sip_amount")}>
                {(p) => <Input {...p} name="sip_amount" value={values.sip_amount} onChange={onInput("sip_amount")} className="tabular-nums" inputMode="decimal" placeholder="5000" />}
              </Field>
            )}
            <Field name="sip_frequency" label="How often" error={error("sip_frequency")}>
              {(p) => <Dropdown {...p} name="sip_frequency" value={values.sip_frequency} onValueChange={set("sip_frequency")} options={SIP_FREQUENCIES} />}
            </Field>
            <Field name="sip_from" label="First payment" required hint="On or after the opening date. Later payments fall on the same day." error={error("sip_from")}>
              {(p) => <DatePicker {...p} name="sip_from" required min={values.openedOn || undefined} value={values.sip_from} onChange={(e) => set("sip_from")(e.target.value)} />}
            </Field>
            {walletMode ? (
              <>
                {/* A Wallet transfer carries its own source account, so "paid from" is not tracked here. */}
                <input type="hidden" name="sip_fromAccountId" value={NOT_FUNDED} />
              </>
            ) : fundingFailed ? (
              <p className={styles.error} role="alert">Your accounts could not be loaded. The SIP is saved as not paid from a tracked account.</p>
            ) : (
              <Field name="sip_fromAccountId" label="Paid from" hint="Salary deductions and cash: leave as not tracked." error={error("sip_fromAccountId")}>
                {(p) => (
                  <Dropdown
                    {...p}
                    name="sip_fromAccountId"
                    value={values.sip_fromAccountId}
                    onValueChange={set("sip_fromAccountId")}
                    searchable
                    options={[{ value: NOT_FUNDED, label: "Not from a tracked account" }, ...fundingAccounts.map((a) => ({ value: a.id, label: a.label }))]}
                  />
                )}
              </Field>
            )}
          </div>
          {values.sip_from > today && <p className={styles.derived}>Starts in the future: nothing is counted until the first due date.</p>}
        </>
      )}
    </fieldset>
  );
}

/**
 * Phase 2: the Wallet account that feeds a Wallet-mode SIP, linked when the deposit
 * is saved. Every Wallet account is listed (unlinked first); only archived ones are
 * disabled, because they cannot be newly linked.
 */
function WalletAccountPicker({
  accounts, value, onChange, error,
}: {
  accounts: readonly WalletAccountChoice[] | null;
  value: string;
  onChange: (value: string) => void;
  error: string | undefined;
}) {
  if (accounts === null) {
    return <p className={styles.lede}>Connect Wallet in <WalletSettingsLink /> to link an account.</p>;
  }
  if (accounts.length === 0) {
    return <p className={styles.lede}>No Wallet accounts found — run a sync in <WalletSettingsLink />.</p>;
  }
  const options = [
    { value: NO_WALLET_LINK, label: "Don't link now" },
    ...accounts.map((account) => {
      const notes = [account.type, account.linkedTo ? `linked to ${account.linkedTo}` : null, account.archived ? "(archived — can't be newly linked)" : null]
        .filter(Boolean)
        .join(" · ");
      return {
        value: account.walletAccountId,
        label: account.name,
        textValue: `${account.name} ${notes}`,
        description: notes,
        disabled: account.archived,
      };
    }),
  ];
  return (
    <Field name="walletAccountId" label="Wallet account" hint="Optional. Link later in Settings → Wallet sync." error={error}>
      {(p) => <Dropdown {...p} name="walletAccountId" value={value} onValueChange={onChange} searchable options={options} />}
    </Field>
  );
}
